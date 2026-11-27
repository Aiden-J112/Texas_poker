import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INVITE_PARAM,
  buildInviteUrl,
  buildSearchWithoutInvite,
  describeInviteJoinError,
  parseInviteRoomCode,
  type InviteJoinFailure
} from '../src/app/online/invite';

/**
 * #56 邀请链接的验收口径（纯函数层）。
 *
 * 邀请只携带「房主地址 + 房间号」，不携带重连凭据：
 * - 解析要能容忍大小写、多余空白、无关参数与损坏输入；
 * - 生成要能在房主地址已带路径/查询串时仍然正确；
 * - 失败文案要能指向「手动加入或用新邀请」。
 */

test('邀请链接带房间号；普通房主地址不带房间号', () => {
  assert.equal(buildInviteUrl('http://192.168.31.7:8080/', 'ABC12'), 'http://192.168.31.7:8080/?room=ABC12');
  // 房主地址尾部没有斜杠、房间号是小写时也要生成规范链接。
  assert.equal(buildInviteUrl('http://192.168.31.7:8080', 'abc12'), 'http://192.168.31.7:8080/?room=ABC12');
  // 地址为空（没有可分享的房主网页）时不生成链接，避免发出无效邀请。
  assert.equal(buildInviteUrl('', 'ABC12'), '');
  assert.equal(buildInviteUrl('   ', 'ABC12'), '');
  // 没有房间号时退回普通地址：玩家仍可手输房间号加入。
  assert.equal(buildInviteUrl('http://192.168.31.7:8080/', ''), 'http://192.168.31.7:8080/');
});

test('生成邀请链接保留房主地址里的路径，不吞掉已有查询串', () => {
  assert.equal(
    buildInviteUrl('http://192.168.31.7:8080/table/', 'ABC12'),
    'http://192.168.31.7:8080/table/?room=ABC12'
  );
  const withQuery = buildInviteUrl('http://192.168.31.7:8080/?lang=zh', 'ABC12');
  const url = new URL(withQuery);
  assert.equal(url.searchParams.get('lang'), 'zh');
  assert.equal(url.searchParams.get(INVITE_PARAM), 'ABC12');
});

test('解析邀请：大小写、空白与无关参数都能得到规范房间号', () => {
  assert.equal(parseInviteRoomCode('?room=ABC12'), 'ABC12');
  assert.equal(parseInviteRoomCode('?room=abc12'), 'ABC12');
  assert.equal(parseInviteRoomCode('?room=%20abc12%20'), 'ABC12');
  assert.equal(parseInviteRoomCode('?foo=1&room=abc12&bar=2'), 'ABC12');
  // 完整地址也走同一条解析，便于在浏览器地址栏外复用。
  assert.equal(parseInviteRoomCode('http://192.168.31.7:8080/?room=abc12'), 'ABC12');
});

test('没有邀请或邀请损坏时返回 null，不猜房间号', () => {
  for (const input of ['', '?', '?foo=1', '?room=', '?room=%20%20', null, undefined]) {
    assert.equal(parseInviteRoomCode(input as string | null | undefined), null, `输入：${String(input)}`);
  }
});

test('解析邀请：房间号字符集之外的输入按无效处理', () => {
  // 房间号只由大写字母与数字组成（服务端生成规则），其它字符视为损坏的邀请。
  assert.equal(parseInviteRoomCode('?room=ABC-12'), null);
  assert.equal(parseInviteRoomCode('?room=ABC12<script>'), null);
  assert.equal(parseInviteRoomCode('?room=ABCDEF'), null, '超过 5 位不是合法房间号');
  assert.equal(parseInviteRoomCode('?room=ABC1'), null, '不足 5 位不是合法房间号');
});

test('失败提示都要能继续操作：手动加入或换新邀请', () => {
  const failures: InviteJoinFailure[] = [
    { kind: 'server', message: 'Room not found.' },
    { kind: 'server', message: 'Room is full.' },
    { kind: 'server', message: '本桌已开始，参与名单保持不变；请返回大厅重新建房。' },
    { kind: 'server', message: '重连凭据已失效，请重新加入。' },
    { kind: 'network' }
  ];
  for (const failure of failures) {
    const hint = describeInviteJoinError(failure, 'ABC12');
    assert.match(hint, /手动|新邀请/, `${JSON.stringify(failure)} → ${hint}`);
    assert.match(hint, /ABC12/, '提示要带上房间号，玩家才知道自己在试哪一桌');
  }
});

test('失败提示区分「房间不存在/已结束」与「已满/已开局」', () => {
  assert.match(describeInviteJoinError({ kind: 'server', message: 'Room not found.' }, 'ABC12'), /不存在|已结束/);
  assert.match(describeInviteJoinError({ kind: 'server', message: 'Room is full.' }, 'ABC12'), /已满/);
  assert.match(
    describeInviteJoinError({ kind: 'server', message: '本桌已开始，参与名单保持不变；请返回大厅重新建房。' }, 'ABC12'),
    /已开始|开局/
  );
  assert.match(describeInviteJoinError({ kind: 'network' }, 'ABC12'), /连不上房主/);
});

test('入座后清掉邀请参数，刷新不会再去加入旧桌', () => {
  assert.equal(buildSearchWithoutInvite('?room=ABC12'), '');
  assert.equal(buildSearchWithoutInvite('?foo=1&room=ABC12'), '?foo=1');
  assert.equal(buildSearchWithoutInvite('?foo=1'), '?foo=1', '没有邀请时不动地址栏');
  assert.equal(buildSearchWithoutInvite(''), '');
});

test('未知错误保留原文，玩家仍能据此判断', () => {
  const hint = describeInviteJoinError({ kind: 'server', message: '连不上房主服务' }, 'ABC12');
  assert.match(hint, /连不上房主服务/);
  assert.match(hint, /手动|新邀请/);
});
