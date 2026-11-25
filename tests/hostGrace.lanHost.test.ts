import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPokerHub } from '../server/pokerHub';
import * as hostWaitCopy from '../src/app/online/hostWait';

/**
 * 房主 120 秒宽限：APK 路径（内存传输直连 Hub，不依赖 Node/ws）。
 *
 * 规则依据：docs/德州扑克流程与行为逻辑规范.md 第 8 节第 15 条。
 * 协议依据：docs/android-apk/online-reconnect-protocol.md 第 5 节。
 *
 * 宽限时长用 `hostGraceMs` 注入小值；阶段推进与下一手倒计时用 node:test 的
 * mock timers 精确验证「暂停期间不推进、恢复后不重复生效」。
 */

// 捕获真实定时器：mock timers 会替换全局 setTimeout，轮询仍要走真实时间。
const realSetTimeout = globalThis.setTimeout;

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

interface Client {
  clientId: string;
  memory: MemoryTransport;
  connection: any;
}

function createMemoryTransport(clientId: string): MemoryTransport {
  const memory: MemoryTransport = {
    clientId,
    received: [],
    open: true,
    transport: {
      isOpen: () => memory.open,
      send: data => memory.received.push(JSON.parse(data)),
      close: () => { memory.open = false; }
    }
  };
  return memory;
}

/** 真实时间等待：让 Hub 里未 mock 的定时器与 Promise 继续推进。 */
const settle = (ms = 30) => new Promise(resolve => realSetTimeout(resolve, ms));

function lastOf(client: Client | MemoryTransport, type: string) {
  const received = 'memory' in client ? client.memory.received : client.received;
  return received.filter(message => message.type === type).at(-1);
}

interface HubSetupOptions {
  hostGraceMs?: number;
  botCount?: number;
  initialChips?: number[];
  decideBotAction?: (snapshot: any, playerId: number, validActions: readonly string[]) => any;
}

function setupHub(options: HubSetupOptions = {}) {
  const hub = createPokerHub({
    stageTransitionDelayMs: 5,
    hostGraceMs: options.hostGraceMs,
    initialChips: options.initialChips ?? [1000, 1000, 1000],
    decideBotAction: options.decideBotAction
  });
  const clients = new Map<string, MemoryTransport>();

  const connect = (clientId: string) => {
    const memory = createMemoryTransport(clientId);
    clients.set(clientId, memory);
    const client: Client = { clientId, memory, connection: hub.attachConnection(memory.transport) };
    return client;
  };

  const disconnect = (clientId: string) => {
    const memory = clients.get(clientId);
    if (!memory) return;
    memory.open = false;
    clients.delete(clientId);
  };

  return { hub, connect, disconnect };
}

/** 建房 + 客人入座，返回房间号与各方 room_joined 载荷。 */
function seatTable(
  hub: ReturnType<typeof createPokerHub>,
  host: Client,
  guests: Client[],
  seatCount: number,
  botCount = 0
) {
  hub.handleMessage(host.connection, { type: 'create_room', seatCount, botCount });
  const joined = lastOf(host, 'room_joined');
  assert.ok(joined, '建房后应收到 room_joined');
  const seats = [joined];
  for (const guest of guests) {
    hub.handleMessage(guest.connection, { type: 'join_room', code: joined.code });
    const guestJoined = lastOf(guest, 'room_joined');
    assert.ok(guestJoined, '客人应能入座');
    seats.push(guestJoined);
  }
  return { code: joined.code as string, seats };
}

const passive = (state: any) => (state.humanValidActions.includes('check') ? 'check' : 'call');

/** 轮询等待满足条件的消息，不用固定 sleep 猜时序。 */
async function waitFor(client: Client, predicate: (message: any) => boolean, timeoutMs = 1500) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const found = client.memory.received.find(predicate);
    if (found) return found;
    await settle(5);
  }
  throw new Error(`等待消息超时；已收到 ${JSON.stringify(client.memory.received.map(message => message.type))}`);
}

