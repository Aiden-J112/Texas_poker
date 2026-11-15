import type { GameStateSnapshot } from '../../types/gameTypes';
import type { AIAction } from '../engine/aiTypes';
import type { OpponentMemorySnapshot } from '../learning/opponentMemory';
import type { OpponentMemoryTuning } from './memoryAdjustment';
import type { TalibusInference } from './policy';
import {
  DEFAULT_TALIBUS_PLUS_CONFIG,
  searchTalibusAction,
  type TalibusDecisionSample,
  type TalibusSearchConfig,
  type TalibusSearchStatus,
  type TalibusWorld
} from './search';
import { createSeededRandom } from './seededRandom';

export interface MemoryPairMove {
  action: AIAction;
  amount: number;
}

export type MemoryPairReviewStatus = 'confirmed' | 'unconfirmed' | 'skipped';

/**
 * 归因未确认的具体原因：
 * - budget/timeout/error/aborted：复核本身没跑完；
 * - original-incomplete：原搜索没成功，不该拿来归因；
 * - memory-diverged：记忆侧复现不出实际出牌，抽样输入不可信；
 * - sample-diverged：两侧对应模拟决策的抽样输入不一致，对照条件不成立；
 * - sample-missing：两侧跑完却没有任何可对应的模拟决策，抽样不变量未被验证；
 * - world-diverged：两侧逐轮模拟发牌不一致，对照条件不成立。
 */
export type MemoryPairSkipReason =
  | 'budget'
  | 'timeout'
  | 'error'
  | 'aborted'
  | 'original-incomplete'
  | 'memory-diverged'
  | 'sample-diverged'
  | 'sample-missing'
  | 'world-diverged';

/**
 * 同条件配对复核结果：记忆侧与基线侧使用同一随机种子、同一搜索预算和同一完整轮数，
 * 只有两侧最终动作确实不同、且记忆侧复现了实际出牌时，才记为 confirmed。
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
  /** 两侧实际跑完的模拟轮数，用于说明对照条件。 */
  memoryRounds?: number;
  baselineRounds?: number;
  /** 两侧都出现、且抽样输入与随机数一致的模拟决策个数（抽样不变量的实测覆盖）。 */
  sharedSamples?: number;
}

