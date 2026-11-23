import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameClient, startWsGame } from './helpers/wsGame';

async function createTable(stacks: number[], { random = 0.999999, botCount = 0, start = true, delay = 10, silentSeat = -1 } = {}) {
  const poker = await startWsGame({
    initialChips: stacks, stageTransitionDelayMs: delay,
    heartbeatIntervalMs: silentSeat < 0 ? undefined : 500
  });
  try {
    const clients = await Promise.all(Array.from({ length: stacks.length - botCount }, (_, seat) =>
      GameClient.connect(poker.url, { autoPong: seat !== silentSeat })));
    const [host] = clients;
    host.send({ type: 'create_room', seatCount: stacks.length, botCount });
    const created = await host.waitFor(message => message.type === 'room_joined');
    const seats = [created];
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: created.code });
      seats.push(await client.waitFor(message => message.type === 'room_joined'));
    }
    if (start) {
      const originalRandom = Math.random;
      try {
        Math.random = () => random;
        host.send({ type: 'start_game' });
        await host.waitFor(message => message.type === 'game_state');
      } finally { Math.random = originalRandom; }
    }
    return { ...poker, clients, seats };
  } catch (error) {
    await poker.close();
    throw error;
  }
}

async function act(client: GameClient, action: string, amount = 0) {
  if (!client.latestState()?.canHumanAct) {
    await client.waitFor(message => message.type === 'game_state' && message.state.canHumanAct, client.messages.length);
  }
  const after = client.messages.length;
  client.send({ type: 'player_action', action, amount });
  return client.waitFor(message => message.type === 'game_state', after);
}

async function leave(client: GameClient, membershipId: number) {
  const after = client.messages.length;
  client.send({ type: 'leave_room', membershipId });
  await client.waitFor(message => message.type === 'room_left', after);
}

