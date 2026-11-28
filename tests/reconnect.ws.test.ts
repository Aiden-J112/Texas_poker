import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 掉线保座与按房间号重连。
 *
 * 规则依据：docs/德州扑克流程与行为逻辑规范.md 第 8 节第 8、14 条。
 * 协议依据：docs/android-apk/online-reconnect-protocol.md。
 */

async function createTable(stacks: number[], { random = 0.999999, botCount = 0 } = {}) {
  const poker = await startWsGame({ initialChips: stacks, stageTransitionDelayMs: 10 });
  try {
    const clients = await Promise.all(stacks.slice(0, stacks.length - botCount).map(() => GameClient.connect(poker.url)));
    const [host] = clients;
    host.send({ type: 'create_room', seatCount: stacks.length, botCount });
    const created = await host.waitFor(message => message.type === 'room_joined');
    const seats = [created];
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: created.code });
      seats.push(await client.waitFor(message => message.type === 'room_joined'));
    }
    const originalRandom = Math.random;
    try {
      Math.random = () => random;
      host.send({ type: 'start_game' });
      await host.waitFor(message => message.type === 'game_state');
    } finally { Math.random = originalRandom; }
    return { ...poker, clients, seats };
  } catch (error) {
    await poker.close();
    throw error;
  }
}

/** 选一个一定合法的被动动作：能过牌就过牌，否则跟注。 */
const passiveAction = (state: any) =>
  state.humanValidActions.includes('check') ? 'check' : 'call';

async function act(client: GameClient, action?: string, amount = 0, requestId?: string) {
  if (!client.latestState()?.canHumanAct) {
    await client.waitFor(message => message.type === 'game_state' && message.state.canHumanAct, client.messages.length);
  }
  const chosen = action ?? passiveAction(client.latestState());
  const cursor = client.messages.length;
  client.send(requestId
    ? { type: 'player_action', action: chosen, amount, requestId }
    : { type: 'player_action', action: chosen, amount });
  return client.waitFor(message => message.type === 'game_state', cursor);
}

/** 断线后用保存的凭据重连，拿回同一个座位。 */
async function resume(url: string, code: string, sessionId: string) {
  const client = await GameClient.connect(url);
  const cursor = client.messages.length;
  client.send({ type: 'resume_session', code, sessionId });
  const resumed = await client.waitFor(message =>
    message.type === 'session_resumed' || message.type === 'session_expired', cursor);
  return { client, resumed };
}

/** 把当前轮次推进到摊牌：所有可行动的客户端都过牌或跟注。 */
async function playToShowdown(clients: GameClient[]) {
  for (let step = 0; step < 40; step++) {
    const states = clients.map(client => client.latestState()).filter(Boolean);
    if (states.some(state => state.stage === 'showdown')) return;
    const acting = clients.find(client => client.latestState()?.canHumanAct);
    if (!acting) {
      await new Promise(resolve => setTimeout(resolve, 10));
      continue;
    }
    await act(acting);
  }
  throw new Error('牌局未在预期步数内结束');
}

await test('a reconnecting guest returns to the same seat and the hand continues without the host', async () => {
  const table = await createTable([100, 100, 100]);
  try {
    const [host, guest, third] = table.clients;
    const [a, b] = table.seats;
    await act(host);
    await guest.waitFor(message => message.type === 'game_state' && message.state.canHumanAct);

    // 客人在自己的行动点掉线：当手按弃牌处理，牌桌继续。
    guest.ws.terminate();
    const folded = (await third.waitFor(message =>
      message.type === 'game_state' && message.state.players.find((p: any) => p.id === b.playerId)?.isDisconnected)).state;
    assert.equal(folded.players.find((p: any) => p.id === b.playerId).isActive, false);

    await playToShowdown([host, third]);
    const settled = (await host.waitFor(message =>
      message.type === 'game_state' && message.state.stage === 'showdown')).state;
    assert.equal(settled.pot, 0);

    // 重连：回到原座位，拿到最新快照，且没有产生第二个座位。
    const { client: reconnected, resumed } = await resume(table.url, a.code, b.sessionId);
    try {
      assert.equal(resumed.type, 'session_resumed');
      assert.equal(resumed.playerId, b.playerId);
      assert.notEqual(resumed.sessionId, b.sessionId, '重连后应轮换凭据');
      const snapshot = (await reconnected.waitFor(message => message.type === 'game_state')).state;
      assert.equal(snapshot.players.length, 3, '重连不得新增座位');
      const back = snapshot.players.find((p: any) => p.id === b.playerId);
      assert.equal(back.isDisconnected, false);
      assert.deepEqual(snapshot.players.map((p: any) => p.chips), settled.players.map((p: any) => p.chips));

      // 重连后可以参加下一手，且仍在原物理位置。
      const nextCursor = host.messages.length;
      host.send({ type: 'start_game', handNumber: settled.handNumber });
      const next = (await host.waitFor(message =>
        message.type === 'game_state' && message.state.stage === 'pre-flop', nextCursor)).state;
      assert.deepEqual(next.players.map((p: any) => [p.id, p.seatIndex]), [
        [a.playerId, 0], [b.playerId, 1], [3, 2]
      ]);
      assert.equal(next.players.find((p: any) => p.id === b.playerId).isActive, true);
    } finally {
      reconnected.ws.terminate();
    }
  } finally { await table.close(); }
});

