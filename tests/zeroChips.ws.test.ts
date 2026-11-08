import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

async function createTable(stacks: number[], start = true, randomValue = 0.999999) {
  const poker = await startWsGame({ initialChips: stacks, stageTransitionDelayMs: 10 });
  try {
    const clients = await Promise.all(stacks.map(() => GameClient.connect(poker.url)));
    clients[0].send({ type: 'create_room', seatCount: stacks.length, botCount: 0 });
    const host = await clients[0].waitFor(message => message.type === 'room_joined');
    const ids = [host.playerId];
    const memberships = [host.membershipId];
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: host.code });
      const joined = await client.waitFor(message => message.type === 'room_joined');
      ids.push(joined.playerId);
      memberships.push(joined.membershipId);
    }
    if (start) {
      const random = Math.random;
      try {
        Math.random = () => randomValue;
        clients[0].send({ type: 'start_game' });
        await clients[0].waitFor(message => message.type === 'game_state');
      } finally { Math.random = random; }
    }
    return { ...poker, clients, ids, host, memberships };
  } catch (error) { await poker.close(); throw error; }
}

async function act(client: GameClient, action: string, amount = 0) {
  const after = client.messages.length;
  client.send({ type: 'player_action', action, amount });
  await client.waitFor(message => message.type === 'game_state', after);
  await new Promise(resolve => setTimeout(resolve, 5));
}

async function finishByChecking(table: Awaited<ReturnType<typeof createTable>>) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const state = table.clients[0].latestState();
    if (state.stage === 'showdown') return state;
    const actor = table.clients[table.ids.indexOf(state.currentPlayerId)];
    const turn = actor?.latestState();
    if (turn?.currentPlayerId === state.currentPlayerId && turn.canHumanAct) {
      await act(actor, turn.humanValidActions.includes('check') ? 'check' : 'call');
    } else { await new Promise(resolve => setTimeout(resolve, 5)); }
  }
  throw new Error('Timed out finishing WebSocket hand');
}

