import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

async function waitFor(adapter: SimpleGameAdapter, predicate: (state: ReturnType<SimpleGameAdapter['getCurrentState']>) => boolean) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const state = adapter.getCurrentState();
    if (predicate(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for solo state');
}

async function finishByChecking(adapter: SimpleGameAdapter) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const state = adapter.getCurrentState();
    if (state.stage === 'showdown') return state;
    if (state.canHumanAct) assert.equal(adapter.playerAction(state.humanValidActions.includes('check') ? 'check' : 'call'), true);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out finishing solo hand');
}

for (const [stacks, randomValue, action, amount, balances] of [
  [[100, 10, 100], 0.999999, 'raise', 90, [210, 0, 0]],
  [[10, 100, 100], 0.2, 'call', 0, [0, 90, 120]]
] as const) {
  const adapter = new SimpleGameAdapter({ initialChips: stacks, stageTransitionDelayMs: 10,
    decideBotAction: (_snapshot, _id, actions) => ({ action: actions.includes('check') ? 'check' : 'call' }) });
  try {
    adapter.configurePlayers({ seatCount: 3, botCount: 2 });
    const random = Math.random;
    try { Math.random = () => randomValue; assert.equal(adapter.startGame(), true); }
    finally { Math.random = random; }
    assert.equal(adapter.playerAction(action, amount), true);
    const result = await finishByChecking(adapter);
    assert.deepEqual(result.players.map(player => player.chips), balances);
    if (stacks[0] === 100) {
      assert.equal(result.canStartHand, false);
      assert.equal(adapter.startGame(), false);
      assert.equal(adapter.startGame(), false);
      assert.deepEqual(adapter.getCurrentState(), result, 'refused starts retain the full settlement');
      console.log('PASS solo multiple busts stop dealing and repeated starts retain the full result');
    } else {
      assert.equal(adapter.startGame(), true);
      const watching = adapter.getCurrentState();
      assert.equal(watching.players[0].id, 0);
      assert.equal(watching.players[0].isSittingOut, true);
      assert.equal(watching.players[0].cards.length, 0);
      assert.equal(watching.canHumanAct, false);
      assert.equal(adapter.playerAction('call'), false);
      console.log('PASS solo human bust remains seated as a spectator while the two bots continue');
    }
  } finally { adapter.resetGame(); }
}

{
  const adapter = new SimpleGameAdapter({
    initialChips: [100, 0, 100, 0, 0, 100],
    stageTransitionDelayMs: 10,
    decideBotAction: (_snapshot, _id, actions) => ({ action: actions.includes('check') ? 'check' : 'call' })
  });
  try {
    adapter.configurePlayers({ seatCount: 6, botCount: 5 });
    assert.deepEqual(adapter.getCurrentState().players.map(player => player.chips), [100, 0, 100, 0, 0, 100]);
    assert.equal(adapter.startGame(), true);
    const state = adapter.getCurrentState();
    assert.deepEqual(state.players.map(player => player.chips), [100, 0, 95, 0, 0, 90]);
    assert.deepEqual(state.players.map(player => player.cards.length), [2, 0, 2, 0, 0, 2]);
    assert.deepEqual(state.players.map(player => player.isActive), [true, false, true, false, false, true]);
    assert.equal(state.players.find(player => player.isDealer)?.id, 0);
    assert.equal(state.currentPlayerId, 0);
    await finishByChecking(adapter);
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.getCurrentState().players.find(player => player.isDealer)?.id, 2);
    await finishByChecking(adapter);
    assert.equal(adapter.startGame(), true);
    const third = adapter.getCurrentState();
    assert.equal(third.players.find(player => player.isDealer)?.id, 5, 'button skips the consecutive empty seats 3 and 4');
    assert.equal(third.players[0].chipsInPot, 5, 'next funded seat 0 is small blind');
    assert.equal(third.players[2].chipsInPot, 10, 'next funded seat 2 is big blind');
    assert.equal(third.players.reduce((sum, player) => sum + player.chips, 0) + third.pot, 300);
    console.log('PASS solo explicit zero stacks retain seats and skip cards, blinds and actions');
  } finally { adapter.resetGame(); }
}

