import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

for (const short of [5, 3]) {
  const adapter = new SimpleGameAdapter({ initialChips: [100, short], stageTransitionDelayMs: 5 });
  try {
    adapter.configurePlayers({ seatCount: 2, botCount: 1 });
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.getCurrentState().canHumanAct, false, 'covered short blind creates no artificial call');
    assert.deepEqual(adapter.getCurrentState().humanValidActions, []);
    await new Promise(resolve => setTimeout(resolve, 80));
    const settled = adapter.getCurrentState();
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
