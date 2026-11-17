import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  isMemoryEnabledForSeat,
  isMemoryEnabledForSlot,
  memorySearchContext,
  normalizeMemorySeatsForProfiles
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

test('记忆开关按 Bot 槽位与档位对齐，缺省、越界与非 Talibus+ 座位都视为关闭', () => {
  const plus = 'talibus-plus' as const;
  assert.deepEqual(normalizeMemorySeatsForProfiles(undefined, [plus, plus, plus]), [false, false, false]);
  assert.deepEqual(normalizeMemorySeatsForProfiles([], [plus, plus]), [false, false]);
  // 长度超出档位数组的部分被裁掉。
  assert.deepEqual(normalizeMemorySeatsForProfiles([true, false, true], [plus, plus]), [true, false]);
  // 长度不足按关闭补齐。
  assert.deepEqual(normalizeMemorySeatsForProfiles([true], [plus, plus, plus]), [true, false, false]);
  // 非布尔值不算开启。
  assert.deepEqual(normalizeMemorySeatsForProfiles([true, 'yes', 1], [plus, plus, plus]), [true, false, false]);
  // 非 Talibus+ 座位一律关闭，即使客户端送来 true。
  assert.deepEqual(
    normalizeMemorySeatsForProfiles([true, true, true], [plus, 'talibus', 'jax']),
    [true, false, false]
  );
  // 没有座位时返回空数组。
  assert.deepEqual(normalizeMemorySeatsForProfiles([true, true], []), []);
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
  // 联机按槽位序号判断，与参与者 id 无关。
  assert.equal(isMemoryEnabledForSlot([true, false], 'talibus-plus', 0), true);
  assert.equal(isMemoryEnabledForSlot([true, false], 'talibus-plus', 1), false);
  assert.equal(isMemoryEnabledForSlot([true, false], 'talibus-plus', -1), false);
  assert.equal(isMemoryEnabledForSlot([true, false], 'talibus', 0), false);
});

test('开启开关时给搜索同时给出观察与当前手数', () => {
  const memory = snapshot();
  const context = memorySearchContext(memory, 7);
  assert.equal(context.currentHand, 7);
  assert.deepEqual(context.opponentMemory, memory);
});
