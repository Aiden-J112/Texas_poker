import test from 'node:test';
import assert from 'node:assert/strict';
import { AIDecisionService } from '../src/app/ai/engine/AIDecisionService';
import type { AIActionDecision, TalibusDecision } from '../src/app/ai/engine/AIDecisionService';
import { applyTalibusAction } from '../src/app/ai/engine/botAction';
import type { TalibusInference } from '../src/app/ai/talibus/search';
import {
  BOARD,
  HERO,
  VILLAIN,
  buildHeadsUpTable,
  fixedInfer,
  foldDistribution,
  passiveInfer,
  seededRandom
} from './helpers/talibusPlusFixtures';

function riverDecision() {
  const table = buildHeadsUpTable({ street: 'river', hero: HERO, villain: VILLAIN, board: BOARD });
  return {
    table,
    snapshot: table.getSnapshot(),
    validActions: table.getValidActions(0)
  };
}

const fastSearch = {
  rounds: 4,
  minSamples: 2,
  batchSize: 1,
  advantageThreshold: 1,
  batchWinRatio: 0.6,
  timeLimitMs: 5_000
};

const fixedWorld = () => ({
  holeCards: new Map([[1, [VILLAIN[0], VILLAIN[1]]]]),
  deck: []
});

interface SearchMetadata {
  status: string;
  reason?: string;
  original: { action: string; amount: number };
  samples: number;
  changed: boolean;
  candidates?: unknown[];
}

function withoutDuration(search: SearchMetadata) {
  return {
    status: search.status,
    reason: search.reason,
    original: search.original,
    samples: search.samples,
    changed: search.changed,
    candidates: search.candidates
  };
}

test('Talibus+ 搜索保留原动作分布，固定种子可复现', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  const options = {
    infer: fixedInfer({ 0: 1 }),
    random: seededRandom(3),
    search: fastSearch,
    sampleWorld: fixedWorld
  };

  const first = await service.decideTalibusPlusAction(snapshot, 0, validActions, options);
  const second = await service.decideTalibusPlusAction(snapshot, 0, validActions, options);

  assert.equal(first.source, 'talibus');
  assert.ok(first.search);
  assert.ok(validActions.includes(first.action));
  assert.deepEqual(first.distribution, second.distribution);
  assert.deepEqual(withoutDuration(first.search!), withoutDuration(second.search!));
  assert.deepEqual({ action: second.action, amount: second.amount }, { action: first.action, amount: first.amount });
  for (const field of ['status', 'original', 'samples', 'changed', 'durationMs', 'candidates'] as const) {
    assert.ok(field in first.search);
  }
});

test('搜索超时返回原动作并记录 skipped/timeout', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  const original = await service.decideBotAction(snapshot, 0, validActions, {
    infer: fixedInfer({ 0: 1 }),
    random: seededRandom(1)
  });
  assert.equal(original.source, 'talibus');

  let calls = 0;
  const slowInfer: TalibusInference = async () => {
    calls++;
    if (calls === 1) return foldDistribution();
    return new Promise(() => {});
  };
  const startedAt = Date.now();
  const result = await service.decideTalibusPlusAction(snapshot, 0, validActions, {
    infer: slowInfer,
    random: seededRandom(1),
    search: { ...fastSearch, timeLimitMs: 30 },
    sampleWorld: fixedWorld
  });

  assert.equal(result.source, 'talibus');
  assert.equal(result.action, 'fold');
  assert.equal(result.search?.status, 'skipped');
  assert.equal(result.search?.reason, 'timeout');
  assert.equal(result.search?.changed, false);
  assert.deepEqual(result.distribution, original.distribution);
  assert.ok(Date.now() - startedAt < 2_000);
});

test('推理失败返回原动作并记录 failed/decision-error', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  let calls = 0;
  const brokenInfer: TalibusInference = async () => {
    calls++;
    if (calls === 1) return foldDistribution();
    throw new Error('inference down');
  };

  const result = await service.decideTalibusPlusAction(snapshot, 0, validActions, {
    infer: brokenInfer,
    random: seededRandom(2),
    search: fastSearch,
    sampleWorld: fixedWorld
  });

  assert.equal(result.action, 'fold');
  assert.equal(result.search?.status, 'failed');
  assert.equal(result.search?.reason, 'decision-error');
  assert.equal(result.search?.changed, false);
});

test('样本不足时沿用原动作', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  const result = await service.decideTalibusPlusAction(snapshot, 0, validActions, {
    infer: fixedInfer({ 0: 1 }),
    random: seededRandom(4),
    search: { ...fastSearch, rounds: 1, minSamples: 5, batchSize: 1 },
    sampleWorld: fixedWorld
  });

  assert.equal(result.action, 'fold');
  assert.equal(result.search?.status, 'skipped');
  assert.equal(result.search?.reason, 'insufficient-samples');
  assert.equal(result.search?.samples, 1);
});

test('收益接近时沿用原动作', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  const result = await service.decideTalibusPlusAction(snapshot, 0, validActions, {
    infer: fixedInfer({ 0: 1 }),
    random: seededRandom(5),
    search: { ...fastSearch, advantageThreshold: 1_000_000 },
    sampleWorld: fixedWorld
  });

  assert.equal(result.action, 'fold');
  assert.equal(result.search?.status, 'kept');
  assert.equal(result.search?.changed, false);
});