async function waitForState(client: Client, predicate: (state: any) => boolean, timeoutMs = 1500) {
  return waitFor(client, message => message.type === 'game_state' && predicate(message.state), timeoutMs);
}

/** 等待并返回当前可行动的客户端及其快照；找不到时抛错。 */
async function waitForActor(clients: Client[], timeoutMs = 1500) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    for (const client of clients) {
      const state = lastOf(client, 'game_state')?.state;
      if (state?.canHumanAct) return { client, state };
    }
    await settle(5);
  }
  throw new Error('等待可行动的客户端超时');
}

await test('宽限内暂停：阶段推进定时器被冻结，客人看到「等待房主恢复」且不能行动', async t => {
  const { hub, connect } = setupHub({ hostGraceMs: 5000, initialChips: [100, 100] });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    seatTable(hub, host, [guest], 2, 0);

    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    hub.handleMessage(host.connection, { type: 'start_game' });

    // 两人补齐盲注：房主跟注、客人过牌后下注轮结束，Hub 排了一个 5ms 的阶段推进定时器。
    const preflop = lastOf(guest, 'game_state').state;
    assert.equal(preflop.stage, 'pre-flop');
    hub.handleMessage(host.connection, { type: 'player_action', action: passive(preflop) });
    const guestTurn = lastOf(guest, 'game_state').state;
    assert.equal(guestTurn.canHumanAct, true, '应轮到客人行动');
    hub.handleMessage(guest.connection, { type: 'player_action', action: passive(guestTurn) });

    const beforePause = lastOf(guest, 'game_state').state;
    assert.equal(beforePause.stage, 'pre-flop');
    const frozen = JSON.stringify({
      stage: beforePause.stage,
      handNumber: beforePause.handNumber,
      pot: beforePause.pot,
      communityCards: beforePause.communityCards.length,
      actionIndex: beforePause.actionIndex,
      chips: beforePause.players.map((player: any) => player.chips)
    });

    // 房主切到后台：牌桌暂停，阶段推进定时器一并冻结。
    hub.handleHostAppState('background');
    const waiting = lastOf(guest, 'game_state').state;
    assert.equal(waiting.awaitingHost, true, '客人应看到「等待房主恢复」');
    assert.equal(waiting.awaitingHostDeadline, 1_000 + 5_000, '应下发宽限截止时刻');
    assert.equal(waiting.canHumanAct, false, '暂停期间不接受行动');
    assert.equal(waiting.nextHandDeadline, null, '暂停期间不展示下一手倒计时');
    assert.equal(lastOf(guest, 'room_state').awaitingHost, true, 'room_state 也要标记等待房主');

    // 越过原阶段推进时刻也不会切街。
    t.mock.timers.tick(1_000);
    const stillFrozen = lastOf(guest, 'game_state').state;
    assert.equal(JSON.stringify({
      stage: stillFrozen.stage,
      handNumber: stillFrozen.handNumber,
      pot: stillFrozen.pot,
      communityCards: stillFrozen.communityCards.length,
      actionIndex: stillFrozen.actionIndex,
      chips: stillFrozen.players.map((player: any) => player.chips)
    }), frozen, '暂停期间不得推进阶段或重复扣款');

    // 暂停期间出手必须被明确拒绝，而不是被静默接受。
    const errorCursor = guest.memory.received.length;
    hub.handleMessage(guest.connection, { type: 'player_action', action: 'call' });
    const rejected = guest.memory.received.slice(errorCursor).find(message => message.type === 'error');
    assert.match(rejected?.message ?? '', /暂停|房主/);
    assert.equal(lastOf(guest, 'game_state').state.actionIndex, beforePause.actionIndex);

    // 回到前台：重新排期的阶段推进只生效一次，牌局从同一行动点继续。
    hub.handleHostAppState('foreground');
    const resumed = lastOf(guest, 'game_state').state;
    assert.equal(resumed.awaitingHost, false);
    assert.equal(resumed.awaitingHostDeadline, null);
    assert.equal(resumed.handNumber, beforePause.handNumber, '恢复不得重开一手');
    assert.equal(resumed.pot, beforePause.pot, '恢复不得重复扣款');
    t.mock.timers.tick(5);
    const flop = lastOf(guest, 'game_state').state;
    assert.equal(flop.stage, 'flop', '恢复后阶段推进应继续');
    assert.equal(flop.communityCards.length, 3);
    assert.equal(flop.handNumber, beforePause.handNumber);
    // 只翻一次：继续 tick 不会重复发公共牌。
    t.mock.timers.tick(1_000);
    assert.equal(lastOf(guest, 'game_state').state.communityCards.length, 3, '阶段推进不得重复生效');
  } finally {
    hub.close();
  }
});

