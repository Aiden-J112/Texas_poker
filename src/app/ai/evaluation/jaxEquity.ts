import pokersolver from 'pokersolver';
import type { GameStateSnapshot, PlayerState } from '../../types/gameTypes';
import { buildPotLayers, inheritMatchedPotEligibility } from '../../services/potLayers';
import type { EquityResult } from './equityCalculator';
import { collectRangeEvidence, combination, deck, rangeWeight, scoreBoardCombinations, type HoleCombination, type RangeEvidence } from './opponentRange';

const SAMPLE_LIMIT = 192;
const ACTION_LIMIT = 96;
const COLLISION_RETRIES = 12;

export interface JaxRangeEquityInsights {
  source: 'weighted' | 'uniform' | 'unavailable';
  fallbackReason?: 'missing-history' | 'invalid-history' | 'history-budget' | 'no-range-evidence' | 'invalid-known-cards';
  samples: number;
  weightedOpponents: number;
  uniformOpponents: number;
  collisionFallbacks: number;
  eligiblePot: number;
  callAmount: number;
  durationMs: number;
}

export interface JaxEquityEstimate extends EquityResult {
  potOdds: number;
  callAmount: number;
  diagnostics: JaxRangeEquityInsights;
}

const combinations = deck.flatMap((_, first) => deck.slice(first + 1).map((_, offset) => combination(first, first + offset + 1)));
const keyOf = ({ rank, suit }: { rank: string; suit: string }) => `${rank}:${suit}`;
const cardIds = new Map(deck.map((card, id) => [keyOf(card), id]));
const solverCards = deck.map(({ rank, suit }) => `${rank === '10' ? 'T' : rank}${suit[0]}`);

function positionAllowance(snapshot: GameStateSnapshot, player: PlayerState): number {
  // Snapshot seat order and the button survive folds. UI labels are often just "Seat n".
  const seats = snapshot.publicHand?.seats ?? [];
  const dealerId = snapshot.players.find(seat => seat.isDealer)?.id;
  const dealerIndex = seats.findIndex(seat => seat.playerId === dealerId);
  const playerIndex = seats.findIndex(seat => seat.playerId === player.id);
  if (dealerIndex < 0 || playerIndex < 0) return 0;
  const offset = (playerIndex - dealerIndex + seats.length) % seats.length;
  if (offset === 0) return 0.18;
  if (offset <= 2) return 0.02;
  if (offset === seats.length - 1) return 0.14;
  return offset === seats.length - 2 ? 0.07 : 0;
}

function makeCumulativeWeights(
  combos: readonly HoleCombination[],
  evidence: readonly RangeEvidence[],
  boards: ReturnType<typeof scoreBoardCombinations>,
  position: number
): Float64Array | undefined {
  let total = 0;
  const cumulative = Float64Array.from(combos, (combo, index) => {
    total += rangeWeight(combo, index, evidence, boards, position);
    return total;
  });
  return Number.isFinite(total) && total > 0 ? cumulative : undefined;
}

function drawWeighted(
  combos: readonly HoleCombination[],
  cumulative: Float64Array,
  random: () => number
): HoleCombination {
  const target = random() * cumulative[cumulative.length - 1];
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cumulative[middle] > target) high = middle;
    else low = middle + 1;
  }
  return combos[low];
}

function drawUnused(available: readonly number[], used: Uint8Array, random: () => number): number {
  // Draw directly from the remaining card count. No rejection loop is needed for uniform cards.
  let remaining = 0;
  for (const card of available) if (!used[card]) remaining++;
  let index = Math.floor(random() * remaining);
  for (const card of available) {
    if (!used[card] && index-- === 0) {
      used[card] = 1;
      return card;
    }
  }
  throw new Error('Jax sampled more cards than the deck contains');
}

