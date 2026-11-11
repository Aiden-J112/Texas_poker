import type { Card, GameStateSnapshot, PublicHandAction } from '../../types/gameTypes';
import { TALIBUS_ACTION_COUNT, TALIBUS_INPUT_SIZE } from './modelContract.js';

export { TALIBUS_ACTION_COUNT, TALIBUS_INPUT_SIZE } from './modelContract.js';

type ModelAction = { action: 'fold' | 'check' | 'call' | 'raise'; amount: number };
type BettingStage = 'betting' | 'flop' | 'turn' | 'river';

export interface TalibusModelInput {
  features: Float32Array;
  actionMask: Float32Array;
}

export type TalibusInference = (input: TalibusModelInput, signal: AbortSignal) => Promise<Float32Array>;

const STREETS = ['betting', 'flop', 'turn', 'river'] as const;
const BET_GRID = {
  betting: [2, 2.5, 3, 3.5],
  flop: [0.33, 0.67, 1, 1.5],
  turn: [0.5, 0.75, 1, 1.5],
  river: [0.33, 0.75, 1.25, 2]
};
const RAISE_GRID = {
  betting: [2, 2.3, 2.7, 3.2, 4],
  flop: [2, 2.5, 3, 3.5, 4.5],
  turn: [2, 2.5, 3, 3.75, 5],
  river: [1.8, 2.3, 3, 4, 5.5]
};

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'];
// The vector starts at SB even at short-handed tables. Upstream uses the
// prefix of the six-max position labels, independently of its button index.
const POSITION_INDEX = [4, 5, 0, 1, 2, 3];

interface PublicSeat {
  playerId: number;
  active: boolean;
  stack: number;
  totalContribution: number;
  streetContribution: number;
}

interface TalibusState {
  street: BettingStage;
  heroIndex: number;
  seats: PublicSeat[];
  holeCards: Card[];
  board: Card[];
  actions: readonly PublicHandAction[];
  bigBlind: number;
  startingStack: number;
  pot: number;
  currentBet: number;
  minRaiseSize: number;
  validActions: readonly string[];
}

const isStage = (stage: string): stage is BettingStage => STREETS.some(street => street === stage);
const isChipAmount = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff;

function readPublicState(snapshot: GameStateSnapshot, playerId: number, validActions: readonly string[]): TalibusState | null {
  const hand = snapshot.publicHand;
  const hero = snapshot.players[snapshot.currentPlayerIndex];
  const dealerIndex = hand?.seats.findIndex(seat =>
    snapshot.players.some(player => player.isDealer && player.id === seat.playerId)) ?? -1;
  if (!hand || hand.seats.length < 2 || hand.seats.length > 6 || dealerIndex < 0 ||
      !hero || hero.id !== playerId || !hero.inGame || !hero.isActive || hero.chips <= 0 ||
      !isStage(snapshot.state) || !isChipAmount(snapshot.blinds.big) || snapshot.blinds.big === 0 ||
      !isChipAmount(hand.startingStack) || hand.startingStack === 0 ||
      ![snapshot.pot, snapshot.currentBet, snapshot.lastRaiseSize].every(isChipAmount)) {
    return null;
  }

  const firstSeat = hand.seats.length === 2 ? dealerIndex : (dealerIndex + 1) % hand.seats.length;
  const seats: PublicSeat[] = [];
  for (let offset = 0; offset < hand.seats.length; offset++) {
    const seat = hand.seats[(firstSeat + offset) % hand.seats.length];
    const player = snapshot.players.find(entry => entry.id === seat.playerId);
    if (!player || ![seat.totalContribution, player.chips, player.chipsInPot].every(isChipAmount)) {
      return null;
    }
    seats.push({
      playerId: player.id,
      active: player.inGame && player.isActive,
      stack: player.chips,
      totalContribution: seat.totalContribution,
      streetContribution: player.chipsInPot
    });
  }

  const heroIndex = seats.findIndex(seat => seat.playerId === playerId);
  if (heroIndex < 0 || seats.reduce((sum, seat) => sum + seat.totalContribution, 0) !== snapshot.pot) {
    return null;
  }

  return {
    street: snapshot.state,
    heroIndex,
    seats,
    holeCards: hero.cards,
    board: snapshot.communityCards,
    actions: hand.actions,
    bigBlind: snapshot.blinds.big,
    startingStack: hand.startingStack,
    pot: snapshot.pot,
    currentBet: snapshot.currentBet,
    minRaiseSize: snapshot.lastRaiseSize,
    validActions
  };
}

interface Sizing {
  street: BettingStage;
  pot: number;
  currentBet: number;
  contribution: number;
  bigBlind: number;
}

function sizedTargets(sizing: Sizing) {
  const { street, pot, currentBet, contribution, bigBlind } = sizing;
  const opening = currentBet === 0;
  const grid = opening ? BET_GRID[street] : RAISE_GRID[street];
  return grid.map(size => {
    let target: number;
    if (street === 'betting') {
      target = Math.max(1, Math.round(size * (opening ? bigBlind : currentBet)));
    } else if (opening) {
      target = contribution + Math.max(1, Math.round(size * Math.max(1, pot)));
    } else {
      const reference = Math.max(bigBlind, currentBet - contribution);
      target = currentBet + Math.max(1, Math.round(size * reference));
    }
    return { size, target };
  });
}