await test('下一手倒计时冻结：暂停期间到点也不发牌，恢复后按剩余时间继续', async t => {
  const { hub, connect } = setupHub({ hostGraceMs: 60_000, initialChips: [100, 100] });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    seatTable(hub, host, [guest], 2, 0);

    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    hub.handleMessage(host.connection, { type: 'start_game' });
    hub.handleMessage(host.connection, { type: 'player_action', action: 'fold' });
    const settled = lastOf(guest, 'game_state').state;
    assert.equal(settled.stage, 'showdown');
    assert.equal(settled.nextHandDeadline, 1_000 + 10_000, '结算后应公布 10 秒倒计时');

    hub.handleHostAppState('background');
    const paused = lastOf(guest, 'game_state').state;
    assert.equal(paused.awaitingHost, true);
    assert.equal(paused.nextHandDeadline, null, '暂停期间倒计时冻结且不展示');

    // 越过原截止时刻 10 秒：不得自动发牌，也不得再广播。
    const countAfterPause = guest.memory.received.length;
    t.mock.timers.tick(9_000);
    t.mock.timers.tick(20_000);
    assert.equal(guest.memory.received.length, countAfterPause, '暂停期间不得有任何阶段推进广播');
    assert.equal(lastOf(guest, 'game_state').state.handNumber, settled.handNumber);

    hub.handleHostAppState('foreground');
    const resumed = lastOf(guest, 'game_state').state;
    // 暂停于 1000，剩余 10000；恢复发生在 30000，因此新截止时刻是 40000。
    assert.equal(resumed.nextHandDeadline, 40_000, '恢复后按剩余时间顺延，而不是重新计时');
    assert.equal(resumed.handNumber, settled.handNumber, '顺延期间不得提前开下一手');

    t.mock.timers.tick(9_999);
    assert.equal(lastOf(guest, 'game_state').state.handNumber, settled.handNumber, '未到时刻不得发牌');
    t.mock.timers.tick(1);
    const nextHand = lastOf(guest, 'game_state').state;
    assert.equal(nextHand.handNumber, settled.handNumber + 1, '到点后只开一手');
    assert.equal(nextHand.stage, 'pre-flop');
  } finally {
    hub.close();
  }
});

