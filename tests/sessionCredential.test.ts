import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySessionExpiry,
  clearSavedSessionForRoom,
  clearSavedSessionIfMatches,
  describeStaleSession,
  describeSupersededSession,
  isSameSession,
  isSessionSuperseded,
  loadSavedSession,
  saveSession
} from '../src/app/online/session';

/**
 * #56 复审 P2/P3：同一设备的多个标签页共享一份本机凭据。
 *
 * 座位凭据每次重连都会轮换，后开的页面换到新凭据后，先前那一页手里的就是旧凭据。
 * 旧页面重连被拒时若无条件删除本机存储，会把另一个页面仍在用的有效凭据一起清掉，
 * 下一次打开邀请就只能重新占一个座位（复现：三个标签页依次打开同一邀请，玩家 ID 2 → 2 → 5）。
 *
 * 更隐蔽的一种顺序：新页面已经被服务端接管，但它的新凭据还没写回存储，
 * 旧页面就已经收到拒绝。此时存储里仍是旧凭据——**看起来**像自己的那份失效了，
 * 其实删掉就是删掉对方即将写回的那一份。所以「无法证明座位消失」时一律不删。
 */

/** 用内存版 Storage 代替浏览器 localStorage；Node 没有内置实现。 */
const installStorage = () => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); }
  };
  return data;
};

const HOST_A = 'ws://192.168.1.23:8090/ws';
const HOST_B = 'ws://192.168.1.24:8090/ws';

test('同一份凭据才算同一次入座', () => {
  assert.equal(
    isSameSession({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }, { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }),
    true
  );
  assert.equal(
    isSameSession({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }, { code: 'ABC12', sessionId: 'S2', wsUrl: HOST_A }),
    false,
    '凭据轮换后是不同的一次入座'
  );
  assert.equal(
    isSameSession({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }, { code: 'ZZZZZ', sessionId: 'S1', wsUrl: HOST_A }),
    false,
    '不同房间不能混为一谈'
  );
  assert.equal(
    isSameSession({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }, { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_B }),
    false,
    '不同房主恰好用了同一个房间号，也不是同一次入座'
  );
  assert.equal(isSameSession(null, { code: 'ABC12', sessionId: 'S1' }), false);
  assert.equal(isSameSession({ code: 'ABC12', sessionId: 'S1' }, undefined), false);
});

test('只清除自己发出的凭据，不动另一个页面刚换到的新凭据', () => {
  const data = installStorage();
  // 另一个页面已经用同一座位换到 S2，并写回共享存储。
  saveSession({ code: 'ABC12', playerId: 2, sessionId: 'S2', wsUrl: HOST_A });
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }), false, '旧页面不能删掉新凭据');
  assert.equal(loadSavedSession()?.sessionId, 'S2', '新凭据必须留在本机，下次打开邀请才能回原座位');
  assert.equal(data.size, 1);
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S2', wsUrl: HOST_A }), true, '自己的凭据照常清除');
  assert.equal(loadSavedSession(), null);
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S2', wsUrl: HOST_A }), false, '重复清除不报错');
});

test('另一个房间的凭据同样不能删', () => {
  installStorage();
  saveSession({ code: 'ZZZZZ', playerId: 5, sessionId: 'S9', wsUrl: HOST_A });
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }), false);
  assert.equal(loadSavedSession()?.code, 'ZZZZZ');
});

