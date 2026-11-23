import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPokerHub } from '../server/pokerHub';

/**
 * APK 房主用的是「同进程 Hub + 内存传输」。
 *
 * 这些用例直接把内存传输接到 Hub 上，验证掉线保座与重连在
 * 「没有 Node、没有 ws」的环境里同样成立——也就是 WebView 里的路径。
 */

interface MemoryTransport {
  clientId: string;
  received: any[];
  open: boolean;
  transport: {
    isOpen: () => boolean;
    send: (data: string) => void;
    close: () => void;
  };
}

function createMemoryTransport(clientId: string): MemoryTransport {
  const transport: MemoryTransport = {
    clientId,
    received: [],
    open: true,
    transport: {
      isOpen: () => transport.open,
      send: data => transport.received.push(JSON.parse(data)),
      close: () => { transport.open = false; }
    }
  };
  return transport;
}

/** 等待一段时间让 Hub 的 setTimeout 推进完成。 */
const settle = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));

function lastOf(client: MemoryTransport, type: string) {
  return client.received.filter(message => message.type === type).at(-1);
}

function setupHub() {
  const hub = createPokerHub({ stageTransitionDelayMs: 5 });
  const clients = new Map<string, MemoryTransport>();

  const connect = (clientId: string) => {
    const memory = createMemoryTransport(clientId);
    clients.set(clientId, memory);
    return { memory, connection: hub.attachConnection(memory.transport) };
  };

  const disconnect = (clientId: string) => {
    const memory = clients.get(clientId);
    if (!memory) return;
    memory.open = false;
    clients.delete(clientId);
  };

  return { hub, clients, connect, disconnect };
}

await test('APK 路径：建房、入座、掉线保座与凭据重连都在同进程内完成', async () => {
  const { hub, connect, disconnect } = setupHub();
  try {
    const host = connect('host-1');
    hub.handleMessage(host.connection, { type: 'create_room', seatCount: 3, botCount: 0 });
    const joined = lastOf(host.memory, 'room_joined');
    assert.ok(joined, '建房后应收到 room_joined');
    assert.equal(typeof joined.sessionId, 'string');
    assert.ok(joined.sessionId.length >= 32, '凭据应有足够熵');

    const guest = connect('guest-1');
    hub.handleMessage(guest.connection, { type: 'join_room', code: joined.code });
    const guestJoined = lastOf(guest.memory, 'room_joined');
    assert.equal(guestJoined.playerId, 2);

    // 开局后客人掉线：座位保留，标记为掉线而不是离桌。
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();
    hub.detachConnection(guest.connection);
    disconnect('guest-1');
    await settle();

    const roomState = lastOf(host.memory, 'room_state');
    const seat = roomState.players.find((player: any) => player.id === guestJoined.playerId);
    assert.ok(seat, '掉线后座位必须保留');
    assert.equal(seat.isDisconnected, true);

    const gameState = lastOf(host.memory, 'game_state');
    const player = gameState.state.players.find((item: any) => item.id === guestJoined.playerId);
    assert.equal(player.isDeparted, false, '掉线不是主动离桌');
    assert.equal(player.isDisconnected, true);
  } finally {
    hub.close();
  }
});

await test('APK 路径：重连凭据换新，旧凭据随即失效', async () => {
  const { hub, connect } = setupHub();
  try {
    const host = connect('host-1');
    hub.handleMessage(host.connection, { type: 'create_room', seatCount: 2, botCount: 0 });
    const joined = lastOf(host.memory, 'room_joined');

    const guest = connect('guest-1');
    hub.handleMessage(guest.connection, { type: 'join_room', code: joined.code });
    const guestJoined = lastOf(guest.memory, 'room_joined');

    const close = guest.memory.transport.close;
    guest.memory.transport.close = () => {
      close();
      hub.detachConnection(guest.connection);
    };

    const resumed = connect('guest-2');
    hub.handleMessage(resumed.connection, {
      type: 'resume_session', code: joined.code, sessionId: guestJoined.sessionId
    });
    const ok = lastOf(resumed.memory, 'session_resumed');
    assert.ok(ok, '应能凭原凭据恢复');
    assert.equal(ok.playerId, guestJoined.playerId);
    assert.notEqual(ok.sessionId, guestJoined.sessionId, '重连后应轮换凭据');

    // 旧连接被接管后不应该再收到牌局广播。
    const beforeCount = guest.memory.received.length;
    hub.handleMessage(host.connection, { type: 'set_name', name: 'Host' });
    await settle();
    assert.equal(guest.memory.received.length, beforeCount, '被接管的旧连接不再收到消息');

    // 旧凭据已被轮换，不能再用。
    const stale = connect('guest-3');
    hub.handleMessage(stale.connection, {
      type: 'resume_session', code: joined.code, sessionId: guestJoined.sessionId
    });
    assert.equal(lastOf(stale.memory, 'session_expired')?.type, 'session_expired');
  } finally {
    hub.close();
  }
});

