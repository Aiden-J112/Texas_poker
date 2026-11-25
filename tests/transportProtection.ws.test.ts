import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 局域网传输保护的配对与凭据不变量（Issue #49）。
 *
 * 首版选择「明文 HTTP/WS + 强化配对与凭据」，没有加密。
 * 决策、保护范围与风险声明见 docs/android-apk/transport-protection-decision.md。
 * 本文件把该决策依赖的性质变成可执行断言，防止后续改动悄悄破坏：
 *
 * 1. 房间号只是找桌标识，不能用来恢复座位；
 * 2. 入座/重连凭据是 128 位随机，成功重连后轮换，旧凭据立即失效；
 * 3. 凭据只出现在发给本人的 `room_joined` / `session_resumed` 里，
 *    任何广播帧和其他座位的连接都拿不到它（明文传输下这是不该再扩大的暴露面）；
 * 4. 房间号 + 空位只能得到新座位；满座时明确拒绝，不能顶替已有座位；
 * 5. 主动离桌销毁会话，凭据不能再用。
 *
 * 这些断言只覆盖传输与配对层，不涉及牌局规则。
 */

const SESSION_ID_PATTERN = /^[0-9a-f]{32}$/;

/** 只发给本人、允许携带凭据的消息类型（协议第 2 节）。 */
const SESSION_CARRYING_TYPES = new Set(['room_joined', 'session_resumed']);

/** 明文传输下，任何「广播」类型都不许带凭据。 */
const BROADCAST_TYPES = new Set([
  'room_state', 'game_state', 'pong', 'error', 'room_closed', 'room_left', 'player_left'
]);

