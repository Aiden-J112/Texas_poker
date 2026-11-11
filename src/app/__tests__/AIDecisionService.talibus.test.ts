import assert from 'node:assert/strict';
import { AIDecisionService } from '../ai/engine/AIDecisionService';
import { GameStateManager } from '../services/GameStateManager';

const game = new GameStateManager();
for (let id = 0; id < 6; id++) {
  game.addPlayer({ id, name: String(id), chips: 1000 });
}
assert.equal(game.startGame(), true);
const snapshot = game.getSnapshot();
const actor = game.getCurrentPlayer()!.id;
const validActions = game.getValidActions(actor);
const service = AIDecisionService.fromProfile('jax');

const result = await service.decideBotAction(snapshot, actor, validActions, {
  infer: async ({ features, actionMask }) => {
    assert.equal(features.length, 510);
    assert.deepEqual(Array.from(actionMask), [1, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 0]);
    const output = new Float32Array(13);
    output[8] = 1;
    return output;
  }
});
assert.equal(result.source, 'talibus');
assert.deepEqual({ action: result.action, amount: result.amount }, { action: 'raise', amount: 13 });
assert.equal(game.raise(actor, result.amount).success, true);
assert.equal(game.getCurrentBet(), 23);

game.nextPlayer();
const secondActor = game.getCurrentPlayer()!.id;
assert(game.raise(secondActor, 34).success, 'off-grid human raise to 57');
game.nextPlayer();
const next = game.getSnapshot();
const nextActor = game.getCurrentPlayer()!.id;
const legal = game.getValidActions(nextActor);
let fixedFeatures: Float32Array;
const infer = async ({ features }: { features: Float32Array }) => {
  assert.equal(features[149], Math.fround(2 / 6));
  assert.equal(features[179], Math.fround(2.3 / 4), 'off-grid amount is encoded using its closest upstream size');
  if (fixedFeatures) assert.deepEqual(features, fixedFeatures);
  fixedFeatures = features;
  const output = new Float32Array(13);
  output[2] = 1;
  return output;
};
const visibleDecision = await service.decideBotAction(next, nextActor, legal, { infer, random: () => 0 });
const changedHiddenCards = {
  ...next,
  players: next.players.map(player => player.id === nextActor ? player : {
    ...player,
    cards: [{ rank: 'K', suit: 'clubs' }, { rank: 'A', suit: 'clubs' }]
  })
};
const hiddenDecision = await service.decideBotAction(changedHiddenCards, nextActor, legal, { infer, random: () => 0 });
assert(visibleDecision.source === 'talibus' && hiddenDecision.source === 'talibus');
assert.deepEqual(visibleDecision.distribution, hiddenDecision.distribution);

const visibleSuggestion = await service.decideSuggestionAction(next, nextActor, legal, { infer });
const hiddenSuggestion = await service.decideSuggestionAction(changedHiddenCards, nextActor, legal, { infer });
assert(visibleSuggestion.source === 'talibus' && hiddenSuggestion.source === 'talibus');
assert.deepEqual(visibleSuggestion.distribution, hiddenSuggestion.distribution);
assert.equal(visibleSuggestion.action, 'call');
assert.equal(visibleSuggestion.confidence, 1);
assert.equal('insights' in visibleSuggestion, false, 'suggestions do not fabricate Jax insights');

const fallbackCases = [
  { reason: 'model-unavailable', options: {} },
  { reason: 'model-unavailable', options: { infer: async () => { throw new Error('missing model file'); } } },
  { reason: 'invalid-output', options: { infer: async () => new Float32Array(2) } },
  { reason: 'invalid-output', options: { infer: async () => Float32Array.from({ length: 13 }, (_, slot) => slot === 12 ? 1 : 0) } },
  { reason: 'invalid-output', options: { infer: async () => new Float32Array(13).fill(NaN) } },
  { reason: 'timeout', options: { timeoutMs: 1, infer: () => new Promise<Float32Array>(() => {}) } }
];
for (const { reason, options } of fallbackCases) {
  const fallback = await service.decideBotAction(next, nextActor, legal, options);
  assert.equal(fallback.source, 'jax-fallback');
  assert.equal(fallback.reason, reason);
  assert(legal.includes(fallback.action));
}

const short = new GameStateManager();
for (const [id, chips] of [1000, 150, 1000].entries()) {
  short.addPlayer({ id, name: String(id), chips });
}
assert(short.startGame());
assert(short.raise(0, 90).success);
short.nextPlayer();
const shortRaise = await service.decideBotAction(short.getSnapshot(), 1, short.getValidActions(1), {
  infer: async ({ actionMask }) => {
    assert.deepEqual(Array.from(actionMask), [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    const output = new Float32Array(13);
    output[12] = 1;
    return output;
  }
});
assert(shortRaise.source === 'talibus' && shortRaise.action === 'raise' && shortRaise.amount === 50);
assert(short.raise(1, shortRaise.amount).success);
short.nextPlayer();
assert(short.call(2).success);
short.nextPlayer();
const limited = await service.decideBotAction(short.getSnapshot(), 0, short.getValidActions(0), {
  infer: async ({ actionMask }) => {
    assert.deepEqual(Array.from(actionMask), [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const output = new Float32Array(13);
    output[2] = 1;
    return output;
  }
});
assert(limited.source === 'talibus' && limited.action === 'call');

const limitedSuggestion = await service.decideSuggestionAction(short.getSnapshot(), 0, short.getValidActions(0), {
  infer: async () => {
    const output = new Float32Array(13);
    output[2] = 1;
    return output;
  }
});
assert(limitedSuggestion.source === 'talibus' && limitedSuggestion.action === 'call');
assert.equal(limitedSuggestion.confidence, 1);

const fallbackSuggestion = await service.decideSuggestionAction(next, nextActor, legal, {
  infer: async () => { throw new Error('missing model file'); }
});
assert(fallbackSuggestion.source === 'jax-fallback' && fallbackSuggestion.reason === 'model-unavailable');
assert(legal.includes(fallbackSuggestion.action));
assert.equal('distribution' in fallbackSuggestion, false);
assert.equal('insights' in fallbackSuggestion, false);

assert(short.call(0).success);
assert.equal(short.getPot(), 450);
assert(short.isBettingRoundComplete());
