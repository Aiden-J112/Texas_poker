import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemoryEvent } from '../src/app/ai/learning/opponentMemory';

const event = (overrides: Partial<OpponentMemoryEvent> = {}): OpponentMemoryEvent => ({
  playerId: 1,
  hand: 1,
  street: 'betting',
  action: 'fold',
  amountToCall: 10,
  potBeforeAction: 25,
  amount: 0,
  validActions: ['fold', 'check', 'call', 'raise'],
  ...overrides
});

test('对手记忆：按玩家与翻前/翻后分别累计面对压力', () => {
  const memory = new OpponentMemory();
  assert.equal(memory.record(event()), true);
  assert.equal(
    memory.record(event({ street: 'flop', action: 'call', amountToCall: 20, potBeforeAction: 80, amount: 20 })),
    true
  );
  assert.equal(
    memory.record(event({ playerId: 2, street: 'turn', action: 'raise', amountToCall: 20, potBeforeAction: 80, amount: 80 })),
    true
  );

  const playerOne = memory.getPlayerStats(1);
  assert.ok(playerOne);
  assert.deepEqual(
    {
      opportunities: playerOne!.preflop.pressure.opportunities,
      folds: playerOne!.preflop.pressure.folds,
      continues: playerOne!.preflop.pressure.continues,
      calls: playerOne!.preflop.pressure.calls,
      raises: playerOne!.preflop.pressure.raises,
      limitedContinues: playerOne!.preflop.pressure.limitedContinues
    },
    { opportunities: 1, folds: 1, continues: 0, calls: 0, raises: 0, limitedContinues: 0 }
  );
  assert.equal(playerOne!.preflop.pressure.observations[0].pressure, 10 / 25);
  assert.equal(playerOne!.preflop.pressure.observations[0].continuation, null);
  assert.deepEqual(
    {
      opportunities: playerOne!.postflop.pressure.opportunities,
      continues: playerOne!.postflop.pressure.continues,
      calls: playerOne!.postflop.pressure.calls
    },
    { opportunities: 1, continues: 1, calls: 1 }
  );
  assert.equal(playerOne!.postflop.pressure.observations[0].street, 'flop');
  assert.equal(playerOne!.postflop.pressure.observations[0].continuation, 'call');

  const playerTwo = memory.getPlayerStats(2);
  assert.ok(playerTwo);
  assert.equal(playerTwo!.postflop.pressure.opportunities, 1);
  assert.equal(playerTwo!.postflop.pressure.raises, 1);
  assert.equal(playerTwo!.postflop.pressure.observations[0].continuation, 'raise');
  assert.equal(playerTwo!.postflop.aggression.opportunities, 1);
  assert.equal(playerTwo!.postflop.aggression.raises, 1);
  assert.equal(playerTwo!.postflop.aggression.observations[0].raised, true);
});

test('对手记忆：无加注权时继续只记 limitedContinues，不污染跟注/加注倾向', () => {
  const memory = new OpponentMemory();
  assert.equal(
    memory.record(
      event({
        playerId: 2,
        hand: 2,
        action: 'call',
        amountToCall: 200,
        potBeforeAction: 220,
        amount: 100,
        validActions: ['fold', 'call']
      })
    ),
    true
  );

  const stats = memory.getPlayerStats(2);
  assert.ok(stats);
  assert.deepEqual(
    {
      opportunities: stats!.preflop.pressure.opportunities,
      folds: stats!.preflop.pressure.folds,
      continues: stats!.preflop.pressure.continues,
      calls: stats!.preflop.pressure.calls,
      raises: stats!.preflop.pressure.raises,
      limitedContinues: stats!.preflop.pressure.limitedContinues
    },
    { opportunities: 1, folds: 0, continues: 1, calls: 0, raises: 0, limitedContinues: 1 }
  );
  assert.equal(stats!.preflop.pressure.observations[0].continuation, null);
  assert.equal(stats!.preflop.aggression.opportunities, 0);
});

test('对手记忆：主动进攻只在可加注机会上计数，弃牌也算一次机会', () => {
  const memory = new OpponentMemory();
  memory.record(event({ playerId: 3, street: 'flop', action: 'fold', amountToCall: 30, potBeforeAction: 90 }));
  memory.record(
    event({ playerId: 3, hand: 2, street: 'turn', action: 'check', amountToCall: 0, potBeforeAction: 90 })
  );
  memory.record(
    event({ playerId: 3, hand: 3, street: 'river', action: 'raise', amountToCall: 0, potBeforeAction: 90, amount: 45 })
  );

  const stats = memory.getPlayerStats(3);
  assert.ok(stats);
  assert.deepEqual(
    {
      opportunities: stats!.postflop.aggression.opportunities,
      raises: stats!.postflop.aggression.raises
    },
    { opportunities: 3, raises: 1 }
  );
  assert.deepEqual(
    stats!.postflop.aggression.observations.map(observation => observation.raised),
    [false, false, true]
  );
  assert.equal(stats!.postflop.aggression.observations[2].size, 0.5);
});

test('对手记忆：非法或非行动事件不产生样本', () => {
  const memory = new OpponentMemory();
  assert.equal(memory.record(event({ action: 'raise', validActions: ['fold', 'call'] })), false);
  assert.equal(memory.record(event({ street: 'showdown' })), false);
  assert.equal(memory.record(event({ amountToCall: -1 })), false);
  assert.equal(memory.record(event({ potBeforeAction: Number.NaN })), false);
  assert.equal(
    memory.record(event({ action: 'check', amountToCall: 0, validActions: ['fold', 'check'] })),
    false
  );
  assert.equal(memory.getSnapshot().players.length, 0);
  assert.equal(memory.getSnapshot().lastRecordedHand, 0);
});

test('对手记忆：跨手保留，重新开桌清空，观察窗口有上限', () => {
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= 260; hand += 1) {
    memory.record(event({ hand, action: 'fold' }));
  }

  const stats = memory.getPlayerStats(1);
  assert.ok(stats);
  assert.equal(stats!.preflop.pressure.opportunities, 260);
  assert.equal(stats!.preflop.pressure.observations.length, 240);
  assert.equal(stats!.preflop.pressure.observations[239].hand, 260);
  assert.equal(memory.getSnapshot().lastRecordedHand, 260);

  memory.reset();
  assert.deepEqual(memory.getSnapshot(), { lastRecordedHand: 0, players: [] });
  assert.equal(memory.getPlayerStats(1), null);
});