async function createRoomWithGuest(stacks = [1000, 1000]) {
  const poker = await startWsGame({ initialChips: stacks, stageTransitionDelayMs: 5 });
  const host = await GameClient.connect(poker.url);
  host.send({ type: 'create_room', seatCount: stacks.length, botCount: 0 });
  const hostJoined = await host.waitFor(message => message.type === 'room_joined');
  const guest = await GameClient.connect(poker.url);
  guest.send({ type: 'join_room', code: hostJoined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  return { ...poker, host, guest, hostJoined, guestJoined };
}

/** 读一份房主视角的最新座位表（用 set_name 触发一次可预期的广播）。 */
async function readSeats(host: GameClient) {
  const cursor = host.messages.length;
  host.send({ type: 'set_name', name: '房主' });
  const state = await host.waitFor(message => message.type === 'room_state', cursor);
  return state.players.map((player: any) => ({ id: player.id, isDisconnected: player.isDisconnected }));
}

await test('房间号只是找桌标识：仅凭房间号不能恢复任何座位', async () => {
  const table = await createRoomWithGuest();
  try {
    const before = await readSeats(table.host);
    const attacker = await GameClient.connect(table.url);

    // 1) 只有房间号、没有凭据：拒绝，并说明原因。
    let cursor = attacker.messages.length;
    attacker.send({ type: 'resume_session', code: table.hostJoined.code });
    const missing = await attacker.waitFor(message => message.type === 'session_expired', cursor);
    assert.match(missing.message, /凭据/, '缺少凭据时必须明确说明原因');

    // 2) 伪造格式合法但不存在的凭据：同样拒绝。
    cursor = attacker.messages.length;
    attacker.send({ type: 'resume_session', code: table.hostJoined.code, sessionId: 'f'.repeat(32) });
    assert.equal(
      (await attacker.waitFor(message => message.type === 'session_expired', cursor)).type,
      'session_expired'
    );

    // 3) 用真实凭据配错房间号：仍然拒绝。
    cursor = attacker.messages.length;
    attacker.send({ type: 'resume_session', code: 'ZZZZZ', sessionId: table.guestJoined.sessionId });
    assert.equal(
      (await attacker.waitFor(message => message.type === 'session_expired', cursor)).type,
      'session_expired'
    );

    // 原座位不受影响：两个座位都还在、都没被标记掉线。
    assert.deepEqual(await readSeats(table.host), before);
    assert.deepEqual(before, [
      { id: table.hostJoined.playerId, isDisconnected: false },
      { id: table.guestJoined.playerId, isDisconnected: false }
    ]);
    attacker.ws.terminate();
  } finally {
    table.host.ws.terminate();
    table.guest.ws.terminate();
    await table.close();
  }
});

await test('入座与重连凭据：128 位熵、成功重连后轮换、旧凭据立即失效', async () => {
  const table = await createRoomWithGuest();
  try {
    for (const sessionId of [table.hostJoined.sessionId, table.guestJoined.sessionId]) {
      assert.match(sessionId, SESSION_ID_PATTERN, '凭据必须是 32 位十六进制（128 位随机）');
    }
    assert.notEqual(table.hostJoined.sessionId, table.guestJoined.sessionId, '不同座位的凭据必须不同');

    const resumedClient = await GameClient.connect(table.url);
    const cursor = resumedClient.messages.length;
    resumedClient.send({
      type: 'resume_session',
      code: table.hostJoined.code,
      sessionId: table.guestJoined.sessionId
    });
    const resumed = await resumedClient.waitFor(message => message.type === 'session_resumed', cursor);
    assert.equal(resumed.playerId, table.guestJoined.playerId, '必须回到原座位');
    assert.match(resumed.sessionId, SESSION_ID_PATTERN);
    assert.notEqual(resumed.sessionId, table.guestJoined.sessionId, '重连成功必须轮换凭据');

    // 旧凭据已被轮换，不能再次使用。
    const staleClient = await GameClient.connect(table.url);
    const staleCursor = staleClient.messages.length;
    staleClient.send({
      type: 'resume_session',
      code: table.hostJoined.code,
      sessionId: table.guestJoined.sessionId
    });
    assert.equal(
      (await staleClient.waitFor(message => message.type === 'session_expired', staleCursor)).type,
      'session_expired',
      '旧凭据必须立即失效'
    );

    resumedClient.ws.terminate();
    staleClient.ws.terminate();
  } finally {
    table.host.ws.terminate();
    table.guest.ws.terminate();
    await table.close();
  }
});

await test('凭据只发给本人连接：广播帧里不出现任何 sessionId', async () => {
  const table = await createRoomWithGuest();
  try {
    const { host, guest, hostJoined, guestJoined } = table;

    // 触发多种广播：改名、配置、开局，让两边都收到 room_state / game_state。
    host.send({ type: 'set_name', name: '房主' });
    guest.send({ type: 'set_name', name: '客人' });
    host.send({ type: 'start_game' });
    await host.waitFor(message => message.type === 'game_state');
    await guest.waitFor(message => message.type === 'game_state');

    // (a) 广播类型帧里不许出现任何凭据（包括本人的）。
    for (const client of [host, guest]) {
      for (const message of client.messages) {
        if (!BROADCAST_TYPES.has(message.type)) continue;
        const serialized = JSON.stringify(message);
        assert.ok(!serialized.includes(hostJoined.sessionId), '广播帧不得携带房主凭据');
        assert.ok(!serialized.includes(guestJoined.sessionId), '广播帧不得携带客人凭据');
      }
    }

    // (b) 本人凭据只出现在只发给本人的两种帧里。
    for (const [label, client, ownSession] of [
      ['房主', host, hostJoined.sessionId],
      ['客人', guest, guestJoined.sessionId]
    ] as const) {
      const carriers = client.messages.filter(message => JSON.stringify(message).includes(ownSession));
      assert.ok(carriers.length > 0, `${label}应通过入座帧收到自己的凭据`);
      for (const message of carriers) {
        assert.ok(
          SESSION_CARRYING_TYPES.has(message.type),
          `${label}只在 room_joined / session_resumed 里收到凭据，实际类型：${message.type}`
        );
      }
    }

    // (c) 关键一条：对方座位的凭据绝不能出现在自己的任何一帧里。
    assert.ok(!JSON.stringify(guest.messages).includes(hostJoined.sessionId), '房主凭据不得发给客人');
    assert.ok(!JSON.stringify(host.messages).includes(guestJoined.sessionId), '客人凭据不得发给房主');
  } finally {
    table.host.ws.terminate();
    table.guest.ws.terminate();
    await table.close();
  }
});

await test('房间号 + 空位只得到新座位，满座时明确拒绝，不能顶替已有座位', async () => {
  const poker = await startWsGame({ initialChips: [1000, 1000], stageTransitionDelayMs: 5 });
  const host = await GameClient.connect(poker.url);
  try {
    host.send({ type: 'create_room', seatCount: 2, botCount: 0 });
    const hostJoined = await host.waitFor(message => message.type === 'room_joined');

    // 有空位：拿到的是新座位，不是房主的座位。
    const guest = await GameClient.connect(poker.url);
    guest.send({ type: 'join_room', code: hostJoined.code });
    const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
    assert.notEqual(guestJoined.playerId, hostJoined.playerId, '入座不得复用已有座位 ID');
    assert.notEqual(guestJoined.sessionId, hostJoined.sessionId);

    // 满座：只知道房间号也必须被拒绝。
    const extra = await GameClient.connect(poker.url);
    const cursor = extra.messages.length;
    extra.send({ type: 'join_room', code: hostJoined.code });
    const rejected = await extra.waitFor(message => message.type === 'error', cursor);
    assert.match(rejected.message, /full/i, '满座时必须给出明确拒绝');

    // 房主与原有座位仍然完好。
    assert.deepEqual(
      (await readSeats(host)).map(seat => seat.id),
      [hostJoined.playerId, guestJoined.playerId]
    );

    guest.ws.terminate();
    extra.ws.terminate();
  } finally {
    host.ws.terminate();
    await poker.close();
  }
});

await test('主动离桌销毁会话：旧凭据不能再恢复座位', async () => {
  const table = await createRoomWithGuest();
  try {
    const cursor = table.guest.messages.length;
    table.guest.send({ type: 'leave_room', membershipId: table.guestJoined.membershipId });
    await table.guest.waitFor(message => message.type === 'room_left', cursor);

    const late = await GameClient.connect(table.url);
    const lateCursor = late.messages.length;
    late.send({
      type: 'resume_session',
      code: table.hostJoined.code,
      sessionId: table.guestJoined.sessionId
    });
    assert.equal(
      (await late.waitFor(message => message.type === 'session_expired', lateCursor)).type,
      'session_expired',
      '离桌后凭据必须失效'
    );
    late.ws.terminate();
  } finally {
    table.host.ws.terminate();
    table.guest.ws.terminate();
    await table.close();
  }
});