test('房间结束时只清这一桌，且要认房主地址', () => {
  installStorage();
  // 同一台设备的另一个标签页正在 ZZZZZ 这一桌。
  saveSession({ code: 'ZZZZZ', playerId: 5, sessionId: 'S9', wsUrl: HOST_A });
  assert.equal(clearSavedSessionForRoom({ code: 'ABC12', wsUrl: HOST_A }), false, '别的桌结束不该动这一桌');
  assert.equal(loadSavedSession()?.code, 'ZZZZZ', '另一桌的凭据必须留着');
  // 另一个房主恰好也叫 ABC12：房间号相同但地址不同，不能误删（#56 复审 P3）。
  assert.equal(clearSavedSessionForRoom({ code: 'ZZZZZ', wsUrl: HOST_B }), false, '同房间号不同房主不能删');
  assert.equal(loadSavedSession()?.code, 'ZZZZZ');
  assert.equal(clearSavedSessionForRoom({ code: 'ZZZZZ', wsUrl: HOST_A }), true, '本桌结束照常清除');
  assert.equal(loadSavedSession(), null);
  assert.equal(clearSavedSessionForRoom({ code: 'ZZZZZ', wsUrl: HOST_A }), false, '没有凭据时不报错');
});

test('凭据被另一个页面换走时给出可继续操作的提示', () => {
  assert.equal(
    isSessionSuperseded({ code: 'ABC12', sessionId: 'S2', wsUrl: HOST_A }, { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }),
    true
  );
  assert.equal(
    isSessionSuperseded({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }, { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }),
    false
  );
  assert.equal(
    isSessionSuperseded(null, { code: 'ABC12', sessionId: 'S1' }),
    false,
    '本机没有凭据时不是「被换走」'
  );
  assert.equal(isSessionSuperseded({ code: 'ABC12', sessionId: 'S2' }, null), false);
  // 同房间号不同房主不算被接管。
  assert.equal(
    isSessionSuperseded({ code: 'ABC12', sessionId: 'S2', wsUrl: HOST_B }, { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }),
    false
  );
  const hint = describeSupersededSession('ABC12');
  assert.match(hint, /ABC12/, '提示要带上房间号');
  assert.match(hint, /另一个标签页|另一个页面/, '要说清为什么这里的座位没了');
  assert.match(hint, /加入房间/, '要告诉玩家怎么在这里继续');
  assert.match(hint, /新邀请/, '换桌的出路也要留着');
  assert.doesNotMatch(describeSupersededSession(''), /房间\s*）/, '没有房间号时不留空括号');
});

test('凭据被拒的三种收尾：只有确认房间结束才删', () => {
  // 桌子没了：无论凭据是否被换过，都按房间结束处理，不能用「另一个标签页」解释。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S2', wsUrl: HOST_A },
      sent: { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A },
      roomEnded: true
    }),
    { kind: 'room-ended' }
  );
  // 存储里已是另一页换到的新凭据：座位还在。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S2', wsUrl: HOST_A },
      sent: { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A },
      roomEnded: false
    }),
    { kind: 'superseded' }
  );
  // 存储里仍是本页发出的那份：无法证明座位消失，保留凭据等它收敛（复审 P2 回执延迟顺序）。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A },
      sent: { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A },
      roomEnded: false
    }),
    { kind: 'stale' }
  );
  assert.deepEqual(
    classifySessionExpiry({ stored: null, sent: { code: 'ABC12', sessionId: 'S1' }, roomEnded: false }),
    { kind: 'stale' },
    '本机没有凭据时同样不能据此删别人的'
  );
  // 另一个房主的同号房间不算被本页换走。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S2', wsUrl: HOST_B },
      sent: { code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A },
      roomEnded: false
    }),
    { kind: 'stale' }
  );
});

test('「可能已在别处继续」的提示不把话说死，且可继续操作', () => {
  const hint = describeStaleSession('ABC12');
  assert.match(hint, /ABC12/);
  assert.match(hint, /可能/, '不能断言座位已消失');
  assert.match(hint, /加入房间/);
  assert.match(hint, /新邀请/);
  assert.doesNotMatch(describeStaleSession(''), /房间\s*）/, '没有房间号时不留空括号');
});

test('没有 localStorage 时清除不抛错', () => {
  (globalThis as { localStorage?: unknown }).localStorage = undefined;
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S1', wsUrl: HOST_A }), false);
  assert.equal(clearSavedSessionForRoom({ code: 'ABC12', wsUrl: HOST_A }), false);
  assert.equal(loadSavedSession(), null);
});