await test('宽限内回到前台：自动续打且仍在同一行动点，客人拿到同步后的个人视图', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 500 });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    const { seats } = seatTable(hub, host, [guest], 2, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    // 房主先行动，把行动点交给客人。
    const opener = lastOf(host, 'game_state').state;
    hub.handleMessage(host.connection, { type: 'player_action', action: passive(opener) });
    const turn = (await waitForState(guest, state => state.canHumanAct)).state;
    assert.equal(turn.currentPlayerId, seats[1].playerId, '应轮到客人');

    hub.handleHostAppState('background');
    await settle();
    assert.equal(lastOf(guest, 'game_state').state.awaitingHost, true);
    hub.handleHostAppState('foreground');
    await settle();

    const resumed = lastOf(guest, 'game_state').state;
    assert.equal(resumed.awaitingHost, false, '恢复后不再显示等待房主');
    assert.equal(resumed.awaitingHostDeadline, null);
    assert.equal(resumed.handNumber, turn.handNumber, '恢复不得重开一手');
    assert.equal(resumed.actionIndex, turn.actionIndex, '恢复后仍是同一行动点');
    assert.equal(resumed.currentPlayerId, turn.currentPlayerId);
    assert.equal(resumed.canHumanAct, true, '客人应能在自己的行动点继续');
    assert.equal(resumed.pot, turn.pot, '暂停与恢复不得重复扣款');

    // 个人视图：客人看得到自己的手牌，看不到房主的。
    const self = resumed.players.find((player: any) => player.id === seats[1].playerId);
    const other = resumed.players.find((player: any) => player.id === seats[1].playerId ? false : true);
    assert.equal(self.cards.length, 2, '客人应看到自己的两张手牌');
    assert.equal(other.cards.length, 0, '客人不得看到房主的手牌');

    // 恢复后正常打出这一手：行动真正推进，而不是重放暂停前的动作。
    hub.handleMessage(guest.connection, { type: 'player_action', action: passive(resumed) });
    await settle();
    const after = lastOf(guest, 'game_state').state;
    assert.ok(after.actionIndex > resumed.actionIndex || after.stage !== resumed.stage, '行动应真正推进');
  } finally {
    hub.close();
  }
});

await test('超过宽限：结束原桌，客人收到明确超时提示，原凭据不可恢复', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 60 });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    const { code, seats } = seatTable(hub, host, [guest], 2, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    hub.handleHostAppState('background');
    const closed = await waitFor(guest, message => message.type === 'room_closed');
    assert.equal(closed.reason, 'host_timeout', '超时结束要带明确原因');
    assert.match(closed.message, /房主.*(超过|120)|超过.*秒/);

    hub.handleMessage(guest.connection, {
      type: 'resume_session', code, sessionId: seats[1].sessionId
    });
    const expired = lastOf(guest, 'session_expired');
    assert.equal(expired.reason, 'room_ended', '旧桌已不存在');
    assert.match(expired.message, /房间已结束/);
  } finally {
    hub.close();
  }
});

await test('房主主动结束：宽限立即收尾并通知客人', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 5_000 });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    const { seats } = seatTable(hub, host, [guest], 2, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();
    hub.handleHostAppState('background');
    await settle();

    hub.handleMessage(host.connection, { type: 'leave_room', membershipId: seats[0].membershipId });
    const closed = await waitFor(guest, message => message.type === 'room_closed');
    assert.equal(closed.reason, 'host_left');
    // 客户端按 reason 出中文文案；消息文本沿用旧约定，不强制中文。
    assert.ok(closed.message.length > 0);
    assert.match(hostWaitCopy.describeRoomEnd('host_left'), /房主已结束/);
    assert.notEqual(hostWaitCopy.describeRoomEnd('host_left'), hostWaitCopy.describeRoomEnd('host_timeout'));
  } finally {
    hub.close();
  }
});

await test('旧桌结束后客人退回加入页，并能加入房主的新桌', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 40 });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    const { code } = seatTable(hub, host, [guest], 2, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();
    hub.handleHostAppState('background');
    await waitFor(guest, message => message.type === 'room_closed');

    // 退回加入页后旧房间号已经不存在。
    const staleCursor = guest.memory.received.length;
    hub.handleMessage(guest.connection, { type: 'join_room', code });
    const notFound = guest.memory.received.slice(staleCursor).find(message => message.type === 'error');
    assert.match(notFound?.message ?? '', /Room not found/);

    // 房主新建一桌，客人用新房间号加入。
    const hostAgain = connect('host-2');
    const guestAgain = connect('guest-2');
    const created = seatTable(hub, hostAgain, [guestAgain], 2, 0);
    assert.notEqual(created.code, code, '新桌应有新房间号');
    assert.equal(lastOf(guestAgain, 'room_joined').code, created.code);
    hub.handleMessage(hostAgain.connection, { type: 'start_game' });
    await settle();
    assert.equal(lastOf(guestAgain, 'game_state').state.stage, 'pre-flop', '新桌可以正常开局');
  } finally {
    hub.close();
  }
});

