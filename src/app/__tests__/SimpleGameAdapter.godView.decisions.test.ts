import assert from 'node:assert/strict';
import {
  AIDecisionService,
  type AIActionDecision,
  type AIActionInsights
} from '../ai/engine/AIDecisionService';
import { applyTalibusAction } from '../ai/engine/botAction';
import { SimpleGameAdapter, type BotDecisionRecord } from '../adapters/SimpleGameAdapter';
import type { BotProfileId } from '../ai/config/aiProfiles';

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

const style = {
  aggression: 0.3,
  bluffRate: 0.1,
  semiBluffRate: 0.2,
  looseFactor: 0.1,
  betSizing: 0.6
};

const buildInsights = (profileId: 'simple' | 'jax'): AIActionInsights => ({
  profileId,
  baseStyle: { ...style },
  adaptiveStyle: { ...style },
  styleDelta: { aggression: 0, bluffRate: 0, semiBluffRate: 0, looseFactor: 0, betSizing: 0 },
  context: { equity: 0.55, potOdds: 0.2, spr: 4, boardTexture: 'wet', handCategory: 'draw' },
  strategy: {
    distribution: { fold: 0.1, check: 0.4, raise: 0.5 },
    validActions: ['fold', 'check', 'raise'],
    rules: {
      usePreflopRangeFilter: false,
      useThreeBbResponse: false,
      useOutsGate: false,
      useMediumDrawMix: false,
      minPostflopRaisePotRatio: 0
    }
  }
});

const buildFixedDecision = (profileId: 'simple' | 'jax'): AIActionDecision => ({
  action: 'raise',
  amount: 20,
  confidence: 0.42,
  reasoning: `${profileId} 测试理由`,
  insights: buildInsights(profileId)
});

const patchBotDecision = (decision: AIActionDecision) => {
  const original = AIDecisionService.prototype.decideAction;
  AIDecisionService.prototype.decideAction = function (...args) {
    return args[1] === 0 ? original.apply(this, args) : decision;
  };
  return () => {
    AIDecisionService.prototype.decideAction = original;
  };
};

const startTable = (
  botProfiles: BotProfileId[],
  options: ConstructorParameters<typeof SimpleGameAdapter>[0] = {}
) => {
  const adapter = new SimpleGameAdapter(options);
  adapter.configurePlayers({ seatCount: botProfiles.length + 1, botCount: botProfiles.length, botProfiles });
  assert.equal(adapter.startGame(), true);
  return adapter;
};

// No decisions exist before any bot has acted.
{
  const adapter = new SimpleGameAdapter();
  assert.deepEqual(adapter.getCurrentState().botDecisions, []);
  adapter.dispose();
}

// simple and Jax records copy the real decision output, including the aggregated distribution.
for (const profileId of ['simple', 'jax'] as const) {
  const restore = patchBotDecision(buildFixedDecision(profileId));
  const adapter = startTable([profileId]);
  try {
    assert.deepEqual(adapter.getCurrentState().botDecisions, [], `${profileId}: no record before the bot acts`);
    assert.equal(adapter.playerAction('call'), true, `${profileId}: the human can call`);
    const state = await waitFor(
      () => adapter.getCurrentState(),
      current => current.botDecisions.length > 0,
      `${profileId} bot decision`
    );
    assert.equal(state.botDecisions.length, 1);
    const record = state.botDecisions[0];
    assert.equal(record.playerId, 1);
    assert.equal(record.playerName, 'Bot 1');
    assert.equal(record.botProfile, profileId);
    assert.equal(record.source, profileId);
    assert.equal(record.stage, 'betting');
    assert.equal(record.actionIndex, 1, 'the record lands on the action it produced');
    assert.equal(record.action, 'raise');
    assert.equal(record.amount, 20);
    assert.deepEqual(record.distribution, [
      { action: 'fold', probability: 0.1 },
      { action: 'check', probability: 0.4 },
      { action: 'raise', probability: 0.5 }
    ]);
    assert.equal(record.equity, 0.55);
    assert.equal(record.potOdds, 0.2);
    assert.equal(record.boardTexture, 'wet');
    assert.equal(record.handCategory, 'draw');
    assert.equal(record.reasoning, `${profileId} 测试理由`);
    assert.equal(record.confidence, 0.42);
    assert.equal(record.fallbackReason, undefined);
  } finally {
    adapter.dispose();
    restore();
  }
}

