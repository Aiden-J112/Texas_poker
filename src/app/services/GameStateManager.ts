import { buildPotLayers, type PotLayer } from './potLayers';
import { 
  GameStage, 
  PlayerState, 
  BlindStructure, 
  GameStateSnapshot,
  BettingActionResult,
  PlayerAction,
  GameConfig,
  PublicHandAction,
  Card
} from '../types/gameTypes';

interface RuntimeState {
  state: GameStage;
  currentPlayerIndex: number;
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  minBet: number;
  blinds: BlindStructure;
  round: number;
  handContributions: Map<number, number>;
  handSeatIds: number[];
  publicActions: PublicHandAction[];
  actionBaselines: Map<number, { bet: number; minRaiseSize: number }>;
}

/**
 * 改进版游戏状态管理器
 * 基于旧代码分析，解决了浮点数精度和边界条件问题
 */
export class GameStateManager {
  private state: GameStage = 'waiting';
  private players: PlayerState[] = [];
  private communityCards: Array<{ suit: string; rank: string; id?: string }> = [];
  private deck: Array<{ suit: string; rank: string; id: string }> = [];
  private currentPlayerIndex: number = 0;
  private pot: number = 0;
  private currentBet: number = 0;
  private lastRaiseSize: number = 0;
  private minBet: number = 0;
  private blinds: BlindStructure = { small: 0, big: 0 };
  private round: number = 0;
  private config: GameConfig;
  private handContributions: Map<number, number> = new Map();
  private handSeatIds: number[] = [];
  private publicActions: PublicHandAction[] = [];
  // 回应义务由 hasActed/投入表达；加注权以每位玩家最近行动时的完整幅度单独判断。
  private actionBaselines = new Map<number, { bet: number; minRaiseSize: number }>();
  private readonly suits = ['hearts', 'diamonds', 'clubs', 'spades'] as const;
  private readonly ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const;

  constructor(config?: Partial<GameConfig>) {
    this.config = {
      minBet: config?.minBet || 10,
      blinds: config?.blinds || { small: 5, big: 10 },
      maxPlayers: config?.maxPlayers || 6,
      startingChips: config?.startingChips ?? 1000
    };

    this.reset();
  }

  /**
   * 重置游戏状态到初始状态
   */
  public reset(): void {
    this.state = 'waiting';
    this.players = [];
    this.communityCards = [];
    this.deck = [];
    this.currentPlayerIndex = 0;
    this.pot = 0;
    this.currentBet = 0;
    this.lastRaiseSize = this.config.blinds.big;
    this.minBet = this.config.minBet;
    this.blinds = this.config.blinds;
    this.round = 0;
    this.handContributions.clear();
    this.handSeatIds = [];
    this.publicActions = [];
    this.actionBaselines.clear();
  }

  /**
   * 从公开快照重建一张独立牌桌，供搜索等只读场景使用。
   * 快照不含真实牌堆与其他座位底牌，重建后的牌桌必须先调用
   * createSimulationCopy 注入假想世界，才能继续发牌或模拟动作。
   */
  public static fromSnapshot(snapshot: GameStateSnapshot): GameStateManager {
    const manager = new GameStateManager({
      minBet: Math.max(1, snapshot.blinds.big),
      blinds: { ...snapshot.blinds },
      maxPlayers: Math.max(2, snapshot.players.length),
      startingChips: snapshot.publicHand?.startingStack
        ?? Math.max(1, ...snapshot.players.map(player => player.chips))
    });
    manager.state = snapshot.state;
    manager.players = snapshot.players.map(player => ({
      ...player,
      cards: player.cards.map(card => ({ ...card }))
    }));
    manager.communityCards = snapshot.communityCards.map(card => ({ ...card }));
    manager.deck = [];
    GameStateManager.copyRuntimeState(manager, {
      state: snapshot.state,
      currentPlayerIndex: snapshot.currentPlayerIndex,
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      minBet: Math.max(1, snapshot.blinds.big),
      blinds: snapshot.blinds,
      round: snapshot.round,
      handContributions: new Map(
        snapshot.publicHand?.seats.map(seat => [seat.playerId, seat.totalContribution]) ?? []
      ),
      handSeatIds: snapshot.publicHand?.seats.map(seat => seat.playerId) ?? [],
      publicActions: snapshot.publicHand?.actions.map(action => ({ ...action })) ?? [],
      actionBaselines: snapshot.publicHand
        ? GameStateManager.baselinesForStreet(snapshot.publicHand.actions, snapshot.state)
        : new Map()
    });
    return manager;
  }

