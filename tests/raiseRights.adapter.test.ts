import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

async function waitFor(adapter: SimpleGameAdapter, predicate: (state: ReturnType<SimpleGameAdapter['getCurrentState']>) => boolean) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const state = adapter.getCurrentState();
    if (predicate(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for adapter state');
}

for (const profile of ['simple', 'jax'] as const) {
  const adapter = new SimpleGameAdapter({
    initialChips: [1000, 150, 1000], stageTransitionDelayMs: 25,
    decideBotAction: (snapshot, playerId, validActions) => {
      if (snapshot.state !== 'betting') return { action: 'check' };
      assert.equal(validActions.includes('raise'), true, 'unacted bots retain raise rights');
      return playerId === 1 ? { action: 'raise', amount: 50 } : { action: 'call' };
    }
  });
  try {
    adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: [profile, profile] });
    const updates: string[] = [];
    adapter.setOnUpdate(state => updates.push(`${state.stage}:${state.currentBet}`));
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.playerAction('raise', 90), true);
    const facingShort = adapter.getCurrentState();
    assert.equal(facingShort.currentPlayerId, 0);
    assert.equal(facingShort.amountToCall, 50);
    assert.deepEqual(facingShort.humanValidActions, ['fold', 'call']);
    assert.equal(facingShort.lastRaiseSize, 90);
    assert.equal(facingShort.humanValidActions.includes(facingShort.humanSuggestion!.action), true);
    assert.deepEqual(facingShort.humanSuggestion!.insights.strategy.validActions, ['fold', 'call']);
    assert.equal(adapter.playerAction('raise', 90), false);
    assert.deepEqual(adapter.getCurrentState().players, facingShort.players);
    assert.equal(adapter.getCurrentState().pot, 400);
    assert.equal(adapter.playerAction('call'), true);
    const flop = await waitFor(adapter, state => state.stage === 'flop' && state.currentPlayerId === 0);
    assert.equal(flop.humanValidActions.includes('raise'), true);
    assert.deepEqual(flop.potBreakdown, [{ amount: 450, eligiblePlayerIds: [0, 1, 2] }]);
    assert.equal(adapter.playerAction('raise', 10), true);
    assert.deepEqual(adapter.getCurrentState().potBreakdown, [
      { amount: 450, eligiblePlayerIds: [0, 1, 2] },
      { amount: 20, eligiblePlayerIds: [0, 2] }
    ]);
    assert.equal(updates.includes('pre-flop:150'), true, 'subscription publishes the short-all-in state');
    console.log(`PASS solo ${profile}: reject short-all-in reraise, restore next street and create side pot`);
  } finally { adapter.resetGame(); }
}

for (const [thirdStack, reopened] of [[189, false], [190, true]] as const) {
  const adapter = new SimpleGameAdapter({
    initialChips: [1000, 150, thirdStack, 1000], stageTransitionDelayMs: 25,
    decideBotAction: (_snapshot, id) => id === 1 ? { action: 'raise', amount: 50 }
      : id === 2 ? { action: 'raise', amount: thirdStack - 150 } : { action: 'call' }
  });
  try {
    adapter.configurePlayers({ seatCount: 4, botCount: 3 });
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.playerAction('raise', 90), true);
    assert.equal(adapter.getCurrentState().humanValidActions.includes('raise'), reopened);
    assert.equal(adapter.getCurrentState().lastRaiseSize, 90);
    console.log(`PASS solo cumulative ${thirdStack}: raise right ${reopened ? 'restored' : 'restricted'}`);
  } finally { adapter.resetGame(); }
}

{
  const adapter = new SimpleGameAdapter({
    initialChips: [1000, 150, 1000], stageTransitionDelayMs: 25,
    decideBotAction: (_snapshot, id) => ({ action: 'raise', amount: id === 1 ? 50 : 90 })
  });
  try {
    adapter.configurePlayers({ seatCount: 3, botCount: 2 });
    assert.equal(adapter.startGame(), true);
    assert.equal(adapter.playerAction('raise', 90), true);
    assert.equal(adapter.getCurrentState().currentBet, 240);
    assert.equal(adapter.getCurrentState().humanValidActions.includes('raise'), true);
    assert.equal(adapter.playerAction('raise', 90), true);
    console.log('PASS solo unacted opponent full raise to 240 reopens the human raise');
  } finally { adapter.resetGame(); }
}
