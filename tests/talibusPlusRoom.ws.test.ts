import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 联机 Talibus+ 的座位配置与锁定语义。
 *
 * 真实 WebSocket 覆盖：混合档位、「全部设为」、移除并新增座位、
 * 从 Talibus+ 切走再切回、非房主修改、开局后修改，以及服务端对
 * 缺省/非法/非 Talibus+ 记忆设置的归一化。
 */
const poker = await startWsGame({
  stageTransitionDelayMs: 5,
  talibus: { infer: async () => { const output = new Float32Array(13); output[2] = 1; return output; } }
});

try {
  const host = await GameClient.connect(poker.url);
  const guest = await GameClient.connect(poker.url);

  host.send({
    type: 'create_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus', 'talibus-plus'],
    memorySeats: [true, true, false]
  });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  // 非 Talibus+ 座位的 true 被归一化为关闭。
  assert.deepEqual(joined.botProfiles, ['talibus-plus', 'talibus', 'talibus-plus']);
  assert.deepEqual(joined.memorySeats, [true, false, false]);

  const opening = await host.waitFor(message => message.type === 'room_state');
  assert.deepEqual(opening.memorySeats, [true, false, false]);
  assert.deepEqual(
    opening.players.filter((player: any) => player.isAI).map((player: any) => [
      player.name, player.botProfile, player.memoryEnabled
    ]),
    [['Bot 1', 'talibus-plus', true], ['Bot 2', 'talibus', false], ['Bot 3', 'talibus-plus', false]]
  );

  guest.send({ type: 'join_room', code: joined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(guestJoined.memorySeats, [true, false, false], '非房主入座时看到同一份配置');
  const guestRoom = await guest.waitFor(message => message.type === 'room_state');
  assert.equal(guestRoom.memorySeats[0], true);

  // 缺省与非法开关：短数组按关闭补齐，非布尔值视为关闭。
  const beforeFallback = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, 'yes']
  });
  const fallback = await host.waitFor(message => message.type === 'room_state', beforeFallback);
  assert.deepEqual(fallback.memorySeats, [true, false, false], '非法与缺失的开关按关闭归一化');

  // 省略整个 memorySeats 字段：按规则第 8 节第 12 条的「缺省关闭」处理，
  // 不能静默保留上一次的开关。
  const beforeOmit = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus']
  });
  const omitted = await host.waitFor(message => message.type === 'room_state', beforeOmit);
  assert.deepEqual(omitted.memorySeats, [false, false, false], '省略 memorySeats 等价于全部关闭');

  // 恢复一个有观察价值的配置继续后续用例。
  const beforeRestore = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, false, false]
  });
  await host.waitFor(message => message.type === 'room_state' && message.memorySeats[0] === true, beforeRestore);

  // 真正增加并移除电脑座位：开关随档位数组重建，新增座位默认关闭，位置不错位。
  // 房主 + 1 位客人时，5 座最多 3 个电脑。
  const beforeGrow = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const grown = await host.waitFor(message => message.type === 'room_state', beforeGrow);
  assert.deepEqual(grown.memorySeats, [true, false, false], '新增的 Talibus+ 座位默认关闭记忆');
  assert.deepEqual(
    grown.players.filter((player: any) => player.isAI).map((player: any) => player.memoryEnabled),
    [true, false, false]
  );

  const beforeShrink = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 2,
    botProfiles: ['talibus-plus', 'talibus-plus'],
    memorySeats: [true, false, false]
  });
  const shrunk = await host.waitFor(message => message.type === 'room_state', beforeShrink);
  assert.equal(shrunk.players.filter((player: any) => player.isAI).length, 2, '移除座位后电脑数量减少');
  assert.deepEqual(shrunk.memorySeats, [true, false], '移除座位后开关数组随之收缩且不串位');

  // 移除后再加回来：新座位仍然默认关闭。
  const beforeRegrow = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, false]
  });
  const regrown = await host.waitFor(message => message.type === 'room_state', beforeRegrow);
  assert.deepEqual(regrown.memorySeats, [true, false, false], '移除再加回的新座位默认关闭');

  // 从 Talibus+ 切走时该座位的记忆被清除；再切回时保持关闭。
  const beforeSwitch = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'jax', 'talibus-plus'],
    memorySeats: [false, true, false]
  });
  const switched = await host.waitFor(message => message.type === 'room_state', beforeSwitch);
  assert.deepEqual(switched.memorySeats, [false, false, false], '改档为非 Talibus+ 后记忆关闭');

  const beforeBack = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [false, false, false]
  });
  const switchedBack = await host.waitFor(message => message.type === 'room_state', beforeBack);
  assert.deepEqual(
    switchedBack.players.filter((player: any) => player.isAI).map((player: any) => player.memoryEnabled),
    [false, false, false],
    '切回 Talibus+ 后记忆仍为关闭'
  );

  // 普通玩家不能修改配置。
  const guestBefore = guest.messages.length;
  guest.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['simple', 'simple', 'simple'],
    memorySeats: [true, true, true]
  });
  const rejected = await guest.waitFor(message => message.type === 'error', guestBefore);
  assert.match(rejected.message, /Only host can configure room/);
  assert.equal(guest.latestState(), undefined);

  // 「全部设为」也能选 Talibus+。
  const beforeAll = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, false, true]
  });
  const allPlus = await host.waitFor(message => message.type === 'room_state', beforeAll);
  assert.deepEqual(allPlus.memorySeats, [true, false, true]);

  // 开局后档位与记忆开关一并锁定。
  host.send({ type: 'start_game' });
  const started = await host.waitFor(message => message.type === 'game_state');
  assert.deepEqual(started.memorySeats, [true, false, true]);
  assert.deepEqual(started.botProfiles, ['talibus-plus', 'talibus-plus', 'talibus-plus']);

  const lockAt = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [false, false, false]
  });
  const lockedMemory = await host.waitFor(message => message.type === 'error', lockAt);
  assert.match(lockedMemory.message, /对手记忆保持不变/);

  const profileLockAt = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus', 'talibus', 'talibus'],
    memorySeats: [true, false, true]
  });
  const lockedProfile = await host.waitFor(message => message.type === 'error', profileLockAt);
  assert.match(lockedProfile.message, /档位保持不变/);

  // 重复送同一状态不算修改，不报错也不改变任何座位。
  const repeatAt = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, false, true]
  });
  await host.waitFor(message => message.type === 'room_state' && message.memorySeats[2] === true, repeatAt);
  assert.equal(host.messages.slice(repeatAt).some(message => message.type === 'error'), false);

  console.log('PASS 联机 Talibus+ 座位配置：混合档位、归一化、改档、槽位对齐、权限与开局后锁定');
} finally {
  await poker.close();
}