  private runtimeState(): RuntimeState {
    return {
      state: this.state,
      currentPlayerIndex: this.currentPlayerIndex,
      pot: this.pot,
      currentBet: this.currentBet,
      lastRaiseSize: this.lastRaiseSize,
      minBet: this.minBet,
      blinds: this.blinds,
      round: this.round,
      handContributions: this.handContributions,
      handSeatIds: this.handSeatIds,
      publicActions: this.publicActions,
      actionBaselines: this.actionBaselines
    };
  }

  private static copyRuntimeState(target: GameStateManager, source: RuntimeState): void {
    target.state = source.state;
    target.currentPlayerIndex = source.currentPlayerIndex;
    target.pot = source.pot;
    target.currentBet = source.currentBet;
    target.lastRaiseSize = source.lastRaiseSize;
    target.minBet = source.minBet;
    target.blinds = { ...source.blinds };
    target.round = source.round;
    target.handContributions = new Map(source.handContributions);
    target.handSeatIds = [...source.handSeatIds];
    target.publicActions = source.publicActions.map(action => ({ ...action }));
    target.actionBaselines = new Map(
      [...source.actionBaselines].map(([playerId, baseline]) => [playerId, { ...baseline }])
    );
  }

  private static baselinesForStreet(
    actions: readonly PublicHandAction[],
    stage: GameStage
  ): Map<number, { bet: number; minRaiseSize: number }> {
    const baselines = new Map<number, { bet: number; minRaiseSize: number }>();
    for (const action of actions) {
      if (action.stage !== stage) continue;
      if (action.action === 'raise') {
        baselines.set(action.playerId, {
          bet: action.totalTo,
          minRaiseSize: action.totalTo - action.previousBet
        });
      } else {
        baselines.set(action.playerId, {
          bet: Math.max(action.previousBet, action.totalTo),
          minRaiseSize: action.minRaiseSize
        });
      }
    }
    return baselines;
  }

  /**
   * 创建独立模拟牌桌：深拷贝全部私有状态，用 seed 覆盖在局玩家底牌，
   * 并把 deck 换成“下一次 pop 的顺序”。不会修改当前牌桌。
   */
  public createSimulationCopy(seed: {
    holeCards: ReadonlyMap<number, readonly Card[]>;
    deck: readonly Card[];
  }): GameStateManager {
    const copy = new GameStateManager({ ...this.config, blinds: { ...this.config.blinds } });
    copy.state = this.state;
    copy.players = this.players.map(player => ({
      ...player,
      cards: (seed.holeCards.get(player.id) ?? []).map((card, index) => ({
        suit: card.suit,
        rank: card.rank,
        id: `sim-hole-${player.id}-${index}-${card.rank}-${card.suit}`
      }))
    }));
    copy.communityCards = this.communityCards.map(card => ({ ...card }));
    copy.deck = [...seed.deck].reverse().map((card, index) => ({
      suit: card.suit,
      rank: card.rank,
      id: `sim-${index}-${card.rank}-${card.suit}`
    }));
    GameStateManager.copyRuntimeState(copy, this.runtimeState());
    return copy;
  }

  /**
   * 设置庄家
   * @param playerId 玩家ID
   */
  public setDealer(playerId: number): void {
    // 清除所有玩家的庄家标记
    for (const player of this.players) {
      player.isDealer = false;
    }
    
    // 设置指定玩家为庄家
    const player = this.players.find(p => p.id === playerId);
    if (player) {
      player.isDealer = true;
    }
  }