// The decideBotAction stub keeps the configured profile as the source and never fabricates insights.
for (const profileId of ['simple', 'talibus'] as const) {
  const adapter = startTable([profileId], { decideBotAction: () => ({ action: 'call' }) });
  try {
    assert.equal(adapter.playerAction('call'), true);
    const state = adapter.getCurrentState();
    assert.equal(state.botDecisions.length, 1);
    const record = state.botDecisions[0];
    assert.equal(record.botProfile, profileId);
    assert.equal(record.source, profileId);
    assert.equal(record.action, 'call');
    assert.equal(record.distribution, undefined);
    assert.equal(record.equity, undefined);
    assert.equal(record.potOdds, undefined);
    assert.equal(record.boardTexture, undefined);
    assert.equal(record.handCategory, undefined);
    assert.equal(record.reasoning, undefined);
    assert.equal(record.confidence, undefined);
  } finally {
    adapter.dispose();
  }
}

// An action the engine rejects falls back to the safe action and records the engine rejection.
{
  const adapter = startTable(['simple'], { decideBotAction: () => ({ action: 'raise', amount: 0 }) });
  try {
    assert.equal(adapter.playerAction('call'), true);
    const state = adapter.getCurrentState();
    assert.equal(state.botDecisions.length, 1);
    const record = state.botDecisions[0];
    assert.equal(record.source, 'safe-fallback');
    assert.equal(record.fallbackReason, 'engine-rejected');
    assert.equal(record.action, 'check');
    assert.equal(record.amount, 0);
    assert.equal(record.distribution, undefined);
  } finally {
    adapter.dispose();
  }
}

// A rule-based strategy failure produces no decision, so the safe fallback records a decision error.
{
  const original = AIDecisionService.prototype.decideAction;
  AIDecisionService.prototype.decideAction = function (...args) {
    if (args[1] === 0) return original.apply(this, args);
    throw new Error('rule strategy failed');
  };
  const adapter = startTable(['simple']);
  try {
    assert.equal(adapter.playerAction('call'), true);
    const state = adapter.getCurrentState();
    assert.equal(state.botDecisions.length, 1);
    const record = state.botDecisions[0];
    assert.equal(record.playerId, 1);
    assert.equal(record.source, 'safe-fallback');
    assert.equal(record.fallbackReason, 'decision-error');
    assert.equal(record.action, 'check');
    assert.equal(record.amount, 0);
    assert.equal(record.distribution, undefined);
    assert.equal(record.equity, undefined);
    assert.equal(record.potOdds, undefined);
    assert.equal(record.reasoning, undefined);
    assert.equal(record.confidence, undefined);
  } finally {
    adapter.dispose();
    AIDecisionService.prototype.decideAction = original;
  }
}

// A successful Talibus decision records the model distribution and duration.
{
  const adapter = startTable(['talibus'], {
    talibus: { infer: async () => new Float32Array(13).fill(1), random: () => 0 }
  });
  try {
    assert.equal(adapter.playerAction('call'), true);
    const state = await waitFor(
      () => adapter.getCurrentState(),
      current => current.botDecisions.length > 0,
      'talibus bot decision'
    );
    const record = state.botDecisions[0];
    assert.equal(record.botProfile, 'talibus');
    assert.equal(record.source, 'talibus');
    assert(record.distribution && record.distribution.length >= 1);
    const total = record.distribution!.reduce((sum, entry) => sum + entry.probability, 0);
    assert(Math.abs(total - 1) < 1e-6);
    assert(record.distribution!.every(entry => typeof entry.amount === 'number'), 'Talibus keeps the bet sizes');
    assert(record.fallbackReason === undefined);
    assert.equal(typeof record.durationMs, 'number');
  } finally {
    adapter.dispose();
  }
}