function contributionLayers(snapshot: GameStateSnapshot, hero: PlayerState, callAmount: number) {
  const publicHand = snapshot.publicHand;
  if (!publicHand) return undefined;
  const seats = new Map(publicHand.seats.map(seat => [seat.playerId, seat.totalContribution]));
  if (seats.size !== publicHand.seats.length || !seats.has(hero.id)
    || [...seats.values()].some(chips => !Number.isFinite(chips) || chips < 0)
    || snapshot.players.some(player => (player.inGame || player.chipsInPot > 0) && !seats.has(player.id))
    || Math.abs([...seats.values()].reduce((sum, chips) => sum + chips, 0) - snapshot.pot) > 0.001) {
    return undefined;
  }
  const layers = buildPotLayers(snapshot.players.map(player => {
    const committed = (seats.get(player.id) ?? 0) + (player.id === hero.id ? callAmount : 0);
    return {
      playerId: player.id,
      committed,
      eligible: player.inGame && player.isActive,
      // Funded opponents can still match a layer, up to their remaining stack.
      ...(player.id !== hero.id && player.inGame && player.isActive ? { eligibleThrough: committed + player.chips } : {})
    };
  }));
  const liveIds = snapshot.players.filter(player => player.inGame && player.isActive).map(player => player.id);
  return inheritMatchedPotEligibility(layers, liveIds).filter(layer => layer.eligiblePlayerIds.includes(hero.id));
}

/**
 * Jax 范围权益估值。
 *
 * @param random 抽样随机流。缺省用 `Math.random`；AI 建议传入自己的一条，
 *               否则规则建议会消耗上千次全局随机数，改变后续发牌与 Bot 出牌。
 */
