import assert from 'node:assert/strict';
import { AIDecisionService } from '../ai/engine/AIDecisionService';
import type { GameStateSnapshot, PublicHandAction } from '../types/gameTypes';

const card = (rank: string, suit: string) => ({ rank, suit });

function withRandom<T>(seed: number, run: () => T): T {
  const original = Math.random;
  Math.random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  try {
    return run();
  } finally {
    Math.random = original;
  }
}

function riverDecision(aggressive: boolean): GameStateSnapshot {
  const action = (
    stage: PublicHandAction['stage'],
    playerId: number,
    action: PublicHandAction['action'],
    amount: number,
    previousPot: number,
    previousBet: number = 0
  ): PublicHandAction => ({
    stage, playerId, action, amount, totalTo: amount, previousBet, previousPot,
    previousContribution: 0, minRaiseSize: 10, allIn: false
  });
  const actions: PublicHandAction[] = [
    { ...action('betting', 1, 'call', 5, 15, 10), previousContribution: 5, totalTo: 10 },
    { ...action('betting', 0, 'check', 0, 20, 10), previousContribution: 10, totalTo: 10 },
    action('flop', 0, 'check', 0, 20),
    ...(aggressive ? [
      action('flop', 1, 'raise', 25, 20),
      action('flop', 0, 'call', 25, 45, 25),
      action('turn', 0, 'check', 0, 70),
      action('turn', 1, 'check', 0, 70),
    ] : [
      action('flop', 1, 'check', 0, 20),
      action('turn', 0, 'raise', 25, 20),
      action('turn', 1, 'call', 25, 45, 25),
    ]),
    action('river', 0, 'check', 0, 70),
    action('river', 1, 'raise', 70, 70)
  ];
  return {
    players: [
      { id: 0, name: 'Jax', chips: 965, chipsInPot: 0, cards: [card('Q', 'clubs'), card('Q', 'hearts')], inGame: true, isActive: true, hasActed: true, position: 'BB' },
      { id: 1, name: 'Villain', chips: 895, chipsInPot: 70, cards: [card('7', 'hearts'), card('2', 'hearts')], inGame: true, isActive: true, hasActed: true, position: 'BTN', isDealer: true }
    ],
    communityCards: [card('K', 'clubs'), card('7', 'diamonds'), card('4', 'clubs'), card('2', 'spades'), card('10', 'spades')],
    pot: 140, currentBet: 70, lastRaiseSize: 70, currentPlayerIndex: 0, state: 'river',
    blinds: { small: 5, big: 10 }, round: 4,
    publicHand: { startingStack: 1000, seats: [{ playerId: 0, totalContribution: 35 }, { playerId: 1, totalContribution: 105 }], actions }
  };
}

const actions = ['fold', 'call', 'raise'];
const decide = (snapshot: GameStateSnapshot) =>
  withRandom(1729, () => AIDecisionService.fromProfile('jax').decideAction(snapshot, 0, actions));

const passive = decide(riverDecision(false));
const aggressive = decide(riverDecision(true));
assert.ok(aggressive.insights.context.equity < passive.insights.context.equity - 0.05,
  'stronger earlier betting on the same river should lower equity by a measurable amount');
assert.notDeepEqual(aggressive.insights.strategy.distribution, passive.insights.strategy.distribution);
console.log('PASS Jax changes equity and action distribution with the same random seed and a different public line');

const replaced = riverDecision(true);
replaced.players[1].cards = [card('A', 'clubs'), card('A', 'diamonds')];
const publicView = riverDecision(true);
publicView.players[1].cards = [];
for (const snapshot of [replaced, publicView]) {
  const changed = decide(snapshot);
  assert.equal(changed.action, aggressive.action);
  assert.equal(changed.amount, aggressive.amount);
  assert.equal(changed.insights.context.equity, aggressive.insights.context.equity);
  assert.deepEqual(changed.insights.strategy.distribution, aggressive.insights.strategy.distribution);
}
console.log('PASS fixed public state produces identical strategy with changed or absent private opponent cards');

const duplicate = riverDecision(false);
duplicate.players[0].cards[0] = duplicate.communityCards[0];
const unavailable = decide(duplicate);
assert.equal(unavailable.insights.context.rangeEquity?.fallbackReason, 'invalid-known-cards');
assert.equal(unavailable.insights.context.rangeEquity?.samples, 0);
assert.ok(actions.includes(unavailable.action));
console.log('PASS a known-card collision safely skips the sampler');

const fallback = riverDecision(false);
delete fallback.publicHand;
const uniform = decide(fallback);
assert.equal(uniform.insights.context.rangeEquity?.source, 'uniform');
assert.equal(uniform.insights.context.rangeEquity?.fallbackReason, 'missing-history');
assert.ok(uniform.insights.context.equity > passive.insights.context.equity);
assert.equal(uniform.insights.context.rangeEquity?.samples, 192);
console.log('PASS older snapshots without public hand history use uniform sampling');

