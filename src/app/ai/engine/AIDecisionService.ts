import { GameStateSnapshot } from '../../types/gameTypes';
import { AIConfig, defaultConfig } from '../config/aiConfig';
import { AIProfileId, AIStrategyRules, getAIProfile, normalizeProfileId } from '../config/aiProfiles';
import { AIDecision, AIDecisionInsights, AIManager } from './AIManager';
import { AIStateMapper } from './AIStateMapper';
import { estimateJaxEquity, type JaxRangeEquityInsights } from '../evaluation/jaxEquity';
import { OpponentModel } from '../learning/opponentModel';
import { AIStyleProfile } from '../strategy/styleProfile';
import { encodeTalibusDecision, getTalibusDistribution, type TalibusInference } from '../talibus/policy';
import type { OpponentMemorySnapshot } from '../learning/opponentMemory';
import type { OpponentMemoryTuning } from '../talibus/memoryAdjustment';
import {
  searchTalibusAction,
  type TalibusSearchConfig,
  type TalibusMemoryUsage,
  type TalibusSearchReason,
  type TalibusSearchResult,
  type TalibusSearchStatus,
  type TalibusWorldSampler
} from '../talibus/search';
import { safeBotAction, tryBotDecision } from './botAction';
import type { AIAction } from './aiTypes';

export type { AIAction };

export interface AIDecisionServiceOptions {
  jaxEquity?: 'legacy' | 'weighted';
  onJaxRangeDecision?: (insights: JaxRangeEquityInsights) => void;
}

export interface AIStyleSnapshot {
  aggression: number;
  bluffRate: number;
  semiBluffRate: number;
  looseFactor: number;
  betSizing: number;
}

export interface AIActionInsights {
  profileId: AIProfileId;
  baseStyle: AIStyleSnapshot;
  adaptiveStyle: AIStyleSnapshot;
  styleDelta: AIStyleSnapshot;
  context: AIDecisionInsights['context'];
  strategy: {
    distribution: Record<string, number>;
    validActions: string[];
    rules: AIStrategyRules;
  };
}

export interface AIActionDecision {
  action: AIAction;
  amount: number;
  confidence: number;
  reasoning: string;
  insights: AIActionInsights;
}

export type TalibusFallbackReason = 'unsupported-state' | 'model-unavailable' | 'timeout' | 'invalid-output' | 'engine-rejected' | 'decision-error';

/** 单次模型推理的默认上限；建议的总预算内还要给搜索留出余量。 */
const DEFAULT_TALIBUS_INFERENCE_TIMEOUT_MS = 3000;

/**
 * AI 建议的总预算（毫秒）：推理与搜索**共用**这一条截止时间。
 *
 * 面板对用户只承诺一个数字，所以它是整条建议链路的上限，不是搜索段的上限。
 * 与 `DEFAULT_TALIBUS_PLUS_CONFIG.timeLimitMs` 同名同值只是巧合，两者语义不同：
 * 那个只约束搜索，这个约束「推理 + 搜索」。
 */
export const DEFAULT_SUGGESTION_TOTAL_TIMEOUT_MS = 6000;

export interface TalibusDecisionOptions {
  infer?: TalibusInference;
  timeoutMs?: number;
  random?: () => number;
  signal?: AbortSignal;
}

export interface TalibusDistributionEntry {
  action: AIAction;
  amount: number;
  probability: number;
}

export interface TalibusSearchCandidate {
  action: AIAction;
  amount: number;
  averageProfit: number;
  samples: number;
}

/** Search bookkeeping for #30's decision records. */
export interface TalibusSearchMetadata {
  status: TalibusSearchStatus;
  reason?: TalibusSearchReason;
  original: { action: AIAction; amount: number };
  samples: number;
  changed: boolean;
  durationMs: number;
  candidates?: TalibusSearchCandidate[];
  /** 启用对手记忆时的模拟参考统计，供决策记录与校准报告使用。 */
  memory?: TalibusMemoryUsage;
}