test('原模型回退时不触发搜索', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  let calls = 0;
  const failingInfer: TalibusInference = async () => {
    calls++;
    throw new Error('model unavailable');
  };

  const result = await service.decideTalibusPlusAction(snapshot, 0, validActions, {
    infer: failingInfer,
    random: seededRandom(6),
    search: fastSearch,
    sampleWorld: fixedWorld
  });

  assert.notEqual(result.source, 'talibus');
  assert.equal(result.search, undefined);
  assert.equal(calls, 1);
});

function changedSearchDecision(
  action: 'call' | 'raise',
  amount: number,
  original: { action: 'fold' | 'check'; amount: number }
): TalibusDecision {
  return {
    action,
    amount,
    durationMs: 1,
    source: 'talibus',
    distribution: [],
    search: {
      status: 'changed',
      original,
      samples: 8,
      changed: true,
      durationMs: 1,
      candidates: []
    }
  };
}

test('真实牌桌拒绝搜索改选时，先提交同回合原模型动作且只落地一次', () => {
  const table = buildHeadsUpTable({ street: 'turn', hero: HERO, villain: VILLAIN, board: BOARD });
  const before = table.getSnapshot().publicHand?.actions.length ?? 0;
  const attempts: Array<{ action: string; accepted: boolean }> = [];
  const execute = (action: string) => {
    const accepted = action === 'check' && table.check(0).success;
    attempts.push({ action, accepted });
    return accepted;
  };
  const applied = applyTalibusAction(
    changedSearchDecision('raise', 20, { action: 'check', amount: 0 }),
    table.getValidActions(0),
    execute,
    () => {
      throw new Error('原动作可提交时不应进入 Jax 回退');
    },
    performance.now()
  );

  assert.ok(applied);
  assert.equal(applied!.action, 'check');
  assert.equal(applied!.source, 'talibus');
  assert.equal(applied!.search?.status, 'failed');
  assert.equal(applied!.search?.reason, 'engine-rejected');
  assert.equal(applied!.search?.changed, false);
  assert.deepEqual(attempts, [
    { action: 'raise', accepted: false },
    { action: 'check', accepted: true }
  ]);

  const actions = table.getSnapshot().publicHand?.actions ?? [];
  assert.equal(actions.length, before + 1);
  assert.equal(actions[actions.length - 1].playerId, 0);
  assert.equal(actions[actions.length - 1].action, 'check');
});

test('搜索改选和原模型动作均被拒绝，回退保留搜索失败原因', async t => {
  const jax = {
    action: 'call',
    amount: 0,
    confidence: 0.5,
    reasoning: 'jax fallback',
    insights: {}
  } as unknown as AIActionDecision;
  for (const source of ['jax-fallback', 'safe-fallback'] as const) {
    await t.test(source, () => {
      const table = buildHeadsUpTable({ street: 'river', hero: HERO, villain: VILLAIN, board: BOARD });
      const before = table.getSnapshot().publicHand?.actions.length ?? 0;
      const attempts: string[] = [];
      const acceptedAttempt = source === 'jax-fallback' ? 3 : 4;
      const proposed = changedSearchDecision('call', 0, { action: 'fold', amount: 0 });
      const applied = applyTalibusAction(
        proposed,
        table.getValidActions(0),
        action => {
          attempts.push(action);
          return attempts.length === acceptedAttempt && action === 'call' && table.call(0).success;
        },
        () => jax,
        performance.now()
      );

      assert.equal(applied?.source, source);
      assert.equal(applied.reason, 'engine-rejected');
      assert.deepEqual(applied.search, {
        ...proposed.search,
        status: 'failed',
        reason: 'engine-rejected',
        changed: false
      });
      assert.deepEqual(attempts, source === 'jax-fallback'
        ? ['call', 'fold', 'call']
        : ['call', 'fold', 'call', 'call']);
      const actions = table.getSnapshot().publicHand?.actions ?? [];
      assert.equal(actions.length, before + 1);
      assert.equal(actions.at(-1)?.playerId, 0);
      assert.equal(actions.at(-1)?.action, 'call');
    });
  }
});

test('AI 建议不会触发 Talibus+ 搜索', async () => {
  const { snapshot, validActions } = riverDecision();
  const service = AIDecisionService.fromProfile('jax', 0);
  let suggestionCalls = 0;
  const suggestion = await service.decideSuggestionAction(snapshot, 0, validActions, {
    infer: async () => {
      suggestionCalls++;
      return fixedInfer({ 0: 1 })();
    },
    random: seededRandom(7)
  });
  assert.equal(suggestionCalls, 1);
  assert.equal(suggestion.source, 'talibus');

  let searchCalls = 0;
  const result = await service.decideTalibusPlusAction(snapshot, 0, validActions, {
    infer: async input => {
      searchCalls++;
      return passiveInfer()(input);
    },
    random: seededRandom(7),
    search: fastSearch,
    sampleWorld: fixedWorld
  });
  assert.equal(result.source, 'talibus');
  assert.ok(searchCalls > suggestionCalls);
});
