import assert from 'node:assert/strict';
import test from 'node:test';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';
import type { OpponentMemory } from '../src/app/ai/learning/opponentMemory';
import { passiveInfer, seededRandom } from './helpers/talibusPlusFixtures';

const fastSearch = {
  rounds: 2,
  minSamples: 1,
  batchSize: 1,
  advantageThreshold: 1_000,
  batchWinRatio: 0.625,
  timeLimitMs: 5_000
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor<T>(probe: () => T | null | undefined | false, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await sleep(5);
  }
  throw new Error('waitFor timeout');
}

function memoryOf(adapter: SimpleGameAdapter): OpponentMemory {
  return (adapter as unknown as { opponentMemory: OpponentMemory }).opponentMemory;
}

test('对手记忆：真实牌桌按玩家与翻前/翻后累计，失败行动不产生样本', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    decideBotAction: (snapshot, _playerId, validActions) => {
      if (snapshot.state === 'betting') return { action: 'call' };
      return validActions.includes('call') ? { action: 'fold' } : { action: 'check' };
    }
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus-plus'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().currentPlayerId, 0);

  const memory = memoryOf(adapter);
  assert.equal(adapter.playerAction('check'), false);
  assert.deepEqual(memory.getSnapshot(), { lastRecordedHand: 0, players: [] });

  assert.equal(adapter.playerAction('raise', 30), true);
  const flopState = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.stage === 'flop' && current.canHumanAct ? current : null;
  });
  assert.equal(flopState.currentPlayerId, 0);
  assert.equal(adapter.playerAction('raise', 20), true);

  const state = adapter.getCurrentState();
  assert.equal(state.stage, 'showdown');
  assert.deepEqual(
    state.handActions.map(action => `${action.playerId}:${action.action}`),
    ['0:raise', '1:call', '1:check', '0:raise', '1:fold']
  );

  const human = memory.getPlayerStats(0);
  assert.ok(human);
  assert.deepEqual(
    {
      opportunities: human!.preflop.pressure.opportunities,
      folds: human!.preflop.pressure.folds,
      continues: human!.preflop.pressure.continues,
      calls: human!.preflop.pressure.calls,
      raises: human!.preflop.pressure.raises,
      limitedContinues: human!.preflop.pressure.limitedContinues
    },
    { opportunities: 1, folds: 0, continues: 1, calls: 0, raises: 1, limitedContinues: 0 }
  );
  assert.deepEqual(
    { opportunities: human!.preflop.aggression.opportunities, raises: human!.preflop.aggression.raises },
    { opportunities: 1, raises: 1 }
  );
  assert.equal(human!.postflop.pressure.opportunities, 0);
  assert.deepEqual(
    { opportunities: human!.postflop.aggression.opportunities, raises: human!.postflop.aggression.raises },
    { opportunities: 1, raises: 1 }
  );
  assert.equal(memory.getSnapshot().lastRecordedHand, 1);

  const bot = memory.getPlayerStats(1);
  assert.ok(bot);
  assert.deepEqual(
    {
      opportunities: bot!.preflop.pressure.opportunities,
      folds: bot!.preflop.pressure.folds,
      continues: bot!.preflop.pressure.continues,
      calls: bot!.preflop.pressure.calls,
      raises: bot!.preflop.pressure.raises
    },
    { opportunities: 1, folds: 0, continues: 1, calls: 1, raises: 0 }
  );
  assert.deepEqual(
    { opportunities: bot!.postflop.pressure.opportunities, folds: bot!.postflop.pressure.folds },
    { opportunities: 1, folds: 1 }
  );
  assert.deepEqual(
    { opportunities: bot!.postflop.aggression.opportunities, raises: bot!.postflop.aggression.raises },
    { opportunities: 2, raises: 0 }
  );
});