export interface TalibusPlusDecisionOptions extends TalibusDecisionOptions {
  search?: Partial<TalibusSearchConfig>;
  sampleWorld?: TalibusWorldSampler;
  opponentMemory?: OpponentMemorySnapshot;
  currentHand?: number;
  memoryTuning?: Partial<OpponentMemoryTuning>;
  /** 假想世界抽样种子基数；配对复核两侧传同一个值以固定每轮发牌。 */
  worldSeed?: number;
  /** 搜索内部的动作抽样流；与 `random` 分开，配对复核才能复用同一条抽样输入。 */
  searchRandom?: () => number;
}

export type TalibusDecision = {
  action: AIAction;
  amount: number;
  durationMs: number;
  search?: TalibusSearchMetadata;
} & (
  | { source: 'talibus'; distribution: TalibusDistributionEntry[] }
  | {
      source: 'jax-fallback';
      reason: TalibusFallbackReason;
      insights?: AIActionInsights;
      reasoning?: string;
      confidence?: number;
    }
  | { source: 'safe-fallback'; reason: TalibusFallbackReason }
);

export interface TalibusSuggestionOptions extends TalibusDecisionOptions {
  /**
   * 设为 true 时在模型 argmax 动作之上再做一次只读搜索（Xhigh 档建议）：
   * 搜索给出更优合法动作则采用，否则沿用模型动作。
   *
   * 建议链路**不传**对手记忆，因此 Max 桌也按 Xhigh 计算。
   */
  withSearch?: boolean;
  /**
   * 一次建议的**总**时间预算（毫秒），推理与搜索共用。
   *
   * 面板对用户承诺的是「最多约 6 秒」这一个数字，所以两段必须共享同一条截止时间：
   * 推理用掉的时间从搜索的额度里扣，剩余额度不足时搜索直接按超时跳过，
   * 而不是推理 3 秒 + 搜索 6 秒各算各的。缺省 6 秒；传 `Infinity` 表示不设总预算。
   */
  totalTimeoutMs?: number;
  search?: Partial<TalibusSearchConfig>;
  sampleWorld?: TalibusWorldSampler;
  /** 搜索内部的抽样流；与 `random` 分开，便于固定输入复现。 */
  searchRandom?: () => number;
  worldSeed?: number;
}

export type TalibusSuggestionDecision = {
  action: AIAction;
  amount: number;
  confidence: number;
  durationMs: number;
  /** 只有 Xhigh 档建议带搜索元数据，用于面板展示「改选／沿用／未完成」。 */
  search?: TalibusSearchMetadata;
} & (
  | { source: 'talibus'; distribution: TalibusDistributionEntry[] }
  | { source: 'jax-fallback' | 'safe-fallback'; reason: TalibusFallbackReason }
);

export class AIDecisionService {
  private readonly mapper = new AIStateMapper();
  private readonly manager: AIManager;
  private readonly humanPlayerId: number;
  private readonly opponentModel = new OpponentModel();
  private baseStyle: AIStyleProfile;
  private profileId: AIProfileId = 'simple';

  constructor(
    config: AIConfig = defaultConfig,
    humanPlayerId: number = 0,
    private readonly options: AIDecisionServiceOptions = {}
  ) {
    this.manager = new AIManager(config);
    this.humanPlayerId = humanPlayerId;
    this.baseStyle = this.buildStyleProfile(config);
  }

  public static fromProfile(
    profileId: AIProfileId,
    humanPlayerId: number = 0,
    options: AIDecisionServiceOptions = {}
  ): AIDecisionService {
    const profile = getAIProfile(profileId);
    const service = new AIDecisionService(profile.config, humanPlayerId, options);
    service.setProfile(profile.id);
    return service;
  }

  public setProfile(profileId: AIProfileId): void {
    const normalized = normalizeProfileId(profileId);
    const profile = getAIProfile(normalized);
    this.profileId = normalized;
    this.manager.setProfile(profile);
    this.baseStyle = { ...profile.style };
  }

