import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTalibusMemoryBadge,
  getTalibusMemoryFacts,
  getTalibusMemoryPairFact,
  getTalibusSearchFacts
} from '../src/app/components/poker/talibusSearchDisplay';
import type { BotDecisionRecord } from '../src/app/adapters/SimpleGameAdapter';
import type { TalibusSearchMetadata } from '../src/app/ai/engine/AIDecisionService';
import type { TalibusMemoryPairReview } from '../src/app/ai/talibus/memoryPairReview';

const search = (overrides: Partial<TalibusSearchMetadata> = {}): TalibusSearchMetadata => ({
  status: 'kept',
  original: { action: 'call', amount: 0 },
  samples: 32,
  changed: false,
  durationMs: 1034,
  ...overrides
});

const memoryUsage = {
  adjustments: 3,
  // 搜索侧只在概率真的被改动时才计数，因此两者恒等。
  shifted: 3,
  opponents: [1, 2],
  references: [
    { playerId: 1, phase: 'postflop' as const, stat: 'fold' as const, rate: 0.62, samples: 20, opportunities: 20, strength: 0.55 },
    { playerId: 2, phase: 'preflop' as const, stat: 'aggression' as const, rate: 0.4, samples: 8, opportunities: 8, strength: 0.21 }
  ]
};

const pair = (overrides: Partial<TalibusMemoryPairReview> = {}): TalibusMemoryPairReview => ({
  status: 'confirmed',
  budgetMs: 4000,
  durationMs: 820,
  memory: { action: 'fold', amount: 0 },
  baseline: { action: 'call', amount: 0 },
  memoryStatus: 'kept',
  baselineStatus: 'changed',
  ...overrides
});

const record = (overrides: Partial<BotDecisionRecord> = {}): BotDecisionRecord => ({
  playerId: 1,
  playerName: 'Bot 1',
  botProfile: 'talibus-plus',
  source: 'talibus',
  stage: 'flop',
  actionIndex: 4,
  action: 'call',
  amount: 0,
  ...overrides
});

test('没有参考记忆时不产生记忆事实，搜索明细仍是三条', () => {
  assert.deepEqual(getTalibusMemoryFacts(search()), []);
  assert.deepEqual(getTalibusMemoryFacts(search({ memory: { ...memoryUsage, adjustments: 0 } })), []);
  assert.equal(getTalibusSearchFacts(search()).length, 3);
  assert.equal(getTalibusMemoryPairFact(undefined), null);
  assert.equal(getTalibusMemoryBadge(record({ search: search() })), null);
});

test('参考记忆显示对手、调整次数与逐条倾向观察', () => {
  const facts = getTalibusMemoryFacts(search({ memory: memoryUsage }));
  assert.deepEqual(facts, [
    { label: '参考对手', value: 'Bot 1、Bot 2' },
    { label: '模拟调整', value: '3 次模拟行动的概率被记忆调整' },
    { label: 'Bot 1 翻后弃牌倾向', value: '62%（20 次观察 · 强度 0.55）' },
    { label: 'Bot 2 翻前加注倾向', value: '40%（8 次观察 · 强度 0.21）' }
  ]);
});

test('观察窗口被截断时同时说明累计机会次数', () => {
  const facts = getTalibusMemoryFacts(search({
    memory: {
      ...memoryUsage,
      references: [
        { playerId: 3, phase: 'preflop' as const, stat: 'fold' as const, rate: 0.5, samples: 240, opportunities: 512, strength: 0.9 }
      ]
    }
  }));
  assert.deepEqual(facts[2], {
    label: 'Bot 3 翻前弃牌倾向',
    value: '50%（240 次观察 / 512 次机会 · 强度 0.90）'
  });
});

