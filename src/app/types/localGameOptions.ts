import type { GameStateSnapshot } from './gameTypes';
import type { AIDecisionServiceOptions, TalibusDecisionOptions } from '../ai/engine/AIDecisionService';
import type { TalibusSearchConfig } from '../ai/talibus/search';

/**
 * 记忆改选的配对复核预算。
 *
 * 与主搜索共用同一回合的剩余预算：主搜索先跑，配对复核只用剩下的部分；
 * 预算耗尽时按时出牌，改选归因保持未确认。
 */
export interface MemoryPairReviewOptions {
  enabled?: boolean;
  /**
   * 一次决策的总预算（毫秒），不超过本回合搜索时限。
   * 配对复核只能用「本回合实际搜索耗时」之后的剩余部分，搜索吃满预算时直接跳过。
   */
  budgetMs?: number;
}

/** Local startup dependencies; these options are never read from remote messages. */
export interface LocalGameOptions {
  initialChips?: readonly number[];
  stageTransitionDelayMs?: number;
  talibus?: Omit<TalibusDecisionOptions, 'signal'>;
  /**
   * AI 建议专用的随机流。
   *
   * 建议必须与电脑玩家出牌抽样彻底分开：共用 `talibus.random` 会让「打开建议面板」
   * 改变后续 Bot 的动作，等于建议写入了牌桌状态。缺省用 `Math.random`。
   */
  suggestionRandom?: () => number;
  /** 带搜索档位（Xhigh/Max）的搜索调参；单机试玩与适配器测试用它。 */
  talibusSearch?: Partial<TalibusSearchConfig>;
  memoryPairReview?: MemoryPairReviewOptions;
  onJaxRangeDecision?: AIDecisionServiceOptions['onJaxRangeDecision'];
  decideBotAction?: (
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: readonly string[]
  ) => { action: 'fold' | 'check' | 'call' | 'raise'; amount?: number };
}
