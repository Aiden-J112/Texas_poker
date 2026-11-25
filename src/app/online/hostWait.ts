/**
 * 房主宽限的客户端辅助。
 *
 * 规则见 docs/德州扑克流程与行为逻辑规范.md 第 8 节第 15 条：
 * 房主失去前台后有 120 秒宽限，期间牌桌暂停；超时即结束原桌。
 *
 * 这些函数只做「还剩多久」和「怎么跟玩家说」的换算，不持有任何状态。
 */

/** 房主宽限时长（毫秒）。与 Hub 的 `hostGraceMs` 默认值保持一致。 */
export const HOST_GRACE_MS = 120_000;

/** 距离宽限截止还剩多少毫秒；已过期返回 0。 */
export const hostWaitRemainingMs = (deadline: number | null | undefined, now = Date.now()): number => {
  if (typeof deadline !== 'number' || !Number.isFinite(deadline)) return 0;
  return Math.max(0, deadline - now);
};

/**
 * 把服务端的截止时刻换成本机时钟。
 *
 * 截止时刻是房主设备的时钟，客人设备可能与之有偏差；
 * 用同一帧里的 `serverTime` 先折算成「还剩多久」，再叠加本机时间。
 */
export const toLocalDeadline = (
  serverDeadline: number | null | undefined,
  serverTime: number,
  localNow = Date.now()
): number | null => {
  if (typeof serverDeadline !== 'number' || !Number.isFinite(serverDeadline)) return null;
  return localNow + Math.max(0, serverDeadline - serverTime);
};

/** 宽限是否已经过期。 */
export const isHostWaitExpired = (deadline: number | null | undefined, now = Date.now()): boolean =>
  hostWaitRemainingMs(deadline, now) === 0;

/**
 * 原桌结束原因的玩家可读文案。
 *
 * `room_closed` 的 `reason` 与 `session_expired` 的 `reason` 共用这套说法，
 * 让「房主主动结束」「超过宽限」「原桌已不存在」在界面上可以区分。
 */
export type RoomEndReason = 'host_left' | 'host_timeout' | 'room_ended';

export const describeRoomEnd = (reason: RoomEndReason | undefined): string => {
  switch (reason) {
    case 'host_left':
      return '房主已结束本桌。请用房主的新房间号或新链接加入新桌。';
    case 'host_timeout':
      return '房主超过 120 秒没有回到牌桌，本桌已结束。请用房主的新房间号或新链接加入新桌。';
    case 'room_ended':
    default:
      return '原桌已结束。请用房主的新房间号或新链接加入新桌。';
  }
};

/** 「等待房主恢复」提示：带剩余秒数与「可先回加入页」的说明。 */
export const describeHostWait = (remainingMs: number): string => {
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
  if (seconds <= 0) return '房主较长时间没有回到牌桌，正在结束本桌…';
  return `房主暂时不在前台，牌桌已暂停，最多等待 ${seconds} 秒。房主回来后自动续打。`;
};