await test('APK 路径：重复 requestId 只执行一次', async () => {
  const { hub, connect } = setupHub();
  try {
    const host = connect('host-1');
    hub.handleMessage(host.connection, { type: 'create_room', seatCount: 2, botCount: 0 });
    const joined = lastOf(host.memory, 'room_joined');
    const guest = connect('guest-1');
    hub.handleMessage(guest.connection, { type: 'join_room', code: joined.code });

    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    const before = lastOf(host.memory, 'game_state').state;
    assert.equal(before.canHumanAct, true, '建房者应先行动');
    const action = before.humanValidActions.includes('check') ? 'check' : 'call';

    hub.handleMessage(host.connection, { type: 'player_action', action, requestId: 'fixed-1' });
    await settle();
    const afterFirst = lastOf(host.memory, 'game_state').state;
    hub.handleMessage(host.connection, { type: 'player_action', action, requestId: 'fixed-1' });
    await settle();
    const afterReplay = lastOf(host.memory, 'game_state').state;

    assert.deepEqual(
      afterReplay.players.map((player: any) => player.chips),
      afterFirst.players.map((player: any) => player.chips),
      '重放不得二次扣款'
    );
    assert.equal(afterReplay.pot, afterFirst.pot);
    assert.equal(afterReplay.currentPlayerIndex, afterFirst.currentPlayerIndex);
  } finally {
    hub.close();
  }
});

await test('APK 路径：房主掉线结束整桌，客人收到 room_closed', async () => {
  const { hub, connect } = setupHub();
  try {
    const host = connect('host-1');
    hub.handleMessage(host.connection, { type: 'create_room', seatCount: 2, botCount: 0 });
    const joined = lastOf(host.memory, 'room_joined');
    const guest = connect('guest-1');
    hub.handleMessage(guest.connection, { type: 'join_room', code: joined.code });

    hub.detachConnection(host.connection);
    await settle();

    const closed = lastOf(guest.memory, 'room_closed');
    assert.ok(closed, '房主掉线必须关闭房间');
    assert.match(closed.message, /host left/);
  } finally {
    hub.close();
  }
});

await test('APK 路径：主动离桌销毁会话，不能再用凭据恢复', async () => {
  const { hub, connect } = setupHub();
  try {
    const host = connect('host-1');
    hub.handleMessage(host.connection, { type: 'create_room', seatCount: 3, botCount: 0 });
    const joined = lastOf(host.memory, 'room_joined');
    const guest = connect('guest-1');
    hub.handleMessage(guest.connection, { type: 'join_room', code: joined.code });
    const guestJoined = lastOf(guest.memory, 'room_joined');

    hub.handleMessage(guest.connection, {
      type: 'leave_room', membershipId: guestJoined.membershipId
    });
    await settle();
    assert.ok(lastOf(guest.memory, 'room_left'), '主动离桌应收到 room_left');

    const late = connect('guest-2');
    hub.handleMessage(late.connection, {
      type: 'resume_session', code: joined.code, sessionId: guestJoined.sessionId
    });
    assert.ok(lastOf(late.memory, 'session_expired'), '销毁的会话不能恢复');

    const roomState = lastOf(host.memory, 'room_state');
    assert.equal(roomState.players.length, 1, '主动离桌的座位应被移除');
  } finally {
    hub.close();
  }
});