{
  const adapter = new SimpleGameAdapter({
    initialChips: [1000, 10, 1000], stageTransitionDelayMs: 10,
    decideBotAction: (_snapshot, _id, actions) => ({ action: actions.includes('check') ? 'check' : 'call' })
  });
  try {
    adapter.configurePlayers({ seatCount: 3, botCount: 2 });
    const random = Math.random;
    try { Math.random = () => 0.999999; assert.equal(adapter.startGame(), true); }
    finally { Math.random = random; }
    assert.equal(adapter.playerAction('raise', 90), true);
    const allIn = adapter.getCurrentState();
    assert.equal(allIn.players[1].chips, 0);
    assert.equal(allIn.players[1].isActive, true, 'all-in player still contests this hand');
    assert.equal(allIn.players[1].isSittingOut, false);
    assert.equal(allIn.players[1].cards.length, 2);
    assert.equal(allIn.potBreakdown[0].eligiblePlayerIds.includes(1), true);
    const result = await finishByChecking(adapter);
    assert.deepEqual(result.players.map(player => player.chips), [1110, 0, 900]);
    assert.equal(result.players[1].isSittingOut, true);
    assert.equal(result.canStartHand, true);
    assert.equal(adapter.startGame(), true);
    const headsUp = adapter.getCurrentState();
    assert.deepEqual(headsUp.players.map(player => player.id), [0, 1, 2]);
    assert.deepEqual(headsUp.players.map(player => player.chips), [1100, 0, 890]);
    assert.equal(headsUp.players[1].cards.length, 0);
    assert.equal(headsUp.players[1].isActive, false);
    assert.equal(headsUp.players.find(player => player.isDealer)?.id, 2);
    assert.equal(headsUp.currentPlayerId, 0, 'button 2 acted first preflop, then big blind 0');
    assert.equal(adapter.playerAction('check'), true);
    const flop = await waitFor(adapter, state => state.stage === 'flop');
    assert.equal(flop.currentPlayerId, 0, 'non-button acts first after flop');
    assert.equal(adapter.playerAction('fold'), true);
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.getCurrentState().players.find(player => player.isDealer)?.id, 0);
    assert.equal(adapter.getCurrentState().currentPlayerId, 0, 'button 0 is small blind and acts first preflop');
    assert.equal(adapter.getCurrentState().players.reduce((sum, player) => sum + player.chips, 0) + adapter.getCurrentState().pot, 2010);
    console.log('PASS solo settled bust retains identity; heads-up rotation and street order skip the empty seat');
  } finally { adapter.resetGame(); }
}

for (const stacks of [[100, 0, 0], [0, 0, 0]]) {
  const adapter = new SimpleGameAdapter({ initialChips: stacks });
  try {
    adapter.configurePlayers({ seatCount: 3, botCount: 2 });
    const before = adapter.getCurrentState();
    assert.equal(before.canStartHand, false);
    assert.match(before.startHandBlockedReason!, /至少两名有筹码/);
    assert.equal(adapter.startGame(), false);
    assert.deepEqual(adapter.getCurrentState().players, before.players);
    assert.equal(adapter.getCurrentState().pot, 0);
    console.log(`PASS solo ${stacks.join('/')}: reject insufficient funded seats without adding chips`);
  } finally { adapter.resetGame(); }
}

{
  const adapter = new SimpleGameAdapter({ initialChips: [100, 100] });
  try {
    adapter.configurePlayers({ seatCount: 2, botCount: 1 });
    assert.equal(adapter.startGame(), true);
    const before = adapter.getCurrentState();
    assert.equal(adapter.startGame(), false, 'an active hand cannot be restarted');
    const after = adapter.getCurrentState();
    assert.deepEqual(after.players, before.players);
    assert.equal(after.pot, 15);
    assert.equal(after.currentPlayerId, before.currentPlayerId);
    console.log('PASS solo repeated start preserves the active hand');
  } finally { adapter.resetGame(); }
}
