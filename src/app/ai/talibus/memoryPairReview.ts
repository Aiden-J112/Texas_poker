import type { GameStateSnapshot } from '../../types/gameTypes';
import type { AIAction } from '../engine/aiTypes';
import type { OpponentMemorySnapshot } from '../learning/opponentMemory';
import type { OpponentMemoryTuning } from './memoryAdjustment';
import type { TalibusInference } from './policy';
import {
  DEFAULT_TALIBUS_PLUS_CONFIG,
  searchTalibusAction,
  type TalibusSearchConfig,
  type TalibusSearchStatus
} from './search';
import { createSeededRandom } from './seededRandom';

export interface MemoryPairMove {
  action: AIAction;
  amount: number;
}

export type MemoryPairReviewStatus = 'confirmed' | 'unconfirmed' | 'skipped';

export type MemoryPairSkipReason = 'budget' | 'timeout' | 'error' | 'aborted';

/**
 * 同条件配对复核结果：记忆侧与基线侧使用同一随机种子、同一搜索预算和同一完整轮数，
 * 只有两侧最终动作确实不同时才记为 confirmed。
 */
export interface TalibusMemoryPairReview {
  status: MemoryPairReviewStatus;
  reason?: MemoryPairSkipReason;
  /** 本次复核实际拿到的预算（毫秒）。 */
  budgetMs: number;
  durationMs: number;
  memory?: MemoryPairMove;
  baseline?: MemoryPairMove;
  memoryStatus?: TalibusSearchStatus;
  baselineStatus?: TalibusSearchStatus;
}

export interface MemoryPairReviewArgs {
  snapshot: GameStateSnapshot;
  playerId: number;
  validActions: readonly string[];
  original: { action: AIAction; amount: number };
  infer: TalibusInference;
  config?: Partial<TalibusSearchConfig>;
  opponentMemory: OpponentMemorySnapshot;
  currentHand: number;
  memoryTuning?: Partial<OpponentMemoryTuning>;
  /** 本回合搜索后剩余的配对预算（毫秒）。 */
  budgetMs: number;
  /** 两侧各自新建同种子的随机流，保证基础动作抽样与模拟发牌一致。 */
  seed: number;
  signal?: AbortSignal;
}

const MOVE_EPSILON = 1e-9;

function sameMove(left: MemoryPairMove, right: MemoryPairMove): boolean {
  return left.action === right.action && Math.abs(left.amount - right.amount) < MOVE_EPSILON;
}

function moveOf(result: { action: { action: AIAction; amount: number } }): MemoryPairMove {
  return { action: result.action.action, amount: result.action.amount };
}

function completed(status: TalibusSearchStatus): boolean {
  return status === 'changed' || status === 'kept';
}

/**
 * 在剩余预算内对同一次实际决策做记忆/基线两侧配对复核。
 * 预算被平分为两侧的搜索时限；任何一侧超时或失败都只把结论留为未完成，绝不阻塞出牌。
 */
export async function runMemoryPairReview(args: MemoryPairReviewArgs): Promise<TalibusMemoryPairReview> {
  const startedAt = performance.now();
  const budgetMs = Math.max(0, Math.floor(args.budgetMs));
  const perSideMs = Math.max(1, Math.floor(budgetMs / 2));
  const config: TalibusSearchConfig = {
    ...DEFAULT_TALIBUS_PLUS_CONFIG,
    ...args.config,
    timeLimitMs: perSideMs
  };
  const base = {
    snapshot: args.snapshot,
    playerId: args.playerId,
    validActions: args.validActions,
    original: args.original,
    infer: args.infer,
    config
  };

  if (budgetMs <= 0) {
    return { status: 'skipped', reason: 'budget', budgetMs, durationMs: 0 };
  }
  if (args.signal?.aborted) {
    return { status: 'skipped', reason: 'aborted', budgetMs, durationMs: 0 };
  }

  try {
    const memoryResult = await searchTalibusAction({
      ...base,
      random: createSeededRandom(args.seed),
      opponentMemory: args.opponentMemory,
      currentHand: args.currentHand,
      memoryTuning: args.memoryTuning,
      signal: args.signal
    });
    if (args.signal?.aborted) {
      return { status: 'skipped', reason: 'aborted', budgetMs, durationMs: performance.now() - startedAt };
    }
    const baselineResult = await searchTalibusAction({
      ...base,
      random: createSeededRandom(args.seed),
      signal: args.signal
    });

    const memory = moveOf(memoryResult);
    const baseline = moveOf(baselineResult);
    const durationMs = performance.now() - startedAt;
    const review: TalibusMemoryPairReview = {
      status: 'skipped',
      budgetMs,
      durationMs,
      memory,
      baseline,
      memoryStatus: memoryResult.status,
      baselineStatus: baselineResult.status
    };

    if (memoryResult.status === 'failed' || baselineResult.status === 'failed') {
      review.reason = 'error';
      return review;
    }
    if (!completed(memoryResult.status) || !completed(baselineResult.status)) {
      review.reason = 'timeout';
      return review;
    }

    review.status = sameMove(memory, baseline) ? 'unconfirmed' : 'confirmed';
    return review;
  } catch (error) {
    if (!args.signal?.aborted) {
      console.error('Memory pair review failed:', error);
    }
    return {
      status: 'skipped',
      reason: args.signal?.aborted ? 'aborted' : 'error',
      budgetMs,
      durationMs: performance.now() - startedAt
    };
  }
}
