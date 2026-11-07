import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

let hand = 0;
const adapter = new SimpleGameAdapter({
  initialChips: [1000, 150, 1000], stageTransitionDelayMs: 5,
  decideBotAction: (snapshot, id, actions) => hand === 2 && id === 1 && snapshot.state === 'betting' && snapshot.currentBet === 100
    ? { action: 'raise', amount: 40 }
    : { action: actions.includes('check') ? 'check' : 'call' }
});
const total = (state: ReturnType<SimpleGameAdapter['getCurrentState']>) => state.pot + state.players.reduce((sum, player) => sum + player.chips, 0);
async function until(predicate: (state: ReturnType<SimpleGameAdapter['getCurrentState']>) => boolean, play = false) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const state = adapter.getCurrentState();
    assert.equal(total(state), 2150);
    if (predicate(state)) return state;
    if (play && state.canHumanAct) assert.equal(adapter.playerAction(state.humanValidActions.includes('check') ? 'check' : 'call'), true);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out completing continuous solo table');
}
function start() {
  hand += 1;
  const random = Math.random;
  try { Math.random = () => 0.999999; assert.equal(adapter.startGame(), true); }
  finally { Math.random = random; }
}
try {
  adapter.configurePlayers({ seatCount: 3, botCount: 2 });
  start();
  const first = await until(state => state.stage === 'showdown', true);
  assert.equal(first.showdownSummary?.reason, 'cards');
  assert.deepEqual(first.players.map(player => player.chips), [1020, 140, 990]);

  start();
  assert.equal(adapter.playerAction('raise', 90), true);
  const short = adapter.getCurrentState();
  assert.equal(short.currentBet, 140);
  assert.deepEqual(short.humanValidActions, ['fold', 'call']);
  assert.equal(short.amountToCall, 40);
  assert.equal(adapter.playerAction('raise', 90), false);
  assert.deepEqual(adapter.getCurrentState().players, short.players);
  assert.equal(adapter.playerAction('call'), true);
  const waiting = adapter.getCurrentState();
  assert.equal(adapter.playerAction('call'), false, 'repeat during street transition is rejected');
  assert.deepEqual(adapter.getCurrentState().players, waiting.players);
  await until(state => state.stage === 'flop' && state.canHumanAct);
  assert.equal(adapter.playerAction('raise', 10), true, 'next street restores side-pot betting');
  const second = await until(state => state.stage === 'showdown', true);
  assert.deepEqual(second.showdownSummary?.pots.map(pot => pot.amount), [420, 20]);
  assert.deepEqual(second.players.map(player => player.chips), [1310, 0, 840]);

  start();
  const headsUp = adapter.getCurrentState();
  assert.equal(headsUp.players[1].isSittingOut, true);
  assert.equal(headsUp.players[1].cards.length, 0);
  assert.equal(headsUp.players.find(player => player.isDealer)?.id, 2);
  const hero = headsUp.players[0];
  assert.equal(adapter.playerAction('raise', hero.chips + hero.chipsInPot - headsUp.currentBet), true);
  const final = await until(state => state.stage === 'showdown');
  assert.deepEqual(final.players.map(player => player.chips), [2150, 0, 0]);
  assert.equal(final.canStartHand, false);
  assert.equal(adapter.startGame(), false);
  assert.equal(adapter.startGame(), false);
  assert.deepEqual(adapter.getCurrentState(), final);
  console.log('PASS solo same table: normal hand -> short all-in/side pot -> bust skips next hand -> final all-in stops dealing; repeats conserve 2150');
} finally { adapter.resetGame(); }