test('对手记忆：跨手保留，重复提交不重复计入，重新开桌清空', t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    decideBotAction: () => ({ action: 'fold' })
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus-plus'] });
  assert.equal(adapter.startGame(), true);

  const memory = memoryOf(adapter);
  assert.equal(adapter.playerAction('raise', 30), true);
  const afterFirstHand = memory.getSnapshot();
  assert.equal(afterFirstHand.lastRecordedHand, 1);
  assert.equal(adapter.getCurrentState().stage, 'showdown');
  assert.equal(memory.getPlayerStats(0)!.preflop.pressure.opportunities, 1);
  assert.equal(memory.getPlayerStats(0)!.preflop.pressure.raises, 1);
  assert.equal(memory.getPlayerStats(1)!.preflop.pressure.opportunities, 1);
  assert.equal(memory.getPlayerStats(1)!.preflop.pressure.folds, 1);

  assert.equal(adapter.playerAction('raise', 30), false);
  assert.deepEqual(memory.getSnapshot(), afterFirstHand);

  // 第二手庄家轮转到电脑，电脑在小盲位直接弃牌；第一手的观察仍然保留。
  assert.equal(adapter.startGame(), true);
  const secondHand = memory.getSnapshot();
  assert.equal(secondHand.lastRecordedHand, 2);
  assert.equal(memory.getPlayerStats(0)!.preflop.pressure.opportunities, 1);
  assert.equal(memory.getPlayerStats(1)!.preflop.pressure.opportunities, 2);
  assert.equal(memory.getPlayerStats(1)!.preflop.pressure.folds, 2);
  assert.equal(adapter.getCurrentState().stage, 'showdown');

  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus-plus'] });
  assert.deepEqual(memory.getSnapshot(), { lastRecordedHand: 0, players: [] });
});

test('对手记忆：短码全下后只能跟注或弃牌时，继续只记 limitedContinues', t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    initialChips: [1000, 100],
    decideBotAction: () => ({ action: 'call' })
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus-plus'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.playerAction('raise', 200), true);

  const memory = memoryOf(adapter);
  const bot = memory.getPlayerStats(1);
  assert.ok(bot);
  assert.deepEqual(
    {
      opportunities: bot!.preflop.pressure.opportunities,
      folds: bot!.preflop.pressure.folds,
      continues: bot!.preflop.pressure.continues,
      calls: bot!.preflop.pressure.calls,
      raises: bot!.preflop.pressure.raises,
      limitedContinues: bot!.preflop.pressure.limitedContinues
    },
    { opportunities: 1, folds: 0, continues: 1, calls: 0, raises: 0, limitedContinues: 1 }
  );
  assert.equal(bot!.preflop.pressure.observations[0].continuation, null);
  assert.equal(bot!.preflop.aggression.opportunities, 0);
  assert.equal(adapter.getCurrentState().handActions.at(-1)?.allIn, true);
});

test('对手记忆：Talibus+ 搜索模拟与上帝视角都不产生学习样本', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(23) },
    talibusSearch: fastSearch
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus-plus'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.playerAction('call'), true);

  const state = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.botDecisions.length > 0 ? current : null;
  });

  const memory = memoryOf(adapter);
  const snapshot = memory.getSnapshot();
  const facingPressure = state.handActions.filter(
    action => action.previousBet - action.previousContribution > 0
  );
  let recorded = 0;
  for (const player of snapshot.players) {
    recorded += player.preflop.pressure.opportunities + player.postflop.pressure.opportunities;
  }
  assert.equal(recorded, facingPressure.length);
  assert.equal(snapshot.lastRecordedHand, 1);

  for (const action of facingPressure) {
    const player = snapshot.players.find(candidate => candidate.playerId === action.playerId);
    assert.ok(player);
    const phase = action.stage === 'betting' ? player!.preflop : player!.postflop;
    assert.ok(phase.pressure.opportunities > 0);
  }

  const beforeToggle = JSON.stringify(memory.getSnapshot());
  adapter.setGodView(true);
  assert.equal(JSON.stringify(memory.getSnapshot()), beforeToggle);
  adapter.setGodView(false);
  assert.equal(JSON.stringify(memory.getSnapshot()), beforeToggle);
});
