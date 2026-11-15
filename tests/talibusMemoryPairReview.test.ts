import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  compareDecisionSamples,
  decisionSampleKey,
  runMemoryPairReview,
  type TalibusMemoryPairReview
} from '../src/app/ai/talibus/memoryPairReview';
import {
  searchTalibusAction,
  type TalibusDecisionSample,
  type TalibusSearchResult,
  type TalibusWorld
} from '../src/app/ai/talibus/search';
import { createSeededRandom } from '../src/app/ai/talibus/seededRandom';
import {
  buildHeadsUpTable,
  card,
  fastConfig,
  fixedInfer
} from './helpers/talibusPlusFixtures';
import type { Card } from '../src/app/types/gameTypes';

const HERO: [Card, Card] = [card('A', 'clubs'), card('K', 'diamonds')];
const VILLAIN: [Card, Card] = [card('Q', 'spades'), card('Q', 'diamonds')];
const BOARD: [Card, Card, Card, Card, Card] = [
  card('9', 'spades'), card('8', 'diamonds'), card('2', 'clubs'),
  card('5', 'hearts'), card('3', 'spades')
];

function buildRiverTable() {
  return buildHeadsUpTable({
    street: 'river',
    hero: HERO,
    villain: VILLAIN,
    board: BOARD,
    riverAction: 'bet',
    riverBet: 60
  });
}

function pressureMemory(folded: boolean, count: number): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= count; hand++) {
    memory.record({
      playerId: 1,
      hand,
      street: 'river',
      action: folded ? 'fold' : 'call',
      amountToCall: 60,
      potBeforeAction: 100,
      amount: folded ? 0 : 60,
      validActions: ['fold', 'call', 'raise']
    });
  }
  return memory.getSnapshot();
}

function review(
  overrides: Partial<Parameters<typeof runMemoryPairReview>[0]> = {}
): Promise<TalibusMemoryPairReview> {
  const table = buildRiverTable();
  return runMemoryPairReview({
    snapshot: table.getSnapshot(),
    playerId: 0,
    validActions: table.getValidActions(0),
    original: { action: 'fold', amount: 0 },
    // 真实出牌默认就是原动作；需要校验复现时再显式传入。
    final: { action: 'fold', amount: 0 },
    originalStatus: 'kept',
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    opponentMemory: pressureMemory(false, 20),
    currentHand: 20,
    budgetMs: 20_000,
    seed: 7,
    ...overrides
  });
}

const sameMove = (left: { action: string; amount: number }, right: { action: string; amount: number }) =>
  left.action === right.action && left.amount === right.amount;

test('配对复核：预算耗尽时跳过，不阻塞出牌', async () => {
  const skipped = await review({ budgetMs: 0 });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'budget');
  assert.equal(skipped.durationMs, 0);
  assert.equal(skipped.memory, undefined);
  assert.equal(skipped.baseline, undefined);
});

test('配对复核：已取消的回合直接跳过', async () => {
  const controller = new AbortController();
  controller.abort();
  const skipped = await review({ signal: controller.signal });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'aborted');
});

test('配对复核：原搜索未完成时不做归因，也不启动两侧搜索', async () => {
  for (const status of ['skipped', 'failed'] as const) {
    const result = await review({ originalStatus: status });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'original-incomplete');
    assert.equal(result.memory, undefined);
    assert.equal(result.baseline, undefined);
  }
});

test('配对复核：记忆侧复现实际出牌后才给出改选结论', async () => {
  // 先探出记忆侧的确定性结果，再把它当作真实出牌，验证复核认可这次复现。
  const probe = await review();
  assert.ok(probe.memory);
  const result = await review({ final: probe.memory! });

  assert.notEqual(result.status, 'skipped');
  assert.deepEqual(result.memory, probe.memory);
  assert.ok(result.memoryStatus === 'changed' || result.memoryStatus === 'kept');
  assert.ok(result.baselineStatus === 'changed' || result.baselineStatus === 'kept');
  assert.ok(result.baseline);
  assert.ok(result.durationMs >= 0);
  assert.equal(result.status, sameMove(result.memory!, result.baseline!) ? 'unconfirmed' : 'confirmed');
});

test('配对复核：记忆侧复现不出实际出牌时保持归因未确认', async () => {
  const probe = await review();
  assert.ok(probe.memory);
  // 换成一个记忆侧不可能给出的动作，模拟「实际出牌与回放不符」。
  const diverged = await review({
    final: { action: probe.memory!.action === 'fold' ? 'raise' : 'fold', amount: 0 }
  });
  assert.equal(diverged.status, 'skipped');
  assert.equal(diverged.reason, 'memory-diverged');
  assert.ok(diverged.memory);
  assert.ok(diverged.baseline);
});

