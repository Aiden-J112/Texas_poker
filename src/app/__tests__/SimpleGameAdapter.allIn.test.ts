import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';

const adapter = new SimpleGameAdapter({
  initialChips: [200, 100],
  stageTransitionDelayMs: 5,
  decideBotAction: () => ({ action: 'raise', amount: 90 })
});
adapter.configurePlayers({ seatCount: 2, botCount: 1 });
assert.equal(adapter.startGame(), true);
assert.equal(adapter.playerAction('call'), true);
const facingAllIn = adapter.getCurrentState();
assert.equal(facingAllIn.stage, 'pre-flop');
assert.equal(facingAllIn.currentPlayerId, 0);
assert.equal(facingAllIn.amountToCall, 90);
assert.equal(facingAllIn.communityCards.length, 0);
assert.deepEqual(facingAllIn.humanValidActions, ['fold', 'call']);
assert.equal(facingAllIn.players[1].chips, 0);
assert.equal(adapter.playerAction('raise', 10), false);
assert.deepEqual(adapter.getCurrentState().players, facingAllIn.players);
console.log('PASS: single-player adapter preserves the call/fold decision');

assert.equal(adapter.playerAction('call'), true);
const waitingForStreet = adapter.getCurrentState();
assert.equal(waitingForStreet.canHumanAct, false, 'no actions are accepted while the completed street is advancing');
assert.deepEqual(waitingForStreet.humanValidActions, []);
assert.equal(adapter.playerAction('fold'), false);
assert.deepEqual(adapter.getCurrentState().players, waitingForStreet.players);
await new Promise(resolve => setTimeout(resolve, 80));
const result = adapter.getCurrentState();
assert.equal(result.stage, 'showdown');
assert.equal(result.communityCards.length, 5);
assert.equal(result.showdownSummary?.totalPot, 200);
assert.equal(result.players.reduce((sum, player) => sum + player.chips, 0), 300);
const settled = JSON.stringify(result);
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(JSON.stringify(adapter.getCurrentState()), settled, 'settlement stays stable');
console.log('PASS: single-player adapter rejects repeats and automatically settles once');

for (const chips of [100, 80]) {
  const caller = new SimpleGameAdapter({
    initialChips: [chips, 100], stageTransitionDelayMs: 5,
    decideBotAction: () => ({ action: 'raise', amount: 90 })
  });
  caller.configurePlayers({ seatCount: 2, botCount: 1 });
  caller.startGame();
  caller.playerAction('call');
  assert.equal(caller.getCurrentState().amountToCall, 90);
  assert.equal(caller.playerAction('call'), true);
  await new Promise(resolve => setTimeout(resolve, 80));
  const settled = caller.getCurrentState();
  assert.equal(settled.stage, 'showdown');
  assert.equal(settled.communityCards.length, 5);
  assert.equal(settled.players.reduce((sum, player) => sum + player.chips, 0), chips + 100);
  assert.deepEqual(settled.showdownSummary?.pots.map(pot => pot.amount), chips === 100 ? [200] : [160, 20]);
}
console.log('PASS: full and short all-in calls conserve the main pot and unmatched return');

const folder = new SimpleGameAdapter({
  initialChips: [200, 100], stageTransitionDelayMs: 5,
  decideBotAction: () => ({ action: 'raise', amount: 90 })
});
folder.configurePlayers({ seatCount: 2, botCount: 1 });
folder.startGame();
folder.playerAction('call');
assert.equal(folder.playerAction('fold'), true);
assert.equal(folder.getCurrentState().showdownReason, 'fold');
assert.equal(folder.getCurrentState().communityCards.length, 0);
assert.deepEqual(folder.getCurrentState().players.map(player => player.chips), [190, 110]);

const blindAllIns = new SimpleGameAdapter({ initialChips: [5, 5], stageTransitionDelayMs: 5 });
blindAllIns.configurePlayers({ seatCount: 2, botCount: 1 });
blindAllIns.startGame();
assert.equal(blindAllIns.getCurrentState().canHumanAct, false);
await new Promise(resolve => setTimeout(resolve, 80));
assert.equal(blindAllIns.getCurrentState().communityCards.length, 5);
assert.equal(blindAllIns.getCurrentState().stage, 'showdown');
assert.equal(blindAllIns.getCurrentState().players.reduce((sum, player) => sum + player.chips, 0), 10);
console.log('PASS: folding and no-action blind all-ins both settle correctly');

const multiway = new SimpleGameAdapter({
  initialChips: [200, 100, 200], stageTransitionDelayMs: 5,
  decideBotAction: (snapshot, playerId, actions) => playerId === 1 && snapshot.state === 'betting'
    ? { action: 'raise', amount: 90 }
    : { action: actions.includes('call') ? 'call' : 'check' }
});
multiway.configurePlayers({ seatCount: 3, botCount: 2 });
multiway.startGame();
multiway.playerAction('call');
assert.deepEqual(multiway.getCurrentState().humanValidActions, ['fold', 'call', 'raise']);
multiway.playerAction('call');
await new Promise(resolve => setTimeout(resolve, 30));
const flop = multiway.getCurrentState();
assert.equal(flop.stage, 'flop');
assert.equal(flop.communityCards.length, 3);
assert.equal(flop.canHumanAct, true);
assert.ok(flop.humanValidActions.includes('raise'));
assert.equal(flop.pot, 300);
assert.equal(flop.players[1].isActive, true, 'all-in player retains this hand and pot eligibility');
assert.deepEqual(flop.potBreakdown[0].eligiblePlayerIds, [0, 1, 2]);
console.log('PASS: two players with chips keep betting with the all-in player eligible');
