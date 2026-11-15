import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  isMemoryEnabledForSeat,
  memorySearchContext,
  normalizeMemorySeats
} from '../src/app/ai/talibus/memorySeatPolicy';

function snapshot(): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  memory.record({
    playerId: 1,
    hand: 1,
    street: 'river',
    action: 'fold',
    amountToCall: 60,
    potBeforeAction: 100,
    amount: 0,
    validActions: ['fold', 'call', 'raise']
  });
  return memory.getSnapshot();
}

test('记忆开关按 Bot 槽位归一化，缺省与越界都视为关闭', () => {
  assert.deepEqual(normalizeMemorySeats(undefined, 3), [false, false, false]);
  assert.deepEqual(normalizeMemorySeats([], 2), [false, false]);
  assert.deepEqual(normalizeMemorySeats([true, false, true], 2), [true, false]);
  assert.deepEqual(normalizeMemorySeats([true], 3), [true, false, false]);
  assert.deepEqual(normalizeMemorySeats([true, true], 0), []);
  assert.deepEqual(normalizeMemorySeats([true, true], -2), []);
});

test('只有开启开关的 Talibus+ 座位才参考记忆', () => {
  const seats = [false, true, true];
  // 座位 0 是真人，Bot 槽位从 playerId 1 开始。
  assert.equal(isMemoryEnabledForSeat(seats, 'talibus-plus', 1), false);
  assert.equal(isMemoryEnabledForSeat(seats, 'talibus-plus', 2), true);
  assert.equal(isMemoryEnabledForSeat(seats, 'talibus-plus', 3), true);
  assert.equal(isMemoryEnabledForSeat(seats, 'talibus-plus', 4), false);
  // 非 Talibus+ 档位即使勾了开关也不参考记忆。
  assert.equal(isMemoryEnabledForSeat([true, true, true], 'talibus', 1), false);
  assert.equal(isMemoryEnabledForSeat([true, true, true], 'jax', 1), false);
  assert.equal(isMemoryEnabledForSeat([true, true, true], 'simple', 1), false);
});

test('开启开关时给搜索同时给出观察与当前手数', () => {
  const memory = snapshot();
  const context = memorySearchContext(memory, 7);
  assert.equal(context.currentHand, 7);
  assert.deepEqual(context.opponentMemory, memory);
});