const royal = ['10', 'J', 'Q', 'K', 'A'].map(rank => card(rank, 'spades'));
const potPlayer = (id: number, chips: number, chipsInPot = 0, eligible = true) => ({
  id, name: `Seat ${id}`, chips, chipsInPot, cards: [], inGame: eligible, isActive: eligible, hasActed: true
});
const heroCards = [card('2', 'clubs'), card('3', 'hearts')];
const shortCall: GameStateSnapshot = {
  ...riverDecision(false),
  communityCards: royal,
  pot: 340, currentBet: 80,
  players: [{ ...potPlayer(0, 50), cards: heroCards }, potPlayer(1, 0), potPlayer(2, 0, 20), potPlayer(3, 0, 80), potPlayer(4, 100, 50, false)],
  publicHand: {
    startingStack: 1000,
    seats: [40, 30, 60, 120, 90].map((totalContribution, playerId) => ({ playerId, totalContribution })),
    actions: []
  }
};

function estimate(snapshot: GameStateSnapshot, legal: string[], repeatedDraw = false) {
  return withRandom(1729, () => {
    if (repeatedDraw) Math.random = () => 0.5;
    return AIDecisionService.fromProfile('jax').decideAction(snapshot, 0, legal);
  });
}

const split = estimate(shortCall, ['fold', 'call']);
const splitStats = split.insights.context.rangeEquity;
assert.equal(splitStats?.eligiblePot, 360);
assert.equal(splitStats?.callAmount, 50);
assert.equal(split.insights.context.potOdds, 50 / 360);
assert.ok(Math.abs(split.insights.context.equity - 122.5 / 360) < 1e-12);
assert.deepEqual(split.insights.strategy.validActions, ['fold', 'call']);
assert.equal(split.action, 'call');
console.log('PASS three exact split shares with a capped short all-in, folded chips and an excluded uncalled layer');

const pendingOpponent: GameStateSnapshot = {
  ...shortCall, pot: 200, currentBet: 0,
  players: [{ ...potPlayer(0, 100), cards: heroCards }, potPlayer(1, 100), potPlayer(2, 40)],
  publicHand: {
    startingStack: 1000,
    seats: [100, 100, 0].map((totalContribution, playerId) => ({ playerId, totalContribution })),
    actions: []
  }
};
const pending = estimate(pendingOpponent, ['fold', 'check', 'raise']);
assert.equal(pending.insights.context.rangeEquity?.eligiblePot, 200);
assert.ok(Math.abs(pending.insights.context.equity - 13 / 30) < 1e-12,
  '40-chip live opponent with no commitment can tie the first 80 chips, but not the rest');
console.log('PASS unacted short stack remains a contender up to its affordable layer');

const departedLayer: GameStateSnapshot = {
  ...shortCall, pot: 260, currentBet: 50,
  players: [
    { ...potPlayer(0, 40, 10), cards: heroCards }, potPlayer(1, 0, 50),
    potPlayer(2, 900, 100, false), potPlayer(3, 900, 100, false)
  ],
  publicHand: {
    startingStack: 1000,
    seats: [10, 50, 100, 100].map((totalContribution, playerId) => ({ playerId, totalContribution })),
    actions: []
  }
};
const withDepartures = estimate(departedLayer, ['fold', 'call']);
assert.equal(withDepartures.insights.context.rangeEquity?.eligiblePot, 300);
assert.equal(withDepartures.insights.context.potOdds, 40 / 300);
assert.equal(withDepartures.insights.context.equity, 0.5);
console.log('PASS an empty matched layer after two departures inherits the live contenders below it');

const simultaneousRanges = {
  ...shortCall,
  publicHand: {
    ...shortCall.publicHand!,
    actions: [1, 2, 3].map(playerId => ({
      ...riverDecision(false).publicHand!.actions[2],
      playerId
    }))
  }
};
const collision = estimate(simultaneousRanges, ['fold', 'call'], true);
assert.equal(collision.insights.context.rangeEquity?.weightedOpponents, 3);
assert.equal(collision.insights.context.rangeEquity?.collisionFallbacks, 384);
assert.equal(collision.insights.context.rangeEquity?.samples, 192);
assert.ok(Math.abs(collision.insights.context.equity - 122.5 / 360) < 1e-12);
console.log('PASS bounded range collisions fall back to unique unused cards across three opponents');

const legacyService = AIDecisionService.fromProfile('jax', 0, { jaxEquity: 'legacy' });
const legacyPassive = withRandom(1729, () => legacyService.decideAction(riverDecision(false), 0, actions));
const legacyAggressive = withRandom(1729, () => legacyService.decideAction(riverDecision(true), 0, actions));
assert.deepEqual(legacyAggressive, legacyPassive);
assert.equal(legacyPassive.insights.context.rangeEquity, undefined);
assert.equal(legacyPassive.insights.context.equity, 0.8025);
console.log('PASS explicitly selected legacy Jax preserves its fixed uniform baseline');

const historyBudget = riverDecision(false);
historyBudget.publicHand!.actions = Array.from({ length: 97 }, () => historyBudget.publicHand!.actions[2]);
const bounded = decide(historyBudget);
assert.equal(bounded.insights.context.rangeEquity?.fallbackReason, 'history-budget');
assert.equal(bounded.insights.context.equity, uniform.insights.context.equity);
console.log('PASS long public histories stay inside the range budget and use the uniform fallback');