await test('a lost resume reply can be retried until the new credential is acknowledged', async () => {
  const table = await createTable([100, 100, 100]);
  try {
    const [host] = table.clients;
    const [, guest] = table.seats;
    const first = await resume(table.url, guest.code, guest.sessionId);
    assert.equal(first.resumed.type, 'session_resumed');
    assert.notEqual(first.resumed.sessionId, guest.sessionId);
    const liveAttempt = await resume(table.url, guest.code, guest.sessionId);
    assert.equal(liveAttempt.resumed.type, 'session_expired', 'old credential cannot take an active seat');

    // Model a connection lost before the browser could save and acknowledge the reply.
    const drop = async (client: GameClient) => {
      const cursor = host.messages.length;
      client.ws.terminate();
      await host.waitFor(message => message.type === 'room_state' &&
        message.players.some((player: { id: number; isDisconnected?: boolean }) =>
          player.id === guest.playerId && player.isDisconnected), cursor);
    };
    await drop(first.client);
    const second = await resume(table.url, guest.code, guest.sessionId);
    assert.equal(second.resumed.type, 'session_resumed');
    assert.equal(second.resumed.playerId, guest.playerId);
    await drop(second.client);
    const third = await resume(table.url, guest.code, guest.sessionId);
    assert.equal(third.resumed.type, 'session_resumed', 'a second lost reply leaves the original credential usable');
    assert.equal(third.resumed.playerId, guest.playerId);
    assert.equal((await third.client.waitFor(message => message.type === 'room_state')).players.length, 3);

    third.client.send({ type: 'ack_session', sessionId: guest.sessionId });
    third.client.send({ type: 'ping' });
    await third.client.waitFor(message => message.type === 'pong');
    await drop(third.client);
    const afterWrongAck = await resume(table.url, guest.code, guest.sessionId);
    assert.equal(afterWrongAck.resumed.type, 'session_resumed', 'only the issued credential can acknowledge rotation');
    afterWrongAck.client.send({ type: 'ack_session', sessionId: afterWrongAck.resumed.sessionId });
    afterWrongAck.client.send({ type: 'ping' });
    await afterWrongAck.client.waitFor(message => message.type === 'pong');
    await drop(afterWrongAck.client);
    const revoked = await resume(table.url, guest.code, guest.sessionId);
    assert.equal(revoked.resumed.type, 'session_expired', 'acknowledgement revokes the previous credential');
    const current = await resume(table.url, guest.code, afterWrongAck.resumed.sessionId);
    assert.equal(current.resumed.playerId, guest.playerId);
  } finally {
    await table.close();
  }
});

await test('resuming with a stale or unknown session is rejected without touching the table', async () => {
  const table = await createTable([100, 100]);
  try {
    const [host] = table.clients;
    const [a] = table.seats;
    const before = host.latestState();

    const { client: unknown, resumed: rejected } = await resume(table.url, a.code, 'ffffffffffffffffffffffffffffffff');
    try {
      assert.equal(rejected.type, 'session_expired');
      assert.match(rejected.message, /凭据已失效/);
    } finally { unknown.ws.terminate(); }

    const { client: otherRoom, resumed: noRoom } = await resume(table.url, 'ZZZZZ', a.sessionId);
    try {
      assert.equal(noRoom.type, 'session_expired');
      assert.match(noRoom.message, /房间已结束/);
    } finally { otherRoom.ws.terminate(); }

    // 房间状态没有被无效重连改动。
    assert.deepEqual(host.latestState(), before);
  } finally { await table.close(); }
});

