/**
 * 邀请链接的浏览器 IO（#56）。
 *
 * `invite.ts` 只做纯计算；读写地址栏这类副作用放在这里，
 * 组件与传输回调只调用本模块，不再自己碰 `window` / `history`。
 */

import { buildSearchWithoutInvite, parseInviteRoomCode } from './invite';

/** 地址栏里的邀请房间号；非浏览器环境或没有邀请时返回 null。 */
export const readInviteRoomCode = (): string | null =>
  typeof window === 'undefined' ? null : parseInviteRoomCode(window.location.search);

/**
 * 清掉地址栏里的邀请参数，其余查询串原样保留。
 *
 * 用 `replaceState` 而不是新开历史记录：玩家的返回键应回到来处，
 * 而不是在「带邀请」和「不带邀请」的同一个页面之间来回。
 */
export const clearInviteParam = (): void => {
  if (typeof window === 'undefined') return;
  const search = buildSearchWithoutInvite(window.location.search);
  if (search === window.location.search) return;
  window.history.replaceState(null, '', `${window.location.pathname}${search}${window.location.hash}`);
};