test('参考对象与倾向行使用牌桌玩家名称，不再出现 Bot 编号', () => {
  const names: Record<number, string> = { 0: '你', 1: '老王', 2: '小李' };
  const facts = getTalibusMemoryFacts(
    search({ memory: memoryUsage }),
    playerId => names[playerId]
  );
  assert.deepEqual(facts[0], { label: '参考对手', value: '老王、小李' });
  assert.deepEqual(facts[2].label, '老王 翻后弃牌倾向');
  assert.deepEqual(facts[3].label, '小李 翻前加注倾向');
  assert.ok(facts.every(fact => !fact.label.includes('Bot ') && !fact.value.includes('Bot ')));

  // 解析不到名字时退回 Bot N，避免复盘里出现空名称。
  const fallback = getTalibusMemoryFacts(search({ memory: memoryUsage }), () => undefined);
  assert.equal(fallback[0].value, 'Bot 1、Bot 2');
});

test('配对复核三态显示不同文案', () => {
  assert.deepEqual(getTalibusMemoryPairFact(pair()), {
    label: '配对复核',
    value: '确认改选：记忆侧 弃牌 → 基线侧 跟注'
  });
  assert.deepEqual(getTalibusMemoryPairFact(pair({
    status: 'unconfirmed',
    memory: { action: 'call', amount: 0 },
    baseline: { action: 'call', amount: 0 }
  })), {
    label: '配对复核',
    value: '两侧同为 跟注，记忆未改变最终动作'
  });
  assert.deepEqual(getTalibusMemoryPairFact(pair({ status: 'skipped', reason: 'budget' })), {
    label: '配对复核',
    value: '归因未确认（预算不足）'
  });
  assert.deepEqual(getTalibusMemoryPairFact(pair({ status: 'skipped', reason: 'timeout' })), {
    label: '配对复核',
    value: '归因未确认（配对超时）'
  });
  // 新增的三种归因未确认原因：原搜索没跑完、记忆侧没复现实际出牌、两侧发牌不一致。
  assert.deepEqual(getTalibusMemoryPairFact(pair({ status: 'skipped', reason: 'original-incomplete' })), {
    label: '配对复核',
    value: '归因未确认（原搜索未完成）'
  });
  assert.deepEqual(getTalibusMemoryPairFact(pair({ status: 'skipped', reason: 'memory-diverged' })), {
    label: '配对复核',
    value: '归因未确认（记忆侧未复现实际出牌）'
  });
  assert.deepEqual(getTalibusMemoryPairFact(pair({ status: 'skipped', reason: 'world-diverged' })), {
    label: '配对复核',
    value: '归因未确认（两侧模拟发牌不一致）'
  });
  // 两侧跑完却没有任何可对应的模拟决策：抽样不变量未被验证，按归因未确认处理。
  assert.deepEqual(getTalibusMemoryPairFact(pair({ status: 'skipped', reason: 'sample-missing' })), {
    label: '配对复核',
    value: '归因未确认（两侧无对应模拟决策）'
  });
});

test('记忆徽标区分确认改选、记忆未改选与归因未确认', () => {
  const confirmed = getTalibusMemoryBadge(record({ search: search({ memory: memoryUsage }), memoryPair: pair() }));
  assert.deepEqual(confirmed, { tone: 'memory-confirmed', label: '配对确认改选' });

  const unconfirmed = getTalibusMemoryBadge(record({
    search: search({ memory: memoryUsage }),
    memoryPair: pair({ status: 'unconfirmed' })
  }));
  assert.deepEqual(unconfirmed, { tone: 'memory-referenced', label: '记忆未改选' });

  // 关闭配对复核：只说明参考了记忆，不改写归因。
  const referenced = getTalibusMemoryBadge(record({ search: search({ memory: memoryUsage }) }));
  assert.deepEqual(referenced, { tone: 'memory-referenced', label: '已参考记忆' });

  const skippedPair = getTalibusMemoryBadge(record({
    search: search({ memory: memoryUsage }),
    memoryPair: pair({ status: 'skipped', reason: 'budget' })
  }));
  assert.deepEqual(skippedPair, { tone: 'memory-pending', label: '归因未确认' });

  assert.equal(getTalibusMemoryBadge(record({ search: search() })), null);
});
