import type { BotProfileId } from '../config/aiProfiles';
import type { OpponentMemorySnapshot } from '../learning/opponentMemory';

/** 逐座位「对手记忆」开关，按 Bot 槽位排列；默认全部关闭。 */
export function normalizeMemorySeats(seats: readonly boolean[] | undefined, botCount: number): boolean[] {
  const count = Math.max(0, Math.floor(botCount));
  return Array.from({ length: count }, (_, index) => seats?.[index] === true);
}

/** 只有显式开启记忆的 Talibus+ 座位才允许把记忆带入搜索。 */
export function isMemoryEnabledForSeat(
  seats: readonly boolean[],
  botProfile: BotProfileId,
  playerId: number
): boolean {
  if (botProfile !== 'talibus-plus') return false;
  const index = playerId - 1;
  return index >= 0 && seats[index] === true;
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
