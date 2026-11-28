import {
  AIDecisionService,
  type AIAction,
  type AIActionInsights,
  type TalibusDecision,
  type TalibusDistributionEntry,
  type TalibusFallbackReason,
  type TalibusSearchMetadata
} from '../ai/engine/AIDecisionService';
import { applyTalibusAction, safeBotAction, tryBotDecision } from '../ai/engine/botAction';
import type { TalibusInference } from '../ai/talibus/policy';
import { AIConfig } from '../ai/config/aiConfig';
import {
  type BotTier,
  getRuleProfileId,
  getSuggestionTier,
  normalizeBotTier,
  normalizeBotTiers,
  resizeBotTiers,
  tierHasSearch,
  tierUsesModel
} from '../ai/config/aiProfiles';
import { OpponentMemory, opponentMemoryStreet, usableMemoryPhases, type OpponentMemorySnapshot } from '../ai/learning/opponentMemory';
import { recordPublicAction } from '../ai/learning/publicActionMemory';
import type { TalibusMemoryPairReview } from '../ai/talibus/memoryPairReview';
import { runMemoryPairReview } from '../ai/talibus/memoryPairReview';
import type { TalibusSearchStatus } from '../ai/talibus/search';
import { hasUsableOpponentMemoryEvidence } from '../ai/talibus/memoryAdjustment';
import { isMemoryTier, memorySearchContext } from '../ai/talibus/memorySeatPolicy';
import { createSeededRandom, drawSeed, seedFromString } from '../ai/talibus/seededRandom';
import { GameStateManager } from '../services/GameStateManager';
import { computeShowdownSettlement, type ShowdownSettlement } from '../services/showdownSettlement';
import type { LocalGameOptions } from '../types/localGameOptions';
import type { PublicHandAction } from '../types/gameTypes';
import { getPrimaryShowdownWinnerId } from '../utils/showdownUtils';

type ShowdownSummary = ShowdownSettlement;

/** 配对复核默认总预算：一次决策里搜索与复核共享这个额度。 */
const DEFAULT_MEMORY_PAIR_BUDGET_MS = 6000;
/** 剩余预算低于这个值时直接跳过复核，绝不为了复盘拖慢出牌。 */
const MIN_MEMORY_PAIR_BUDGET_MS = 400;

export interface TalibusStats {
  model: number;
  fallback: number;
  searchAttempts: number;
  searchChanged: number;
  searchKept: number;
  searchIncomplete: number;
  modelFallback: number;
  /** 本手搜索中真正参考到对手记忆的决策数。 */
  memoryReferenced: number;
  /** 同条件配对复核确认记忆改变了最终动作的次数。 */
  memoryPairConfirmed: number;
  /** 配对完成但两侧动作相同的次数（记忆未改变最终动作）。 */
  memoryPairUnconfirmed: number;
  /** 预算不足或超时导致配对没跑完的次数（归因未确认）。 */
  memoryPairSkipped: number;
  last: TalibusDecision | null;
}

/** 决策服务内部来源 → 对外的实现中立来源。 */
const toDecisionSource = (source: TalibusDecision['source']): BotDecisionSource =>
  source === 'talibus' ? 'model' : source === 'jax-fallback' ? 'model-fallback' : 'safe-fallback';

export type SuggestionStatus = 'loading' | 'ready' | 'fallback' | 'unavailable';

/**
 * 建议的实现来源，保持实现中立：`rules` 是规则策略，`model` 是策略模型。
 * 用户看到的档位由 `tier` 表达，界面不再出现旧模型名。
 */
export type SuggestionSource = 'rules' | 'model';

/** The panel reads the cache only; the suggestion arrives asynchronously when it needs search. */
export interface HumanSuggestion {
  status: SuggestionStatus;
  /** 本条建议按哪个档位计算；全 Low 桌也会到 Medium，Max 桌按 Xhigh。 */
  tier: BotTier;
  source: SuggestionSource;
  action: AIAction | null;
  amount: number;
  confidence: number | null;
  distribution?: TalibusDistributionEntry[];
  reason?: TalibusFallbackReason;
  insights?: AIActionInsights;
  /** Xhigh 档建议的搜索状态；规则档与 High 档没有这项。 */
  search?: TalibusSearchMetadata;
}

/**
 * 一次电脑玩家出牌的实际来源，实现中立。
 *
 * `rules` 规则策略、`model` 策略模型、`model-fallback` 模型回退到规则、`safe-fallback` 安全动作。
 */
export type BotDecisionSource = 'rules' | 'model' | 'model-fallback' | 'safe-fallback';

/** One bot action, captured from the decision that actually produced it. */
export interface BotDecisionRecord {
  playerId: number;
  playerName: string;
  botProfile: BotTier;
  source: BotDecisionSource;
  stage: 'betting' | 'flop' | 'turn' | 'river';
  /** Index of the action this decision produced inside `publicHand.actions`. */
  actionIndex: number;
  action: AIAction;
  amount: number;
  /** 规则档位按动作聚合；模型档位保留加注尺度明细。 */
  distribution?: Array<{ action: AIAction; amount?: number; probability: number }>;
  equity?: number;
  potOdds?: number;
  boardTexture?: string;
  handCategory?: string;
  reasoning?: string;
  confidence?: number;
  fallbackReason?: TalibusFallbackReason;
  durationMs?: number;
  search?: TalibusSearchMetadata;
  /** 同条件配对复核结果；只有确认改选时才说明记忆改变了最终动作。 */
  memoryPair?: TalibusMemoryPairReview;
}

type BotDecisionContext = Pick<BotDecisionRecord, 'playerId' | 'playerName' | 'stage' | 'actionIndex'>;
type BotDecisionExplanation = Pick<
  BotDecisionRecord,
  'distribution' | 'equity' | 'potOdds' | 'boardTexture' | 'handCategory' | 'reasoning' | 'confidence'
>;

