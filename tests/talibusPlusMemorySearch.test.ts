import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { searchTalibusAction, type TalibusSearchArgs } from '../src/app/ai/talibus/search';
import {
  buildHeadsUpTable,
  card,
  fastConfig,
  fixedInfer,
  fixedWorld,
  pickSearchResult,
  seededRandom
} from './helpers/talibusPlusFixtures';
import type { Card } from '../src/app/types/gameTypes';

const HERO: [Card, Card] = [card('A', 'clubs'), card('K', 'diamonds')];
const VILLAIN: [Card, Card] = [card('Q', 'spades'), card('Q', 'diamonds')];
const OTHER_VILLAIN: [Card, Card] = [card('J', 'spades'), card('J', 'diamonds')];
const BOARD: [Card, Card, Card, Card, Card] = [
  card('9', 'spades'), card('8', 'diamonds'), card('2', 'clubs'),
  card('5', 'hearts'), card('3', 'spades')
];
const BURNS: [Card, Card, Card] = [card('2', 'diamonds'), card('2', 'hearts'), card('2', 'spades')];

function buildRiverTable(options: { villain?: [Card, Card]; burns?: [Card, Card, Card] } = {}) {
  return buildHeadsUpTable({
    street: 'river',
    hero: HERO,
    villain: options.villain ?? VILLAIN,
    board: BOARD,
    ...(options.burns ? { burns: options.burns } : {}),
    riverAction: 'bet',
    riverBet: 60
  });
}

function pressureMemory(
  folded: boolean,
  count: number,
  options: { playerId?: number; street?: 'betting' | 'river' } = {}
): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= count; hand++) {
    memory.record({
      playerId: options.playerId ?? 1,
      hand,
      street: options.street ?? 'river',
      action: folded ? 'fold' : 'call',
      amountToCall: 60,
      potBeforeAction: 100,
      amount: folded ? 0 : 60,
      validActions: ['fold', 'call', 'raise']
    });
  }
  return memory.getSnapshot();
}

function runSearch(
  table: ReturnType<typeof buildRiverTable>,
  overrides: Partial<TalibusSearchArgs> = {}
) {
  return searchTalibusAction({
    snapshot: table.getSnapshot(),
    playerId: 0,
    validActions: table.getValidActions(0),
    original: { action: 'fold', amount: 0 },
    infer: fixedInfer({ 0: 0.9, 2: 0.1 }),
    random: seededRandom(7),
    config: fastConfig,
    sampleWorld: fixedWorld(new Map([[1, VILLAIN]]), []),
    ...overrides
  });
}

test('对手记忆搜索：同一局面与随机输入下，启用记忆会改变最终动作', async () => {
  const table = buildRiverTable();
  const baseline = await runSearch(table);
  const sticky = await runSearch(table, {
    opponentMemory: pressureMemory(false, 20),
    currentHand: 20
  });

  assert.equal(baseline.status, 'changed');
  assert.equal(baseline.action.action, 'raise');
  assert.equal(baseline.samples, 8);
  assert.ok(baseline.candidates!.every(candidate => candidate.samples === 8));

  assert.equal(sticky.status, 'kept');
  assert.equal(sticky.action.action, 'fold');
  assert.equal(sticky.changed, false);
  assert.equal(sticky.samples, 8);

  const foldTable = buildRiverTable();
  assert.equal(foldTable.fold(0).success, true);
  const raiseTable = buildRiverTable();
  assert.equal(raiseTable.raise(0, baseline.action.amount).success, true);
});

test('对手记忆搜索：少量证据或同向证据不会改变最终动作', async () => {
  const table = buildRiverTable();
  const baseline = await runSearch(table);
  const tiny = await runSearch(table, {
    opponentMemory: pressureMemory(false, 1),
    currentHand: 20
  });
  const consistent = await runSearch(table, {
    opponentMemory: pressureMemory(true, 20),
    currentHand: 20
  });

  assert.deepEqual(tiny.action, baseline.action);
  assert.equal(tiny.status, baseline.status);
  assert.equal(consistent.action.action, baseline.action.action);
  assert.equal(consistent.status, baseline.status);
});

test('对手记忆搜索：无适用证据时与路线一结果完全一致', async () => {
  const table = buildRiverTable();
  const baseline = await runSearch(table);
  const empty = await runSearch(table, {
    opponentMemory: { lastRecordedHand: 0, players: [] },
    currentHand: 20
  });
  const otherPlayer = await runSearch(table, {
    opponentMemory: pressureMemory(false, 20, { playerId: 2 }),
    currentHand: 20
  });
  const preflopOnly = await runSearch(table, {
    opponentMemory: pressureMemory(false, 20, { street: 'betting' }),
    currentHand: 20
  });

  assert.deepEqual(pickSearchResult(empty), pickSearchResult(baseline));
  assert.deepEqual(pickSearchResult(otherPlayer), pickSearchResult(baseline));
  assert.deepEqual(pickSearchResult(preflopOnly), pickSearchResult(baseline));
});

test('对手记忆搜索：只改变真实底牌、余牌或上帝视角时观察与结果一致', async () => {
  const baseline = await runSearch(buildRiverTable());
  const memory = pressureMemory(false, 20);
  const reference = await runSearch(buildRiverTable(), { opponentMemory: memory, currentHand: 20 });

  const otherVillain = await runSearch(buildRiverTable({ villain: OTHER_VILLAIN }), {
    opponentMemory: memory,
    currentHand: 20
  });
  const otherBurns = await runSearch(buildRiverTable({ burns: BURNS }), {
    opponentMemory: memory,
    currentHand: 20
  });

  // 模拟上帝视角泄漏：真实快照里填入对手底牌，搜索仍只使用公开信息。
  const revealed = buildRiverTable();
  const leaked = revealed.getSnapshot();
  leaked.players = leaked.players.map(player =>
    player.id === 1 ? { ...player, cards: OTHER_VILLAIN.map(value => ({ ...value })) } : player
  );
  const godView = await runSearch(revealed, {
    snapshot: leaked,
    opponentMemory: memory,
    currentHand: 20
  });

  assert.deepEqual(pickSearchResult(otherVillain), pickSearchResult(reference));
  assert.deepEqual(pickSearchResult(otherBurns), pickSearchResult(reference));
  assert.deepEqual(pickSearchResult(godView), pickSearchResult(reference));
  assert.notDeepEqual(pickSearchResult(reference), pickSearchResult(baseline));
});

test('对手记忆搜索：模拟只读记忆与真实牌桌，模型失败沿用路线一回退', async () => {
  const table = buildRiverTable();
  const memory = pressureMemory(false, 20);
  const memoryBefore = JSON.stringify(memory);
  const tableBefore = JSON.stringify(table.getSnapshot());

  const sticky = await runSearch(table, { opponentMemory: memory, currentHand: 20 });
  const failed = await runSearch(table, {
    opponentMemory: memory,
    currentHand: 20,
    infer: fixedInfer({ 0: 2 })
  });

  assert.equal(JSON.stringify(memory), memoryBefore);
  assert.equal(JSON.stringify(table.getSnapshot()), tableBefore);
  assert.equal(sticky.status, 'kept');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.reason, 'decision-error');
  assert.equal(failed.action.action, 'fold');
});
