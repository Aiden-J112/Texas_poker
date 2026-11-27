import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { isMemoryTier, memorySearchContext } from '../src/app/ai/talibus/memorySeatPolicy';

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

test('记忆只由档位决定：只有 Max 座位启用对手记忆', () => {
  assert.deepEqual(
    (['low', 'medium', 'high', 'xhigh', 'max'] as const).map(isMemoryTier),
    [false, false, false, false, true]
  );
});

test('带记忆时给搜索同时给出观察与当前手数', () => {
  const memory = snapshot();
  const context = memorySearchContext(memory, 7);
  assert.equal(context.currentHand, 7);
  assert.deepEqual(context.opponentMemory, memory);
});
