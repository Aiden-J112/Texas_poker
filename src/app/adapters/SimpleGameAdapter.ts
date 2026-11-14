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
import { AIConfig } from '../ai/config/aiConfig';
import { type BotProfileId, getRuleProfileId, getSuggestionProfileId, normalizeBotProfileId, resizeBotProfiles } from '../ai/config/aiProfiles';
import { GameStateManager } from '../services/GameStateManager';
import type { LocalGameOptions } from '../types/localGameOptions';
import type { PublicHandAction } from '../types/gameTypes';
import pokersolver from 'pokersolver';
import { HandResult } from '../components/poker/utils';
import {
  getPrimaryShowdownWinnerId,
  getWinnerIdSetForHandResults
} from '../utils/showdownUtils';

const { Hand } = pokersolver;

interface ShowdownPotResult {
  amount: number;
  isUncalled?: boolean;
  eligiblePlayerIds: number[];
  winnerIds: number[];
}

interface ShowdownSummary {
  reason: 'fold' | 'cards';
  totalPot: number;
  allInPlayerIds: number[];
  payouts: Array<{ playerId: number; amount: number }>;
  pots: ShowdownPotResult[];
  handResults: HandResult[];
}

export interface TalibusStats {
  model: number;
  fallback: number;
  searchAttempts: number;
  searchChanged: number;
  searchKept: number;
  searchFallback: number;
  last: TalibusDecision | null;
}

export type SuggestionStatus = 'loading' | 'ready' | 'fallback' | 'unavailable';

/** The panel reads the cache only; the Talibus model result arrives asynchronously. */
export interface HumanSuggestion {
  status: SuggestionStatus;
  source: 'simple' | 'jax' | 'talibus';
  action: AIAction | null;
  amount: number;
  confidence: number | null;
  distribution?: TalibusDistributionEntry[];
  reason?: TalibusFallbackReason;
  insights?: AIActionInsights;
}

export type BotDecisionSource = 'simple' | 'jax' | 'talibus' | 'jax-fallback' | 'safe-fallback';

/** One bot action, captured from the decision that actually produced it. */
export interface BotDecisionRecord {
  playerId: number;
  playerName: string;
  botProfile: BotProfileId;
  source: BotDecisionSource;
  stage: 'betting' | 'flop' | 'turn' | 'river';
  /** Index of the action this decision produced inside `publicHand.actions`. */
  actionIndex: number;
  action: AIAction;
  amount: number;
  /** simple/Jax aggregate by action; Talibus keeps its bet-size entries. */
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
}

type BotDecisionContext = Pick<BotDecisionRecord, 'playerId' | 'playerName' | 'stage' | 'actionIndex'>;
type BotDecisionExplanation = Pick<
  BotDecisionRecord,
  'distribution' | 'equity' | 'potOdds' | 'boardTexture' | 'handCategory' | 'reasoning' | 'confidence'
>;

interface AdapterState {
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
    botProfile?: BotProfileId;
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
  botProfiles: BotProfileId[];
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
  botProfiles?: BotProfileId[];
}

export class SimpleGameAdapter {
  private readonly gameStateManager: GameStateManager;
  private botDecisionService: AIDecisionService;
  private suggestionDecisionService: AIDecisionService;
  private readonly humanPlayerId = 0;
  private readonly maxAutoActionsPerTurn = 24;
  private pendingStageTransition: ReturnType<typeof setTimeout> | null = null;
  private pendingBotTurn: AbortController | null = null;
  private talibusStats: TalibusStats = {
    model: 0,
    fallback: 0,
    searchAttempts: 0,
    searchChanged: 0,
    searchKept: 0,
    searchFallback: 0,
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
  private handCounter = 0;
  private resolvedShowdownHandCounter = -1;
  private currentSetup: PlayerSetup = {
    seatCount: 3,
    botCount: 2,
    botProfiles: resizeBotProfiles(undefined, 2)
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
    this.onUpdate = null;
    this.godViewEnabled = false;
    this.botDecisions = [];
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
      talibusStats: this.currentSetup.botProfiles?.some(
        profile => profile === 'talibus' || profile === 'talibus-plus'
      ) ? { ...this.talibusStats } : null,
      showdownWinnerId,
      showdownReason,
      publicHandPlayerIds,
      godViewEnabled: this.godViewEnabled,
      botDecisions: [...this.botDecisions],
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
      if ((botProfile === 'talibus' || botProfile === 'talibus-plus') && !this.options.decideBotAction) {
        void this.runTalibusAction(currentPlayer.id);
        return;
      }

      if (botProfile === 'jax' && !this.options.decideBotAction) {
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
        source: profileId === 'talibus-plus' ? 'talibus' : profileId,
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
      // Talibus seats reach the rule-based service as Jax, never as the model.
      source: profileId === 'simple' ? 'simple' : 'jax',
      action: decision.action,
      amount: decision.amount ?? 0,
      ...this.buildDecisionExplanation(decision.insights, validActions, decision.reasoning, decision.confidence)
    });
    return true;
  }