interface AdapterState {
  handNumber: number;
  canStartHand: boolean;
  startHandBlockedReason: string | null;
  stage: string;
  players: Array<{
    id: number;
    name: string;
    chips: number;
    cards: Array<{ suit: string; rank: string; id?: string }>;
    isActive: boolean;
    isSittingOut: boolean;
    chipsInPot: number;
    isDealer: boolean;
    isAI: boolean;
    position: string;
    botProfile?: BotTier;
  }>;
  communityCards: Array<{ suit: string; rank: string; id?: string }>;
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
  amountToCall: number;
  blinds: { small: number; big: number };
  potBreakdown: Array<{ amount: number; eligiblePlayerIds: number[]; isUncalled?: boolean }>;
  showdownSummary: ShowdownSummary | null;
  canHumanAct: boolean;
  humanValidActions: string[];
  humanSuggestion: HumanSuggestion | null;
  botProfiles: BotTier[];
  talibusStats: TalibusStats | null;
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
  publicHandPlayerIds: number[];
  godViewEnabled: boolean;
  botDecisions: BotDecisionRecord[];
  /** The current hand's public action log, the same source `actionIndex` points into. */
  handActions: PublicHandAction[];
}

interface PlayerSetup {
  seatCount: number;
  botCount: number;
  aiConfig?: AIConfig;
  botProfiles?: BotTier[];
  /**
   * 旧版逐座位「对手记忆」开关，仅为兼容旧调用方保留：
   * 该座位**原始值是旧 Talibus+ ID** 且开关为真时升级成 Max。新代码不需要传。
   */
  memorySeats?: boolean[];
}

export class SimpleGameAdapter {
  private readonly gameStateManager: GameStateManager;
  private botDecisionService: AIDecisionService;
  private suggestionDecisionService: AIDecisionService;
  private readonly humanPlayerId = 0;
  private readonly maxAutoActionsPerTurn = 24;
  private pendingStageTransition: ReturnType<typeof setTimeout> | null = null;
  private pendingBotTurn: AbortController | null = null;
  /** 后台配对复核；换手、重开桌与离桌时必须一并取消，避免继续发推理请求。 */
  private readonly pendingMemoryReviews = new Set<AbortController>();
  private talibusStats: TalibusStats = {
    model: 0,
    fallback: 0,
    searchAttempts: 0,
    searchChanged: 0,
    searchKept: 0,
    searchIncomplete: 0,
    modelFallback: 0,
    memoryReferenced: 0,
    memoryPairConfirmed: 0,
    memoryPairUnconfirmed: 0,
    memoryPairSkipped: 0,
    last: null
  };
  private suggestion: HumanSuggestion | null = null;
  private suggestionSignature: string | null = null;
  private pendingSuggestion: { signature: string; controller: AbortController } | null = null;
  private suggestionEpoch = 0;
  private onUpdate: ((data: AdapterState) => void) | null = null;
  private showdownSummary: ShowdownSummary | null = null;
  private godViewEnabled = false;
  private botDecisions: BotDecisionRecord[] = [];
  /** 同桌共享的逐玩家对手记忆；重新开桌时清空。 */
  private readonly opponentMemory = new OpponentMemory();
  private handCounter = 0;
  /** 每次重开桌自增；手数会在重开桌后回到同值，配对复核靠它区分新旧牌桌。 */
  private tableEpoch = 0;
  /** 离桌后置位：迟到的配对复核不再回填统计。 */
  private disposed = false;
  private resolvedShowdownHandCounter = -1;
  private currentSetup: PlayerSetup = {
    seatCount: 3,
    botCount: 2,
    botProfiles: resizeBotTiers(undefined, 2)
  };

  constructor(private readonly options: LocalGameOptions = {}) {
    this.gameStateManager = new GameStateManager({
      minBet: 10,
      blinds: { small: 5, big: 10 },
      maxPlayers: 6,
      startingChips: 1000
    });
    this.botDecisionService = AIDecisionService.fromProfile('simple', this.humanPlayerId);
    this.suggestionDecisionService = AIDecisionService.fromProfile('simple', this.humanPlayerId);
    this.applySetup(this.currentSetup, false);
  }

  setOnUpdate(callback: (data: AdapterState) => void) {
    this.onUpdate = callback;
  }

  /** Reveals bot hole cards; the cached suggestion is reused so the toggle never reruns the AI. */
  setGodView(enabled: boolean) {
    this.godViewEnabled = enabled;
    this.notifyUpdate();
  }

  dispose(): void {
    this.disposed = true;
    this.onUpdate = null;
    this.godViewEnabled = false;
    this.botDecisions = [];
    this.opponentMemory.reset();
    this.invalidateSuggestion();
    this.clearPendingStageTransition();
    this.cancelBotTurn();
  }

  startGame() {
    try {
      const snapshot = this.gameStateManager.getSnapshot();
      if (snapshot.state !== 'waiting' && snapshot.state !== 'showdown') return false;
      if (snapshot.state === 'showdown') {
        this.resolveShowdownIfNeeded(snapshot);
      }
      const result = this.gameStateManager.startGame();
      if (result) {
        this.clearPendingStageTransition();
        this.cancelBotTurn();
        this.invalidateSuggestion();
        this.godViewEnabled = false;
        this.botDecisions = [];
        this.showdownSummary = null;
        this.handCounter += 1;
        this.resolvedShowdownHandCounter = -1;
        const nextSnapshot = this.gameStateManager.getSnapshot();
        this.botDecisionService.beginHand(nextSnapshot);
        this.suggestionDecisionService.beginHand(nextSnapshot);
        this.notifyUpdate();
        this.autoPlayFromCurrentTurn();
      }
      return result;
    } catch (error) {
      console.error('Failed to start game:', error);
      return false;
    }
  }

  configurePlayers(setup: PlayerSetup) {
    this.applySetup(setup, true);
  }

  playerAction(action: 'fold' | 'check' | 'call' | 'raise', amount: number = 0) {
    try {
      if (!this.isHumanTurn()) {
        return false;
      }

      const currentPlayer = this.gameStateManager.getCurrentPlayer();
      if (!currentPlayer || currentPlayer.id !== this.humanPlayerId) {
        return false;
      }

      const success = this.executeAction(currentPlayer.id, action, amount);
      if (!success) {
        return false;
      }

      this.invalidateSuggestion();
      this.clearPendingStageTransition();
      this.notifyUpdate();
      this.progressAfterSuccessfulAction();
      return true;
    } catch (error) {
      console.error('Player action failed:', error);
      return false;
    }
  }