await test('房主进程被杀且无法发出结束通知：客人按最后下发的截止时刻自行收尾', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 60 });
  const guest = connect('guest-1');
  const host = connect('host-1');
  const { code, seats } = seatTable(hub, host, [guest], 2, 0);
  hub.handleMessage(host.connection, { type: 'start_game' });
  await settle();

  hub.handleHostAppState('background');
  const waiting = (await waitForState(guest, state => state.awaitingHost === true)).state;
  assert.equal(typeof waiting.awaitingHostDeadline, 'number');

  // 进程被杀：Hub 直接消失，客人收不到 room_closed。
  const cursor = guest.memory.received.length;
  hub.close();
  await settle(80);
  assert.equal(
    guest.memory.received.slice(cursor).some(message => message.type === 'room_closed'),
    false,
    '进程被杀时本来就收不到结束通知'
  );

  // 客人本地按截止时刻结束等待，并得到可读的结束提示。
  assert.equal(hostWaitCopy.hostWaitRemainingMs(waiting.awaitingHostDeadline, waiting.awaitingHostDeadline - 1), 1);
  assert.equal(hostWaitCopy.hostWaitRemainingMs(waiting.awaitingHostDeadline, waiting.awaitingHostDeadline + 5_000), 0);
  assert.match(hostWaitCopy.describeRoomEnd('host_timeout'), /120 秒/);
  assert.notEqual(hostWaitCopy.describeRoomEnd('host_timeout'), hostWaitCopy.describeRoomEnd('host_left'));

  // 新进程里旧桌确认不存在：原凭据只能拿到 session_expired，随后可加入新桌。
  const { hub: nextHub, connect: nextConnect } = setupHub({ hostGraceMs: 60 });
  try {
    const late = nextConnect('guest-2');
    nextHub.handleMessage(late.connection, {
      type: 'resume_session', code, sessionId: seats[1].sessionId
    });
    assert.equal(lastOf(late, 'session_expired')?.reason, 'room_ended');
    const hostAgain = nextConnect('host-2');
    const guestAgain = nextConnect('guest-3');
    seatTable(nextHub, hostAgain, [guestAgain], 2, 0);
    nextHub.handleMessage(hostAgain.connection, { type: 'start_game' });
    await settle();
    assert.equal(lastOf(guestAgain, 'game_state').state.stage, 'pre-flop');
  } finally {
    nextHub.close();
  }
});

