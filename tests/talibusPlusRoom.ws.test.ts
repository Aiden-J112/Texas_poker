import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

/**
 * 联机档位配置与锁定语义（#57）。
 *
 * 真实 WebSocket 覆盖：混合档位、「全部设为」、移除并新增座位、
 * 缺省与非法值的归一化、旧客户端 ID 与旧记忆开关的别名解析，
 * 非房主修改，以及开局后档位锁定。
 */
const poker = await startWsGame({
  stageTransitionDelayMs: 5,
  talibus: { infer: async () => { const output = new Float32Array(13); output[2] = 1; return output; } }
});

try {
  const host = await GameClient.connect(poker.url);
  const guest = await GameClient.connect(poker.url);

  // 旧客户端送旧 ID + 旧记忆开关：talibus-plus + true 必须升级成 Max，不能静默降级。
  host.send({
    type: 'create_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus', 'talibus-plus'],
    memorySeats: [true, true, false]
  });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(joined.botProfiles, ['max', 'high', 'xhigh'], '旧 ID 与旧记忆开关解析成新档位');
  assert.equal('memorySeats' in joined, false, '协议不再下发 memorySeats');

  const opening = await host.waitFor(message => message.type === 'room_state');
  assert.equal('memorySeats' in opening, false);
  assert.deepEqual(
    opening.players.filter((player: any) => player.isAI).map((player: any) => [player.name, player.botProfile]),
    [['Bot 1', 'max'], ['Bot 2', 'high'], ['Bot 3', 'xhigh']]
  );
  assert.equal(
    opening.players.filter((player: any) => player.isAI).some((player: any) => 'memoryEnabled' in player),
    false,
    '座位不再单列记忆开关，记忆由 Max 档位表达'
  );

  guest.send({ type: 'join_room', code: joined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(guestJoined.botProfiles, ['max', 'high', 'xhigh'], '非房主入座时看到同一份档位');
  const guestRoom = await guest.waitFor(message => message.type === 'room_state');
  assert.equal('memorySeats' in guestRoom, false);

  // 缺省槽位用大厅默认 Xhigh，非法显式值回退到最低档 Low。
  const beforeFallback = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['bogus']
  });
  const fallback = await host.waitFor(message => message.type === 'room_state', beforeFallback);
  assert.deepEqual(fallback.botProfiles, ['low', 'xhigh', 'xhigh'], '非法值回退 Low，缺省槽位用 Xhigh');

  // 省略 botProfiles：沿用上一次的档位，不做隐式重置。
  const beforeOmit = host.messages.length;
  host.send({ type: 'configure_room', seatCount: 5, botCount: 3 });
  const omitted = await host.waitFor(message => message.type === 'room_state', beforeOmit);
  assert.deepEqual(omitted.botProfiles, ['low', 'xhigh', 'xhigh'], '省略档位时沿用原配置');

  // 缩座：档位数组随电脑数量收缩，不串位。
  const beforeShrink = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 2,
    botProfiles: ['max', 'xhigh', 'high']
  });
  const shrunk = await host.waitFor(message => message.type === 'room_state', beforeShrink);
  assert.equal(shrunk.players.filter((player: any) => player.isAI).length, 2, '移除座位后电脑数量减少');
  assert.deepEqual(shrunk.botProfiles, ['max', 'xhigh'], '档位数组随缩座收缩且不串位');

  // 加回座位：新座位用默认 Xhigh。
  const beforeRegrow = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['max', 'xhigh']
  });
  const regrown = await host.waitFor(message => message.type === 'room_state', beforeRegrow);
  assert.deepEqual(regrown.botProfiles, ['max', 'xhigh', 'xhigh'], '新座位默认 Xhigh');

  // 「全部设为」也支持 Max。
  const beforeAll = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['max', 'max', 'max']
  });
  const allMax = await host.waitFor(message => message.type === 'room_state', beforeAll);
  assert.deepEqual(allMax.botProfiles, ['max', 'max', 'max']);

  // 普通玩家不能修改配置。
  const guestBefore = guest.messages.length;
  guest.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['low', 'low', 'low']
  });
  const rejected = await guest.waitFor(message => message.type === 'error', guestBefore);
  assert.match(rejected.message, /Only host can configure room/);
  assert.equal(guest.latestState(), undefined);

  // 开局后档位锁定。
  host.send({ type: 'start_game' });
  const started = await host.waitFor(message => message.type === 'game_state');
  assert.deepEqual(started.botProfiles, ['max', 'max', 'max']);
  assert.equal('memorySeats' in started, false);

  const lockAt = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['xhigh', 'xhigh', 'xhigh']
  });
  const locked = await host.waitFor(message => message.type === 'error', lockAt);
  assert.match(locked.message, /档位保持不变/);

  // 重复送同一状态不算修改，不报错也不改变任何座位。
  const repeatAt = host.messages.length;
  host.send({
    type: 'configure_room',
    seatCount: 5,
    botCount: 3,
    botProfiles: ['max', 'max', 'max']
  });
  await host.waitFor(
    message => message.type === 'room_state' && message.botProfiles.every((tier: string) => tier === 'max'),
    repeatAt
  );
  assert.equal(host.messages.slice(repeatAt).some(message => message.type === 'error'), false);

  console.log('PASS 联机档位配置：五档、旧值别名、归一化、缩座收敛、权限与开局后锁定');
} finally {
  await poker.close();
}