  isHumanTurn(): boolean {
    if (this.pendingStageTransition !== null || this.gameStateManager.isBettingRoundComplete()) {
      return false;
    }
    const snapshot = this.gameStateManager.getSnapshot();
    if (snapshot.state === 'waiting' || snapshot.state === 'showdown') {
      return false;
    }

    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
    if (!currentPlayer || currentPlayer.id !== this.humanPlayerId || !currentPlayer.inGame || !currentPlayer.isActive) {
      return false;
    }

    return this.gameStateManager.getValidActions(this.humanPlayerId).length > 0;
  }

  getHumanValidActions(): string[] {
    if (!this.isHumanTurn()) {
      return [];
    }

    return this.gameStateManager.getValidActions(this.humanPlayerId);
  }

  getCurrentState(): AdapterState {
    let snapshot = this.gameStateManager.getSnapshot();
    if (snapshot.state === 'showdown') {
      this.resolveShowdownIfNeeded(snapshot);
      snapshot = this.gameStateManager.getSnapshot();
    }

    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
    const humanPlayer = snapshot.players.find(player => player.id === this.humanPlayerId);
    const amountToCall = Math.max(0, (snapshot.currentBet || 0) - (humanPlayer?.chipsInPot || 0));
    const activePlayers = snapshot.players.filter(player => player.inGame && player.isActive);
    const canHumanAct = this.isHumanTurn();
    const humanValidActions = this.getHumanValidActions();
    const humanSuggestion = this.resolveHumanSuggestion(snapshot, canHumanAct, humanValidActions);
    const showdownWinnerId =
      snapshot.state === 'showdown'
        ? getPrimaryShowdownWinnerId(this.showdownSummary?.pots || [], this.showdownSummary?.payouts || [])
          ?? (activePlayers.length === 1 ? activePlayers[0].id : null)
        : null;
    const showdownReason =
      snapshot.state !== 'showdown'
        ? null
        : this.showdownSummary?.reason ?? (showdownWinnerId !== null ? 'fold' : 'cards');
    const allInPlayerIds = this.showdownSummary?.allInPlayerIds ?? [];
    const publicHandPlayerIds =
      snapshot.state === 'showdown'
        ? this.showdownSummary?.reason === 'cards' && allInPlayerIds.length > 0
          ? activePlayers.map(player => player.id)
          : []
        : activePlayers.length >= 2 &&
            activePlayers.some(player => player.chips === 0) &&
            (snapshot.state === 'river' || activePlayers.filter(player => player.chips > 0).length <= 1) &&
            this.gameStateManager.isBettingRoundComplete()
          ? activePlayers.map(player => player.id)
          : [];

    return {
      ...this.gameStateManager.getHandStartAvailability(),
      stage: this.mapStage(snapshot.state),
      players: snapshot.players.map(player => ({
        id: player.id,
        name: player.name,
        chips: player.chips,
        cards: player.cards,
        isActive: player.inGame && player.isActive,
        isSittingOut: player.chips <= 0 && (!player.inGame || snapshot.state === 'waiting' || snapshot.state === 'showdown'),
        chipsInPot: player.chipsInPot,
        isDealer: player.isDealer || false,
        isAI: player.isAI ?? player.id !== this.humanPlayerId,
        position: player.position || 'Unknown',
        botProfile: player.isAI ? this.getBotProfileForPlayer(player.id) : undefined
      })),
      communityCards: snapshot.communityCards,
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      currentPlayerIndex: snapshot.currentPlayerIndex,
      currentPlayerId: currentPlayer?.id ?? null,
      amountToCall,
      blinds: snapshot.blinds,
      potBreakdown: this.gameStateManager.getPotBreakdown(),
      showdownSummary: this.showdownSummary,
      canHumanAct,
      humanValidActions,
      humanSuggestion,
      botProfiles: [...(this.currentSetup.botProfiles ?? [])],
      talibusStats: this.currentSetup.botProfiles?.some(tierUsesModel) ? { ...this.talibusStats } : null,
      showdownWinnerId,
      showdownReason,
      publicHandPlayerIds,
      godViewEnabled: this.godViewEnabled,
      botDecisions: [...this.botDecisions],
      handNumber: this.handCounter,
      handActions: [...(snapshot.publicHand?.actions ?? [])]
    };
  }

  private progressAfterSuccessfulAction() {
    if (this.finalizeHandIfSinglePlayerRemaining()) {
      this.notifyUpdate();
      return;
    }

    if (this.gameStateManager.isBettingRoundComplete()) {
      this.scheduleNextState();
      return;
    }

    this.gameStateManager.nextPlayer();
    this.notifyUpdate();
    this.autoPlayFromCurrentTurn();
  }

  private autoPlayFromCurrentTurn() {
    const state = this.gameStateManager.getState();
    if (state === 'waiting' || state === 'showdown') {
      return;
    }

    if (this.finalizeHandIfSinglePlayerRemaining()) {
      this.notifyUpdate();
      return;
    }

    let autoActionCount = 0;

    while (autoActionCount < this.maxAutoActionsPerTurn) {
      if (this.finalizeHandIfSinglePlayerRemaining()) {
        this.notifyUpdate();
        return;
      }

      if (this.gameStateManager.isBettingRoundComplete()) {
        this.scheduleNextState();
        return;
      }

      const currentPlayer = this.gameStateManager.getCurrentPlayer();
      if (!currentPlayer) {
        return;
      }

      if (currentPlayer.id === this.humanPlayerId) {
        return;
      }

      const botProfile = this.getBotProfileForPlayer(currentPlayer.id);
      if (tierUsesModel(botProfile) && !this.options.decideBotAction) {
        void this.runTalibusAction(currentPlayer.id);
        return;
      }

      if (botProfile === 'medium' && !this.options.decideBotAction) {
        this.scheduleJaxAction(currentPlayer.id);
        return;
      }

      if (!this.runBotAction(currentPlayer.id)) {
        return;
      }

      this.notifyUpdate();

      if (this.gameStateManager.isBettingRoundComplete()) {
        this.scheduleNextState();
        return;
      }

      this.gameStateManager.nextPlayer();
      this.notifyUpdate();
      autoActionCount++;
    }
  }