// Jax fallback keeps the Jax explanation while the source stays jax-fallback.
for (const scenario of [
  { label: 'model unavailable', options: { talibus: { infer: async () => { throw new Error('model failed'); } } }, reason: 'model-unavailable' },
  { label: 'invalid output', options: { talibus: { infer: async () => new Float32Array(2) } }, reason: 'invalid-output' },
  { label: 'timeout', options: { talibus: { timeoutMs: 1, infer: () => new Promise<Float32Array>(() => {}) } }, reason: 'timeout' }
] as const) {
  const restore = patchBotDecision(buildFixedDecision('jax'));
  const adapter = startTable(['talibus'], scenario.options as ConstructorParameters<typeof SimpleGameAdapter>[0]);
  try {
    assert.equal(adapter.playerAction('call'), true);
    const state = await waitFor(
      () => adapter.getCurrentState(),
      current => current.botDecisions.length > 0,
      scenario.label
    );
    const record = state.botDecisions[0];
    assert.equal(record.botProfile, 'talibus', scenario.label);
    assert.equal(record.source, 'jax-fallback', scenario.label);
    assert.equal(record.fallbackReason, scenario.reason, scenario.label);
    assert.equal(record.action, 'raise', scenario.label);
    assert.equal(record.amount, 20, scenario.label);
    assert.deepEqual(record.distribution, [
      { action: 'fold', probability: 0.1 },
      { action: 'check', probability: 0.4 },
      { action: 'raise', probability: 0.5 }
    ], scenario.label);
    assert.equal(record.equity, 0.55, scenario.label);
    assert.equal(record.potOdds, 0.2, scenario.label);
    assert.equal(record.boardTexture, 'wet', scenario.label);
    assert.equal(record.handCategory, 'draw', scenario.label);
    assert.equal(record.reasoning, 'jax 测试理由', scenario.label);
    assert.equal(record.confidence, 0.42, scenario.label);
  } finally {
    adapter.dispose();
    restore();
  }
}

// Safe fallback records the reason but never invents explanation data.
{
  const original = AIDecisionService.prototype.decideAction;
  AIDecisionService.prototype.decideAction = function (...args) {
    if (args[1] === 0) return original.apply(this, args);
    throw new Error('Jax calculation failed');
  };
  const adapter = startTable(['talibus'], {
    talibus: { infer: async () => { throw new Error('model failed'); } }
  });
  try {
    assert.equal(adapter.playerAction('call'), true);
    const state = await waitFor(
      () => adapter.getCurrentState(),
      current => current.botDecisions.length > 0,
      'safe fallback decision'
    );
    const record = state.botDecisions[0];
    assert.equal(record.botProfile, 'talibus');
    assert.equal(record.source, 'safe-fallback');
    assert.equal(record.fallbackReason, 'model-unavailable');
    assert.equal(record.action, 'check');
    assert.equal(record.amount, 0);
    assert.equal(record.distribution, undefined);
    assert.equal(record.equity, undefined);
    assert.equal(record.reasoning, undefined);
    assert.equal(record.confidence, undefined);
  } finally {
    adapter.dispose();
    AIDecisionService.prototype.decideAction = original;
  }
}

// The engine-rejected Jax fallback passes the Jax explanation through.
{
  const jax = { ...buildFixedDecision('jax'), action: 'call' as const, amount: 0 };
  const applied = applyTalibusAction(
    { action: 'raise', amount: 500, source: 'talibus', durationMs: 1, distribution: [{ action: 'raise', amount: 500, probability: 1 }] },
    ['fold', 'call'],
    action => action === 'call',
    () => jax,
    0
  );
  assert(applied);
  assert.equal(applied.source, 'jax-fallback');
  assert.equal(applied.reason, 'engine-rejected');
  assert.equal(applied.action, 'call');
  assert.deepEqual('insights' in applied ? applied.insights : undefined, jax.insights);
  assert.equal('reasoning' in applied ? applied.reasoning : undefined, jax.reasoning);
  assert.equal('confidence' in applied ? applied.confidence : undefined, jax.confidence);
}

