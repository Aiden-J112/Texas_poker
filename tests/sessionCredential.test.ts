import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySessionExpiry,
  clearSavedSessionForRoom,
  clearSavedSessionIfMatches,
  describeSupersededSession,
  isSameSession,
  isSessionSuperseded,
  loadSavedSession,
  saveSession
} from '../src/app/online/session';

/**
 * #56 复审 P2：同一设备的多个标签页共享一份本机凭据。
 *
 * 座位凭据每次重连都会轮换，后开的页面换到新凭据后，先前那一页手里的就是旧凭据。
 * 旧页面重连被拒时若无条件删除本机存储，会把另一个页面仍在用的有效凭据一起清掉，
 * 下一次打开邀请就只能重新占一个座位（复现：三个标签页依次打开同一邀请，玩家 ID 2 → 2 → 5）。
 *
 * 因此清除必须带「自己发出的那一份」：只有存储里仍是这一份时才删。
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

test('同一份凭据才算同一次入座', () => {
  assert.equal(isSameSession({ code: 'ABC12', sessionId: 'S1' }, { code: 'ABC12', sessionId: 'S1' }), true);
  assert.equal(
    isSameSession({ code: 'ABC12', sessionId: 'S1' }, { code: 'ABC12', sessionId: 'S2' }),
    false,
    '凭据轮换后是不同的一次入座'
  );
  assert.equal(
    isSameSession({ code: 'ABC12', sessionId: 'S1' }, { code: 'ZZZZZ', sessionId: 'S1' }),
    false,
    '不同房间不能混为一谈'
  );
  assert.equal(isSameSession(null, { code: 'ABC12', sessionId: 'S1' }), false);
  assert.equal(isSameSession({ code: 'ABC12', sessionId: 'S1' }, undefined), false);
});

test('只清除自己发出的凭据，不动另一个页面刚换到的新凭据', () => {
  const data = installStorage();
  // 另一个页面已经用同一座位换到 S2，并写回共享存储。
  saveSession({ code: 'ABC12', playerId: 2, sessionId: 'S2' });
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S1' }), false, '旧页面不能删掉新凭据');
  assert.equal(loadSavedSession()?.sessionId, 'S2', '新凭据必须留在本机，下次打开邀请才能回原座位');
  assert.equal(data.size, 1);
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S2' }), true, '自己的凭据照常清除');
  assert.equal(loadSavedSession(), null);
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S2' }), false, '重复清除不报错');
});

test('另一个房间的凭据同样不能删', () => {
  installStorage();
  saveSession({ code: 'ZZZZZ', playerId: 5, sessionId: 'S9' });
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S1' }), false);
  assert.equal(loadSavedSession()?.code, 'ZZZZZ');
});

test('房间结束时只清这一桌，不动同一设备上另一桌的凭据', () => {
  installStorage();
  // 同一台设备的另一个标签页正在 ZZZZZ 这一桌。
  saveSession({ code: 'ZZZZZ', playerId: 5, sessionId: 'S9' });
  assert.equal(clearSavedSessionForRoom('ABC12'), false, '别的桌结束不该动这一桌');
  assert.equal(loadSavedSession()?.code, 'ZZZZZ', '另一桌的凭据必须留着');
  assert.equal(clearSavedSessionForRoom('ZZZZZ'), true, '本桌结束照常清除');
  assert.equal(loadSavedSession(), null);
  assert.equal(clearSavedSessionForRoom('ZZZZZ'), false, '没有凭据时不报错');
});

test('凭据被另一个页面换走时给出可继续操作的提示', () => {
  assert.equal(isSessionSuperseded({ code: 'ABC12', sessionId: 'S2' }, { code: 'ABC12', sessionId: 'S1' }), true);
  assert.equal(isSessionSuperseded({ code: 'ABC12', sessionId: 'S1' }, { code: 'ABC12', sessionId: 'S1' }), false);
  assert.equal(
    isSessionSuperseded(null, { code: 'ABC12', sessionId: 'S1' }),
    false,
    '本机没有凭据时不是「被换走」，而是真的失效'
  );
  assert.equal(isSessionSuperseded({ code: 'ABC12', sessionId: 'S2' }, null), false);
  const hint = describeSupersededSession('ABC12');
  assert.match(hint, /ABC12/, '提示要带上房间号');
  assert.match(hint, /另一个标签页|另一个页面/, '要说清为什么这里的座位没了');
  assert.match(hint, /加入房间/, '要告诉玩家怎么在这里继续');
  assert.match(hint, /新邀请/, '换桌的出路也要留着');
  assert.doesNotMatch(describeSupersededSession(''), /房间\s*）/, '没有房间号时不留空括号');
});

test('凭据被拒的三种收尾：房间已结束优先于被接管', () => {
  // 桌子没了：无论凭据是否被换过，都按房间结束处理，不能用「另一个标签页」解释。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S2' },
      sent: { code: 'ABC12', sessionId: 'S1' },
      roomEnded: true
    }),
    { kind: 'room-ended' }
  );
  // 座位还在，只是被同一设备的另一页接手了。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S2' },
      sent: { code: 'ABC12', sessionId: 'S1' },
      roomEnded: false
    }),
    { kind: 'superseded' }
  );
  // 凭据真的失效：座位被销毁、被踢，或本机压根没有凭据。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ABC12', sessionId: 'S1' },
      sent: { code: 'ABC12', sessionId: 'S1' },
      roomEnded: false
    }),
    { kind: 'expired' }
  );
  assert.deepEqual(
    classifySessionExpiry({ stored: null, sent: { code: 'ABC12', sessionId: 'S1' }, roomEnded: false }),
    { kind: 'expired' }
  );
  // 另一个房间的凭据不算被本页换走。
  assert.deepEqual(
    classifySessionExpiry({
      stored: { code: 'ZZZZZ', sessionId: 'S9' },
      sent: { code: 'ABC12', sessionId: 'S1' },
      roomEnded: false
    }),
    { kind: 'expired' }
  );
});

test('没有 localStorage 时清除不抛错', () => {
  (globalThis as { localStorage?: unknown }).localStorage = undefined;
  assert.equal(clearSavedSessionIfMatches({ code: 'ABC12', sessionId: 'S1' }), false);
  assert.equal(loadSavedSession(), null);
});