  private scheduleNextState() {
    if (this.finalizeHandIfSinglePlayerRemaining()) {
      this.notifyUpdate();
      return;
    }

    const state = this.gameStateManager.getState();
    if (state === 'waiting' || state === 'showdown') {
      return;
    }

    if (this.pendingStageTransition !== null) {
      return;
    }

    this.pendingStageTransition = setTimeout(() => {
      this.pendingStageTransition = null;
      if (this.finalizeHandIfSinglePlayerRemaining()) {
        this.notifyUpdate();
        return;
      }
      this.gameStateManager.nextState();
      this.notifyUpdate();
      this.autoPlayFromCurrentTurn();
    }, this.options.stageTransitionDelayMs ?? 600);
  }

  private clearPendingStageTransition() {
    if (this.pendingStageTransition !== null) {
      clearTimeout(this.pendingStageTransition);
      this.pendingStageTransition = null;
    }
  }

  private runBotAction(playerId: number): boolean {
    const player = this.gameStateManager.getPlayers().find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive) {
      return true;
    }

    const snapshot = this.gameStateManager.getSnapshot();
    const validActions = this.gameStateManager.getValidActions(playerId);
    if (validActions.length === 0) {
      return true;
    }

    const profileId = this.getBotProfileForPlayer(playerId);
    if (!this.currentSetup.aiConfig) {
      this.botDecisionService.setProfile(getRuleProfileId(profileId));
    }
    const context = this.buildDecisionContext(playerId, snapshot);

    const stubDecision = this.options.decideBotAction?.(snapshot, playerId, validActions);
    if (stubDecision) {
      const amount = stubDecision.amount ?? 0;
      if (!this.executeAction(playerId, stubDecision.action, amount)) {
        return this.applySafeFallback(context, profileId, validActions, 'engine-rejected');
      }
      this.botDecisions.push({
        ...context,
        botProfile: profileId,
        // 桩决策替代的是该档位本来会走的那一层：模型档位仍记为 model，规则档位记为 rules。
        source: tierUsesModel(profileId) ? 'model' : 'rules',
        action: stubDecision.action,
        amount
      });
      return true;
    }