await test('an active connection with the same session is replaced, never duplicated', async () => {
  const table = await createTable([100, 100]);
  try {
    const [host, guest] = table.clients;
    const [a, b] = table.seats;
    const before = host.latestState();

    // 原连接还在时用同一凭据重连：接管原座位。
    const oldClosed = once(guest.ws, 'close');
    const { client: second, resumed } = await resume(table.url, a.code, b.sessionId);
    try {
      assert.equal(resumed.type, 'session_resumed');
      assert.equal(resumed.playerId, b.playerId);
      const snapshot = (await second.waitFor(message => message.type === 'game_state')).state;
      assert.equal(snapshot.players.length, 2, '同一凭据不能占两个座位');
      assert.deepEqual(snapshot.players.map((p: any) => p.chips), before.players.map((p: any) => p.chips));
      // 重连后仍看得到自己的手牌，且看不到对方的。
      const self = snapshot.players.find((p: any) => p.id === b.playerId);
      const other = snapshot.players.find((p: any) => p.id !== b.playerId);
      assert.equal(self.cards.length, 2, '重连后必须能看回自己的手牌');
      assert.equal(other.cards.length, 0, '不得因为重连看到别人的手牌');
      await oldClosed;
      second.send({ type: 'ping' });
      await second.waitFor(message => message.type === 'pong');
      assert.equal(host.latestState().players.find((p: any) => p.id === b.playerId).isDisconnected, false);
    } finally { second.ws.terminate(); }
  } finally { await table.close(); }
});

await test('a repeated requestId bets only once', async () => {
  const table = await createTable([100, 100]);
  try {
    const [host] = table.clients;
    // 等开局广播稳定后再出手，避免把开手时的旧快照当成动作结果。
    await host.waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
    const action = passiveAction(host.latestState());
    const cursor = host.messages.length;
    host.send({ type: 'player_action', action, requestId: 'req-1' });
    // 出手后行动点交给对手，用可行动权判断这一手确实生效。
    const first = (await host.waitFor(message =>
      message.type === 'game_state' && !message.state.canHumanAct, cursor)).state;

    // 同一 requestId 重放：不得二次扣款，也不得推进回合。
    host.send({ type: 'player_action', action, requestId: 'req-1' });
    await new Promise(resolve => setTimeout(resolve, 150));
    const replay = host.latestState();
    assert.deepEqual(replay.players.map((p: any) => p.chips), first.players.map((p: any) => p.chips));
    assert.deepEqual(replay.players.map((p: any) => p.chipsInPot), first.players.map((p: any) => p.chipsInPot));
    assert.equal(replay.pot, first.pot);
    assert.equal(replay.currentPlayerIndex, first.currentPlayerIndex);
    assert.equal(replay.handNumber, first.handNumber);
  } finally { await table.close(); }
});

await test('a host disconnecting still closes the table and cannot be resumed', async () => {
  const table = await createTable([100, 100]);
  try {
    const [, guest] = table.clients;
    const [a] = table.seats;
    table.clients[0].ws.terminate();
    const closed = await guest.waitFor(message => message.type === 'room_closed');
    assert.match(closed.message, /host left/);

    // 房主座位不存在之后，原凭据也不能恢复。
    const { client: late, resumed } = await resume(table.url, a.code, a.sessionId);
    try {
      assert.equal(resumed.type, 'session_expired');
      assert.match(resumed.message, /房间已结束/);
    } finally { late.ws.terminate(); }
  } finally { await table.close(); }
});

await test('leaving on purpose drops the seat so the session cannot be resumed', async () => {
  const table = await createTable([100, 100, 100]);
  try {
    const [host, guest] = table.clients;
    const [a, b] = table.seats;
    const cursor = guest.messages.length;
    guest.send({ type: 'leave_room', membershipId: b.membershipId });
    await guest.waitFor(message => message.type === 'room_left', cursor);

    const { client: late, resumed } = await resume(table.url, a.code, b.sessionId);
    try {
      assert.equal(resumed.type, 'session_expired');
    } finally { late.ws.terminate(); }

    // 主动离桌的座位被移除，而不是保座跳过。
    const roomState = await host.waitFor(message =>
      message.type === 'room_state' && message.players.length === 1);
    assert.deepEqual(roomState.players.map((p: any) => p.id), [a.playerId]);
  } finally { await table.close(); }
});
