import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { runMemoryPairReview, type TalibusMemoryPairReview } from '../src/app/ai/talibus/memoryPairReview';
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
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    config: fastConfig,
    opponentMemory: pressureMemory(false, 20),
    currentHand: 20,
    budgetMs: 20_000,
    seed: 7,
    ...overrides
  });
}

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

test('配对复核：同条件两侧都完成，改选结论与两侧动作一致', async () => {
  const result = await review();

  assert.notEqual(result.status, 'skipped');
  assert.ok(result.memoryStatus === 'changed' || result.memoryStatus === 'kept');
  assert.ok(result.baselineStatus === 'changed' || result.baselineStatus === 'kept');
  assert.ok(result.memory);
  assert.ok(result.baseline);
  assert.ok(result.durationMs >= 0);

  const sameMove = result.memory!.action === result.baseline!.action
    && result.memory!.amount === result.baseline!.amount;
  assert.equal(result.status, sameMove ? 'unconfirmed' : 'confirmed');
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