// Mixed profiles never cross seats: each seat keeps its own real strategy and source.
{
  const adapter = startTable(['simple', 'jax', 'talibus'], {
    talibus: { infer: async () => new Float32Array(13).fill(1), random: () => 0 }
  });
  try {
    await waitFor(() => adapter.isHumanTurn(), value => value, 'the human turn');
    assert.equal(adapter.playerAction('call'), true);
    await waitFor(
      () => adapter.getCurrentState().botDecisions,
      current => new Set(current.map(record => record.playerId)).size === 3,
      'decisions from all three seats'
    );
    const records = adapter.getCurrentState().botDecisions;
    const latestByPlayer = new Map<number, BotDecisionRecord>();
    for (const record of records) {
      const latest = latestByPlayer.get(record.playerId);
      if (!latest || record.actionIndex >= latest.actionIndex) latestByPlayer.set(record.playerId, record);
    }
    const latest = [1, 2, 3].map(playerId => latestByPlayer.get(playerId));
    assert.equal(latestByPlayer.get(1)?.botProfile, 'simple');
    assert.equal(latestByPlayer.get(1)?.source, 'simple');
    assert.equal(latestByPlayer.get(2)?.botProfile, 'jax');
    assert.equal(latestByPlayer.get(2)?.source, 'jax');
    assert.equal(latestByPlayer.get(3)?.botProfile, 'talibus');
    assert.equal(latestByPlayer.get(3)?.source, 'talibus');
    const talibusRecord = latestByPlayer.get(3);
    assert(talibusRecord?.distribution && talibusRecord.distribution.length >= 1);
    const talibusTotal = talibusRecord.distribution!.reduce((sum, entry) => sum + entry.probability, 0);
    assert(Math.abs(talibusTotal - 1) < 1e-5, 'the Talibus seat keeps the model distribution');
    for (const record of records) {
      assert.equal(record.playerId === 0, false, 'the human never gets a bot record');
    }
    assert.equal(new Set(latest.map(record => record?.actionIndex)).size, 3, 'each seat owns its own action index');
  } finally {
    adapter.dispose();
  }
}

// A Talibus result that arrives after a reset is dropped instead of landing in the new table.
{
  let resolveInfer: (value: Float32Array) => void = () => {};
  let inferCalled = false;
  const pendingInfer = new Promise<Float32Array>(resolve => {
    resolveInfer = resolve;
  });
  const adapter = startTable(['talibus'], {
    talibus: {
      infer: () => {
        inferCalled = true;
        return pendingInfer;
      }
    }
  });
  try {
    assert.equal(adapter.playerAction('call'), true);
    await waitFor(() => inferCalled, value => value, 'the Talibus inference to start');
    adapter.resetGame();
    resolveInfer(new Float32Array(13).fill(1));
    await flush();
    await flush();
    await flush();
    assert.deepEqual(adapter.getCurrentState().botDecisions, [], 'the late model result never reaches the reset table');
  } finally {
    adapter.dispose();
  }
}

// Records ignore the god view toggle, so hiding the panel never loses data.
{
  const adapter = startTable(['simple'], { decideBotAction: () => ({ action: 'call' }) });
  try {
    assert.equal(adapter.playerAction('call'), true);
    const before = adapter.getCurrentState().botDecisions;
    assert.equal(before.length, 1);
    adapter.setGodView(true);
    assert.deepEqual(adapter.getCurrentState().botDecisions, before);
    adapter.setGodView(false);
    assert.deepEqual(adapter.getCurrentState().botDecisions, before);
  } finally {
    adapter.dispose();
  }
}

// A new hand, a reconfiguration and leaving the table all clear the record.
{
  const adapter = startTable(['simple'], { decideBotAction: () => ({ action: 'fold' }) });
  assert.equal(adapter.playerAction('call'), true);
  const ended = adapter.getCurrentState();
  assert.equal(ended.botDecisions.length, 1);
  assert.equal(ended.botDecisions[0].actionIndex, 1);

  const published: Array<ReturnType<typeof adapter.getCurrentState>> = [];
  adapter.setOnUpdate(state => published.push(state));
  assert.equal(adapter.startGame(), true);
  assert(published[0], 'starting a hand publishes state before bots move');
  assert.deepEqual(published[0].botDecisions, [], 'dealing a new hand clears the previous records');
  adapter.dispose();
}

{
  const adapter = startTable(['simple'], { decideBotAction: () => ({ action: 'call' }) });
  assert.equal(adapter.playerAction('call'), true);
  assert.equal(adapter.getCurrentState().botDecisions.length, 1);
  adapter.resetGame();
  assert.deepEqual(adapter.getCurrentState().botDecisions, [], 'resetGame clears the records');
  adapter.dispose();
}

{
  const adapter = startTable(['simple'], { decideBotAction: () => ({ action: 'call' }) });
  assert.equal(adapter.playerAction('call'), true);
  assert.equal(adapter.getCurrentState().botDecisions.length, 1);
  adapter.dispose();
  assert.deepEqual(adapter.getCurrentState().botDecisions, [], 'dispose clears the records');
}

console.log('PASS solo god view records bot decisions without exposing the showdown drawer');