  public getProfileId(): AIProfileId {
    return this.profileId;
  }

  /** A Talibus table configures this service with Jax for fallback decisions. */
  public async decideBotAction(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    options: TalibusDecisionOptions
  ): Promise<TalibusDecision> {
    options.signal?.throwIfAborted();
    const startedAt = performance.now();
    const elapsed = () => performance.now() - startedAt;
    const fallback = (reason: TalibusFallbackReason): TalibusDecision => {
      const jax = tryBotDecision(() => this.decideAction(snapshot, playerId, validActions));
      return jax
        ? {
            action: jax.action,
            amount: jax.amount,
            source: 'jax-fallback',
            reason,
            durationMs: elapsed(),
            insights: jax.insights,
            reasoning: jax.reasoning,
            confidence: jax.confidence
          }
        : { action: safeBotAction(validActions), amount: 0, source: 'safe-fallback', reason, durationMs: elapsed() };
    };
    const inferred = await this.inferTalibusDistribution(snapshot, playerId, validActions, options);
    if ('reason' in inferred) return fallback(inferred.reason);
    const { distribution } = inferred;

    let roll = (options.random ?? Math.random)();
    for (const candidate of distribution) {
      roll -= candidate.probability;
      if (roll < 0) {
        return { action: candidate.action, amount: candidate.amount, source: 'talibus', distribution, durationMs: elapsed() };
      }
    }
    const { action, amount } = distribution[distribution.length - 1];
    return { action, amount, source: 'talibus', distribution, durationMs: elapsed() };
  }

  /**
   * Talibus+：先走原模型决策，只有模型可用时才在同一局面上做多街搜索。
   * 搜索失败、超时、样本不足或无法还原时，原动作与分布保持不变。
   */
  public async decideTalibusPlusAction(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    options: TalibusPlusDecisionOptions
  ): Promise<TalibusDecision> {
    options.signal?.throwIfAborted();
    const startedAt = performance.now();
    const original = await this.decideBotAction(snapshot, playerId, validActions, options);
    if (original.source !== 'talibus' || !options.infer) return original;
    if (options.signal?.aborted) return original;

    const originalChoice = { action: original.action, amount: original.amount };
    let result: TalibusSearchResult;
    try {
      result = await searchTalibusAction({
        snapshot,
        playerId,
        validActions,
        original: originalChoice,
        infer: options.infer,
        // 搜索的动作抽样用独立随机流：原模型的动作 roll 不消耗它，
        // 配对复核才能从同一种子从头复现同一次搜索的抽样输入。
        random: options.searchRandom ?? options.random ?? Math.random,
        signal: options.signal,
        config: options.search,
        sampleWorld: options.sampleWorld,
        opponentMemory: options.opponentMemory,
        currentHand: options.currentHand,
        memoryTuning: options.memoryTuning,
        worldSeed: options.worldSeed
      });
    } catch {
      result = {
        status: 'failed',
        reason: 'decision-error',
        action: originalChoice,
        original: originalChoice,
        changed: false,
        samples: 0,
        durationMs: performance.now() - startedAt
      };
    }

    const search = this.buildTalibusSearchMetadata(result);
    const durationMs = performance.now() - startedAt;
    if (result.changed && !this.isLegalSearchChoice(result.action, snapshot, playerId, validActions)) {
      return {
        ...original,
        durationMs,
        search: { ...search, status: 'failed', reason: 'engine-rejected', changed: false }
      };
    }
    if (!result.changed) return { ...original, durationMs, search };
    return {
      ...original,
      action: result.action.action,
      amount: result.action.amount,
      durationMs,
      search
    };
  }

  private buildTalibusSearchMetadata(result: TalibusSearchResult): TalibusSearchMetadata {
    return {
      status: result.status,
      reason: result.reason,
      original: result.original,
      samples: result.samples,
      changed: result.changed,
      durationMs: result.durationMs,
      candidates: result.candidates?.map(candidate => ({
        action: candidate.action,
        amount: candidate.amount,
        averageProfit: candidate.averageProfit,
        samples: candidate.samples
      })),
      memory: result.memory
    };
  }