export function estimateJaxEquity(
  snapshot: GameStateSnapshot,
  hero: PlayerState,
  validActions: readonly string[],
  random: () => number = Math.random
): JaxEquityEstimate {
  const start = performance.now();
  const callAmount = validActions.includes('call') ? Math.max(0, Math.min(hero.chips, snapshot.currentBet - hero.chipsInPot)) : 0;
  const opponents = snapshot.players.filter(player => player.id !== hero.id && player.inGame && player.isActive);
  const layers = contributionLayers(snapshot, hero, callAmount);
  const contested = layers?.filter(layer => !layer.isUncalled);
  const eligiblePot = contested?.reduce((sum, layer) => sum + layer.amount, 0) ?? (snapshot.pot + callAmount);
  const uncalled = layers?.filter(layer => layer.isUncalled).reduce((sum, layer) => sum + layer.amount, 0) ?? 0;
  const potOdds = eligiblePot > 0 ? Math.max(0, callAmount - uncalled) / eligiblePot : 0;
  const diagnostics: JaxRangeEquityInsights = {
    source: 'uniform', samples: 0, weightedOpponents: 0, uniformOpponents: opponents.length,
    collisionFallbacks: 0, eligiblePot, callAmount, durationMs: 0
  };
  const finish = (winRate: number, tieRate: number, equity: number): JaxEquityEstimate => {
    diagnostics.durationMs = performance.now() - start;
    return { winRate, tieRate, loseRate: 1 - winRate - tieRate, equity, simulations: diagnostics.samples, callAmount, potOdds, diagnostics };
  };
  const knownCards = [...hero.cards, ...snapshot.communityCards].map(card => cardIds.get(keyOf(card)));
  const knownIds = new Set(knownCards);
  if (hero.cards.length !== 2 || ![0, 3, 4, 5].includes(snapshot.communityCards.length)
    || knownIds.has(undefined) || knownIds.size !== knownCards.length || opponents.length > 5) {
    diagnostics.source = 'unavailable';
    diagnostics.fallbackReason = 'invalid-known-cards';
    return finish(0, 0, 0);
  }

  const actionHistory = snapshot.publicHand?.actions;
  let evidence: ReturnType<typeof collectRangeEvidence> | undefined;
  if (!actionHistory) diagnostics.fallbackReason = 'missing-history';
  else if (!layers) diagnostics.fallbackReason = 'invalid-history';
  else if (actionHistory.length > ACTION_LIMIT) diagnostics.fallbackReason = 'history-budget';
  else evidence = collectRangeEvidence(actionHistory, Math.max(1, snapshot.blinds.big));

  const available = deck.flatMap((_, id) => knownIds.has(id) ? [] : [id]);
  const knownBoard = knownCards.slice(2) as number[];
  const opponentEvidence = opponents.map(player => evidence?.get(player.id) ?? []);
  const combos = opponentEvidence.some(actions => actions.length)
    ? combinations.filter(({ first, second }) => !knownIds.has(first) && !knownIds.has(second))
    : [];
  const modeledStreets = new Set(opponentEvidence.flatMap(actions => actions.map(action => action.stage)));
  const boards = scoreBoardCombinations(combos, knownBoard, modeledStreets);
  const ranges = opponents.map((player, index) => {
    const actions = opponentEvidence[index];
    return actions.length ? makeCumulativeWeights(combos, actions, boards, positionAllowance(snapshot, player)) : undefined;
  });
  diagnostics.weightedOpponents = ranges.filter(Boolean).length;
  diagnostics.uniformOpponents = opponents.length - diagnostics.weightedOpponents;
  if (diagnostics.weightedOpponents > 0) diagnostics.source = 'weighted';
  else diagnostics.fallbackReason ??= 'no-range-evidence';

  if (!opponents.length) return finish(1, 0, 1);

  // With no usable pot layers, estimate a conventional whole-table showdown share.
  const showdowns = contested?.length ? contested : [{ amount: 1, eligiblePlayerIds: [hero.id, ...opponents.map(player => player.id)] }];
  const showdownTotal = showdowns.reduce((sum, layer) => sum + layer.amount, 0);
  const opponentIndices = new Map(opponents.map((player, index) => [player.id, index]));
  const pots = showdowns.map(layer => ({
    weight: layer.amount / showdownTotal,
    opponents: layer.eligiblePlayerIds.filter(id => id !== hero.id).map(id => opponentIndices.get(id)!)
  }));

  let wins = 0;
  let ties = 0;
  let totalShare = 0;
  const used = new Uint8Array(52);
  for (let sample = 0; sample < SAMPLE_LIMIT; sample++) {
    used.fill(0);
    const hands = new Array<number[]>(opponents.length);
    for (let seat = 0; seat < opponents.length; seat++) {
      // Rotate draw priority so one seat does not always see the most unconditioned range.
      const index = (seat + sample) % opponents.length;
      const cumulative = ranges[index];
      if (cumulative) {
        for (let attempt = 0; attempt < COLLISION_RETRIES; attempt++) {
          const { first, second } = drawWeighted(combos, cumulative, random);
          if (used[first] || used[second]) continue;
          used[first] = used[second] = 1;
          hands[index] = [first, second];
          break;
        }
        if (!hands[index]) diagnostics.collisionFallbacks++;
      }
      hands[index] ??= [drawUnused(available, used, random), drawUnused(available, used, random)];
    }
    const runout = [...knownBoard];
    while (runout.length < 5) runout.push(drawUnused(available, used, random));
    const boardCards = runout.map(card => solverCards[card]);
    const heroHand = pokersolver.Hand.solve([solverCards[knownCards[0]!], solverCards[knownCards[1]!], ...boardCards]);
    const solved = hands.map(hand => pokersolver.Hand.solve([solverCards[hand[0]], solverCards[hand[1]], ...boardCards]));
    for (const pot of pots) {
      const winners = pokersolver.Hand.winners([heroHand, ...pot.opponents.map(index => solved[index])]);
      if (!winners.includes(heroHand)) continue;
      totalShare += pot.weight / winners.length;
      if (winners.length === 1) wins += pot.weight;
      else ties += pot.weight;
    }
  }
  diagnostics.samples = SAMPLE_LIMIT;
  return finish(wins / SAMPLE_LIMIT, ties / SAMPLE_LIMIT, totalShare / SAMPLE_LIMIT);
}