  /**
   * 轮转庄家到下一位玩家
   *
   * `departedPlayerIds` 是已经解除入座、下一手要移除的座位；
   * `sittingOutPlayerIds` 是保座但本手不参与的座位（掉线未重连），只跳过、不移除。
   */
  public rotateDealer(departedPlayerIds?: ReadonlySet<number>, sittingOutPlayerIds?: ReadonlySet<number>): void {
    const currentDealerIndex = this.players.findIndex(p => p.isDealer);
    for (let offset = 1; offset <= this.players.length; offset++) {
      const index = (currentDealerIndex + offset) % this.players.length;
      const candidate = this.players[index];
      if (candidate.chips > 0 && !departedPlayerIds?.has(candidate.id) && !sittingOutPlayerIds?.has(candidate.id)) {
        this.setDealer(candidate.id);
        return;
      }
    }
  }

  /**
   * 添加玩家
   * @param player 玩家信息
   * @returns 是否添加成功
   */
  public addPlayer(player: Omit<PlayerState, 'cards' | 'inGame' | 'chipsInPot' | 'isActive' | 'hasActed'>): boolean {
    // 检查游戏是否已经开始
    if (this.state !== 'waiting') {
      return false;
    }

    // 检查玩家数量限制
    if (this.players.length >= this.config.maxPlayers) {
      return false;
    }

    // 检查玩家ID是否已存在
    if (this.players.some(p => p.id === player.id)) {
      return false;
    }

    const newPlayer: PlayerState = {
      ...player,
      cards: [],
      inGame: true,
      chipsInPot: 0,
      isActive: false,
      hasActed: false,
      isAI: player.isAI ?? false,
      chips: player.chips ?? this.config.startingChips
    };

    this.players.push(newPlayer);
    return true;
  }

  /**
   * 移除玩家
   * @param playerId 玩家ID
   * @returns 是否移除成功
   */
  public removePlayer(playerId: number): boolean {
    const initialLength = this.players.length;
    this.players = this.players.filter(player => player.id !== playerId);
    return this.players.length < initialLength;
  }

  /**
   * 开始游戏
   *
   * `departedPlayerIds` 的座位会在本手开始前被移除；
   * `sittingOutPlayerIds` 的座位保留但本手不参加（掉线未重连），跳过发牌、盲注与庄家轮转。
   * @returns 是否开始成功
   */
  public startGame(departedPlayerIds?: ReadonlySet<number>, sittingOutPlayerIds?: ReadonlySet<number>): boolean {
    if (!this.getHandStartAvailability(departedPlayerIds, sittingOutPlayerIds).canStartHand) return false;

    // Rotate from the previous button's physical seat before removing departed players.
    this.rotateDealer(departedPlayerIds, sittingOutPlayerIds);
    if (departedPlayerIds?.size) {
      this.players = this.players.filter(player => !departedPlayerIds.has(player.id));
    }

    // 重置游戏状态
    this.state = 'betting';
    this.round = 1;
    this.pot = 0;
    this.currentBet = this.blinds.big;
    this.lastRaiseSize = this.blinds.big;
    this.communityCards = [];
    this.deck = this.createShuffledDeck();
    this.handContributions.clear();
    this.handSeatIds = this.players
      .filter(player => player.chips > 0 && !sittingOutPlayerIds?.has(player.id))
      .map(player => player.id);
    this.publicActions = [];
    this.actionBaselines.clear();
    
    // 重置玩家状态
    for (const player of this.players) {
      // 保座未重连的座位本手不参与：不发牌、不扣盲注、不进入行动队列。
      const isSittingOut = sittingOutPlayerIds?.has(player.id) === true;
      player.inGame = !isSittingOut && player.chips > 0;
      player.chipsInPot = 0;
      player.isActive = player.inGame;
      player.hasActed = false;
      player.cards = [];
      // 保留庄家标记，在游戏开始时不重置
      this.handContributions.set(player.id, 0);
    }

    this.dealHoleCards();

    // 处理盲注（保座未重连的座位 `inGame` 为 false，会被跳过）
    if (this.players.filter(player => player.inGame).length >= 2) {
      const dealerIndex = this.players.findIndex(p => p.isDealer);
      const smallBlindIndex = this.getSmallBlindIndex(dealerIndex);
      const bigBlindIndex = this.getBigBlindIndex(dealerIndex);
      const smallBlindPlayer = this.players[smallBlindIndex];
      const smallBlindAmount = Math.min(this.blinds.small, smallBlindPlayer.chips);
      smallBlindPlayer.chips -= smallBlindAmount;
      smallBlindPlayer.chipsInPot += smallBlindAmount;
      this.pot += smallBlindAmount;
      this.addContribution(smallBlindPlayer.id, smallBlindAmount);

      // 大盲注
      const bigBlindPlayer = this.players[bigBlindIndex];
      const bigBlindAmount = Math.min(this.blinds.big, bigBlindPlayer.chips);
      bigBlindPlayer.chips -= bigBlindAmount;
      bigBlindPlayer.chipsInPot += bigBlindAmount;
      this.pot += bigBlindAmount;
      this.addContribution(bigBlindPlayer.id, bigBlindAmount);

      // 从大盲注玩家的下一位开始下注
      this.currentPlayerIndex = this.findNextActivePlayerIndex((bigBlindIndex + 1) % this.players.length);
    }

    return true;
  }

