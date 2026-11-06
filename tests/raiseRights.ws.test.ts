import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

async function createTable(stacks: number[]) {
  const poker = await startWsGame({ initialChips: stacks, stageTransitionDelayMs: 25 });
  try {
    const clients = await Promise.all(stacks.map(() => GameClient.connect(poker.url)));
    clients[0].send({ type: 'create_room', seatCount: stacks.length, botCount: 0 });
    const host = await clients[0].waitFor(message => message.type === 'room_joined');
    const ids = [host.playerId];
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: host.code });
      ids.push((await client.waitFor(message => message.type === 'room_joined')).playerId);
    }
    clients[0].send({ type: 'start_game' });
    await clients[0].waitFor(message => message.type === 'game_state');
    return { ...poker, clients, ids };
  } catch (error) { await poker.close(); throw error; }
}

async function act(client: GameClient, action: string, amount?: number) {
  const after = client.messages.length;
  client.send({ type: 'player_action', action, amount });
  return (await client.waitFor(message => message.type === 'game_state', after)).state;
}

{
  const table = await createTable([1000, 150, 1000]);
  try {
    const [a, b, c] = table.clients;
    await act(a, 'raise', 90);
    await b.waitFor(message => message.type === 'game_state' && message.state.currentPlayerId === table.ids[1]);
    await act(b, 'raise', 50);
    await c.waitFor(message => message.type === 'game_state' && message.state.currentPlayerId === table.ids[2]);
    await act(c, 'call');
    const facingShort = (await a.waitFor(message => message.type === 'game_state' && message.state.currentBet === 150
      && message.state.currentPlayerId === table.ids[0])).state;
    assert.deepEqual(facingShort.humanValidActions, ['fold', 'call']);
    assert.equal(facingShort.amountToCall, 50);
    assert.equal(facingShort.lastRaiseSize, 90);
    const after = a.messages.length;
    a.send({ type: 'player_action', action: 'raise', amount: 90 });
    await a.waitFor(message => message.type === 'error', after);
    assert.deepEqual(a.latestState(), facingShort, 'rejected raise must not publish a changed state');
    await act(a, 'call');
    const flop = (await c.waitFor(message => message.type === 'game_state' && message.state.stage === 'flop'
      && message.state.currentPlayerId === table.ids[2])).state;
    assert.equal(flop.humanValidActions.includes('raise'), true);
    assert.deepEqual(flop.potBreakdown, [{ amount: 450, eligiblePlayerIds: table.ids }]);
    await act(c, 'raise', 10);
    await a.waitFor(message => message.type === 'game_state' && message.state.stage === 'flop'
      && message.state.currentPlayerId === table.ids[0]);
    const called = await act(a, 'call');
    assert.deepEqual(called.potBreakdown, [
      { amount: 450, eligiblePlayerIds: table.ids },
      { amount: 20, eligiblePlayerIds: [table.ids[0], table.ids[2]] }
    ]);
    console.log('PASS real WS: short-all-in rejection leaves chips unchanged; next street permits side pot');
  } finally { await table.close(); }
}

for (const [thirdStack, reopened] of [[189, false], [190, true]] as const) {
  const table = await createTable([1000, 150, thirdStack, 1000]);
  try {
    const [a, b, c, d] = table.clients;
    // Four seats start left of the big blind: D, then A, B, C.
    await act(d, 'call');
    await act(a, 'raise', 90);
    await act(b, 'raise', 50);
    await act(c, 'raise', thirdStack - 150);
    await act(d, 'call');
    const facingShort = (await a.waitFor(message => message.type === 'game_state'
      && message.state.currentBet === thirdStack && message.state.currentPlayerId === table.ids[0])).state;
    assert.equal(facingShort.humanValidActions.includes('raise'), reopened);
    assert.equal(facingShort.lastRaiseSize, 90);
    if (reopened) {
      const raised = await act(a, 'raise', 90);
      assert.equal(raised.currentBet, 280);
    } else {
      const after = a.messages.length;
      a.send({ type: 'player_action', action: 'raise', amount: 90 });
      await a.waitFor(message => message.type === 'error', after);
      assert.deepEqual(a.latestState(), facingShort);
    }
    console.log(`PASS real WS cumulative ${thirdStack}: ${reopened ? 'accept' : 'reject'} renewed raise`);
  } finally { await table.close(); }
}

{
  const table = await createTable([1000, 150, 1000]);
  try {
    const [a, b, c] = table.clients;
    await act(a, 'raise', 90);
    await act(b, 'raise', 50);
    const raised = await act(c, 'raise', 90);
    assert.equal(raised.currentBet, 240);
    const reopened = (await a.waitFor(message => message.type === 'game_state'
      && message.state.currentBet === 240 && message.state.currentPlayerId === table.ids[0])).state;
    assert.equal(reopened.humanValidActions.includes('raise'), true);
    const reraised = await act(a, 'raise', 90);
    assert.equal(reraised.currentBet, 330);
    console.log('PASS real WS unacted full raise to 240 restores an accepted raise to 330');
  } finally { await table.close(); }
}