function actionSpace(state: TalibusState): Map<number, ModelAction> {
  const actions = new Map<number, ModelAction>();
  const can = (action: string) => state.validActions.includes(action);
  if (can('call')) {
    if (can('fold')) actions.set(0, { action: 'fold', amount: 0 });
    actions.set(2, { action: 'call', amount: 0 });
  }
  if (can('check')) actions.set(1, { action: 'check', amount: 0 });

  const hero = state.seats[state.heroIndex];
  if (!can('raise')) return actions;

  const maximum = hero.stack + hero.streetContribution;
  const opening = state.currentBet === 0;
  const minimum = state.currentBet + (opening ? state.bigBlind : state.minRaiseSize);
  if (maximum <= state.currentBet) return actions;
  if (maximum < minimum) {
    actions.set(12, { action: 'raise', amount: maximum - state.currentBet });
    return actions;
  }

  const targets = sizedTargets({ ...state, contribution: hero.streetContribution });
  const uniqueTotals = new Set(targets.map(({ target }) => Math.min(maximum, Math.max(minimum, target))));
  let slot = opening ? 3 : 7;
  for (const total of uniqueTotals) {
    actions.set(slot++, { action: 'raise', amount: total - state.currentBet });
  }
  return actions;
}

function historyBucket(action: PublicHandAction, bigBlind: number): [bucket: number, amount: number] | null {
  if (action.action === 'fold') return [0, 0];
  if (action.action === 'check') return [1, 0];
  if (action.action === 'call') return [2, 0];
  if (!isStage(action.stage)) return null;

  const opening = action.previousBet === 0;
  const minimum = action.previousBet + (opening ? bigBlind : action.minRaiseSize);
  if (action.allIn && action.totalTo < minimum) return [7, 0];

  const sizing = sizedTargets({
    street: action.stage,
    pot: action.previousPot,
    currentBet: action.previousBet,
    contribution: action.previousContribution,
    bigBlind
  });
  // The original enumeration keeps the first bucket when legal caps merge sizes.
  // For human off-grid bets, keep the actual chip totals in state and encode the
  // nearest available abstract history token.
  const distance = (target: number) => {
    const clamped = Math.min(action.allIn ? action.totalTo : Infinity, Math.max(minimum, target));
    return Math.abs(action.totalTo - clamped);
  };
  const closest = sizing.reduce((best, candidate) =>
    distance(candidate.target) < distance(best.target) ? candidate : best);
  const amount = Math.min(1, Math.fround(closest.size) / 4);
  if (!opening) return [6, amount];
  return [amount <= Math.fround(0.33) ? 3 : amount <= Math.fround(0.66) ? 4 : 5, amount];
}

function encodeFeatures(state: TalibusState): Float32Array | null {
  const output = new Float32Array(TALIBUS_INPUT_SIZE);
  const street = STREETS.indexOf(state.street);
  if (state.holeCards.length !== 2 || state.board.length !== (street === 0 ? 0 : street + 2)) {
    return null;
  }

  const cards = [...state.holeCards, ...state.board].map(card => {
    const rank = RANKS.indexOf(card.rank);
    const suit = SUITS.indexOf(card.suit);
    return rank < 0 || suit < 0 ? -1 : rank * 4 + suit;
  });
  if (cards.includes(-1) || new Set(cards).size !== cards.length) return null;
  cards.forEach((card, index) => { output[(index < 2 ? 0 : 52) + card] = 1; });

  const hero = state.seats[state.heroIndex];
  const position = POSITION_INDEX[state.heroIndex];
  const { startingStack, seats } = state;
  output[104 + street] = 1;
  output[108 + position] = 1;
  output[114 + position] = 1;
  output[120] = state.pot / (startingStack * seats.length);
  output[121] = Math.min(hero.stack, Math.max(0, state.currentBet - hero.streetContribution)) / startingStack;
  output[122] = hero.stack / startingStack;
  output[123] = hero.streetContribution / startingStack;
  output[124] = seats.filter(seat => seat.active).length / seats.length;
  seats.forEach((seat, index) => {
    output[125 + index] = seat.active ? 1 : 0;
    output[131 + index] = seat.stack / startingStack;
    output[137 + index] = seat.totalContribution / startingStack;
    output[143 + index] = seat.streetContribution / startingStack;
  });
  const preflopRaises = state.actions.filter(action => action.stage === 'betting' && action.action === 'raise').length;
  output[149] = Math.min(1, preflopRaises / 6);
  for (const [index, action] of state.actions.slice(-24).entries()) {
    const actor = seats.findIndex(seat => seat.playerId === action.playerId);
    const bucket = historyBucket(action, state.bigBlind);
    if (actor < 0 || !bucket) return null;
    const base = 150 + index * 15;
    output[base + bucket[0]] = 1;
    output[base + 8 + actor] = 1;
    output[base + 14] = bucket[1];
  }
  return output;
}

export function encodeTalibusDecision(snapshot: GameStateSnapshot, playerId: number, validActions: readonly string[]) {
  const state = readPublicState(snapshot, playerId, validActions);
  if (!state) return null;
  const features = encodeFeatures(state);
  if (!features) return null;

  const actions = actionSpace(state);
  const actionMask = new Float32Array(TALIBUS_ACTION_COUNT);
  for (const slot of actions.keys()) actionMask[slot] = 1;
  return { input: { features, actionMask }, actions };
}

export function getTalibusDistribution(values: Float32Array, actions: ReadonlyMap<number, ModelAction>) {
  if (!(values instanceof Float32Array) || values.length !== TALIBUS_ACTION_COUNT ||
      values.some(value => !Number.isFinite(value) || value < 0 || value > 1)) {
    return null;
  }

  const distribution: Array<ModelAction & { probability: number }> = [];
  let total = 0;
  for (const [slot, action] of actions) {
    const probability = values[slot];
    if (probability === 0) continue;
    const existing = distribution.find(entry => entry.action === action.action && entry.amount === action.amount);
    if (existing) existing.probability += probability;
    else distribution.push({ ...action, probability });
    total += probability;
  }
  return total > 1e-12
    ? distribution.map(action => ({ ...action, probability: action.probability / total }))
    : null;
}