  public getHandStartAvailability(
    departedPlayerIds?: ReadonlySet<number>,
    sittingOutPlayerIds?: ReadonlySet<number>
  ): { canStartHand: boolean; startHandBlockedReason: string | null } {
    let reason: string | null = null;
    if (this.state !== 'waiting' && this.state !== 'showdown') {
      reason = '当前手牌尚未结束，请等待结算。';
    } else if (this.pot > 0) {
      reason = '上一手尚未完成结算。';
    } else if (this.players.filter(player =>
      player.chips > 0 && !departedPlayerIds?.has(player.id) && !sittingOutPlayerIds?.has(player.id)
    ).length < 2) {
      reason = '至少两名有筹码玩家才能继续发牌；零筹码玩家留座观看，不自动补码。';
    }
    return { canStartHand: reason === null, startHandBlockedReason: reason };
  }

  private createShuffledDeck(): Array<{ suit: string; rank: string; id: string }> {
    const deck: Array<{ suit: string; rank: string; id: string }> = [];
    for (const suit of this.suits) {
      for (const rank of this.ranks) {
        deck.push({
          suit,
          rank,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}-${rank}-${suit}`
        });
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return deck;
  }

  private dealHoleCards(): void {
    for (const player of this.players) {
      if (player.inGame && this.deck.length >= 2) {
        player.cards = [this.deck.pop()!, this.deck.pop()!];
      } else {
        player.cards = [];
      }
    }
  }

  private dealCommunityCards(count: number): void {
    if (count <= 0 || this.deck.length === 0) return;

    // Texas Hold'em burn card rule before each community card reveal street.
    this.deck.pop();
    for (let i = 0; i < count; i++) {
      const card = this.deck.pop();
      if (!card) break;
      this.communityCards.push(card);
    }
  }

  private getSmallBlindIndex(dealerIndex: number): number {
    // heads-up: 庄家同时是小盲
    if (this.players.filter(player => player.inGame).length === 2) {
      return dealerIndex;
    }
    return this.findNextInGamePlayerIndex(dealerIndex);
  }

  private getBigBlindIndex(dealerIndex: number): number {
    return this.findNextInGamePlayerIndex(this.getSmallBlindIndex(dealerIndex));
  }

  private findNextInGamePlayerIndex(fromIndex: number): number {
    for (let offset = 1; offset <= this.players.length; offset++) {
      const index = (fromIndex + offset) % this.players.length;
      if (this.players[index].inGame) return index;
    }
    return -1;
  }

  /**
   * 进入下一游戏阶段
   */
  public nextState(): void {
    if (this.getActiveInGamePlayers().length <= 1 && this.state !== 'waiting') {
      this.state = 'showdown';
      return;
    }

    if (this.state === 'betting') {
      this.state = 'flop';
      this.round++;
      this.dealCommunityCards(3);
      this.resetBettingRound();
      return;
    }

    if (this.state === 'flop') {
      this.state = 'turn';
      this.round++;
      this.dealCommunityCards(1);
      this.resetBettingRound();
      return;
    }

    if (this.state === 'turn') {
      this.state = 'river';
      this.round++;
      this.dealCommunityCards(1);
      this.resetBettingRound();
      return;
    }

    if (this.state === 'river') {
      this.state = 'showdown';
      this.round++;
      return;
    }

    if (this.state === 'showdown') {
      this.state = 'waiting';
    }
  }

  /**
   * 重置下注轮次
   */
  public resetBettingRound(): void {
    this.currentBet = 0;
    this.lastRaiseSize = this.blinds.big;
    this.actionBaselines.clear();
    for (const player of this.players) {
      player.chipsInPot = 0;
      player.hasActed = false;
    }

    const dealerIndex = this.players.findIndex(p => p.isDealer);
    if (dealerIndex >= 0) {
      const firstToActIndex = (dealerIndex + 1) % this.players.length;
      this.currentPlayerIndex = this.findNextActivePlayerIndex(firstToActIndex);
    } else {
      this.currentPlayerIndex = this.findNextActivePlayerIndex(0);
    }
  }

  private findNextActivePlayerIndex(startIndex: number): number {
    if (this.players.length === 0) return 0;

    let attempts = 0;
    let index = ((startIndex % this.players.length) + this.players.length) % this.players.length;
    while (attempts < this.players.length) {
      const player = this.players[index];
      if (this.canPlayerActInCurrentRound(player)) {
        return index;
      }
      index = (index + 1) % this.players.length;
      attempts++;
    }

    return startIndex % this.players.length;
  }

  /**
   * 获取下一个玩家
   */
  public nextPlayer(): void {
    let attempts = 0;
    const maxAttempts = this.players.length;
    
    do {
      this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;
      attempts++;
      
      // 防止无限循环
      if (attempts > maxAttempts) {
        break;
      }
    } while (
      !this.canPlayerActInCurrentRound(this.players[this.currentPlayerIndex])
    );
  }

  /**
   * 获取当前玩家
   */
  public getCurrentPlayer(): PlayerState | undefined {
    return this.players[this.currentPlayerIndex];
  }

  /**
   * 下注操作 - 改进版，解决浮点数精度问题
   * @param playerId 玩家ID
   * @param amount 下注金额
   * @returns 操作结果
   */
  public placeBet(playerId: number, amount: number, _reopenAction?: boolean): BettingActionResult {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, message: 'Bet amount must be a positive finite number' };
    }
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === 'waiting' || this.state === 'showdown') {
      return { success: false, message: 'Invalid player or player not in game' };
    }

    const previousBet = this.currentBet;

    // 计算实际下注金额（处理All-in情况）
    const actualAmount = Math.min(amount, player.chips);
    if (actualAmount <= 0) {
      return { success: false, message: 'Player has no chips to bet' };
    }
    if (player.chipsInPot + actualAmount > previousBet + 0.001 && !this.hasRaiseRights(playerId)) {
      return { success: false, message: 'Betting has not reopened for this player' };
    }
    if (player.chipsInPot + actualAmount > this.currentBet + 0.001 && !this.hasOpponentAbleToRespond(playerId)) {
      return { success: false, message: 'No opponent can respond to a raise' };
    }
    
    const publicAction = this.beforePublicAction(player);
    // 更新玩家状态
    player.chips -= actualAmount;
    player.chipsInPot += actualAmount;
    this.pot += actualAmount;
    this.addContribution(player.id, actualAmount);
    
    // 使用epsilon比较避免浮点数精度问题
    const epsilon = 0.001;
    if (Math.abs(player.chipsInPot - this.currentBet) > epsilon) {
      this.currentBet = Math.max(this.currentBet, player.chipsInPot);
    }

    const betIncreased = this.currentBet - previousBet > epsilon;
    if (betIncreased) {
      for (const other of this.players) {
        if (other.id !== playerId && other.inGame && other.isActive) {
          other.hasActed = false;
        }
      }
    }

    player.hasActed = true;
    this.recordActionBaseline(playerId);
    this.recordPublicAction(publicAction, player, betIncreased ? 'raise' : 'call', actualAmount);

    return { 
      success: true, 
      message: `Player ${playerId} bet ${actualAmount}`,
      newState: this.getSnapshot()
    };
  }

  /**
   * 弃牌操作
   * @param playerId 玩家ID
   * @returns 操作结果
   */
  public fold(playerId: number): BettingActionResult {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === 'waiting' || this.state === 'showdown') {
      return { success: false, message: 'Player not found' };
    }

    this.recordPublicAction(this.beforePublicAction(player), player, 'fold', 0);
    player.inGame = false;
    player.isActive = false;
    player.hasActed = true;

    if (this.getActiveInGamePlayers().length <= 1) {
      this.state = 'showdown';
    }

    return { 
      success: true, 
      message: `Player ${playerId} folded`,
      newState: this.getSnapshot()
    };
  }

  /**
   * 过牌操作
   * @param playerId 玩家ID
   * @returns 操作结果
   */
  public check(playerId: number): BettingActionResult {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === 'waiting' || this.state === 'showdown') {
      return { success: false, message: 'Player not found' };
    }
    if (player.chips <= 0) {
      return { success: false, message: 'All-in player cannot check' };
    }

    // 检查是否可以过牌（当前没有未跟上的下注）
    const epsilon = 0.001;
    if (player.chipsInPot + epsilon < this.getCurrentBet()) {
      return { success: false, message: 'Cannot check when there is an outstanding bet' };
    }

    player.hasActed = true;

    this.recordActionBaseline(playerId);
    this.recordPublicAction(this.beforePublicAction(player), player, 'check', 0);

    return { 
      success: true, 
      message: `Player ${playerId} checked`,
      newState: this.getSnapshot()
    };
  }

  /**
   * 跟注操作
   * @param playerId 玩家ID
   * @returns 操作结果
   */
  public call(playerId: number): BettingActionResult {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === 'waiting' || this.state === 'showdown') {
      return { success: false, message: 'Player not found' };
    }

    const amountToCall = this.getCurrentBet() - player.chipsInPot;
    
    // 如果没有需要跟注的金额，则执行过牌
    if (amountToCall <= 0) {
      return this.check(playerId);
    }

    return this.placeBet(playerId, amountToCall);
  }

  /**
   * 加注操作
   * @param playerId 玩家ID
   * @param amount 加注金额（额外金额）
   * @returns 操作结果
   */
  public raise(playerId: number, amount: number): BettingActionResult {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, message: 'Raise amount must be a positive finite number' };
    }
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === 'waiting' || this.state === 'showdown') {
      return { success: false, message: 'Player not found' };
    }

    if (!this.hasOpponentAbleToRespond(playerId)) {
      return { success: false, message: 'No opponent can respond to a raise' };
    }

    const amountToCall = Math.max(0, this.currentBet - player.chipsInPot);
    if (player.chips <= amountToCall) {
      return { success: false, message: 'Insufficient chips to raise' };
    }
    if (!this.hasRaiseRights(playerId)) {
      return { success: false, message: 'Betting has not reopened for this player' };
    }

    const previousBet = this.currentBet;
    const minRaiseSize = previousBet === 0 ? this.blinds.big : this.lastRaiseSize;
    const minRaiseTotal = previousBet + minRaiseSize;
    const requestedTotal = previousBet + amount;
    const maxTotal = player.chipsInPot + player.chips;
    const actualTotal = Math.min(requestedTotal, maxTotal);
    const addAmount = Math.max(0, actualTotal - player.chipsInPot);
    const epsilon = 0.001;
    const isAllIn = addAmount + epsilon >= player.chips;

    if (actualTotal + epsilon < minRaiseTotal) {
      if (isAllIn) {
        return this.placeBet(playerId, addAmount, false);
      }
      return {
        success: false,
        message: `Raise amount too small. Minimum raise size is ${minRaiseSize} (total to ${minRaiseTotal}).`
      };
    }

    const result = this.placeBet(playerId, addAmount, true);
    if (result.success && actualTotal - previousBet > epsilon) {
      this.lastRaiseSize = actualTotal - previousBet;
      this.recordActionBaseline(playerId);
    }
    return result;
  }

  /**
   * 判断下注轮次是否完成
   * @returns 是否完成
   */
  public isBettingRoundComplete(): boolean {
    const activePlayers = this.players.filter(p => p.inGame && p.isActive);
    
    // 如果只剩一个活跃玩家，回合完成
    if (activePlayers.length <= 1) {
      return true;
    }

    const playersAbleToAct = activePlayers.filter(player => player.chips > 0);
    if (playersAbleToAct.length === 0) {
      return true;
    }

    if (playersAbleToAct.length === 1) {
      // An all-in opponent cannot act again, but the remaining player still
      // owns a call/fold decision until their outstanding amount is covered.
      const remaining = playersAbleToAct[0];
      return remaining.chipsInPot + 0.001 >= this.getCurrentBet();
    }

    // 检查所有可行动玩家是否都已行动且下注金额相等
    const epsilon = 0.001;
    return playersAbleToAct.every(p => 
      p.hasActed && Math.abs(p.chipsInPot - this.currentBet) <= epsilon
    );
  }

  /**
   * 分配底池奖励
   * @param winnerId 获胜者ID，null表示平分
   */
  public awardPot(winnerId: number | null): void {
    if (winnerId !== null) {
      const winner = this.players.find(p => p.id === winnerId);
      if (winner) {
        winner.chips += this.pot;
      }
    } else {
      // 平分底池
      const activePlayers = this.players.filter(p => p.inGame);
      if (activePlayers.length > 0) {
        const splitAmount = Math.floor(this.pot / activePlayers.length);
        activePlayers.forEach(player => {
          player.chips += splitAmount;
        });
      }
    }
    this.pot = 0;
  }

  /**
   * 按分配结果发放底池（支持主池/边池汇总后的分配）
   */
  public settlePayouts(payouts: Array<{ playerId: number; amount: number }>): void {
    let distributed = 0;
    for (const payout of payouts) {
      if (payout.amount <= 0) continue;
      const player = this.players.find(item => item.id === payout.playerId);
      if (!player) continue;
      player.chips += payout.amount;
      distributed += payout.amount;
    }

    this.pot = Math.max(0, this.pot - distributed);
    if (this.pot < 0.001) {
      this.pot = 0;
    }
  }

  /**
   * 获取游戏状态快照
   * @returns 状态快照
   */
  public getSnapshot(): GameStateSnapshot {
    return {
      state: this.state,
      players: this.players.map(p => ({ ...p })),
      communityCards: this.communityCards.map(c => ({ ...c })),
      pot: this.pot,
      currentBet: this.getCurrentBet(),
      lastRaiseSize: this.lastRaiseSize,
      currentPlayerIndex: this.currentPlayerIndex,
      blinds: { ...this.blinds },
      round: this.round,
      ...(this.handSeatIds.length > 0 ? {
        publicHand: {
          startingStack: this.config.startingChips,
          seats: this.handSeatIds.map(playerId => ({
            playerId,
            totalContribution: this.handContributions.get(playerId) ?? 0
          })),
          actions: this.publicActions.map(action => ({ ...action }))
        }
      } : {})
    };
  }

  private beforePublicAction(player: PlayerState) {
    return {
      stage: this.state,
      playerId: player.id,
      previousBet: this.getCurrentBet(),
      previousContribution: player.chipsInPot,
      previousPot: this.pot,
      minRaiseSize: this.lastRaiseSize
    };
  }

  private recordPublicAction(
    before: ReturnType<GameStateManager['beforePublicAction']>,
    player: PlayerState,
    action: PublicHandAction['action'],
    amount: number
  ): void {
    this.publicActions.push({ ...before, action, amount, totalTo: player.chipsInPot, allIn: player.chips === 0 });
  }

  /**
   * 获取有效动作列表
   * @param playerId 玩家ID
   * @returns 有效动作列表
   */
  public getValidActions(playerId: number): string[] {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === 'waiting' || this.state === 'showdown') return [];
    if (player.chips <= 0) return [];

    const actions: string[] = ['fold'];
    const amountToCall = Math.max(0, this.getCurrentBet() - player.chipsInPot);

    if (Math.abs(amountToCall) < 0.001) {
      // 没有待跟注金额
      actions.push('check');
      if (player.chips > 0 && this.hasRaiseRights(playerId) && this.hasOpponentAbleToRespond(playerId)) {
        actions.push('raise');
      }
    } else {
      // 有待跟注金额
      actions.push('call');
      if (player.chips > amountToCall && this.hasRaiseRights(playerId) && this.hasOpponentAbleToRespond(playerId)) {
        actions.push('raise');
      }
    }

    return actions;
  }

  // Getter方法
  public getState(): GameStage { return this.state; }
  public getPlayers(): PlayerState[] { return [...this.players]; }
  public getActiveInGamePlayers(): PlayerState[] {
    return this.players.filter(player => player.inGame && player.isActive);
  }
  public getSingleRemainingPlayer(): PlayerState | null {
    const activePlayers = this.getActiveInGamePlayers();
    return activePlayers.length === 1 ? activePlayers[0] : null;
  }
  public getPotBreakdown(): PotLayer[] {
    return buildPotLayers(this.players.map(player => ({
      playerId: player.id,
      committed: this.handContributions.get(player.id) || 0,
      eligible: player.inGame
    })));
  }

  public forceShowdown(): void {
    if (this.state !== 'waiting') {
      this.state = 'showdown';
    }
  }
  public getPot(): number { return this.pot; }
  public getCurrentBet(): number {
    const activePlayers = this.getActiveInGamePlayers();
    const fundedPlayers = activePlayers.filter(player => player.chips > 0);
    // Keep the nominal BB/raise baseline while opponents can still respond.
    // Once folds or all-ins leave one funded player, only actual opposing
    // commitments can be called. Snapshots, AI, legal actions and call() all
    // consume this same live target rather than inventing an uncalled layer.
    if (activePlayers.length > 1 && fundedPlayers.length === 1) {
      return Math.max(0, ...activePlayers
        .filter(player => player.id !== fundedPlayers[0].id)
        .map(player => player.chipsInPot));
    }
    return this.currentBet;
  }
  public getCurrentPlayerIndex(): number { return this.currentPlayerIndex; }
  public getCommunityCards(): Array<{ suit: string; rank: string; id?: string }> { return [...this.communityCards]; }
  public getBlinds(): BlindStructure { return { ...this.blinds }; }
  public getRound(): number { return this.round; }

  private canPlayerActInCurrentRound(player: PlayerState): boolean {
    return player.inGame && player.isActive && player.chips > 0;
  }

  private hasRaiseRights(playerId: number): boolean {
    const baseline = this.actionBaselines.get(playerId);
    return !baseline || this.currentBet - baseline.bet + 0.001 >= baseline.minRaiseSize;
  }

  private recordActionBaseline(playerId: number): void {
    this.actionBaselines.set(playerId, { bet: this.currentBet, minRaiseSize: this.lastRaiseSize });
  }

  private hasOpponentAbleToRespond(playerId: number): boolean {
    return this.players.some(player => player.id !== playerId && this.canPlayerActInCurrentRound(player));
  }

  private addContribution(playerId: number, amount: number): void {
    if (amount <= 0) return;
    const current = this.handContributions.get(playerId) || 0;
    this.handContributions.set(playerId, current + amount);
  }
}
