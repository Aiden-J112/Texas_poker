import type { GameStage, PublicHandAction } from '../../types/gameTypes';

export const suits = ['hearts', 'spades', 'clubs', 'diamonds'];
export const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
export const deck = suits.flatMap(suit => ranks.map(rank => ({ suit, rank })));
const straightMasks = Array.from({ length: 9 }, (_, index) => 31 << index);
straightMasks.push((1 << 12) | 15); // Wheel.

type BoardStreet = 'flop' | 'turn' | 'river';

export interface HoleCombination {
  first: number;
  second: number;
  preflopStrength: number;
  speculative: number;
}

export interface RangeEvidence {
  stage: GameStage;
  kind: 'open' | 'reraise' | 'call' | 'check' | 'bet' | 'raise';
  pressure: number;
}

export function combination(first: number, second: number): HoleCombination {
  const high = Math.max(first % 13, second % 13);
  const low = Math.min(first % 13, second % 13);
  const suited = Math.floor(first / 13) === Math.floor(second / 13);
  const connected = high - low <= 2;
  const preflopStrength = high === low
    ? 0.55 + high * 0.035
    : 0.06 + high * 0.037 + low * 0.021 + Number(suited) * 0.09 + Number(connected) * 0.06;
  return { first, second, preflopStrength, speculative: Number(suited && (connected || high === 12)) };
}

export function collectRangeEvidence(actions: readonly PublicHandAction[], bigBlind: number) {
  const byPlayer = new Map<number, RangeEvidence[]>();
  let preflopRaises = 0;
  for (const action of actions) {
    if (action.action === 'fold' || action.stage === 'showdown' || action.stage === 'waiting') continue;
    const toCall = Math.max(0, action.previousBet - action.previousContribution);
    const postflopPressure = (action.action === 'raise' ? action.amount - toCall : action.amount)
      / Math.max(bigBlind, action.previousPot + (action.action === 'raise' ? toCall : 0));
    const preflop = action.stage === 'betting';
    let kind: RangeEvidence['kind'] = action.action;
    if (preflop && action.action === 'raise') {
      kind = preflopRaises === 0 ? 'open' : 'reraise';
      preflopRaises++;
    } else if (!preflop && action.action === 'raise' && action.previousBet === 0) {
      kind = 'bet';
    }
    const pressure = Math.min(3, Math.max(0, preflop ? action.amount / (3 * bigBlind) : postflopPressure));
    const records = byPlayer.get(action.playerId) ?? [];
    records.push({ stage: action.stage, kind, pressure });
    byPlayer.set(action.playerId, records);
  }
  return byPlayer;
}

interface StreetBoard {
  ranks: Uint8Array;
  suits: Uint8Array;
  mask: number;
  high: number;
  pairs: number;
  length: number;
}

function makeBoard(cards: readonly number[]): StreetBoard {
  const ranks = new Uint8Array(13);
  const suits = new Uint8Array(4);
  let mask = 0;
  let high = 0;
  for (const id of cards) {
    const rank = id % 13;
    ranks[rank]++;
    suits[Math.floor(id / 13)]++;
    mask |= 1 << rank;
    high = Math.max(high, rank);
  }
  let pairs = 0;
  for (let rank = 0; rank < ranks.length; rank++) {
    if (ranks[rank] >= 2) pairs |= 1 << rank;
  }
  return { ranks, suits, mask, high, pairs, length: cards.length };
}