  private isLegalSearchChoice(
    choice: { action: AIAction; amount: number },
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: readonly string[]
  ): boolean {
    if (!validActions.includes(choice.action)) return false;
    const player = snapshot.players.find(candidate => candidate.id === playerId);
    if (!player) return false;
    if (choice.action !== 'raise') return choice.amount === 0;
    const maxRaise = Math.max(0, player.chips - (snapshot.currentBet - player.chipsInPot));
    const minRaise = Math.min(snapshot.lastRaiseSize || snapshot.blinds.big, maxRaise);
    return choice.amount >= minRaise && choice.amount <= maxRaise;
  }

  /** Read-only suggestion: returns the model's most likely legal action without executing it. */
  public async decideSuggestionAction(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    options: TalibusSuggestionOptions
  ): Promise<TalibusSuggestionDecision> {
    options.signal?.throwIfAborted();
    const startedAt = performance.now();
    const elapsed = () => performance.now() - startedAt;
    // 推理与搜索共用这一条截止时间：面板只承诺一个总时长，两段不能各算各的。
    const totalBudgetMs = options.totalTimeoutMs ?? DEFAULT_SUGGESTION_TOTAL_TIMEOUT_MS;
    const deadline = Number.isFinite(totalBudgetMs)
      ? startedAt + Math.max(0, totalBudgetMs)
      : Number.POSITIVE_INFINITY;
    const inferenceBudgetMs = options.timeoutMs ?? DEFAULT_TALIBUS_INFERENCE_TIMEOUT_MS;
    const inferenceDeadline = Number.isFinite(inferenceBudgetMs)
      ? Math.min(deadline, startedAt + Math.max(0, inferenceBudgetMs))
      : deadline;
    const fallback = (reason: TalibusFallbackReason): TalibusSuggestionDecision => {
      // 回退同样属于「建议」：必须用建议自己的随机流，否则模型不可用时
      // 规则估值会消耗上千次全局随机数，改变后续发牌与 Bot 出牌。
      const jax = tryBotDecision(() => this.decideAction(snapshot, playerId, validActions, options.random));
      return jax
        ? { action: jax.action, amount: jax.amount, confidence: jax.confidence, source: 'jax-fallback', reason, durationMs: elapsed() }
        : { action: safeBotAction(validActions), amount: 0, confidence: 0, source: 'safe-fallback', reason, durationMs: elapsed() };
    };
    if (performance.now() >= inferenceDeadline) return fallback('timeout');
    const inferred = await this.inferTalibusDistribution(snapshot, playerId, validActions, {
      ...options,
      // 推理不得吃掉搜索的份额：自身上限与剩余总预算取小。
      timeoutMs: Math.max(0, inferenceDeadline - performance.now())
    });
    // A resolved inference may run before an expired timer after a busy main thread.
    if (performance.now() >= inferenceDeadline) return fallback('timeout');
    if ('reason' in inferred) return fallback(inferred.reason);

    const { distribution } = inferred;
    const best = distribution.reduce((chosen, candidate) =>
      candidate.probability > chosen.probability ? candidate : chosen);
    const suggestion: TalibusSuggestionDecision = {
      action: best.action,
      amount: best.amount,
      confidence: best.probability,
      source: 'talibus',
      distribution,
      durationMs: elapsed()
    };
    // 建议的搜索是可选的增强：没开搜索、没有推理入口或已取消时直接返回模型 argmax。
    if (!options.withSearch || !options.infer) return suggestion;
    options.signal?.throwIfAborted();
    return this.searchSuggestionAction(snapshot, playerId, validActions, suggestion, options, startedAt, deadline);
  }