{
  const table = await createTable([100, 100, 100]);
  try {
    const [a, b] = table.clients;
    await act(a, 'fold');
    await act(b, 'fold');
    const result = a.latestState();
    assert.equal(result.stage, 'showdown');
    const after = a.messages.length;
    a.send({ type: 'configure_room', seatCount: 4, botCount: 1 });
    const reply = await a.waitFor(message => message.type === 'error' || message.type === 'room_state', after);
    assert.equal(reply.type, 'error');
    assert.match(reply.message, /返回大厅/);
    assert.deepEqual(a.latestState(), result);
    const profileAfter = a.messages.length;
    a.send({ type: 'configure_room', seatCount: 3, botCount: 0, botProfile: 'jax' });
    const profile = await a.waitFor(message => message.type === 'room_state', profileAfter);
    assert.equal(profile.botProfile, 'jax');
    assert.deepEqual(a.latestState(), result, 'profile settings never buy in again');
    const newcomer = await GameClient.connect(table.url);
    newcomer.send({ type: 'join_room', code: table.host.code });
    const joinError = await newcomer.waitFor(message => message.type === 'error');
    assert.match(joinError.message, /参与名单保持不变/);
    const secondAfter = a.messages.length;
    a.send({ type: 'start_game', handNumber: result.handNumber });
    const second = (await a.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', secondAfter)).state;
    assert.equal(second.players.find((player: any) => player.isDealer).id, table.ids[1]);
    await act(b, 'fold');
    await act(table.clients[2], 'fold');
    const settled = a.latestState();
    const leaveAfter = a.messages.length;
    b.send({ type: 'leave_room', membershipId: table.memberships[1] });
    const before = (await a.waitFor(message => message.type === 'game_state', leaveAfter)).state;
    assert.equal(before.canStartHand, true);
    assert.deepEqual(before.showdownSummary, settled.showdownSummary);
    assert.deepEqual(before.players, settled.players.map((player: any) => ({
      ...player, isDeparted: player.id === table.ids[1]
    })));
    const joinAfter = newcomer.messages.length;
    newcomer.send({ type: 'join_room', code: table.host.code });
    assert.match((await newcomer.waitFor(message => message.type === 'error', joinAfter)).message, /参与名单保持不变/);
    const startAfter = a.messages.length;
    a.send({ type: 'start_game', handNumber: before.handNumber });
    const next = (await a.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', startAfter)).state;
    assert.deepEqual(next.players.map((player: any) => [player.id, player.seatIndex, player.chips, player.chipsInPot]), [
      [table.ids[0], 0, 95, 10],
      [table.ids[2], 2, 95, 5]
    ]);
    assert.equal(next.currentPlayerId, table.ids[2], 'button and small blind advance from the departed button seat');
    assert.equal(next.players.find((player: any) => player.isDealer).id, table.ids[2]);
    console.log('PASS real WS settled departure keeps the remaining stacks, physical seats and button rotation');
  } finally { await table.close(); }
}

for (const stacks of [[100, 0, 0], [0, 0, 0]]) {
  const table = await createTable(stacks, false);
  try {
    const host = table.clients[0];
    for (let attempt = 0; attempt < 2; attempt++) {
      const after = host.messages.length;
      host.send({ type: 'start_game' });
      const error = await host.waitFor(message => message.type === 'error', after);
      assert.match(error.message, /至少两名有筹码/);
      assert.equal(host.latestState(), undefined);
    }
    console.log(`PASS real WS ${stacks.join('/')}: insufficient funded seats never start or gain chips`);
  } finally { await table.close(); }
}

for (const [stacks, randomValue, balances] of [
  [[1000, 10, 1000], 0.999999, [1110, 0, 900]],
  [[100, 10, 100], 0.999999, [210, 0, 0]],
  [[10, 100, 100], 0.2, [0, 90, 120]]
] as const) {
  const table = await createTable([...stacks], true, randomValue);
  try {
    const [a, b, c] = table.clients;
    await act(a, stacks[0] === 10 ? 'call' : 'raise', stacks[0] === 10 ? 0 : 90);
    if (stacks[0] !== 10) {
      await act(b, 'call');
      const allIn = b.latestState();
      assert.equal(allIn.players[1].chips, 0);
      assert.equal(allIn.players[1].cards.length, 2);
      assert.equal(allIn.players[1].isActive, true);
      assert.equal(allIn.players[1].isSittingOut, false);
      assert.equal(allIn.potBreakdown[0].eligiblePlayerIds.includes(table.ids[1]), true);
    }
    const result = await finishByChecking(table);
    assert.deepEqual(result.players.map((player: any) => player.chips), balances);
    if (stacks[0] === 100) {
      assert.equal(result.canStartHand, false);
      for (let attempt = 0; attempt < 2; attempt++) {
        const after = a.messages.length;
        a.send({ type: 'start_game', handNumber: result.handNumber });
        await a.waitFor(message => message.type === 'error' && /至少两名有筹码/.test(message.message), after);
        assert.deepEqual(a.latestState(), result);
      }
      console.log('PASS real WS multiple busts stop dealing and preserve the full settlement on repeated starts');
      continue;
    }
    const after = a.messages.length;
    a.send({ type: 'start_game', handNumber: result.handNumber });
    const next = (await a.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', after)).state;
    assert.deepEqual(next.players.map((player: any) => player.id), table.ids);
    if (stacks[0] === 10) {
      assert.equal(next.players[0].isSittingOut, true);
      assert.equal(next.players[0].cards.length, 0);
      assert.equal(next.canHumanAct, false);
      assert.equal(next.players.find((player: any) => player.isDealer).id, table.ids[1]);
      const roomAfter = a.messages.length;
      a.send({ type: 'configure_room', seatCount: 3, botCount: 0 });
      const room = await a.waitFor(message => message.type === 'room_state', roomAfter);
      assert.equal(room.hostId, table.ids[0]);
      console.log('PASS real WS busted host remains seated, connected and able to start/manage the table');
    } else {
      assert.equal(next.players[1].isSittingOut, true);
      assert.equal(next.players[1].cards.length, 0);
      assert.equal(next.players[1].chipsInPot, 0);
      assert.equal(next.players.find((player: any) => player.isDealer).id, table.ids[2]);
      assert.equal(next.currentPlayerId, table.ids[2], 'button/small blind acts first preflop');
      assert.deepEqual(next.players.map((player: any) => player.chips), [1100, 0, 895]);
      await act(c, 'call');
      await act(a, 'check');
      const flop = (await a.waitFor(message => message.type === 'game_state' && message.state.stage === 'flop', after)).state;
      assert.equal(flop.currentPlayerId, table.ids[0], 'big blind acts first postflop');
      await act(a, 'fold');
      const nextAfter = a.messages.length;
      a.send({ type: 'start_game', handNumber: next.handNumber });
      const third = (await a.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', nextAfter)).state;
      assert.equal(third.players.find((player: any) => player.isDealer).id, table.ids[0]);
      assert.equal(third.currentPlayerId, table.ids[0]);
      assert.equal(third.players.reduce((sum: number, player: any) => sum + player.chips, 0) + third.pot, 2010);
      console.log('PASS real WS settled bust skips its physical seat through heads-up preflop/postflop and another rotation');
    }
  } finally { await table.close(); }
}

{
  const table = await createTable([100, 100]);
  try {
    const host = table.clients[0];
    const before = host.latestState();
    const after = host.messages.length;
    host.send({ type: 'start_game' });
    const reply = await host.waitFor(message => message.type === 'error' || message.type === 'game_state', after);
    assert.equal(reply.type, 'error');
    assert.deepEqual(host.latestState(), before);
    console.log('PASS real WS repeated start is rejected without replacing the active hand');
  } finally { await table.close(); }
}

{
  const table = await createTable([100, 0, 100, 0, 0, 100]);
  try {
    const state = table.clients[0].latestState();
    assert.deepEqual(state.players.map((player: any) => player.chips), [100, 0, 95, 0, 0, 90]);
    assert.deepEqual(state.players.map((player: any) => player.isSittingOut), [false, true, false, true, true, false]);
    assert.deepEqual(state.players.map((player: any) => player.isActive), [true, false, true, false, false, true]);
    assert.equal(state.players.find((player: any) => player.isDealer).id, table.ids[0]);
    assert.equal(state.currentPlayerId, table.ids[0]);
    const emptySeat = (await table.clients[1].waitFor(message => message.type === 'game_state')).state;
    assert.equal(emptySeat.players[1].cards.length, 0);
    assert.equal(emptySeat.canHumanAct, false);
    assert.deepEqual(emptySeat.humanValidActions, []);
    const before = table.clients[1].messages.length;
    table.clients[1].send({ type: 'player_action', action: 'call' });
    await table.clients[1].waitFor(message => message.type === 'error', before);
    assert.deepEqual(table.clients[0].latestState(), state);
    console.log('PASS real WS explicit zero seats retain connections and cannot receive cards, blinds or actions');
  } finally { await table.close(); }
}
