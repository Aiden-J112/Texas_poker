import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

// 等待摊牌结果出现。摊牌由异步阶段推进产生，固定 sleep 在慢机器上偶发不足
// （CI 上曾出现 80ms 不够），改为轮询到条件满足，超时给足余量。
async function waitForShowdown(adapter: SimpleGameAdapter, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!adapter.getCurrentState().showdownSummary && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return adapter.getCurrentState();
}

const owing = new SimpleGameAdapter({ initialChips: [100, 7], stageTransitionDelayMs: 5 });
try {
  owing.configurePlayers({ seatCount: 2, botCount: 1 });
  assert.equal(owing.startGame(), true);
  const initial = owing.getCurrentState();
  assert.equal(initial.amountToCall, 2, 'sole funded SB owes only the short BB actual extra 2');
  assert.equal(initial.currentBet, 7, 'UI and AI snapshot expose the effective call target');
  assert.deepEqual(initial.humanValidActions, ['fold', 'call']);
  assert.equal(owing.playerAction('call'), true);
  const called = owing.getCurrentState();
  assert.equal(called.players[0].chips, 93, 'call actually deducts 2');
  assert.equal(called.pot, 14);
  const settled = await waitForShowdown(owing);
  assert.deepEqual(settled.showdownSummary?.pots.map(pot => pot.amount), [14]);
  assert.equal(settled.showdownSummary?.pots.some(pot => pot.isUncalled), false, 'call creates no artificial uncalled layer');
  assert.equal(settled.players.reduce((sum, player) => sum + player.chips, 0), 107);
  console.log('PASS solo short BB 7: Call 2 deducts 2, contests 14 without an artificial return');
} finally { owing.resetGame(); }

for (const short of [5, 3]) {
  const adapter = new SimpleGameAdapter({ initialChips: [100, short], stageTransitionDelayMs: 5 });
  try {
    adapter.configurePlayers({ seatCount: 2, botCount: 1 });
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.getCurrentState().canHumanAct, false, 'covered short blind creates no artificial call');
    assert.deepEqual(adapter.getCurrentState().humanValidActions, []);
    const settled = await waitForShowdown(adapter);
    assert.equal(settled.stage, 'showdown');
    assert.equal(settled.communityCards.length, 5);
    assert.equal(settled.showdownSummary?.totalPot, 5 + short);
    assert.deepEqual(settled.showdownSummary?.pots.map(pot => pot.amount), short === 5 ? [10] : [6, 2]);
    assert.equal(settled.players.reduce((sum, player) => sum + player.chips, 0), 100 + short);
    console.log(`PASS solo short BB ${short}: covered blind runs out with no human action`);
  } finally { adapter.resetGame(); }
}

const multiway = new SimpleGameAdapter({ initialChips: [100, 100, 3] });
try {
  multiway.configurePlayers({ seatCount: 3, botCount: 2 });
  assert.equal(multiway.startGame(), true);
  assert.equal(multiway.getCurrentState().amountToCall, 10, 'two funded players retain nominal BB bring-in');
  assert.equal(multiway.getCurrentState().canHumanAct, true);
  console.log('PASS solo two funded players retain nominal BB bring-in');
} finally { multiway.resetGame(); }

let botCall: { target: number; actions: readonly string[] } | undefined;
const afterFold = new SimpleGameAdapter({
  initialChips: [100, 100, 7], stageTransitionDelayMs: 5,
  decideBotAction: (snapshot, id, actions) => {
    assert.equal(id, 1);
    botCall = { target: snapshot.currentBet, actions };
    return { action: 'call' };
  }
});
try {
  afterFold.configurePlayers({ seatCount: 3, botCount: 2 });
  const updates: ReturnType<SimpleGameAdapter['getCurrentState']>[] = [];
  afterFold.setOnUpdate(state => updates.push(state));
  assert.equal(afterFold.startGame(), true);
  assert.equal(afterFold.getCurrentState().currentBet, 10, 'two funded players retain nominal BB before a fold');
  assert.equal(afterFold.getCurrentState().lastRaiseSize, 10, 'short blind does not lower full minimum raise');
  assert.equal(afterFold.playerAction('fold'), true);
  assert.deepEqual(botCall, { target: 7, actions: ['fold', 'call'] }, 'AI gets the effective target immediately after another funded player folds');
  const called = updates.find(state => state.players[1].chips === 93);
  assert(called, 'public update records SB call deducting only 2');
  assert.equal(called.pot, 14);
  const settled = await waitForShowdown(afterFold);
  assert.deepEqual(settled.showdownSummary?.pots.map(pot => pot.amount), [14]);
  console.log('PASS solo folded funded opponent: AI snapshot switches from nominal 10 to actual 7, SB calls only 2');
} finally { afterFold.resetGame(); }