  /**
   * Xhigh 档建议的只读搜索。
   *
   * 与出牌搜索共用同一套搜索实现，但**不传对手记忆**（建议不读取记忆），
   * 且不改写牌桌状态：结果只用来在模型 argmax 之上比较一次。
   *
   * 搜索段的时限被压到「总预算减去推理已用时间」：推理慢就少搜，
   * 剩余额度不够起一轮时直接按超时跳过，绝不越过总截止时间。
   */
  private async searchSuggestionAction(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    suggestion: TalibusSuggestionDecision,
    options: TalibusSuggestionOptions,
    startedAt: number,
    deadline: number
  ): Promise<TalibusSuggestionDecision> {
    const originalChoice = { action: suggestion.action, amount: suggestion.amount };
    const remainingMs = Math.max(0, deadline - performance.now());
    if (remainingMs <= 0) {
      // 推理已经用光预算：不再起搜索，按超时跳过并保留模型动作。
      return {
        ...suggestion,
        durationMs: performance.now() - startedAt,
        search: {
          status: 'skipped',
          reason: 'timeout',
          original: originalChoice,
          samples: 0,
          changed: false,
          durationMs: 0
        }
      };
    }
    let result: TalibusSearchResult;
    try {
      result = await searchTalibusAction({
        snapshot,
        playerId,
        validActions,
        original: originalChoice,
        infer: options.infer!,
        random: options.searchRandom ?? options.random ?? Math.random,
        signal: options.signal,
        // 搜索段取「剩余总预算」与「调用方配置的搜索上限」两者较小值：
        // 既不能让推理慢把搜索拖过总预算，也不能让总预算把调用方设的更紧上限放宽。
        config: {
          ...options.search,
          timeLimitMs: options.search?.timeLimitMs === undefined
            ? remainingMs
            : Math.min(remainingMs, options.search.timeLimitMs)
        },
        sampleWorld: options.sampleWorld,
        worldSeed: options.worldSeed
      });
    } catch {
      result = {
        status: 'failed',
        reason: 'decision-error',
        action: originalChoice,
        original: originalChoice,
        changed: false,
        samples: 0,
        durationMs: performance.now() - startedAt
      };
    }

    const search = this.buildTalibusSearchMetadata(result);
    const durationMs = performance.now() - startedAt;
    if (result.changed && !this.isLegalSearchChoice(result.action, snapshot, playerId, validActions)) {
      return {
        ...suggestion,
        durationMs,
        search: { ...search, status: 'failed', reason: 'engine-rejected', changed: false }
      };
    }
    if (!result.changed) return { ...suggestion, durationMs, search };
    // 搜索改选后，面板显示的动作来自搜索，模型 argmax 的分布与置信度不再描述它。
    // 分布仍然原样保留（它确实是模型的输出），由界面在「改选」时隐藏该块并改显示搜索结论，
    // 避免出现「建议过牌 + 分布里过牌 20%」这种自相矛盾的呈现。
    return {
      ...suggestion,
      action: result.action.action,
      amount: result.action.amount,
      durationMs,
      search
    };
  }