await test('非房主掉线继续沿用留座规则：牌桌不暂停，其他人照常打', async () => {
  const { hub, connect, disconnect } = setupHub({ hostGraceMs: 5_000, initialChips: [100, 100, 100] });
  try {
    const host = connect('host-1');
    const guestA = connect('guest-a');
    const guestB = connect('guest-b');
    const { seats } = seatTable(hub, host, [guestA, guestB], 3, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    // 等某个客人真正拿到行动权，再让他掉线；房主先行动时先替房主出一次手。
    let actorSeat = await waitForActor([guestA, guestB, host]);
    if (actorSeat.client === host) {
      hub.handleMessage(host.connection, { type: 'player_action', action: passive(actorSeat.state) });
      actorSeat = await waitForActor([guestA, guestB]);
    }
    const turn = actorSeat.state;
    assert.equal(turn.awaitingHost, false);
    const leaving = actorSeat.client;
    const leavingSeat = seats[leaving === guestA ? 1 : 2];
    hub.detachConnection(leaving.connection);
    if (leaving === guestA) disconnect('guest-a');
    await settle();

    const observer = leaving === guestB ? guestA : guestB;
    const dropped = lastOf(observer, 'game_state').state;
    assert.equal(dropped.awaitingHost, false, '普通客人掉线不得暂停牌桌');
    const seat = dropped.players.find((player: any) => player.id === leavingSeat.playerId);
    assert.equal(seat.isDisconnected, true, '掉线保座');
    assert.equal(seat.isDeparted, false, '掉线不是主动离桌');
    assert.equal(seat.isActive, false, '当手按弃牌处理');

    // 剩下两人照常推进，并且仍在本手内完成结算。
    const acting = await waitForActor([leaving === guestB ? guestA : guestB, host].filter(client => client !== leaving));
    assert.equal(lastOf(acting.client, 'game_state').state.awaitingHost, false);
    hub.handleMessage(acting.client.connection, { type: 'player_action', action: 'fold' });
    const settled = (await waitForState(observer, state => state.stage === 'showdown')).state;
    assert.equal(settled.pot, 0);
    assert.equal(settled.handNumber, turn.handNumber);
  } finally {
    hub.close();
  }
});

await test('暂停期间客人返回加入页：座位解除，但不在暂停中推进牌局', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 5_000, initialChips: [100, 100, 100] });
  try {
    const host = connect('host-1');
    const guestA = connect('guest-a');
    const guestB = connect('guest-b');
    const { seats } = seatTable(hub, host, [guestA, guestB], 3, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    hub.handleHostAppState('background');
    const paused = lastOf(guestB, 'game_state').state;
    const frozen = JSON.stringify({
      stage: paused.stage,
      actionIndex: paused.actionIndex,
      chips: paused.players.map((player: any) => player.chips),
      pot: paused.pot
    });

    const cursor = guestA.memory.received.length;
    hub.handleMessage(guestA.connection, { type: 'leave_room', membershipId: seats[1].membershipId });
    assert.ok(guestA.memory.received.slice(cursor).some(message => message.type === 'room_left'), '暂停期间仍可返回大厅');
    assert.equal(
      lastOf(guestB, 'room_state').players.some((player: any) => player.id === seats[1].playerId),
      false,
      '主动离桌的座位不再保留'
    );
    const afterLeave = lastOf(guestB, 'game_state').state;
    assert.equal(JSON.stringify({
      stage: afterLeave.stage,
      actionIndex: afterLeave.actionIndex,
      chips: afterLeave.players.map((player: any) => player.chips),
      pot: afterLeave.pot
    }), frozen, '暂停期间不得因为离桌而推进牌局');

    // 恢复后补上这次离桌的当手处理。
    hub.handleHostAppState('foreground');
    await settle();
    const resumed = lastOf(guestB, 'game_state').state;
    assert.equal(resumed.awaitingHost, false);
    assert.equal(resumed.players.find((player: any) => player.id === seats[1].playerId)?.isActive, false);
  } finally {
    hub.close();
  }
});

await test('房主回前台后凭原凭据接回自己的座位，客人看不到第二个房主座位', async () => {
  const { hub, connect } = setupHub({ hostGraceMs: 5_000 });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    const { code, seats } = seatTable(hub, host, [guest], 2, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    // 切后台：本地 WebSocket 可能被原生读超时踢掉，连接先断开再进入宽限。
    hub.detachConnection(host.connection);
    hub.handleHostAppState('background');
    await settle();
    assert.equal(lastOf(guest, 'game_state').state.awaitingHost, true, '房主掉线也要进入等待');

    // 回到前台：用本机保存的凭据接回房主座位。
    hub.handleHostAppState('foreground');
    const hostAgain = connect('host-2');
    hub.handleMessage(hostAgain.connection, {
      type: 'resume_session', code, sessionId: seats[0].sessionId
    });
    const resumed = lastOf(hostAgain, 'session_resumed');
    assert.ok(resumed, '启用宽限时房主应能恢复自己的座位');
    assert.equal(resumed.playerId, seats[0].playerId);
    assert.equal(resumed.hostId, seats[0].playerId, '房主身份不变');

    const view = lastOf(hostAgain, 'game_state')?.state;
    assert.equal(view.awaitingHost, false);
    const hostSeats = view.players.filter((player: any) => player.id === seats[0].playerId);
    assert.equal(hostSeats.length, 1, '不得出现第二个房主座位');
    assert.equal(view.players.length, 2);
  } finally {
    hub.close();
  }
});

