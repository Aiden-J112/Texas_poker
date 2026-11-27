/**
 * 邀请链接的唯一契约（#56）。
 *
 * APK 房主分享的二维码和「复制链接」都指向 `http://<房主IP>:<端口>/?room=<房间号>`。
 * 朋友用系统相机扫码或粘贴链接打开浏览器后，页面读到房间号就能自动入座，
 * 不必再手输一次。
 *
 * 这里只做纯函数：解析、生成、失败文案。真正的入座仍走 `join_room` /
 * `resume_session`，由 `server/pokerHub.ts` 校验房间是否存在、是否已开局、是否已满。
 * 邀请**不携带**重连凭据——凭据只留在本人设备上。
 */

/** 邀请链接里的查询参数名；改这里等于改所有已发出的二维码，非必要不动。 */
export const INVITE_PARAM = 'room';

/** 房间号形状：5 位大写字母／数字。 */
const ROOM_CODE_PATTERN = /^[A-Z0-9]{5}$/;

/**
 * 把玩家可复制的房间号规范化：去空白、转大写；不合法返回空串。
 *
 * 只校验形状，不复制服务端 `generateRoomCode` 的字符集（它排除了 I/L/O/0/1）。
 * 房间号是否真的存在由服务端判定；前端再抄一份字母表只会在两边漂移时
 * 把合法邀请静默降级成手动加入。
 */
export const normalizeInviteRoomCode = (value: string | null | undefined): string => {
  const code = (value ?? '').trim().toUpperCase();
  return ROOM_CODE_PATTERN.test(code) ? code : '';
};

/**
 * 生成房主分享的邀请链接。
 *
 * - 没有房主网页地址时不生成链接（空串），界面据此显示「当前不是 APK 房主」；
 * - 没有房间号时退回普通地址：朋友仍可在页面里手输房间号加入；
 * - 保留房主地址原有的路径与查询串，只追加房间号。
 */
export const buildInviteUrl = (hostUrl: string, roomCode: string): string => {
  const base = hostUrl.trim();
  if (!base) return '';
  const code = normalizeInviteRoomCode(roomCode);
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    // 房主地址不是合法 URL 时无法生成邀请，退回原样文本（界面仍可复制）。
    return code ? `${base.replace(/\/+$/, '')}/?${INVITE_PARAM}=${code}` : base;
  }
  if (code) url.searchParams.set(INVITE_PARAM, code);
  return url.toString();
};

/**
 * 从 `location.search`（或完整地址）里读出邀请的房间号。
 *
 * 容忍大小写、前后空白、无关参数与完整 URL；没有邀请、邀请损坏或房间号形状不对时返回 null，
 * 界面据此退回手动加入，而不是拿一个猜出来的房间号去连。
 */
export const parseInviteRoomCode = (search: string | null | undefined): string | null => {
  const input = (search ?? '').trim();
  if (!input) return null;
  const queryStart = input.indexOf('?');
  const query = queryStart >= 0
    ? input.slice(queryStart)
    : input.startsWith(`${INVITE_PARAM}=`)
      ? `?${input}`
      : '';
  if (!query) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(query);
  } catch {
    return null;
  }
  return normalizeInviteRoomCode(params.get(INVITE_PARAM)) || null;
};

/**
 * 去掉地址栏里的邀请参数，其余查询串原样保留。
 *
 * 玩家已经入座或明确回大厅后，邀请就消费完了；不清掉的话，刷新会再去加入一张旧桌。
 */
export const buildSearchWithoutInvite = (search: string | null | undefined): string => {
  const input = (search ?? '').trim();
  if (!input || !input.includes(`${INVITE_PARAM}=`)) return input;
  try {
    const params = new URLSearchParams(input.startsWith('?') ? input : `?${input}`);
    params.delete(INVITE_PARAM);
    const rest = params.toString();
    return rest ? `?${rest}` : '';
  } catch {
    return input;
  }
};

/** 邀请入座失败时，玩家还能做什么。所有分支都要留下这两条出路。 */
const NEXT_STEPS = '可以手动输入房间号加入，或向房主索取新邀请链接。';

/** 邀请直入失败的两个来源：服务端拒绝，或本机连不上房主。 */
export type InviteJoinFailure =
  | { kind: 'server'; message: string }
  | { kind: 'network' };

const describeReason = (failure: InviteJoinFailure): string => {
  if (failure.kind === 'network') return '连不上房主，请确认两台设备在同一网络';
  const text = failure.message.trim();
  if (/Room not found/i.test(text)) return '这桌已不存在或已结束';
  if (/房间已结束|room_ended/.test(text)) return '这桌已不存在或已结束';
  if (/Room is full/i.test(text)) return '这桌已满';
  if (/已开始|已开局/.test(text)) return '这桌已开局，参与名单保持不变';
  if (/凭据已失效|invalid_session|会话/.test(text)) return '原座位的会话已失效';
  // 未知原因保留原文：玩家与房主据此判断，比换成笼统文案更有用。
  return text || '加入失败';
};

/**
 * 把「邀请直入失败」翻成可以继续操作的提示。
 *
 * 邀请只带房间号，失败原因（不存在／已结束／已满／已开局／网络不可达）都来自
 * 服务端的现有校验或传输层的断开；这里不改判据，只负责把原因说清楚并保留手动入口。
 */
export const describeInviteJoinError = (failure: InviteJoinFailure, roomCode: string): string =>
  `${describeReason(failure)}（房间 ${roomCode}）。${NEXT_STEPS}`;