  private async inferTalibusDistribution(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    options: TalibusDecisionOptions
  ): Promise<{ distribution: TalibusDistributionEntry[] } | { reason: TalibusFallbackReason }> {
    const encoded = encodeTalibusDecision(snapshot, playerId, validActions);
    if (!encoded) return { reason: 'unsupported-state' };
    if (encoded.actions.size === 0) return { reason: 'invalid-output' };
    if (!options.infer) return { reason: 'model-unavailable' };

    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let output: Float32Array;
    try {
      // 非有限超时表示只受外部 signal 约束；固定轮数对打用它消除墙钟抖动。
      const timeoutMs = options.timeoutMs ?? 3000;
      const deadline = Number.isFinite(timeoutMs)
        ? new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
            timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
          })
        : undefined;
      const inference = options.infer(encoded.input, controller.signal);
      output = await (deadline ? Promise.race([inference, deadline]) : inference);
      options.signal?.throwIfAborted();
    } catch {
      options.signal?.throwIfAborted();
      return { reason: controller.signal.aborted ? 'timeout' : 'model-unavailable' };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
    }

    const distribution = getTalibusDistribution(output, encoded.actions);
    return distribution ? { distribution } : { reason: 'invalid-output' };
  }

  /**
   * 规则策略决策（Low/Medium 出牌与建议、以及所有档位的模型回退）。
   *
   * @param random 抽样随机流（权益模拟 + 动作采样）。缺省用 `Math.random`；
   *               AI 建议传入自己的一条，避免规则估值与回退消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  public decideAction(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    random: () => number = Math.random
  ): AIActionDecision {
    const adaptiveStyle = this.opponentModel.getAdaptiveStyle(
      this.baseStyle,
      playerId,
      snapshot.players.filter(player => player.inGame && player.isActive).map(player => player.id)
    );
    this.manager.setStyleProfile(adaptiveStyle);
    const fallbackManagerInsights = this.createFallbackManagerInsights(validActions);
    const mergedInsights = this.composeInsights(adaptiveStyle, fallbackManagerInsights);

    const aiState = this.mapper.mapSnapshot(snapshot, this.humanPlayerId, playerId);
    const aiPlayer = aiState.players.find(player => player.id === playerId);
    if (!aiPlayer) {
      return { action: 'check', amount: 0, confidence: 0, reasoning: 'Missing player state.', insights: mergedInsights };
    }

    const hero = snapshot.players.find(player => player.id === playerId);
    const estimate = hero && this.profileId === 'jax' && this.options.jaxEquity !== 'legacy'
      ? { ...estimateJaxEquity(snapshot, hero, validActions, random), validActions }
      : undefined;
    const raw = this.manager.chooseAction(aiPlayer, aiState, estimate, random);
    if (estimate && this.options.onJaxRangeDecision) {
      try {
        this.options.onJaxRangeDecision({ ...estimate.diagnostics });
      } catch {
        console.warn('[Jax] Could not report a range estimate');
      }
    }
    const decisionInsights = this.composeInsights(adaptiveStyle, raw.insights ?? fallbackManagerInsights);
    // 策略建议可以偏向加注，但对外展示的动作和概率必须服从权威规则的权限。
    const distribution = decisionInsights.strategy.distribution;
    const validWeight = validActions.reduce((sum, action) => sum + (distribution[action] || 0), 0);
    decisionInsights.strategy.validActions = [...validActions];
    decisionInsights.strategy.distribution = Object.fromEntries(validActions.map(action => [
      action,
      validWeight > 0 ? (distribution[action] || 0) / validWeight : 1 / validActions.length
    ]));
    return this.normalizeDecision(raw, snapshot, playerId, validActions, decisionInsights);
  }

  public beginHand(snapshot: GameStateSnapshot): void {
    this.opponentModel.beginHand(snapshot.players.map(player => player.id));
  }

  public recordAction(snapshot: GameStateSnapshot, playerId: number, action: string): void {
    const player = snapshot.players.find(item => item.id === playerId);
    if (!player) {
      return;
    }
    const amountToCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
    this.opponentModel.recordAction(playerId, snapshot.state, action, amountToCall);
  }

  public resetLearning(): void {
    this.opponentModel.reset();
  }

  private normalizeDecision(
    raw: AIDecision,
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[],
    insights: AIActionInsights
  ): AIActionDecision {
    const player = snapshot.players.find(item => item.id === playerId);
    if (!player) {
      return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }

    const callAmount = Math.max(0, snapshot.currentBet - player.chipsInPot);
    const supportsRaise = validActions.includes('raise') || validActions.includes('bet');
    const supportsCall = validActions.includes('call');
    const supportsCheck = validActions.includes('check');
    const supportsFold = validActions.includes('fold');

    if (raw.action === 'raise' || raw.action === 'bet') {
      if (!supportsRaise) {
        return this.fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw, insights);
      }

      const minRaise = Math.max(1, snapshot.lastRaiseSize || snapshot.blinds.big);
      const maxRaise = Math.max(0, player.chips - callAmount);
      const requestedRaise = Math.max(minRaise, Math.floor(raw.amount || minRaise));
      const raiseAmount = Math.min(requestedRaise, maxRaise);

      if (raiseAmount > 0) {
        return {
          action: 'raise',
          amount: raiseAmount,
          confidence: raw.confidence,
          reasoning: raw.reasoning,
          insights
        };
      }
    }

    if (raw.action === 'call' && supportsCall) {
      return { action: 'call', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }

    if (raw.action === 'check' && supportsCheck) {
      return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }

    if (raw.action === 'fold' && supportsFold) {
      return { action: 'fold', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }

    return this.fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw, insights);
  }

  private fallbackForUnavailableAction(
    supportsCall: boolean,
    supportsCheck: boolean,
    supportsFold: boolean,
    raw: AIDecision,
    insights: AIActionInsights
  ): AIActionDecision {
    if (supportsCall) {
      return { action: 'call', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    if (supportsCheck) {
      return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    if (supportsFold) {
      return { action: 'fold', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
  }

  private composeInsights(adaptiveStyle: AIStyleProfile, managerInsights: AIDecisionInsights): AIActionInsights {
    const baseStyle = this.toStyleSnapshot(this.baseStyle);
    const adaptive = this.toStyleSnapshot(adaptiveStyle);
    const styleDelta = this.toStyleDeltaSnapshot({
      aggression: adaptive.aggression - baseStyle.aggression,
      bluffRate: adaptive.bluffRate - baseStyle.bluffRate,
      semiBluffRate: adaptive.semiBluffRate - baseStyle.semiBluffRate,
      looseFactor: adaptive.looseFactor - baseStyle.looseFactor,
      betSizing: adaptive.betSizing - baseStyle.betSizing
    });

    return {
      profileId: this.profileId,
      baseStyle,
      adaptiveStyle: adaptive,
      styleDelta,
      context: { ...managerInsights.context },
      strategy: {
        distribution: { ...managerInsights.strategy.distribution },
        validActions: [...managerInsights.strategy.validActions],
        rules: { ...managerInsights.strategy.rules }
      }
    };
  }

  private toStyleSnapshot(style: AIStyleProfile): AIStyleSnapshot {
    return {
      aggression: this.clamp(style.aggression),
      bluffRate: this.clamp(style.bluffRate),
      semiBluffRate: this.clamp(style.semiBluffRate),
      looseFactor: this.clamp(style.looseFactor),
      betSizing: this.clamp(style.betSizing)
    };
  }

  private toStyleDeltaSnapshot(style: AIStyleProfile): AIStyleSnapshot {
    return {
      aggression: this.clampDelta(style.aggression),
      bluffRate: this.clampDelta(style.bluffRate),
      semiBluffRate: this.clampDelta(style.semiBluffRate),
      looseFactor: this.clampDelta(style.looseFactor),
      betSizing: this.clampDelta(style.betSizing)
    };
  }

  private createFallbackManagerInsights(validActions: string[]): AIDecisionInsights {
    const normalizedActions = validActions.length > 0 ? validActions : ['check'];
    const actionWeight = normalizedActions.length > 0 ? 1 / normalizedActions.length : 0;
    const distribution: Record<string, number> = {};
    for (const action of normalizedActions) {
      distribution[action] = actionWeight;
    }

    return {
      context: {
        equity: 0,
        potOdds: 0,
        spr: 0,
        boardTexture: 'dry',
        handCategory: 'air'
      },
      strategy: {
        distribution,
        validActions: [...normalizedActions],
        rules: { ...getAIProfile(this.profileId).rules }
      }
    };
  }

  private clamp(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
  }

  private clampDelta(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(-1, value));
  }

  private buildStyleProfile(config: AIConfig): AIStyleProfile {
    return {
      aggression: config.aggression,
      bluffRate: config.bluffRate,
      semiBluffRate: 0.2,
      looseFactor: 0.1,
      betSizing: 0.6
    };
  }
}

