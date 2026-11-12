import assert from 'node:assert/strict';
import { AIDecisionService } from '../ai/engine/AIDecisionService';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';
import { GameStateManager } from '../services/GameStateManager';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const waitFor = async <T>(read: () => T, accept: (value: T) => boolean, label: string): Promise<T> => {
  const deadline = Date.now() + 3000;
  for (;;) {
    const value = read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await flush();
  }
};

const outputFor = (probabilities: Record<number, number>) => {
  const output = new Float32Array(13);
  for (const [slot, probability] of Object.entries(probabilities)) {
    output[Number(slot)] = probability;
  }
  return output;
};

const startTalibusTable = (options: ConstructorParameters<typeof SimpleGameAdapter>[0]) => {
  const adapter = new SimpleGameAdapter({ decideBotAction: () => ({ action: 'call' }), ...options });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus'] });
  assert.equal(adapter.startGame(), true);
  return adapter;
};

// Loading shows immediately and a single inference serves every read of the same situation.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = startTalibusTable({
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) }
  });
  const loading = adapter.getCurrentState();
  assert.equal(loading.humanSuggestion?.status, 'loading');
  assert.equal(loading.humanSuggestion?.source, 'talibus');
  assert.equal(loading.humanSuggestion?.action, null);
  assert.equal(pending.length, 1);
  adapter.getCurrentState();
  adapter.getCurrentState();
  assert.equal(pending.length, 1, 'one inference per situation signature');

  pending[0](outputFor({ 0: 0.1, 2: 0.6, 7: 0.3 }));
  const ready = await waitFor(
    () => adapter.getCurrentState(),
    state => state.humanSuggestion?.status === 'ready',
    'Talibus suggestion'
  );
  const suggestion = ready.humanSuggestion!;
  assert.equal(suggestion.source, 'talibus');
  assert(ready.humanValidActions.includes(suggestion.action!));
  assert(suggestion.distribution && suggestion.distribution.length === 3);
  const total = suggestion.distribution!.reduce((sum, entry) => sum + entry.probability, 0);
  assert(Math.abs(total - 1) < 1e-6);
  assert.equal(suggestion.confidence, Math.max(...suggestion.distribution!.map(entry => entry.probability)));
  assert.equal(suggestion.action, 'call');
  assert.equal(suggestion.insights, undefined, 'Talibus suggestions do not fabricate Jax insights');
  adapter.dispose();
}

// Every Talibus failure falls back to Jax and keeps the fallback reason on the suggestion.
for (const scenario of [
  { label: 'missing inference', options: {}, reason: 'model-unavailable' },
  {
    label: 'model error',
    options: { talibus: { infer: async () => { throw new Error('model failed to load'); } } },
    reason: 'model-unavailable'
  },
  {
    label: 'invalid output',
    options: { talibus: { infer: async () => new Float32Array(2) } },
    reason: 'invalid-output'
  },
  {
    label: 'timeout',
    options: { talibus: { timeoutMs: 1, infer: () => new Promise<Float32Array>(() => {}) } },
    reason: 'timeout'
  }
] as const) {
  const adapter = startTalibusTable({
    ...(scenario.options as object),
    decideBotAction: () => ({ action: 'call' })
  });
  const state = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'fallback',
    scenario.label
  );
  const suggestion = state.humanSuggestion!;
  assert.equal(suggestion.source, 'talibus');
  assert.equal(suggestion.reason, scenario.reason, scenario.label);
  assert(state.humanValidActions.includes(suggestion.action!), scenario.label);
  assert.equal(suggestion.distribution, undefined);
  assert.equal(suggestion.insights, undefined);
  adapter.dispose();
}