function postflopStrength(combo: HoleCombination, board: StreetBoard): number {
  const first = combo.first % 13;
  const second = combo.second % 13;
  const firstSuit = Math.floor(combo.first / 13);
  const secondSuit = Math.floor(combo.second / 13);
  const high = Math.max(first, second);
  const pair = first === second;
  const firstCopies = board.ranks[first] + 1 + Number(pair);
  const secondCopies = board.ranks[second] + 1 + Number(pair);
  const firstSuitCount = board.suits[firstSuit] + 1 + Number(firstSuit === secondSuit);
  const secondSuitCount = board.suits[secondSuit] + 1 + Number(firstSuit === secondSuit);
  const suitedCount = Math.max(firstSuitCount, secondSuitCount);
  const rankMask = board.mask | (1 << first) | (1 << second);
  let straight = false;
  let straightDraw = false;
  for (const mask of straightMasks) {
    const missing = mask & ~rankMask;
    if (missing === 0 && (mask & board.mask) !== mask) straight = true;
    if (missing !== 0 && (missing & (missing - 1)) === 0
      && ((mask & rankMask) !== (mask & board.mask))) straightDraw = true;
  }
  const copies = Math.max(firstCopies, secondCopies);
  const firstPairs = board.pairs | (secondCopies >= 2 ? 1 << second : 0);
  const secondPairs = board.pairs | (firstCopies >= 2 ? 1 << first : 0);
  const fullHouse = (firstCopies >= 3 && (firstPairs & ~(1 << first)) !== 0)
    || (secondCopies >= 3 && (secondPairs & ~(1 << second)) !== 0);
  const pocketOverpair = pair && high > board.high;
  const topPair = (first === board.high || second === board.high) && copies >= 2;
  let strength = 0.07 + high * 0.013;
  if (copies >= 4) strength = 0.99;
  else if (fullHouse) strength = 0.98;
  else if (suitedCount >= 5) strength = 0.97;
  else if (straight) strength = 0.94;
  else if (copies === 3) strength = 0.89;
  else if (!pair && firstCopies === 2 && secondCopies === 2) strength = 0.84;
  else if (pocketOverpair || topPair) strength = 0.71;
  else if (copies === 2) strength = 0.45 + high * 0.009;
  if (board.length < 5 && strength < 0.84) {
    strength += Number(suitedCount === 4) * 0.16 + Number(straightDraw) * 0.11;
  }
  return strength;
}

export function scoreBoardCombinations(
  combos: readonly HoleCombination[],
  board: readonly number[],
  modeledStreets: ReadonlySet<GameStage>
) {
  const scores = new Map<BoardStreet, Float64Array>();
  const streets = ['flop', 'turn', 'river'] as const;
  for (const [index, street] of streets.entries()) {
    const count = index + 3;
    if (board.length < count) break;
    if (!modeledStreets.has(street)) continue;
    const streetBoard = makeBoard(board.slice(0, count));
    scores.set(street, Float64Array.from(combos, combo => postflopStrength(combo, streetBoard)));
  }
  return scores;
}

export function rangeWeight(
  combo: HoleCombination,
  index: number,
  evidence: readonly RangeEvidence[],
  boards: ReturnType<typeof scoreBoardCombinations>,
  openPosition: number
): number {
  let weight = 1;
  for (const { stage, kind, pressure } of evidence) {
    if (stage === 'betting') {
      const strength = combo.preflopStrength;
      const threshold = kind === 'open' ? 0.63 - openPosition : kind === 'reraise' ? 0.8 - openPosition * 0.4 : 0.47;
      if (kind === 'check') {
        weight *= 1 - 0.35 * strength;
      } else {
        const continueStrength = strength + (kind === 'call' ? 0.11 * combo.speculative : 0);
        const support = 1 / (1 + Math.exp(-12 * (continueStrength - threshold - pressure * 0.035)));
        weight *= 0.05 + 0.95 * support;
      }
    } else {
      const strength = boards.get(stage as BoardStreet)?.[index];
      if (strength === undefined) continue;
      if (kind === 'check') {
        // Keep strong checks plausible for traps and pot control.
        weight *= 1 - strength * 0.3;
      } else {
        const threshold = kind === 'raise' ? 0.66 : kind === 'bet' ? 0.52 : 0.37;
        const support = 1 / (1 + Math.exp(-11 * (strength - threshold - pressure * 0.13)));
        // A nonzero floor keeps bluffs and unusual lines in the range.
        weight *= 0.07 + 0.93 * support;
      }
    }
  }
  return weight;
}
