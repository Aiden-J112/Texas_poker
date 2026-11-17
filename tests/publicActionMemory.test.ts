import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory } from '../src/app/ai/learning/opponentMemory';
import { recordPublicAction } from '../src/app/ai/learning/publicActionMemory';
import type { GameStateSnapshot, PublicHandAction } from '../src/app/types/gameTypes';

/**
 * 对手记忆的记录口径：单机适配器与联机服务端共用 `recordPublicAction`。
 * 这里只验证「什么算一次观察」，房间作用域与跨手累积由联机测试覆盖。
 */

const action = (overrides: Partial<PublicHandAction> = {}): PublicHandAction => ({
  playerId: 1,
  stage: 'river',
  action: 'call',
  amount: 60,
  totalTo: 60,
  previousBet: 0,
  previousPot: 100,
  previousContribution: 0,
  minRaiseSize: 10,
  allIn: false,
  ...overrides
} as PublicHandAction);

/** 只给出记录口径需要的字段，其余按快照最小形状填充。 */
function snapshot(before: PublicHandAction[]): GameStateSnapshot {
  return {
    state: 'river',
    players: [
      { id: 0, name: 'human', chips: 500, cards: [], inGame: true, isActive: true, chipsInPot: 0, hasActed: true },
      { id: 1, name: 'bot', chips: 500, cards: [], inGame: true, isActive: true, chipsInPot: 0, hasActed: false },
      { id: -1, name: 'Bot 1', chips: 500, cards: [], inGame: true, isActive: true, chipsInPot: 0, hasActed: false },
      { id: -2, name: 'Bot 2', chips: 500, cards: [], inGame: true, isActive: true, chipsInPot: 0, hasActed: false }
    ],
    communityCards: [],
    pot: 100,
    currentBet: 60,
    lastRaiseSize: 10,
    blinds: { small: 5, big: 10 },
    currentPlayerIndex: 1,
    publicHand: { startingStack: 1000, seats: [], actions: before }
  } as unknown as GameStateSnapshot;
}

test('记录口径：只有新增了一条公开行动才产生观察', () => {
  const memory = new OpponentMemory();

  // 日志长度没变（动作被拒绝或根本没有执行）→ 不记录。
  const noNewAction = snapshot([action({ action: 'check', amount: 0 })]);
  assert.equal(recordPublicAction(memory, {
    snapshot: noNewAction,
    publicActions: noNewAction.publicHand!.actions,
    validActions: ['fold', 'check', 'raise'],
    playerId: 1,
    hand: 0
  }), false, '日志没有新增一条就不算观察');
  assert.equal(memory.getSnapshot().players.length, 0);

  // 新增了一条 → 记录，并按行动前上下文统计一次面对压力机会。
  const before = snapshot([]);
  const after = [action()];
  assert.equal(recordPublicAction(memory, {
    snapshot: before,
    publicActions: after,
    validActions: ['fold', 'call', 'raise'],
    playerId: 1,
    hand: 0
  }), true);
  assert.equal(memory.getPlayerStats(1)?.postflop.pressure.opportunities, 1);

  // 同一条日志再记一次：执行前快照已经包含它，长度不再加一，因此被丢弃。
  const replayed = snapshot(after);
  assert.equal(recordPublicAction(memory, {
    snapshot: replayed,
    publicActions: after,
    validActions: ['fold', 'call', 'raise'],
    playerId: 1,
    hand: 0
  }), false, '重复提交同一条行动不重复计数');
  assert.equal(memory.getPlayerStats(1)?.postflop.pressure.opportunities, 1);
});

test('记录口径：动作不在合法动作里或阶段不可记录时都不产生观察', () => {
  const memory = new OpponentMemory();

  // 加注不在合法动作里 → 引擎不会接受，记录层也拒绝。
  assert.equal(recordPublicAction(memory, {
    snapshot: snapshot([]),
    publicActions: [action({ action: 'raise', amount: 40 })],
    validActions: ['fold', 'call'],
    playerId: 1,
    hand: 0
  }), false);

  // 摊牌阶段不是可记录街。
  assert.equal(recordPublicAction(memory, {
    snapshot: { ...snapshot([]), state: 'showdown' } as GameStateSnapshot,
    publicActions: [action()],
    validActions: ['fold', 'call', 'raise'],
    playerId: 1,
    hand: 0
  }), false);

  // 不存在的座位。
  assert.equal(recordPublicAction(memory, {
    snapshot: snapshot([]),
    publicActions: [action()],
    validActions: ['fold', 'call', 'raise'],
    playerId: 99,
    hand: 0
  }), false);

  assert.equal(memory.getSnapshot().players.length, 0);
});

test('记录口径：手牌序号由调用方给出，用于新旧加权', () => {
  const memory = new OpponentMemory();
  assert.equal(recordPublicAction(memory, {
    snapshot: snapshot([]),
    publicActions: [action()],
    validActions: ['fold', 'call', 'raise'],
    playerId: 1,
    hand: 7
  }), true);
  assert.equal(memory.getSnapshot().lastRecordedHand, 7);
});

test('记录口径：负数的参与者 id 也能入库（联机电脑玩家用 -1、-2…）', () => {
  const memory = new OpponentMemory();
  const botSeat = snapshot([]);
  // 联机的电脑玩家以负数作为牌桌参与者 id；记忆键必须与牌桌 id 一致，
  // 否则模拟里按同一个 id 反查不到观察，联机 Talibus+ 就学不到其他 Bot。
  assert.equal(recordPublicAction(memory, {
    snapshot: botSeat,
    publicActions: [action({ playerId: -1 })],
    validActions: ['fold', 'call', 'raise'],
    playerId: -1,
    hand: 0
  }), true, '负 id 的电脑玩家行动应当写入记忆');
  assert.equal(memory.getPlayerStats(-1)?.postflop.pressure.opportunities, 1);

  assert.equal(recordPublicAction(memory, {
    snapshot: snapshot([]),
    publicActions: [action({ playerId: -2, action: 'call' })],
    validActions: ['fold', 'call', 'raise'],
    playerId: -2,
    hand: 0
  }), true);
  assert.deepEqual(memory.getSnapshot().players.map(player => player.playerId).sort((a, b) => a - b), [-2, -1]);
});