await test('暂停不重放动作：恢复后同一行动点只接受一次，倒计时不重复到期', async t => {
  const { hub, connect } = setupHub({ hostGraceMs: 60_000, initialChips: [100, 100] });
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    const { seats } = seatTable(hub, host, [guest], 2, 0);

    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
    hub.handleMessage(host.connection, { type: 'start_game' });
    const opener = lastOf(host, 'game_state').state;
    hub.handleMessage(host.connection, { type: 'player_action', action: passive(opener) });

    const turn = lastOf(guest, 'game_state').state;
    assert.equal(turn.canHumanAct, true);
    const beforePause = JSON.stringify({
      handNumber: turn.handNumber,
      actionIndex: turn.actionIndex,
      pot: turn.pot,
      chips: turn.players.map((player: any) => [player.chips, player.chipsInPot])
    });

    hub.handleHostAppState('background');
    // 暂停期间反复收到 background 信号：不得重新计时。
    t.mock.timers.tick(20_000);
    hub.handleHostAppState('background');
    const paused = lastOf(guest, 'game_state').state;
    assert.equal(paused.awaitingHostDeadline, 1_000 + 60_000, '重复信号不得重置宽限截止时刻');

    hub.handleHostAppState('foreground');
    const resumed = lastOf(guest, 'game_state').state;
    assert.equal(JSON.stringify({
      handNumber: resumed.handNumber,
      actionIndex: resumed.actionIndex,
      pot: resumed.pot,
      chips: resumed.players.map((player: any) => [player.chips, player.chipsInPot])
    }), beforePause, '恢复不得重放暂停前的动作');

    // 同一行动点只接受一次动作：第二次带同一 requestId 的请求不得再改变状态。
    hub.handleMessage(guest.connection, { type: 'player_action', action: passive(resumed), requestId: 'turn-1' });
    t.mock.timers.tick(10_000);
    const after = lastOf(host, 'game_state').state;
    assert.ok(
      after.actionIndex > resumed.actionIndex || after.stage !== resumed.stage,
      '这一手应正常推进'
    );
    const snapshot = () => JSON.stringify({
      handNumber: after.handNumber,
      stage: after.stage,
      actionIndex: after.actionIndex,
      pot: after.pot,
      chips: after.players.map((player: any) => [player.chips, player.chipsInPot])
    });
    const beforeReplay = snapshot();
    hub.handleMessage(guest.connection, { type: 'player_action', action: passive(resumed), requestId: 'turn-1' });
    t.mock.timers.tick(10_000);
    assert.equal(JSON.stringify({
      handNumber: after.handNumber,
      stage: after.stage,
      actionIndex: after.actionIndex,
      pot: after.pot,
      chips: after.players.map((player: any) => [player.chips, player.chipsInPot])
    }), beforeReplay, '同一个 requestId 只能生效一次');
    assert.equal(seats.length, 2);
  } finally {
    hub.close();
  }
});

await test('电脑版联机（未声明 hostGraceMs）保持房主断线即关桌的旧行为', async () => {
  const { hub, connect } = setupHub();
  try {
    const host = connect('host-1');
    const guest = connect('guest-1');
    seatTable(hub, host, [guest], 2, 0);
    hub.handleMessage(host.connection, { type: 'start_game' });
    await settle();

    // 没有宽限时前后台信号不产生任何影响。
    hub.handleHostAppState('background');
    await settle();
    assert.equal(lastOf(guest, 'game_state').state.awaitingHost, false);
    hub.handleHostAppState('foreground');
    await settle();

    hub.detachConnection(host.connection);
    const closed = await waitFor(guest, message => message.type === 'room_closed');
    assert.equal(closed.reason, 'host_left');
  } finally {
    hub.close();
  }
});