    const decision = tryBotDecision(() => this.botDecisionService.decideAction(snapshot, playerId, validActions));
    if (!decision) {
      return this.applySafeFallback(context, profileId, validActions, 'decision-error');
    }
    if (!this.executeAction(playerId, decision.action, decision.amount ?? 0)) {
      return this.applySafeFallback(context, profileId, validActions, 'engine-rejected');
    }
    this.botDecisions.push({
      ...context,
      botProfile: profileId,
      // High 及以上的座位在这里走的仍是规则回退，不是策略模型。
      source: 'rules',
      action: decision.action,
      amount: decision.amount ?? 0,
      ...this.buildDecisionExplanation(decision.insights, validActions, decision.reasoning, decision.confidence)
    });
    return true;
  }

  private applySafeFallback(
    context: BotDecisionContext,
    botProfile: BotTier,
    validActions: readonly string[],
    fallbackReason: TalibusFallbackReason
  ): boolean {
    const action = safeBotAction(validActions);
    if (!this.executeAction(context.playerId, action, 0)) return false;
    this.botDecisions.push({
      ...context,
      botProfile,
      source: 'safe-fallback',
      fallbackReason,
      action,
      amount: 0
    });
    return true;
  }

  private scheduleJaxAction(playerId: number): void {
    if (this.pendingBotTurn) return;
    const turn = new AbortController();
    this.pendingBotTurn = turn;
    // Give rendering and input their own task between expensive estimates.
    setTimeout(() => {
      if (this.pendingBotTurn !== turn) return;
      try {
        if (this.gameStateManager.getCurrentPlayer()?.id !== playerId || this.gameStateManager.isBettingRoundComplete()) return;
        if (!this.runBotAction(playerId)) return;
        this.notifyUpdate();
      } finally {
        if (this.pendingBotTurn === turn) this.pendingBotTurn = null;
      }
      if (!turn.signal.aborted) this.progressAfterSuccessfulAction();
    }, 0);
  }

  private async runTalibusAction(playerId: number): Promise<void> {
    if (this.pendingBotTurn) return;
    const snapshot = this.gameStateManager.getSnapshot();
    const validActions = this.gameStateManager.getValidActions(playerId);
    if (!validActions.length) return;
    const handAtStart = this.handCounter;
    const tableAtStart = this.tableEpoch;
    const context = this.buildDecisionContext(playerId, snapshot);
    const botProfile = this.getBotProfileForPlayer(playerId);

    const hasSearch = tierHasSearch(botProfile);
    const memoryEnabled = isMemoryTier(botProfile);
    const memorySnapshot = memoryEnabled ? this.opponentMemory.getSnapshot() : null;
    // `getSnapshot()` 在一条观察都没有时也会返回对象，所以「能不能参考记忆」必须看是否真有证据。
    // 判据收紧到「本次搜索真的可能用到」：排除自身记录、已经弃牌/不在牌局的座位、
    // all-in 后没有筹码再行动的座位，以及本次搜索走不到的阶段。
    // 注意：这个判据只决定「要不要把记忆交给搜索」，不再决定抽样契约（第 11 轮复审）。
    const memoryEvidence = memorySnapshot !== null && hasUsableOpponentMemoryEvidence(memorySnapshot, {
      searcherId: playerId,
      phases: usableMemoryPhases(snapshot.state),
      currentHand: this.handCounter,
      // all-in 玩家 `inGame/isActive` 仍为 true，但 `chips === 0` 不会再行动，
      // 与 `GameStateManager.canPlayerActInCurrentRound` 的口径保持一致。
      opponentIds: snapshot.players
        .filter(player => player.id !== playerId && player.inGame && player.isActive && player.chips > 0)
        .map(player => player.id)
    });
    const turn = new AbortController();
    this.pendingBotTurn = turn;
    try {
      if (!this.currentSetup.aiConfig) {
        this.botDecisionService.setProfile('jax');
      }
      const startedAt = performance.now();
      // 抽样契约与记忆证据彻底解耦（第 11 轮复审）：带搜索的档位（Xhigh/Max）每个决策点都先从
      // 调用方注入的 random 流里抽一个 32 位种子，搜索侧（模拟发牌与模拟动作抽样）全部由它派生。
      // 于是「同一公开局面 + 同一模型输出 + 同一注入流」下，记忆开关与证据都不再影响抽样：
      // 零调整时两侧必然落到同一个动作与金额；换一条注入流仍会给出另一个种子，外部随机注入照旧决定结果。
      // 注意实际口径（第 12 轮据实现校正）：原模型动作的 roll 仍是直接读注入流的下一个值，
      // 不经种子派生——所以同一决策点会连取两个值（先种子、后 roll），
      // 这正是「相同随机输入下历史路线一逐位结果会变」的原因：流被多消耗一次，而非模型 roll 换了来源。
      // 取种本身抛错时不能让回合卡死在行动位（第 12 轮复审）：不再调用决策服务，
      // proposed 保持 null，走 applyTalibusAction 既有的安全出牌路径提交 check/call/fold，回合照常推进。
      // 注意不能落到 decideBotAction 分支——它同样会拿到这条坏 random 并再次抛错。
      let turnSeed: number | undefined;
      if (hasSearch) {
        try {
          turnSeed = drawSeed(this.options.talibus?.random ?? Math.random);
        } catch (error) {
          if (!turn.signal.aborted) console.error('Bot turn seed failed:', error);
          turnSeed = undefined;
        }
      }
      const seedFailed = hasSearch && turnSeed === undefined;
      const proposed = await (seedFailed
        ? Promise.resolve(null)
        : hasSearch && turnSeed !== undefined
          ? this.botDecisionService.decideTalibusPlusAction(snapshot, playerId, validActions, {
              ...this.options.talibus,
              search: this.options.talibusSearch,
              signal: turn.signal,
              worldSeed: turnSeed,
              searchRandom: createSeededRandom(turnSeed),
              // 记忆上下文只在「本次搜索真可能用到」时才交给搜索；这只影响搜索要不要参考记忆，
              // 不影响上面的抽样种子（否则零证据又会把抽样契约切回去）。
              ...(memorySnapshot && memoryEvidence
                ? memorySearchContext(memorySnapshot, this.handCounter)
                : {})
            })
          : this.botDecisionService.decideBotAction(snapshot, playerId, validActions, {
              ...this.options.talibus,
              signal: turn.signal
            })
      ).catch(() => null);

      // 搜索开始后换手/重置/退出都可能发生：过期结果绝不能再落到牌桌上。
      // 手数在重新开桌后会回到同值，因此还要比对牌桌代次。
      if (this.pendingBotTurn !== turn || turn.signal.aborted) return;
      if (this.handCounter !== handAtStart || this.tableEpoch !== tableAtStart) return;
      if (this.gameStateManager.getCurrentPlayer()?.id !== playerId) return;
      const state = this.gameStateManager.getState();
      if (state === 'waiting' || state === 'showdown' || this.gameStateManager.isBettingRoundComplete()) return;

      const applied = applyTalibusAction(
        proposed, validActions,
        (action, amount) => this.executeAction(playerId, action, amount),
        () => this.botDecisionService.decideAction(snapshot, playerId, validActions),
        startedAt
      );
      if (!applied) return;
      const record = this.recordTalibusDecision(context, botProfile, applied, validActions);
      this.talibusStats[applied.source === 'talibus' ? 'model' : 'fallback']++;
      this.recordTalibusSearchStats(applied, botProfile);
      this.talibusStats.last = applied;
      this.notifyUpdate();
      if (this.pendingBotTurn !== turn) return;
      this.pendingBotTurn = null;
      this.progressAfterSuccessfulAction();

      // 出牌已完成，配对复核只用剩余预算在后台补归因；超时/预算不足都不影响本回合。
      // 复核复用实际决策的种子与实际落地动作，只有记忆侧复现这次出牌时才可能确认改选。
      if (memorySnapshot && memoryEvidence && turnSeed !== undefined && applied.search?.memory?.adjustments) {
        void this.reviewMemoryPair(record, {
          snapshot,
          playerId,
          validActions,
          original: applied.search.original,
          final: { action: applied.action, amount: applied.amount },
          originalStatus: applied.search.status,
          memorySnapshot,
          currentHand: handAtStart,
          searchDurationMs: performance.now() - startedAt,
          seed: turnSeed
        });
      }
    } catch (error) {
      if (!turn.signal.aborted) console.error('Talibus turn failed:', error);
    } finally {
      if (this.pendingBotTurn === turn) this.pendingBotTurn = null;
    }
  }

  /** Snapshot of the hand position an action is about to occupy. */
  private buildDecisionContext(
    playerId: number,
    snapshot: ReturnType<GameStateManager['getSnapshot']>
  ): BotDecisionContext {
    return {
      playerId,
      playerName: snapshot.players.find(player => player.id === playerId)?.name ?? `Bot ${playerId}`,
      stage: snapshot.state === 'showdown' || snapshot.state === 'waiting' ? 'betting' : snapshot.state,
      actionIndex: snapshot.publicHand?.actions.length ?? 0
    };
  }

  /**
   * Rule-based decisions expose their aggregate action probabilities; Talibus keeps its
   * action+size entries so the panel can still show the raise-size breakdown.
   */
  private buildDecisionExplanation(
    insights: AIActionInsights | undefined,
    validActions: readonly string[],
    reasoning?: string,
    confidence?: number
  ): BotDecisionExplanation {
    const explanation: BotDecisionExplanation = { reasoning, confidence };
    if (!insights) return explanation;

    const distribution = validActions
      .map(action => ({
        action: action as AIAction,
        probability: insights.strategy.distribution[action] ?? 0
      }))
      .filter(entry => entry.probability > 0);
    if (distribution.length > 0) explanation.distribution = distribution;

    explanation.equity = insights.context.equity;
    explanation.potOdds = insights.context.potOdds;
    explanation.boardTexture = insights.context.boardTexture;
    explanation.handCategory = insights.context.handCategory;
    return explanation;
  }

  private recordTalibusDecision(
    context: BotDecisionContext,
    botProfile: BotTier,
    applied: TalibusDecision,
    validActions: readonly string[]
  ): BotDecisionRecord {
    const record: BotDecisionRecord = {
      ...context,
      botProfile,
      source: toDecisionSource(applied.source),
      action: applied.action,
      amount: applied.amount,
      durationMs: applied.durationMs
    };

    if (applied.search) record.search = applied.search;

    if (applied.source === 'talibus') {
      record.distribution = applied.distribution.map(entry => ({
        action: entry.action,
        amount: entry.amount,
        probability: entry.probability
      }));
    } else {
      record.fallbackReason = applied.reason;
      if (applied.source === 'jax-fallback') {
        Object.assign(record, this.buildDecisionExplanation(
          applied.insights,
          validActions,
          applied.reasoning,
          applied.confidence
        ));
      }
    }

    this.botDecisions.push(record);
    return record;
  }

  /**
   * 用本回合实际搜索之后的剩余预算，对同一次决策做记忆/基线配对复核。
   * 复核结果回填到已经入列的决策记录上；预算不足、超时或过期都不改变已经出牌的动作。
   */
  private async reviewMemoryPair(
    record: BotDecisionRecord,
    args: {
      snapshot: ReturnType<GameStateManager['getSnapshot']>;
      playerId: number;
      validActions: readonly string[];
      original: { action: AIAction; amount: number };
      final: { action: AIAction; amount: number };
      originalStatus: TalibusSearchStatus;
      memorySnapshot: OpponentMemorySnapshot;
      currentHand: number;
      searchDurationMs: number;
      seed: number;
    }
  ): Promise<void> {
    const options = this.options.memoryPairReview;
    if (options?.enabled === false) return;
    // 没有推理入口时搜索本身走回退，配对复核没有可比较的对象。
    const infer = this.options.talibus?.infer;
    if (!infer) return;

    // 本回合总预算取搜索时限；搜索未设时限时退回配对复核自己的预算。
    const turnBudgetMs = this.options.talibusSearch?.timeLimitMs ?? DEFAULT_MEMORY_PAIR_BUDGET_MS;
    const totalBudgetMs = Math.min(options?.budgetMs ?? turnBudgetMs, turnBudgetMs);
    const remainingMs = Math.floor(totalBudgetMs - args.searchDurationMs);
    const handAtReview = this.handCounter;
    const tableAtReview = this.tableEpoch;

    if (remainingMs < MIN_MEMORY_PAIR_BUDGET_MS) {
      this.recordMemoryPair(record, { status: 'skipped', reason: 'budget', budgetMs: Math.max(0, remainingMs), durationMs: 0 });
      return;
    }

    // 复核挂在自己的 AbortController 上：换手、重开桌与离桌都会取消它，
    // 避免过期任务继续发推理请求或回填旧统计。
    const controller = new AbortController();
    this.pendingMemoryReviews.add(controller);
    let review: TalibusMemoryPairReview;
    try {
      review = await runMemoryPairReview({
        snapshot: args.snapshot,
        playerId: args.playerId,
        validActions: args.validActions,
        original: args.original,
        final: args.final,
        originalStatus: args.originalStatus,
        infer,
        config: this.options.talibusSearch,
        opponentMemory: args.memorySnapshot,
        currentHand: args.currentHand,
        budgetMs: remainingMs,
        seed: args.seed,
        signal: controller.signal
      });
    } finally {
      this.pendingMemoryReviews.delete(controller);
    }
    // 换手或重开桌后迟到的复核结果不再改写新回合的记录。
    // 但「记忆参考」在出牌时就已经累加：只要复核没有真正写入结论，
    // 这一条引用就会永久多于三类结论之和（审查意见 P2）。
    // 因此同桌换手造成的取消要按「归因未确认」计入整桌统计，
    // 只有重开桌/离桌才连统计一起丢弃。
    if (this.disposed || this.tableEpoch !== tableAtReview) return;
    if (controller.signal.aborted || this.handCounter !== handAtReview) {
      this.recordMemoryPair(record, {
        status: 'skipped',
        reason: 'aborted',
        budgetMs: Math.max(0, remainingMs),
        durationMs: 0
      });
      return;
    }
    this.recordMemoryPair(record, review);
  }

  private recordMemoryPair(record: BotDecisionRecord, review: TalibusMemoryPairReview): void {
    record.memoryPair = review;
    if (review.status === 'confirmed') {
      this.talibusStats.memoryPairConfirmed++;
    } else if (review.status === 'unconfirmed') {
      this.talibusStats.memoryPairUnconfirmed++;
    } else {
      this.talibusStats.memoryPairSkipped++;
    }
    this.notifyUpdate();
  }

  private recordTalibusSearchStats(applied: TalibusDecision, botProfile: BotTier): void {
    // 搜索统计行的“原模型回退”只描述带搜索的档位；普通 High 的回退留在整桌 fallback。
    if (tierHasSearch(botProfile) && applied.source !== 'talibus') this.talibusStats.modelFallback++;
    const search = applied.search;
    if (!search) return;
    this.talibusStats.searchAttempts++;
    if (search.status === 'changed') {
      this.talibusStats.searchChanged++;
    } else if (search.status === 'kept') {
      this.talibusStats.searchKept++;
    } else {
      this.talibusStats.searchIncomplete++;
    }
    if (search.memory?.shifted) this.talibusStats.memoryReferenced++;
  }

  private cancelBotTurn(): void {
    this.pendingBotTurn?.abort();
    this.pendingBotTurn = null;
    this.cancelMemoryReviews();
  }

  /** 换手、重开桌与离桌时取消所有仍在跑的配对复核。 */
  private cancelMemoryReviews(): void {
    for (const controller of this.pendingMemoryReviews) controller.abort();
    this.pendingMemoryReviews.clear();
  }

  private executeAction(
    playerId: number,
    action: 'fold' | 'check' | 'call' | 'raise',
    amount: number
  ): boolean {
    let result;
    const snapshot = this.gameStateManager.getSnapshot();
    const validActions = this.gameStateManager.getValidActions(playerId);

    switch (action) {
      case 'fold':
        result = this.gameStateManager.fold(playerId);
        break;
      case 'check':
        result = this.gameStateManager.check(playerId);
        break;
      case 'call':
        result = this.gameStateManager.call(playerId);
        break;
      case 'raise':
        result = this.gameStateManager.raise(playerId, amount);
        break;
      default:
        return false;
    }

    if (result?.success) {
      this.botDecisionService.recordAction(snapshot, playerId, action);
      this.suggestionDecisionService.recordAction(snapshot, playerId, action);
      this.recordOpponentMemory(snapshot, validActions, playerId);
    }

    return !!result?.success;
  }

  /**
   * 只把本次成功执行且真正写入公开行动日志的一手行动记入对手记忆。
   * 重复提交、失败行动与搜索模拟都不会通过这里。
   */
  private recordOpponentMemory(
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    validActions: string[],
    playerId: number
  ): void {
    recordPublicAction(this.opponentMemory, {
      snapshot,
      publicActions: this.gameStateManager.getSnapshot().publicHand?.actions,
      validActions,
      playerId,
      hand: this.handCounter
    });
  }

  private finalizeHandIfSinglePlayerRemaining(): boolean {
    const state = this.gameStateManager.getState();
    if (state === 'waiting' || state === 'showdown') {
      return false;
    }

    if (this.gameStateManager.getActiveInGamePlayers().length > 1) {
      return false;
    }

    this.clearPendingStageTransition();
    this.gameStateManager.forceShowdown();
    return true;
  }

  private resolveHumanSuggestion(
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    canHumanAct: boolean,
    validActions: string[]
  ): HumanSuggestion | null {
    if (!canHumanAct || validActions.length === 0) {
      return null;
    }

    const tier = getSuggestionTier(this.currentSetup.botProfiles ?? []);
    const signature = this.buildSuggestionSignature(snapshot, validActions);
    if (this.suggestion && this.suggestionSignature === signature) {
      return this.suggestion;
    }

    // Low/Medium 桌用规则策略同步出建议，不进入等待态。
    if (!tierUsesModel(tier)) {
      if (!this.currentSetup.aiConfig) {
        this.suggestionDecisionService.setProfile(getRuleProfileId(tier));
      }
      // 规则建议同样要隔离随机源：权益模拟与动作采样会抽取上千次随机数，
      // 读全局 Math.random 就等于「打开建议面板」改变了后续发牌与 Bot 出牌。
      const decision = this.suggestionDecisionService.decideAction(
        snapshot,
        this.humanPlayerId,
        validActions,
        this.suggestionRandom(signature)
      );
      this.suggestion = {
        status: 'ready',
        tier,
        source: 'rules',
        action: decision.action,
        amount: decision.amount,
        confidence: decision.confidence,
        insights: decision.insights
      };
      this.suggestionSignature = signature;
      return this.suggestion;
    }

    if (this.pendingSuggestion?.signature !== signature) {
      this.startModelSuggestion(tier, snapshot, validActions, signature);
    }
    return this.suggestion;
  }

  /**
   * Starts one model suggestion per situation signature. The UI keeps rendering the cached
   * loading state while inference (and, for Xhigh, search) runs, so slow model loads never
   * block the player's controls.
   */
  private startModelSuggestion(
    tier: BotTier,
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    validActions: string[],
    signature: string
  ): void {
    this.cancelPendingSuggestion();
    const controller = new AbortController();
    const epoch = this.suggestionEpoch;
    this.suggestion = { status: 'loading', tier, source: 'model', action: null, amount: 0, confidence: null };
    this.suggestionSignature = signature;
    this.pendingSuggestion = { signature, controller };
    void this.requestModelSuggestion(tier, snapshot, validActions, signature, epoch, controller);
  }

  /**
   * 建议专用随机流：注入值优先，否则按局面签名派生。
   *
   * 这条流绝不能来自任何共享来源：`options.talibus.random` 供电脑玩家出牌抽样，
   * 全局 `Math.random` 供发牌与电脑默认抽样；读其中任何一条都会让「打开建议面板」
   * 改变后续发牌或 Bot 动作，等于建议写入了牌桌状态。
   *
   * 规则建议（Low/Medium）与模型建议、模型回退都走它，所以它按签名派生而不是共用一条，
   * 同一个局面可复现，跨局面又自然不同。
   */
  private suggestionRandom(signature: string): () => number {
    return this.options.suggestionRandom ?? createSeededRandom(seedFromString(signature));
  }

  private async requestModelSuggestion(
    tier: BotTier,
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    validActions: string[],
    signature: string,
    epoch: number,
    controller: AbortController
  ): Promise<void> {
    const withSearch = tierHasSearch(tier);
    const suggestionRandom = this.suggestionRandom(signature);
    let next: HumanSuggestion;
    try {
      const decision = await this.suggestionDecisionService.decideSuggestionAction(
        snapshot,
        this.humanPlayerId,
        validActions,
        {
          ...this.options.talibus,
          random: suggestionRandom,
          signal: controller.signal,
          // 推理与搜索共用一个总预算：面板只承诺一个时长，两段不能各算各的。
          totalTimeoutMs: this.options.suggestionTotalTimeoutMs,
          // Xhigh 建议在模型 argmax 之上再做一轮只读搜索；High 只取模型动作。
          withSearch,
          ...(withSearch
            ? {
              search: this.options.talibusSearch,
              searchRandom: createSeededRandom(drawSeed(suggestionRandom))
            }
            : {})
        }
      );
      next = decision.source === 'talibus'
        ? {
          status: 'ready',
          tier,
          source: 'model',
          action: decision.action,
          amount: decision.amount,
          confidence: decision.confidence,
          distribution: decision.distribution,
          search: decision.search
        }
        : {
          status: 'fallback',
          tier,
          source: 'model',
          action: decision.action,
          amount: decision.amount,
          confidence: decision.confidence,
          reason: decision.reason
        };
    } catch {
      if (controller.signal.aborted || this.suggestionEpoch !== epoch) {
        return;
      }
      next = { status: 'unavailable', tier, source: 'model', action: null, amount: 0, confidence: null };
    }

    if (controller.signal.aborted || this.suggestionEpoch !== epoch || this.suggestionSignature !== signature) {
      return;
    }
    this.suggestion = next;
    if (this.pendingSuggestion?.controller === controller) {
      this.pendingSuggestion = null;
    }
    this.notifyUpdate();
  }

  private cancelPendingSuggestion(): void {
    if (this.pendingSuggestion) {
      this.pendingSuggestion.controller.abort();
      this.pendingSuggestion = null;
    }
  }

  /** Drops cached and in-flight suggestions when the situation can no longer use them. */
  private invalidateSuggestion(): void {
    this.suggestionEpoch += 1;
    this.cancelPendingSuggestion();
    this.suggestion = null;
    this.suggestionSignature = null;
  }

  /** Only the human's own cards and public state shape the cache key. */
  private buildSuggestionSignature(
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    validActions: string[]
  ): string {
    const human = snapshot.players.find(player => player.id === this.humanPlayerId);
    return JSON.stringify({
      hand: this.handCounter,
      state: snapshot.state,
      round: snapshot.round,
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      blinds: snapshot.blinds,
      board: snapshot.communityCards.map(card => `${card.rank}${card.suit}`),
      hole: human?.cards.map(card => `${card.rank}${card.suit}`) ?? [],
      seats: snapshot.players.map(player => [
        player.id,
        player.chips,
        player.chipsInPot,
        player.inGame,
        player.isActive,
        player.isDealer || false
      ]),
      currentPlayerId: snapshot.players[snapshot.currentPlayerIndex]?.id ?? null,
      startingStack: snapshot.publicHand?.startingStack ?? null,
      contributions: snapshot.publicHand?.seats.map(seat => [seat.playerId, seat.totalContribution]) ?? [],
      actions: snapshot.publicHand?.actions.map(action => [
        action.stage,
        action.playerId,
        action.action,
        action.amount,
        action.totalTo,
        action.previousBet,
        action.previousContribution,
        action.previousPot,
        action.minRaiseSize,
        action.allIn
      ]) ?? [],
      validActions
    });
  }

  private mapStage(stage: string): string {
    const mapping: Record<string, string> = {
      waiting: 'idle',
      betting: 'pre-flop',
      flop: 'flop',
      turn: 'turn',
      river: 'river',
      showdown: 'showdown'
    };
    return mapping[stage] || 'idle';
  }

  private notifyUpdate() {
    if (this.onUpdate) {
      this.onUpdate(this.getCurrentState());
    }
  }

  private applySetup(setup: PlayerSetup, shouldNotify: boolean) {
    const normalized = this.normalizeSetup(setup);
    this.currentSetup = normalized;

    if (normalized.aiConfig) {
      this.botDecisionService = new AIDecisionService(normalized.aiConfig, this.humanPlayerId);
      this.suggestionDecisionService = new AIDecisionService(normalized.aiConfig, this.humanPlayerId);
    } else {
      // Every bot keeps its own profile, so the shared service switches per turn.
      this.botDecisionService = AIDecisionService.fromProfile('jax', this.humanPlayerId, {
        onJaxRangeDecision: this.options.onJaxRangeDecision
      });
      const suggestionTier = getSuggestionTier(normalized.botProfiles ?? []);
      this.suggestionDecisionService = AIDecisionService.fromProfile(
        getRuleProfileId(suggestionTier),
        this.humanPlayerId
      );
    }
    this.botDecisionService.resetLearning();
    this.suggestionDecisionService.resetLearning();

    this.clearPendingStageTransition();
    this.cancelBotTurn();
    this.invalidateSuggestion();
    this.godViewEnabled = false;
    this.botDecisions = [];
    this.talibusStats = {
      model: 0,
      fallback: 0,
      searchAttempts: 0,
      searchChanged: 0,
      searchKept: 0,
      searchIncomplete: 0,
      modelFallback: 0,
      memoryReferenced: 0,
      memoryPairConfirmed: 0,
      memoryPairUnconfirmed: 0,
      memoryPairSkipped: 0,
      last: null
    };
    this.gameStateManager.reset();
    this.showdownSummary = null;
    this.resolvedShowdownHandCounter = -1;
    this.handCounter = 0;
    this.tableEpoch += 1;
    this.opponentMemory.reset();
    this.seedPlayers(normalized);

    if (shouldNotify) {
      this.notifyUpdate();
    }
  }

  private normalizeSetup(setup: PlayerSetup): PlayerSetup {
    const rawSeatCount = Number.isFinite(setup.seatCount) ? setup.seatCount : 2;
    const rawBotCount = Number.isFinite(setup.botCount) ? setup.botCount : 1;
    const seatCount = Math.min(6, Math.max(2, Math.floor(rawSeatCount)));
    const maxBots = seatCount - 1;
    const botCount = Math.min(maxBots, Math.max(0, Math.floor(rawBotCount)));
    const botProfiles = normalizeBotTiers(setup.botProfiles, botCount, setup.memorySeats);
    return {
      seatCount,
      botCount,
      aiConfig: setup.aiConfig,
      botProfiles
    };
  }

  private getBotProfileForPlayer(playerId: number): BotTier {
    const profiles = this.currentSetup.botProfiles ?? [];
    return normalizeBotTier(profiles[playerId - 1]);
  }

  private seedPlayers(setup: PlayerSetup) {
    this.gameStateManager.addPlayer({
      id: 0,
      name: 'You',
      chips: this.options.initialChips?.[0] ?? 1000,
      isDealer: false,
      isAI: false,
      position: 'Seat 1'
    });

    for (let i = 1; i <= setup.botCount; i++) {
      this.gameStateManager.addPlayer({
        id: i,
        name: `Bot ${i}`,
        chips: this.options.initialChips?.[i] ?? 1000,
        isDealer: false,
        isAI: true,
        position: `Seat ${i + 1}`
      });
    }
  }

  resetGame() {
    // 重新开桌：对手记忆回到空状态，档位保持当前选择（记忆只由 Max 档位决定）。
    this.applySetup(this.currentSetup, true);
  }

  private resolveShowdownIfNeeded(snapshot: ReturnType<GameStateManager['getSnapshot']>) {
    if (snapshot.state !== 'showdown') {
      return;
    }

    if (this.resolvedShowdownHandCounter === this.handCounter && this.showdownSummary) {
      return;
    }

    const settlement = computeShowdownSettlement(this.gameStateManager);
    if (!settlement) return;

    this.gameStateManager.settlePayouts(settlement.payouts);
    this.showdownSummary = settlement;
    this.resolvedShowdownHandCounter = this.handCounter;
  }
}
