import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { AIDecisionService } from '../src/app/ai/engine/AIDecisionService';
import { OpponentMemory, type OpponentMemoryEvent, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 房间级对手记忆的作用域。
 *
 * 覆盖：同房间跨手累积、不同房间互不共享、新建房间从空记忆开始，
 * 以及开局后配置锁定。记录口径（只有写入公开行动日志的行动才计数）
 * 的单元级断言在 `publicActionMemory.test.ts`。
 */

type MemoryRead = {
  source: OpponentMemory;
  writeCount: number;
  snapshot: OpponentMemorySnapshot;
};

type SearchProbe = {
  hostName: string | undefined;
  currentHand: number | undefined;
  read: MemoryRead | undefined;
  snapshot: OpponentMemorySnapshot;
};

const writes = new Map<OpponentMemory, OpponentMemoryEvent[]>();
const reads = new Map<OpponentMemory, MemoryRead[]>();
const readBySnapshot = new WeakMap<OpponentMemorySnapshot, MemoryRead>();
const probes: SearchProbe[] = [];
const originalRecord = OpponentMemory.prototype.record;
const originalGetSnapshot = OpponentMemory.prototype.getSnapshot;
const originalPlus = AIDecisionService.prototype.decideTalibusPlusAction;

OpponentMemory.prototype.record = function (event) {
  const recorded = originalRecord.call(this, event);
  if (recorded) {
    const events = writes.get(this) ?? [];
    events.push({ ...event, validActions: [...event.validActions] });
    writes.set(this, events);
  }
  return recorded;
};

OpponentMemory.prototype.getSnapshot = function () {
  const snapshot = originalGetSnapshot.call(this);
  const read = {
    source: this,
    writeCount: writes.get(this)?.length ?? 0,
    snapshot: structuredClone(snapshot)
  };
  const history = reads.get(this) ?? [];
  history.push(read);
  reads.set(this, history);
  readBySnapshot.set(snapshot, read);
  return snapshot;
};

AIDecisionService.prototype.decideTalibusPlusAction = function (snapshot, playerId, validActions, options) {
  const memory = options.opponentMemory;
  if (memory) {
    probes.push({
      // 每桌只有一位真人，重建时换昵称，用决策输入识别所属房间。
      hostName: snapshot.players.find(player => !player.isAI)?.name,
      currentHand: options.currentHand,
      read: readBySnapshot.get(memory),
      snapshot: structuredClone(memory)
    });
  }
  return originalPlus.call(this, snapshot, playerId, validActions, options);
};

const poker = await startWsGame({
  stageTransitionDelayMs: 5,
  talibus: {
    infer: async input => {
      const output = new Float32Array(13);
      output[input.actionMask[1] ? 1 : input.actionMask[2] ? 2 : 0] = 1;
      return output;
    },
    random: () => 0.5
  },
  talibusSearch: {
    rounds: 1,
    minSamples: 1,
    batchSize: 1,
    advantageThreshold: 1_000,
    batchWinRatio: 0.625,
    timeLimitMs: 2_000
  }
});

function getRoomProbes(hostName: string) {
  const roomProbes = probes.filter(probe => probe.hostName === hostName);
  assert.ok(roomProbes.length > 0, `${hostName} 应有带记忆的搜索`);
  const source = roomProbes[0].read?.source;
  assert.ok(source, `${hostName} 的搜索应收到可追溯的记忆快照`);
  for (const probe of roomProbes) {
    assert.equal(probe.read?.source, source, `${hostName} 应始终从同一个记忆实例读取`);
    assert.deepEqual(probe.snapshot, probe.read.snapshot, `${hostName} 搜索收到的观察应与读取时一致`);
  }
  return { source, probes: roomProbes };
}

function assertRoomReads(hostName: string, source: OpponentMemory, handCount: number) {
  const events = writes.get(source) ?? [];
  const history = reads.get(source) ?? [];
  assert.deepEqual([...new Set(events.map(event => event.hand))],
    Array.from({ length: handCount }, (_, index) => index + 1), `${hostName} 的观察应从第 1 手开始`);

  // 按读取时点重放本实例自己的写入，逐条比较内容和次数。不同房间的 Bot ID 和手号可以相同。
  const expected = new OpponentMemory();
  const playerIds = new Set<number>();
  let processed = 0;
  let lastRecordedHand = 0;
  for (const [index, read] of history.entries()) {
    for (const event of events.slice(processed, read.writeCount)) {
      originalRecord.call(expected, event);
      playerIds.add(event.playerId);
      lastRecordedHand = Math.max(lastRecordedHand, event.hand);
    }
    processed = read.writeCount;
    assert.equal(read.snapshot.lastRecordedHand, lastRecordedHand, `${hostName} 第 ${index + 1} 份快照的手号`);
    assert.deepEqual(
      read.snapshot.players,
      [...playerIds].sort((left, right) => left - right).map(id => expected.getPlayerStats(id)),
      `${hostName} 第 ${index + 1} 份快照应恰好包含此前写入本房间的观察`
    );
  }
}

async function playHands(client: GameClient, target: number) {
  const hands = new Set<number>();
  let sentTurn: string | undefined;
  for (let step = 0; step < 900 && hands.size < target; step++) {
    await sleep(5);
    const state = client.latestState();
    if (!state) continue;
    if (state.stage === 'showdown') {
      if (!hands.has(state.handNumber)) {
        hands.add(state.handNumber);
        if (hands.size >= target) break;
        const after = client.messages.length;
        client.send({ type: 'start_game', handNumber: state.handNumber });
        await client.waitFor(
          message => message.type === 'game_state' && message.state.handNumber > state.handNumber,
          after
        );
        sentTurn = undefined;
      }
      continue;
    }
    const turn = `${state.handNumber}:${state.stage}:${state.currentPlayerId}`;
    if (state.canHumanAct && turn !== sentTurn) {
      client.send({
        type: 'player_action',
        action: state.humanValidActions.includes('check') ? 'check' : 'call'
      });
      sentTurn = turn;
    }
  }
  return hands.size;
}

async function createMemoryRoom(client: GameClient, hostName: string) {
  const after = client.messages.length;
  client.send({ type: 'set_name', name: hostName });
  client.send({
    type: 'create_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const joined = await client.waitFor(message => message.type === 'room_joined', after);
  assert.deepEqual(joined.memorySeats, [true, false]);
  return joined;
}

async function startRoom(client: GameClient, code: string) {
  const after = client.messages.length;
  client.send({ type: 'start_game' });
  const opening = await client.waitFor(message => message.type === 'game_state' && message.code === code, after);
  assert.deepEqual(
    opening.state.players.filter((player: { isAI: boolean }) => player.isAI)
      .map((player: { id: number; memoryEnabled: boolean }) => [player.id, player.memoryEnabled]),
    [[-1, true], [-2, false]],
    '各房间复用相同的电脑玩家 ID，只有第一个电脑座位开启记忆'
  );
}

try {
  const hostA = await GameClient.connect(poker.url);
  const roomA = await createMemoryRoom(hostA, '原房间 A');
  await startRoom(hostA, roomA.code);
  assert.equal(await playHands(hostA, 2), 2, '房间 A 打满两手');

  const repeatAt = hostA.messages.length;
  hostA.send({ type: 'player_action', action: 'check' });
  hostA.send({ type: 'player_action', action: 'check' });
  await sleep(30);
  assert.equal(
    hostA.messages.slice(repeatAt).filter(message => message.type === 'game_state').length,
    0,
    '摊牌后的重复行动不会推进牌桌'
  );

  const hostB = await GameClient.connect(poker.url);
  const roomB = await createMemoryRoom(hostB, '独立房间 B');
  assert.notEqual(roomB.code, roomA.code, '新房间使用自己的房间号');
  await startRoom(hostB, roomB.code);
  assert.equal(await playHands(hostB, 1), 1, '房间 B 也能正常推进');

  const reconfigAt = hostB.messages.length;
  hostB.send({
    type: 'configure_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [false, true]
  });
  const reconfig = await hostB.waitFor(message => message.type === 'error', reconfigAt);
  assert.match(reconfig.message, /对手记忆保持不变/, '开局后不能修改记忆开关');
  assert.deepEqual(hostB.latestState().memorySeats, [true, false]);
  assert.deepEqual(hostA.latestState().memorySeats, [true, false]);

  hostA.send({ type: 'leave_room', membershipId: roomA.membershipId });
  await hostA.waitFor(message => message.type === 'room_left');
  const rebuilt = await createMemoryRoom(hostA, '重建房间');
  assert.notEqual(rebuilt.membershipId, roomA.membershipId, '重建房间使用新的入座身份');
  await startRoom(hostA, rebuilt.code);
  assert.equal(await playHands(hostA, 1), 1, '重建房间也能正常推进');

  const a = getRoomProbes('原房间 A');
  const b = getRoomProbes('独立房间 B');
  const reopened = getRoomProbes('重建房间');
  assert.equal(new Set([a.source, b.source, reopened.source]).size, 3, '三个房间应使用独立的记忆实例');

  // 要看到第二手已有新观察之后，第一手的观察仍然留在同一份搜索快照。
  assert.ok(a.probes.some(({ currentHand, snapshot }) => {
    if (currentHand !== 2 || snapshot.lastRecordedHand !== 2) return false;
    return snapshot.players.some(player => [player.preflop, player.postflop].some(phase =>
      [...phase.pressure.observations, ...phase.aggression.observations].some(observation => observation.hand === 1)
    ));
  }), '房间 A 的第二手写入新观察后，搜索仍应读到第一手的观察');

  for (const [hostName, room] of [['独立房间 B', b], ['重建房间', reopened]] as const) {
    assert.ok(room.probes.every(probe => probe.currentHand === 1), `${hostName} 的搜索手号应从 1 开始`);
    assertRoomReads(hostName, room.source, 1);
  }
  assertRoomReads('原房间 A', a.source, 2);

  console.log('PASS 房间级记忆：同房跨手累积，独立与重建房间的所有快照只含本房间写入的观察');
} finally {
  try {
    await poker.close();
  } finally {
    AIDecisionService.prototype.decideTalibusPlusAction = originalPlus;
    OpponentMemory.prototype.getSnapshot = originalGetSnapshot;
    OpponentMemory.prototype.record = originalRecord;
  }
}