test('配对复核：两侧逐轮模拟发牌完全一致，与行动分支长度无关', async () => {
  const table = buildRiverTable();
  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  const memory = pressureMemory(false, 20);
  const base = {
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'fold' as const, amount: 0 },
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    worldSeed: 7
  };

  const signature = (world: TalibusWorld) => JSON.stringify({
    hole: [...world.holeCards.entries()].sort((left, right) => left[0] - right[0]),
    deck: world.deck
  });
  const collect = async (args: Parameters<typeof searchTalibusAction>[0]): Promise<{
    worlds: string[];
    result: TalibusSearchResult;
  }> => {
    const worlds: string[] = [];
    const result = await searchTalibusAction({
      ...args,
      random: createSeededRandom(7),
      onWorld: (_round, world) => worlds.push(signature(world))
    });
    return { worlds, result };
  };

  const memorySide = await collect({ ...base, opponentMemory: memory, currentHand: 20 });
  const baselineSide = await collect(base);

  assert.ok(memorySide.worlds.length > 1);
  assert.deepEqual(memorySide.worlds, baselineSide.worlds);
  assert.equal(memorySide.result.samples, baselineSide.result.samples);
});

test('配对复核：两侧对应模拟决策拿到同一抽样随机数，与行动分支长度无关', async () => {
  const table = buildRiverTable();
  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  const memory = pressureMemory(false, 20);
  const base = {
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'fold' as const, amount: 0 },
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    worldSeed: 7
  };

  const collect = async (args: Parameters<typeof searchTalibusAction>[0]): Promise<{
    samples: TalibusDecisionSample[];
    result: TalibusSearchResult;
  }> => {
    const samples: TalibusDecisionSample[] = [];
    const result = await searchTalibusAction({
      ...args,
      random: createSeededRandom(7),
      onDecisionSample: sample => samples.push(sample)
    });
    return { samples, result };
  };

  const memorySide = await collect({ ...base, opponentMemory: memory, currentHand: 20 });
  const baselineSide = await collect(base);

  assert.ok(memorySide.samples.length > 0);
  const comparison = compareDecisionSamples(memorySide.samples, baselineSide.samples);
  // 两侧都出现、且输入指纹相同的决策必须存在，否则这条验收没有实测覆盖。
  assert.ok(comparison.shared > 0, '两侧没有出现任何对应的模拟决策');
  assert.equal(comparison.diverged, false, '对应模拟决策拿到了不同的抽样随机数');
  // 抽样独立于分支长度：同一条决策输入在任一侧都必须拿到同一 roll。
  const rollsByKey = new Map<string, number>();
  for (const sample of [...memorySide.samples, ...baselineSide.samples]) {
    const key = decisionSampleKey(sample);
    const known = rollsByKey.get(key);
    if (known === undefined) rollsByKey.set(key, sample.roll);
    else assert.equal(known, sample.roll, `决策输入 ${key} 在不同分支拿到了不同 roll`);
  }
});

test('抽样比较：同键多次出现时按顺序逐对比较，早期不一致不能被覆盖', () => {
  const sample = (roll: number, inputKey = 11): TalibusDecisionSample => ({
    round: 1,
    step: 1,
    playerId: 2,
    inputKey,
    roll
  });

  // 最小反例（复审问题 2）：记忆侧同键先 0.1 后 0.2，基线侧只有 0.2。
  // 旧实现用 Map 存单个 roll，后者覆盖前者，会返回 { shared: 1, diverged: false }。
  const masked = compareDecisionSamples([sample(0.1), sample(0.2)], [sample(0.2)]);
  assert.equal(masked.shared, 1);
  assert.equal(masked.diverged, true, '同键早期样本的不一致被后面的样本掩盖了');

  // 顺序一致时仍判定为一致。
  const aligned = compareDecisionSamples([sample(0.1), sample(0.2)], [sample(0.1), sample(0.2)]);
  assert.equal(aligned.shared, 2);
  assert.equal(aligned.diverged, false);

  // 基线侧同键样本比记忆侧多时没有对应样本，不计入 shared。
  const extra = compareDecisionSamples([sample(0.1)], [sample(0.1), sample(0.2)]);
  assert.equal(extra.shared, 1);
  assert.equal(extra.diverged, false);

  // 两侧都没有样本时 shared 为 0：调用方必须按「抽样未被验证」处理（sample-missing）。
  const empty = compareDecisionSamples([], []);
  assert.equal(empty.shared, 0);
  assert.equal(empty.diverged, false);
});

test('配对复核：同种子重跑结果稳定，且不改写真实牌桌与记忆', async () => {
  const table = buildRiverTable();
  const snapshot = table.getSnapshot();
  const memory = pressureMemory(false, 20);
  const tableBefore = JSON.stringify(snapshot);
  const memoryBefore = JSON.stringify(memory);

  const args = {
    snapshot,
    playerId: 0,
    validActions: table.getValidActions(0),
    original: { action: 'fold' as const, amount: 0 },
    final: { action: 'fold' as const, amount: 0 },
    originalStatus: 'kept' as const,
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    opponentMemory: memory,
    currentHand: 20,
    budgetMs: 20_000,
    seed: 11
  };
  const first = await runMemoryPairReview(args);
  const second = await runMemoryPairReview(args);

  assert.equal(first.status, second.status);
  assert.deepEqual(first.memory, second.memory);
  assert.deepEqual(first.baseline, second.baseline);
  assert.equal(JSON.stringify(snapshot), tableBefore);
  assert.equal(JSON.stringify(memory), memoryBefore);
});
