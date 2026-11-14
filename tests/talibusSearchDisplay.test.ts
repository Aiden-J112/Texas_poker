import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTalibusSearchBadge,
  getTalibusSearchFacts
} from '../src/app/components/poker/talibusSearchDisplay';
import type { BotDecisionRecord } from '../src/app/adapters/SimpleGameAdapter';
import type { TalibusSearchMetadata } from '../src/app/ai/engine/AIDecisionService';

const search = (overrides: Partial<TalibusSearchMetadata> = {}): TalibusSearchMetadata => ({
  status: 'kept',
  original: { action: 'call', amount: 0 },
  samples: 32,
  changed: false,
  durationMs: 1034,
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

test('普通 Talibus 记录不显示搜索徽标，搜索明细保留固定格式', () => {
  assert.equal(getTalibusSearchBadge(record({ botProfile: 'talibus' })), null);
  assert.deepEqual(getTalibusSearchFacts(search()), [
    { label: '原动作', value: '跟注' },
    { label: '完成轮次', value: '32 轮' },
    { label: '搜索耗时', value: '1034 ms' }
  ]);
});

test('Talibus+ 搜索状态显示中文徽标', () => {
  assert.equal(getTalibusSearchBadge(record({ search: search({ status: 'changed', changed: true }) }))?.label, '搜索改选');
  assert.equal(getTalibusSearchBadge(record({ search: search() }))?.label, '沿用原模型');

  const reasons: Array<[TalibusSearchMetadata['reason'], string]> = [
    ['timeout', '超时'],
    ['insufficient-samples', '样本不足'],
    ['unsupported-state', '局面无法还原'],
    ['decision-error', '决策异常'],
    ['engine-rejected', '引擎拒绝']
  ];
  for (const [reason, label] of reasons) {
    const badge = getTalibusSearchBadge(record({
      action: 'check',
      search: search({ status: 'failed', changed: false, reason, samples: 0 })
    }));
    assert.equal(badge?.label, `搜索未完成（${label}）`);
  }
});

test('Talibus+ 原模型回退显示对应徽标，普通 Talibus 回退不显示', () => {
  const fallback = record({ source: 'jax-fallback', search: undefined });
  assert.equal(getTalibusSearchBadge(fallback)?.label, '原模型回退');
  assert.equal(getTalibusSearchBadge({ ...fallback, botProfile: 'talibus' }), null);
});

test('搜索明细包含原动作、完成轮次、耗时与候选摘要', () => {
  const facts = getTalibusSearchFacts(search({
    status: 'changed',
    changed: true,
    original: { action: 'raise', amount: 40 },
    candidates: [
      { action: 'call', amount: 0, averageProfit: 1.25, samples: 32 },
      { action: 'raise', amount: 40, averageProfit: -0.5, samples: 32 }
    ]
  }));
  assert.deepEqual(facts, [
    { label: '原动作', value: '加注 $40' },
    { label: '完成轮次', value: '32 轮' },
    { label: '搜索耗时', value: '1034 ms' },
    { label: '候选摘要', value: '跟注 +1.3（32 轮） / 加注 $40 -0.5（32 轮）' }
  ]);
});