export interface MemoryPairReviewArgs {
  snapshot: GameStateSnapshot;
  playerId: number;
  validActions: readonly string[];
  original: { action: AIAction; amount: number };
  /** 真实牌桌最终落地的动作与金额；记忆侧必须复现它才算有效对照。 */
  final: MemoryPairMove;
  /** 原搜索状态：只有 changed/kept 才说明实际决策确实由这次搜索产生。 */
  originalStatus: TalibusSearchStatus;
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

/** 逐轮假想世界的指纹：底牌与后续发牌顺序。 */
function worldSignature(world: TalibusWorld): string {
  const hole = [...world.holeCards.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([playerId, cards]) => `${playerId}:${cards.map(card => `${card.rank}${card.suit}`).join(',')}`)
    .join('|');
  return `${hole}#${world.deck.map(card => `${card.rank}${card.suit}`).join(',')}`;
}

/** 一次模拟决策的定位键：同轮、同座位、同决策输入即视为「对应模拟决策」。 */
export function decisionSampleKey(sample: TalibusDecisionSample): string {
  return `${sample.round}:${sample.playerId}:${sample.inputKey}`;
}

/** 两侧对应模拟决策的抽样一致性统计。 */
export interface DecisionSampleComparison {
  /** 两侧都出现、且抽样输入相同的模拟决策个数。 */
  shared: number;
  /** 对应模拟决策是否出现过不同的 roll。 */
  diverged: boolean;
}

/**
 * 比对两侧对应模拟决策的抽样输入与随机数。
 *
 * 只有「同轮 + 同座位 + 同决策输入指纹」才算对应决策；对应决策必须拿到同一 roll，
 * 否则说明抽样仍受前一分支长度影响（审查意见 P1 的验收条件）。
 * 校准脚本复用同一实现，保证报告里的「抽样不变量」与产品内配对复核口径一致。
 */
export function compareDecisionSamples(
  memory: readonly TalibusDecisionSample[],
  baseline: readonly TalibusDecisionSample[]
): DecisionSampleComparison {
  // 同一个键可能在同一侧出现多次（同轮、同座位、同输入指纹的重复模拟决策），
  // 因此按「出现顺序」逐对比较，不能只用 Map 存单个 roll——后者会让后面的
  // 同键样本覆盖前面的样本，把早期的不一致吞掉（复审问题 2 的最小反例）。
  const memoryRolls = new Map<string, number[]>();
  for (const sample of memory) {
    const key = decisionSampleKey(sample);
    const rolls = memoryRolls.get(key);
    if (rolls) rolls.push(sample.roll);
    else memoryRolls.set(key, [sample.roll]);
  }
  const consumed = new Map<string, number>();
  let shared = 0;
  let diverged = false;
  for (const sample of baseline) {
    const key = decisionSampleKey(sample);
    const rolls = memoryRolls.get(key);
    if (!rolls) continue;
    const index = consumed.get(key) ?? 0;
    // 基线侧同键样本比记忆侧多时没有对应样本，不计入 shared。
    if (index >= rolls.length) continue;
    consumed.set(key, index + 1);
    shared++;
    if (Math.abs(rolls[index] - sample.roll) > 1e-12) diverged = true;
  }
  return { shared, diverged };
}

/**
 * 在剩余预算内对同一次实际决策做记忆/基线两侧配对复核。
 *
 * 复核的可信前提（审查意见 P1）：
 * 1. 原搜索必须成功（changed/kept），否则实际出牌不由这次搜索产生；
 * 2. 记忆侧必须复现实际出牌的动作与金额，说明抽样输入可复用；
 * 3. 两侧逐轮模拟发牌必须一致，说明发牌没有因为分支长度而分叉；
 * 4. 两侧都完整跑完。
 * 任一条不满足时结论保持「归因未确认」，绝不阻塞出牌。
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
  // 两侧共用同一世界种子基数：每轮发牌由「种子基数 + 轮次」独立派生，
  // 因此模拟行动分支长短不会改变后续轮次的假想牌。
  const base = {
    snapshot: args.snapshot,
    playerId: args.playerId,
    validActions: args.validActions,
    original: args.original,
    infer: args.infer,
    config,
    worldSeed: args.seed
  };

  if (budgetMs <= 0) {
    return { status: 'skipped', reason: 'budget', budgetMs, durationMs: 0 };
  }
  if (args.signal?.aborted) {
    return { status: 'skipped', reason: 'aborted', budgetMs, durationMs: 0 };
  }
  if (!completed(args.originalStatus)) {
    return { status: 'skipped', reason: 'original-incomplete', budgetMs, durationMs: 0 };
  }

  try {
    const memoryWorlds: string[] = [];
    const memorySamples: TalibusDecisionSample[] = [];
    const memoryResult = await searchTalibusAction({
      ...base,
      random: createSeededRandom(args.seed),
      opponentMemory: args.opponentMemory,
      currentHand: args.currentHand,
      memoryTuning: args.memoryTuning,
      signal: args.signal,
      onWorld: (_round, world) => memoryWorlds.push(worldSignature(world)),
      onDecisionSample: sample => memorySamples.push(sample)
    });
    if (args.signal?.aborted) {
      return { status: 'skipped', reason: 'aborted', budgetMs, durationMs: performance.now() - startedAt };
    }
    const memory = moveOf(memoryResult);
    const memoryStatus = memoryResult.status;
    // 第一侧没跑完就停：继续启动基线侧只会白耗推理请求（审查意见 P2）。
    if (!completed(memoryStatus)) {
      return {
        status: 'skipped',
        reason: memoryStatus === 'failed' ? 'error' : 'timeout',
        budgetMs,
        durationMs: performance.now() - startedAt,
        memory,
        memoryStatus,
        memoryRounds: memoryWorlds.length
      };
    }

    const baselineWorlds: string[] = [];
    const baselineSamples: TalibusDecisionSample[] = [];
    const baselineResult = await searchTalibusAction({
      ...base,
      random: createSeededRandom(args.seed),
      signal: args.signal,
      onWorld: (_round, world) => baselineWorlds.push(worldSignature(world)),
      onDecisionSample: sample => baselineSamples.push(sample)
    });

    const baseline = moveOf(baselineResult);
    const baselineStatus = baselineResult.status;
    const durationMs = performance.now() - startedAt;
    const samples = compareDecisionSamples(memorySamples, baselineSamples);
    const review: TalibusMemoryPairReview = {
      status: 'skipped',
      budgetMs,
      durationMs,
      memory,
      baseline,
      memoryStatus,
      baselineStatus,
      memoryRounds: memoryWorlds.length,
      baselineRounds: baselineWorlds.length,
      sharedSamples: samples.shared
    };

    if (memoryStatus === 'failed' || baselineStatus === 'failed') {
      review.reason = 'error';
      return review;
    }
    if (!completed(baselineStatus)) {
      review.reason = 'timeout';
      return review;
    }
    if (
      memoryWorlds.length !== baselineWorlds.length
      || memoryWorlds.some((signature, index) => signature !== baselineWorlds[index])
    ) {
      review.reason = 'world-diverged';
      return review;
    }
    // 两侧对应模拟决策必须拿到同一抽样随机数：否则差异可能来自抽样错位而非记忆（审查意见 P1）。
    if (samples.diverged) {
      review.reason = 'sample-diverged';
      return review;
    }
    // 一条可对应的模拟决策都没有时，抽样不变量根本没被验证过，
    // 不能把这次复核当作「抽样一致」通过（复审问题 2：空比较曾计入 samplesMatch）。
    if (samples.shared === 0) {
      review.reason = 'sample-missing';
      return review;
    }
    // 记忆侧必须复现实际出牌，否则说明复核用的抽样输入与实际决策不同，
    // 两侧差异不能归因给记忆。
    if (!sameMove(memory, args.final)) {
      review.reason = 'memory-diverged';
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
