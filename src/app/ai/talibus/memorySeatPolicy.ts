import type { BotTier } from '../config/aiProfiles';
import type { OpponentMemorySnapshot } from '../learning/opponentMemory';

/**
 * 记忆只由档位决定：Max 座位启用对手记忆，其余档位一律不启用。
 *
 * 没有额外的逐座位开关，服务端因此不需要信任客户端送来的任何开关字段。
 */
export function isMemoryTier(tier: BotTier): boolean {
  return tier === 'max';
}

/**
 * 组装传给搜索的记忆上下文。不带记忆时不调用本函数，搜索因此仍走路线一
 * （候选动作与模型分布不变）。
 */
export function memorySearchContext(
  snapshot: OpponentMemorySnapshot,
  currentHand: number
): { opponentMemory: OpponentMemorySnapshot; currentHand: number } {
  return { opponentMemory: snapshot, currentHand };
}
