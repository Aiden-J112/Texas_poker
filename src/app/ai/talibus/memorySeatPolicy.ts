import type { BotProfileId } from '../config/aiProfiles';
import type { OpponentMemorySnapshot } from '../learning/opponentMemory';

/**
 * 按槽位顺序把记忆开关与档位对齐，单机与联机共用这一处归一化。
 *
 * 未传、非布尔或长度不足的槽位按关闭处理；非 Talibus+ 座位一律归一化为关闭，
 * 服务端因此不需要信任客户端送来的开关。
 */
export function normalizeMemorySeatsForProfiles(
  seats: unknown,
  profiles: readonly BotProfileId[]
): boolean[] {
  return profiles.map((profile, index) =>
    profile === 'talibus-plus' && Array.isArray(seats) && seats[index] === true);
}

/**
 * 只有显式开启记忆的 Talibus+ 座位才允许把记忆带入搜索。
 *
 * 单机按 `playerId - 1` 映射槽位；联机的 Bot 参与者 id 从 -1 递减、
 * 与槽位同序，用 `isMemoryEnabledForSlot` 更直接。
 */
export function isMemoryEnabledForSeat(
  seats: readonly boolean[],
  botProfile: BotProfileId,
  playerId: number
): boolean {
  if (botProfile !== 'talibus-plus') return false;
  return isMemoryEnabledForSlot(seats, botProfile, playerId - 1);
}

/** 按 Bot 槽位序号判断（联机座位号不是从 0 起的连续 Bot 编号）。 */
export function isMemoryEnabledForSlot(
  seats: readonly boolean[],
  botProfile: BotProfileId,
  slotIndex: number
): boolean {
  if (botProfile !== 'talibus-plus') return false;
  return slotIndex >= 0 && seats[slotIndex] === true;
}

/**
 * 组装传给搜索的记忆上下文。关闭记忆时不调用本函数，搜索因此仍走路线一
 * （候选动作与模型分布不变）。
 */
export function memorySearchContext(
  snapshot: OpponentMemorySnapshot,
  currentHand: number
): { opponentMemory: OpponentMemorySnapshot; currentHand: number } {
  return { opponentMemory: snapshot, currentHand };
}