  private applySafeFallback(
    context: BotDecisionContext,
    botProfile: BotProfileId,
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
    const context = this.buildDecisionContext(playerId, snapshot);
    const botProfile = this.getBotProfileForPlayer(playerId);

    const isTalibusPlus = botProfile === 'talibus-plus';
    const turn = new AbortController();
    this.pendingBotTurn = turn;
    try {
      if (!this.currentSetup.aiConfig) {
        this.botDecisionService.setProfile('jax');
      }
      const startedAt = performance.now();
      const proposed = await (isTalibusPlus
        ? this.botDecisionService.decideTalibusPlusAction(snapshot, playerId, validActions, {
            ...this.options.talibus,
            search: this.options.talibusSearch,
            signal: turn.signal
          })
        : this.botDecisionService.decideBotAction(snapshot, playerId, validActions, {
            ...this.options.talibus,
            signal: turn.signal
          })
      ).catch(() => null);

      // 搜索开始后换手/重置/退出都可能发生：过期结果绝不能再落到牌桌上。
      if (this.pendingBotTurn !== turn || turn.signal.aborted) return;
      if (this.handCounter !== handAtStart) return;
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
      this.recordTalibusDecision(context, botProfile, applied, validActions);
      this.talibusStats[applied.source === 'talibus' ? 'model' : 'fallback']++;
      this.recordTalibusSearchStats(applied);
      this.talibusStats.last = applied;
      this.notifyUpdate();
      if (this.pendingBotTurn !== turn) return;
      this.pendingBotTurn = null;
      this.progressAfterSuccessfulAction();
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
    botProfile: BotProfileId,
    applied: TalibusDecision,
    validActions: readonly string[]
  ): void {
    const record: BotDecisionRecord = {
      ...context,
      botProfile,
      source: applied.source,
      action: applied.action,
      amount: applied.amount,
      durationMs: applied.durationMs
    };

    if (applied.source === 'talibus') {
      record.distribution = applied.distribution.map(entry => ({
        action: entry.action,
        amount: entry.amount,
        probability: entry.probability
      }));
      if (applied.search) record.search = applied.search;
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
  }

  private recordTalibusSearchStats(applied: TalibusDecision): void {
    const search = applied.search;
    if (!search) return;
    this.talibusStats.searchAttempts++;
    if (search.status === 'changed') {
      this.talibusStats.searchChanged++;
    } else if (search.status === 'kept') {
      this.talibusStats.searchKept++;
    } else {
      this.talibusStats.searchFallback++;
    }
  }

  private cancelBotTurn(): void {
    this.pendingBotTurn?.abort();
    this.pendingBotTurn = null;
  }

  private executeAction(
    playerId: number,
    action: 'fold' | 'check' | 'call' | 'raise',
    amount: number
  ): boolean {
    let result;
    const snapshot = this.gameStateManager.getSnapshot();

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
    }

    return !!result?.success;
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

    const profileId = getSuggestionProfileId(this.currentSetup.botProfiles ?? []);
    const signature = this.buildSuggestionSignature(snapshot, validActions);
    if (this.suggestion && this.suggestionSignature === signature) {
      return this.suggestion;
    }

    if (profileId !== 'talibus') {
      if (!this.currentSetup.aiConfig) {
        this.suggestionDecisionService.setProfile(getRuleProfileId(profileId));
      }
      const decision = this.suggestionDecisionService.decideAction(snapshot, this.humanPlayerId, validActions);
      this.suggestion = {
        status: 'ready',
        source: 'jax',
        action: decision.action,
        amount: decision.amount,
        confidence: decision.confidence,
        insights: decision.insights
      };
      this.suggestionSignature = signature;
      return this.suggestion;
    }

    if (this.pendingSuggestion?.signature !== signature) {
      this.startTalibusSuggestion(snapshot, validActions, signature);
    }
    return this.suggestion;
  }

  /**
   * Starts one Talibus suggestion per situation signature. The UI keeps rendering the cached
   * loading state while inference runs, so slow model loads never block the player's controls.
   */
  private startTalibusSuggestion(
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    validActions: string[],
    signature: string
  ): void {
    this.cancelPendingSuggestion();
    const controller = new AbortController();
    const epoch = this.suggestionEpoch;
    this.suggestion = { status: 'loading', source: 'talibus', action: null, amount: 0, confidence: null };
    this.suggestionSignature = signature;
    this.pendingSuggestion = { signature, controller };
    void this.requestTalibusSuggestion(snapshot, validActions, signature, epoch, controller);
  }

  private async requestTalibusSuggestion(
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    validActions: string[],
    signature: string,
    epoch: number,
    controller: AbortController
  ): Promise<void> {
    let next: HumanSuggestion;
    try {
      const decision = await this.suggestionDecisionService.decideSuggestionAction(
        snapshot,
        this.humanPlayerId,
        validActions,
        { ...this.options.talibus, signal: controller.signal }
      );
      next = decision.source === 'talibus'
        ? {
          status: 'ready',
          source: 'talibus',
          action: decision.action,
          amount: decision.amount,
          confidence: decision.confidence,
          distribution: decision.distribution
        }
        : {
          status: 'fallback',
          source: 'talibus',
          action: decision.action,
          amount: decision.amount,
          confidence: decision.confidence,
          reason: decision.reason
        };
    } catch {
      if (controller.signal.aborted || this.suggestionEpoch !== epoch) {
        return;
      }
      next = { status: 'unavailable', source: 'talibus', action: null, amount: 0, confidence: null };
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
      const suggestionProfileId = getSuggestionProfileId(normalized.botProfiles ?? []);
      this.suggestionDecisionService = AIDecisionService.fromProfile(
        getRuleProfileId(suggestionProfileId),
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
      searchFallback: 0,
      last: null
    };
    this.gameStateManager.reset();
    this.showdownSummary = null;
    this.resolvedShowdownHandCounter = -1;
    this.handCounter = 0;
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
    const botProfiles = resizeBotProfiles(setup.botProfiles, botCount);
    return { seatCount, botCount, aiConfig: setup.aiConfig, botProfiles };
  }

  private getBotProfileForPlayer(playerId: number): BotProfileId {
    const profiles = this.currentSetup.botProfiles ?? [];
    return normalizeBotProfileId(profiles[playerId - 1]);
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
    this.applySetup(this.currentSetup, true);
  }

  private resolveShowdownIfNeeded(snapshot: ReturnType<GameStateManager['getSnapshot']>) {
    if (snapshot.state !== 'showdown') {
      return;
    }

    if (this.resolvedShowdownHandCounter === this.handCounter && this.showdownSummary) {
      return;
    }

    const potBreakdown = this.gameStateManager.getPotBreakdown();
    const totalPot = potBreakdown.reduce((sum, pot) => sum + pot.amount, 0);
    const activePlayers = snapshot.players.filter(player => player.inGame && player.isActive);
    const allInPlayerIds = activePlayers.filter(player => player.chips === 0).map(player => player.id);
    const payouts = new Map<number, number>();
    const potResults: ShowdownPotResult[] = [];
    let handResults: HandResult[] = [];

    if (activePlayers.length <= 1) {
      const winnerId = activePlayers[0]?.id ?? null;
      for (const pot of potBreakdown) {
        const recipientId = pot.isUncalled ? pot.eligiblePlayerIds[0] : winnerId;
        if (recipientId !== null) {
          potResults.push({ ...pot, winnerIds: [recipientId] });
          payouts.set(recipientId, (payouts.get(recipientId) || 0) + pot.amount);
        } else {
          potResults.push({ ...pot, winnerIds: [] });
        }
      }

      if (winnerId !== null) {
        handResults = [{
          playerId: winnerId,
          handName: 'Fold Win',
          rank: 0,
          isWinner: true,
          description: 'All opponents folded'
        }];
      }

      this.commitShowdownResult('fold', totalPot, allInPlayerIds, payouts, potResults, handResults);
      return;
    }

    const solvedHands = new Map<number, any>();
    for (const player of activePlayers) {
      try {
        const cards = [...player.cards, ...snapshot.communityCards].map(this.toSolverCard);
        // @ts-ignore pokersolver typing is loose
        solvedHands.set(player.id, Hand.solve(cards));
      } catch (error) {
        console.error('Failed to solve hand for player:', player.id, error);
      }
    }

    for (const pot of potBreakdown) {
      if (pot.isUncalled) {
        const recipientId = pot.eligiblePlayerIds[0];
        potResults.push({ ...pot, winnerIds: [recipientId] });
        payouts.set(recipientId, (payouts.get(recipientId) || 0) + pot.amount);
        continue;
      }
      const eligibleIds = pot.eligiblePlayerIds.filter(id => solvedHands.has(id));
      if (eligibleIds.length === 0) {
        potResults.push({ ...pot, winnerIds: [] });
        continue;
      }

      const eligibleHands = eligibleIds.map(id => solvedHands.get(id));
      // @ts-ignore pokersolver typing is loose
      const winners = Hand.winners(eligibleHands);
      const winnerIds = eligibleIds.filter(id => winners.includes(solvedHands.get(id)));

      potResults.push({ ...pot, winnerIds });
      this.splitPot(pot.amount, winnerIds, snapshot, payouts);
    }

    const fallbackWinnerIds = Array.from(payouts.entries())
      .filter(([, amount]) => amount > 0)
      .map(([playerId]) => playerId);
    const winnerIdSet = getWinnerIdSetForHandResults(potResults, fallbackWinnerIds);

    handResults = activePlayers.map(player => {
      const solved = solvedHands.get(player.id);
      return {
        playerId: player.id,
        handName: solved?.name || 'Unknown',
        rank: solved?.rank || 0,
        description: solved?.descr || 'Hand unavailable',
        isWinner: winnerIdSet.has(player.id)
      };
    });

    this.commitShowdownResult('cards', totalPot, allInPlayerIds, payouts, potResults, handResults);
  }

  private commitShowdownResult(
    reason: 'fold' | 'cards',
    totalPot: number,
    allInPlayerIds: number[],
    payoutsMap: Map<number, number>,
    pots: ShowdownPotResult[],
    handResults: HandResult[]
  ) {
    const payouts = Array.from(payoutsMap.entries())
      .map(([playerId, amount]) => ({ playerId, amount }))
      .filter(payout => payout.amount > 0);

    this.gameStateManager.settlePayouts(payouts);
    this.showdownSummary = {
      reason,
      totalPot,
      allInPlayerIds,
      payouts,
      pots,
      handResults
    };
    this.resolvedShowdownHandCounter = this.handCounter;
  }

  private splitPot(
    amount: number,
    winnerIds: number[],
    snapshot: ReturnType<GameStateManager['getSnapshot']>,
    payouts: Map<number, number>
  ) {
    if (amount <= 0 || winnerIds.length === 0) {
      return;
    }

    const seatOrder = snapshot.players.map(player => player.id);
    const orderedWinnerIds = [...winnerIds].sort((a, b) => seatOrder.indexOf(a) - seatOrder.indexOf(b));
    const share = Math.floor(amount / orderedWinnerIds.length);
    let remainder = amount - share * orderedWinnerIds.length;

    for (const winnerId of orderedWinnerIds) {
      let payout = share;
      if (remainder > 0) {
        payout += 1;
        remainder -= 1;
      }
      payouts.set(winnerId, (payouts.get(winnerId) || 0) + payout);
    }
  }

  private toSolverCard(card: { rank: string; suit: string }) {
    const suit = card.suit.charAt(0);
    const rank = card.rank === '10' ? 'T' : card.rank;
    return `${rank}${suit}`;
  }
}