async function showdown(client: GameClient) {
  return (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state;
}

await test('a non-host busts, leaves the settled hand and the two funded seats continue', async () => {
  const table = await createTable([100, 10, 100]);
  try {
    const [host, short, bigBlind] = table.clients;
    const [a, b, c] = table.seats;
    await act(host, 'raise', 10);
    await act(short, 'call');
    await act(bigBlind, 'fold');
    const result = await showdown(host);
    assert.deepEqual(result.players.map((player: any) => player.chips), [120, 0, 90]);
    const leaveAfter = host.messages.length;
    await leave(short, b.membershipId);
    const room = await host.waitFor(message => message.type === 'room_state', leaveAfter);
    assert.deepEqual(room.players.map((player: any) => [player.id, player.seatIndex]), [[a.playerId, 0], [c.playerId, 2]]);
    const settled = (await host.waitFor(message => message.type === 'game_state', leaveAfter)).state;
    assert.equal(settled.canStartHand, true);
    assert.deepEqual(settled.showdownSummary, result.showdownSummary);
    assert.equal(settled.players[1].isDeparted, true);
    assert.equal(settled.players[1].isSittingOut, false);

    const after = host.messages.length;
    host.send({ type: 'start_game', handNumber: settled.handNumber });
    const next = (await host.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', after)).state;
    assert.deepEqual(next.players.map((player: any) => [player.id, player.seatIndex, player.chips, player.chipsInPot]), [
      [a.playerId, 0, 110, 10], [c.playerId, 2, 85, 5]
    ]);
    assert.equal(next.currentPlayerId, c.playerId);
  } finally { await table.close(); }
});

await test('the current player leaves and the following player acts before a single settlement', async () => {
  const table = await createTable([100, 100, 100]);
  try {
    const [host, smallBlind, bigBlind] = table.clients;
    const [, b, c] = table.seats;
    await act(host, 'raise', 10);
    await smallBlind.waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
    const after = bigBlind.messages.length;
    await leave(smallBlind, b.membershipId);
    const decision = (await bigBlind.waitFor(message => message.type === 'game_state', after)).state;
    assert.equal(decision.canHumanAct, true);
    assert.equal(decision.currentPlayerId, c.playerId);
    assert.equal(decision.amountToCall, 10);
    await act(bigBlind, 'fold');
    const result = await showdown(host);
    assert.equal(result.showdownSummary.totalPot, 35);
    assert.deepEqual(result.players.map((player: any) => player.chips), [115, 95, 90]);
    assert.equal(result.pot, 0);
    const guestAfter = smallBlind.messages.length;
    smallBlind.send({ type: 'leave_room', membershipId: b.membershipId });
    smallBlind.send({ type: 'player_action', action: 'call' });
    assert.match((await smallBlind.waitFor(message => message.type === 'error', guestAfter)).message, /Not in a room/);
    assert.equal(smallBlind.messages.slice(guestAfter).some(message => message.type === 'room_left'), false);
    const repeatAfter = host.messages.length;
    host.send({ type: 'set_name' });
    const stable = await host.waitFor(message => message.type === 'game_state', repeatAfter);
    assert.deepEqual(stable.state, result);
  } finally { await table.close(); }
});

await test('a departed All-in player wins the main pot and their former seat is empty next hand', async () => {
  const table = await createTable([100, 100, 10], { random: 0.2 });
  try {
    const [host, smallBlind, bigBlind] = table.clients;
    const [a, b, c] = table.seats;
    await act(host, 'call');
    const after = smallBlind.messages.length;
    await leave(bigBlind, c.membershipId);
    const decision = (await smallBlind.waitFor(message => message.type === 'game_state', after)).state;
    assert.equal(decision.canHumanAct, true);
    assert.equal(decision.players[2].isActive, true);
    assert.equal(decision.potBreakdown[0].eligiblePlayerIds.includes(c.playerId), true);
    await act(smallBlind, 'call');
    for (const stage of ['flop', 'turn', 'river']) {
      for (const client of [smallBlind, host]) {
        await client.waitFor(message => message.type === 'game_state' && message.state.stage === stage && message.state.canHumanAct);
        const cursor = client.messages.length;
        client.send({ type: 'player_action', action: 'check' });
        await client.waitFor(message => message.type === 'game_state', cursor);
      }
    }
    const result = await showdown(host);
    assert.equal(result.pot, 0);
    assert.deepEqual(result.showdownSummary.payouts, [{ playerId: c.playerId, amount: 30 }]);
    assert.deepEqual(result.players.map((player: any) => player.chips), [90, 90, 30]);
    assert.equal(result.canStartHand, true);

    const startAfter = host.messages.length;
    host.send({ type: 'start_game', handNumber: result.handNumber });
    const next = (await host.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', startAfter)).state;
    assert.deepEqual(next.players.map((player: any) => [player.id, player.chips, player.chipsInPot]), [
      [a.playerId, 80, 10], [b.playerId, 85, 5]
    ]);
  } finally { await table.close(); }
});

await test('an old leave request cannot leave a new membership in the same waiting room', async () => {
  const table = await createTable([100, 100], { start: false });
  try {
    const [host, guest] = table.clients;
    const [a, b] = table.seats;
    await leave(guest, b.membershipId);
    const cursor = guest.messages.length;
    guest.send({ type: 'leave_room', membershipId: b.membershipId });
    guest.send({ type: 'join_room', code: a.code });
    const rejoined = await guest.waitFor(message => message.type === 'room_joined', cursor);
    assert.notEqual(rejoined.membershipId, b.membershipId);
    const after = guest.messages.length;
    guest.send({ type: 'leave_room', membershipId: b.membershipId });
    guest.send({ type: 'set_name', name: 'Still here' });
    const room = await guest.waitFor(message =>
      message.type === 'room_state' && message.players.some((player: any) => player.name === 'Still here'), after);
    assert.equal(room.players.length, 2);
    assert.equal(guest.messages.slice(cursor).some(message => message.type === 'room_left'), false);
    host.send({ type: 'start_game' });
    await guest.waitFor(message => message.type === 'game_state');
  } finally { await table.close(); }
});

await test('leaving after All-in has closed betting cannot fold a hand already exposed for runout', async () => {
  const table = await createTable([10, 100], { delay: 40 });
  try {
    const [host, guest] = table.clients;
    const [, b] = table.seats;
    await act(host, 'call');
    const revealed = (await guest.waitFor(message => message.type === 'game_state' &&
      message.state.stage === 'pre-flop' && message.state.players[0].cards.length === 2)).state;
    assert.equal(revealed.canHumanAct, false);
    assert.equal(revealed.players[1].chips, 90);
    await leave(guest, b.membershipId);
    const result = await showdown(host);
    assert.equal(result.showdownSummary.reason, 'cards');
    assert.equal(result.communityCards.length, 5);
    assert.equal(result.showdownSummary.handResults.some((hand: any) => hand.playerId === b.playerId), true);
    assert.deepEqual(result.players.map((player: any) => player.chips), [20, 90]);
    assert.equal(result.canStartHand, false);
  } finally { await table.close(); }
});

await test('matched chips remain in play when both contributors to the highest layer leave', async () => {
  const table = await createTable([100, 100, 100, 7, 7]);
  try {
    const [host, smallBlind, bigBlind, short1, short2] = table.clients;
    const [a, b, c] = table.seats;
    await act(short1, 'call');
    await act(short2, 'call');
    await act(host, 'call');
    await act(smallBlind, 'raise', 10);
    await act(bigBlind, 'call');
    await leave(smallBlind, b.membershipId);
    await leave(bigBlind, c.membershipId);

    const result = await showdown(host);
    assert.equal(result.showdownSummary.totalPot, 64);
    assert.deepEqual(result.showdownSummary.pots.at(-1), {
      amount: 20, eligiblePlayerIds: [a.playerId], winnerIds: [a.playerId]
    });
    assert.deepEqual(result.showdownSummary.payouts, [{ playerId: a.playerId, amount: 64 }]);
    assert.equal(result.pot, 0);
    assert.deepEqual(result.players.map((player: any) => player.chips), [154, 80, 80, 0, 0]);
  } finally { await table.close(); }
});

for (const exit of ['guest-leaves', 'guest-disconnects', 'host-leaves', 'host-disconnects']) {
  await test(`heads-up ${exit} preserves the corresponding room and hand rules`, async () => {
    const table = await createTable([100, 100]);
    try {
      const [host, guest] = table.clients;
      const [a, b] = table.seats;
      if (exit.startsWith('host-')) {
        if (exit === 'host-leaves') await leave(host, a.membershipId);
        else host.ws.terminate();
        const closed = await guest.waitFor(message => message.type === 'room_closed');
        assert.match(closed.message, /host left/);
        guest.send({ type: 'join_room', code: a.code });
        assert.match((await guest.waitFor(message => message.type === 'error')).message, /Room not found/);
        return;
      }
      if (exit === 'guest-leaves') await leave(guest, b.membershipId);
      else guest.ws.terminate();

      const result = await showdown(host);
      assert.equal(result.canStartHand, false);
      const reason = /至少两名有筹码/;
      assert.match(result.startHandBlockedReason, reason);
      assert.deepEqual(result.players.map((player: any) => player.chips), [105, 95]);
      const after = host.messages.length;
      host.send({ type: 'start_game', handNumber: result.handNumber });
      assert.match((await host.waitFor(message => message.type === 'error', after)).message, reason);
      assert.deepEqual(host.latestState(), result);
    } finally { await table.close(); }
  });
}

await test('a funded host and existing bot continue without filling the departed seat', async () => {
  const table = await createTable([100, 100, 100], { botCount: 1 });
  try {
    const [host, guest] = table.clients;
    await leave(guest, table.seats[1].membershipId);
    await act(host, 'fold');
    const result = await showdown(host);
    assert.equal(result.canStartHand, true);
    const after = host.messages.length;
    host.send({ type: 'start_game', handNumber: result.handNumber });
    const next = (await host.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', after)).state;
    assert.deepEqual(next.players.map((player: any) => [player.seatIndex, player.isAI]), [[0, false], [2, true]]);
    assert.equal(next.players.find((player: any) => player.isDealer).seatIndex, 2);
  } finally { await table.close(); }
});

await test('a disconnected guest keeps the seat, is skipped next hand and the others continue', async () => {
  const table = await createTable([100, 100, 100]);
  try {
    const [host, smallBlind, bigBlind] = table.clients;
    const [a, b, c] = table.seats;
    await act(host, 'call');
    await smallBlind.waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
    const after = smallBlind.messages.length;
    bigBlind.ws.terminate();
    const decision = (await smallBlind.waitFor(message => message.type === 'game_state' && !message.state.players[2].isActive, after)).state;
    assert.equal(decision.currentPlayerId, b.playerId);
    assert.equal(decision.canHumanAct, true);
    // 掉线是保座，不是离桌：座位与筹码保留，只是本手不参与。
    const dropped = decision.players.find((player: any) => player.id === c.playerId);
    assert.equal(dropped.isDeparted, false);
    assert.equal(dropped.isDisconnected, true);
    await act(smallBlind, 'fold');

    const result = await showdown(host);
    assert.equal(result.pot, 0);
    assert.deepEqual(result.players.map((player: any) => player.chips), [115, 95, 90]);
    assert.equal(result.canStartHand, true, result.startHandBlockedReason);
    const nextAfter = host.messages.length;
    host.send({ type: 'start_game', handNumber: result.handNumber });
    const next = (await host.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', nextAfter)).state;
    // 保座座位仍按物理位置保留，但跳过发牌、盲注与庄家轮转。
    assert.deepEqual(next.players.map((player: any) => [player.id, player.seatIndex, player.chips, player.chipsInPot, player.isActive]), [
      [a.playerId, 0, 105, 10, true], [b.playerId, 1, 90, 5, true], [c.playerId, 2, 90, 0, false]
    ]);
    assert.equal(next.players.find((player: any) => player.id === c.playerId).isDisconnected, true);
  } finally { await table.close(); }
});

await test('an unresponsive current guest is dropped by the heartbeat and keeps the seat', async () => {
  const table = await createTable([100, 100, 100], { silentSeat: 1 });
  try {
    const [host, smallBlind, bigBlind] = table.clients;
    const [, b, c] = table.seats;
    await act(host, 'call');
    await smallBlind.waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
    const decision = (await bigBlind.waitFor(message => message.type === 'game_state' && message.state.canHumanAct)).state;
    assert.equal(decision.currentPlayerId, c.playerId);
    const dropped = decision.players.find((player: any) => player.id === b.playerId);
    // 心跳超时同样是「确认失联」：保座等重连，不是主动离桌。
    assert.equal(dropped.isDisconnected, true);
    assert.equal(dropped.isDeparted, false);
    assert.equal(dropped.isActive, false);
    await act(bigBlind, 'fold');
    const result = await showdown(host);
    assert.equal(result.canStartHand, true, result.startHandBlockedReason);
    assert.equal(result.pot, 0);
  } finally { await table.close(); }
});
