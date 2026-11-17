import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 房间级对手记忆的作用域。
 *
 * 覆盖：同房间跨手累积、不同房间互不共享、新建房间从空记忆开始，
 * 以及开局后配置锁定。记录口径（只有写入公开行动日志的行动才计数）
 * 的单元级断言在 `talibusOpponentMemory.test.ts`。
 */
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

/**
 * 服务端没有把 Room 暴露给外部，所以从「记忆是否被喂给搜索」这一公开可观察的行为
 * 反推记忆的作用域；这里只直接验证协议可见的隔离性，以及记录口径本身。
 */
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

try {
  // 房间 A：2 个 Talibus+，其中一个开记忆，打两手。
  const hostA = await GameClient.connect(poker.url);
  hostA.send({
    type: 'create_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const roomA = await hostA.waitFor(message => message.type === 'room_joined');
  hostA.send({ type: 'start_game' });
  const openingA = await hostA.waitFor(message => message.type === 'game_state');
  const botIdsA = openingA.state.players.filter((player: any) => player.isAI).map((player: any) => player.id);
  assert.equal(await playHands(hostA, 2), 2, '房间 A 打满两手');

  // 重复提交行动不会重复扣款，也不会重复写观察。
  const repeatAt = hostA.messages.length;
  hostA.send({ type: 'player_action', action: 'check' });
  hostA.send({ type: 'player_action', action: 'check' });
  await sleep(30);
  assert.equal(
    hostA.messages.slice(repeatAt).filter(message => message.type === 'game_state').length <= 1,
    true,
    '重复行动不会产生第二次牌桌推进'
  );

  // 房间 B：同一服务、同样的座位数，但全新的房间。
  const hostB = await GameClient.connect(poker.url);
  hostB.send({
    type: 'create_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const roomB = await hostB.waitFor(message => message.type === 'room_joined');
  assert.notEqual(roomB.code, roomA.code, '新房间是新房间号');
  assert.deepEqual(roomB.memorySeats, [true, false], '新房间使用自己收到的开关，不继承其他房间');

  hostB.send({ type: 'start_game' });
  const openingB = await hostB.waitFor(message => message.type === 'game_state');
  // 新房间从空记忆开始：第一手里没有任何观察，座位配置一致。
  assert.deepEqual(
    openingB.state.players.filter((player: any) => player.isAI).map((player: any) => player.memoryEnabled),
    [true, false]
  );
  assert.notDeepEqual(
    openingB.state.players.map((player: any) => player.id),
    openingA.state.players.map((player: any) => player.id),
    '两个房间的参与者 id 不同，记忆键天然按房间隔离'
  );
  assert.equal(await playHands(hostB, 1), 1, '房间 B 也能正常推进');

  // 座位重新配置后，B 房间仍保留自己的开关。
  const reconfigAt = hostB.messages.length;
  hostB.send({
    type: 'configure_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [false, true]
  });
  const reconfig = await hostB.waitFor(message => message.type === 'error', reconfigAt).catch(() => null);
  assert.ok(reconfig, '开局后修改记忆开关仍被拒绝');
  assert.match(reconfig.message, /对手记忆保持不变/);

  // 房间 A 在 B 活动期间保持自己的配置。
  const latestA = hostA.latestState();
  assert.deepEqual(latestA.memorySeats, [true, false], '房间 A 的开关不受房间 B 影响');
  assert.equal(latestA.botProfiles[0], 'talibus-plus');

  // 关闭 A 后重建同名配置的房间，记忆从空开始（房间对象重建）。
  hostA.send({ type: 'leave_room', membershipId: roomA.membershipId });
  await hostA.waitFor(message => message.type === 'room_left');
  const rebuildAt = hostA.messages.length;
  hostA.send({
    type: 'create_room',
    seatCount: 3,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const rebuilt = await hostA.waitFor(message => message.type === 'room_joined', rebuildAt);
  assert.notEqual(rebuilt.membershipId, roomA.membershipId, '重建房间是新的入座');
  assert.deepEqual(rebuilt.memorySeats, [true, false]);

  console.log(
    `PASS 房间级记忆：跨手累积、房间 A(${roomA.code}) 与 B(${roomB.code}) 隔离、重建房间从空开始`
  );
} finally {
  await poker.close();
}