// An unexpected decision failure leaves the table playable and marks the suggestion unavailable.
{
  const adapter = new SimpleGameAdapter({
    decideBotAction: () => ({ action: 'call' }),
    talibus: { infer: async () => outputFor({ 2: 1 }) }
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus'] });
  (adapter as unknown as { suggestionDecisionService: AIDecisionService }).suggestionDecisionService.decideSuggestionAction = async () => {
    throw new Error('unexpected decision failure');
  };
  assert.equal(adapter.startGame(), true);
  const state = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'unavailable',
    'unavailable suggestion'
  );
  assert.equal(state.humanSuggestion?.source, 'talibus');
  assert.equal(state.humanSuggestion?.action, null);
  assert(state.canHumanAct, 'the player can still act without a suggestion');
  adapter.dispose();
}

// A completed request from a previous hand never reaches the new situation.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = startTalibusTable({
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) },
    stageTransitionDelayMs: 0
  });
  assert.equal(adapter.getCurrentState().humanSuggestion?.status, 'loading');
  adapter.resetGame();
  assert.equal(adapter.getCurrentState().humanSuggestion, null);
  pending[0](outputFor({ 0: 1 }));
  await flush();
  assert.equal(adapter.getCurrentState().humanSuggestion, null, 'stale hand result is discarded');
  adapter.dispose();
}

// Acting on the suggestion drops it before any late model output can be applied.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = startTalibusTable({
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) }
  });
  assert.equal(adapter.getCurrentState().humanSuggestion?.status, 'loading');
  assert.equal(adapter.playerAction('call'), true);
  assert.equal(adapter.getCurrentState().humanSuggestion, null);
  pending[0](outputFor({ 7: 1 }));
  await flush();
  assert.equal(adapter.getCurrentState().humanSuggestion, null, 'late result does not override the played action');
  adapter.dispose();
}

// Suggestions never drop below Jax: simple tables still answer with Jax.
for (const botProfiles of [['simple'], ['jax']] as const) {
  const adapter = new SimpleGameAdapter();
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: [...botProfiles] });
  assert.equal(adapter.startGame(), true);
  const state = adapter.getCurrentState();
  assert.equal(state.humanSuggestion?.status, 'ready');
  assert.equal(state.humanSuggestion?.source, 'jax');
  assert(state.humanValidActions.includes(state.humanSuggestion!.action!));
  assert(state.humanSuggestion?.insights, 'Jax suggestions keep the insight panel');
  assert.equal(state.humanSuggestion?.distribution, undefined);
  adapter.dispose();
}

// A mixed table uses the strongest slot for suggestions: one Talibus bot makes them Talibus.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = new SimpleGameAdapter({
    decideBotAction: () => ({ action: 'call' }),
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) }
  });
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['jax', 'talibus'] });
  assert.equal(adapter.startGame(), true);
  const loading = adapter.getCurrentState();
  assert.equal(loading.humanSuggestion?.status, 'loading');
  assert.equal(loading.humanSuggestion?.source, 'talibus');
  assert.deepEqual(loading.botProfiles, ['jax', 'talibus']);
  adapter.dispose();
}

// The decision service treats the same visible situation the same regardless of hidden opponent cards.
{
  const service = AIDecisionService.fromProfile('jax');
  const game = new GameStateManager();
  for (let id = 0; id < 3; id++) game.addPlayer({ id, name: String(id), chips: 1000 });
  assert.equal(game.startGame(), true);
  const snapshot = game.getSnapshot();
  const actor = game.getCurrentPlayer()!.id;
  const legal = game.getValidActions(actor);
  const infer = async () => outputFor({ 2: 0.8, 0: 0.2 });
  const visible = await service.decideSuggestionAction(snapshot, actor, legal, { infer });
  const hiddenChanged = {
    ...snapshot,
    players: snapshot.players.map(player => player.id === actor ? player : {
      ...player,
      cards: [{ rank: 'K', suit: 'clubs' }, { rank: 'A', suit: 'clubs' }]
    })
  };
  const hidden = await service.decideSuggestionAction(hiddenChanged, actor, legal, { infer });
  assert(visible.source === 'talibus' && hidden.source === 'talibus');
  assert.deepEqual(visible.distribution, hidden.distribution);
  assert.equal(visible.action, 'call');
  assert.equal(visible.confidence, 0.8);
}

console.log('PASS solo suggestion tracks the Talibus bot profile without blocking play');
