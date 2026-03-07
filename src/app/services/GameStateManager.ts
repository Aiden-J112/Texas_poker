import { 
  GameStage, 
  PlayerState, 
  BlindStructure, 
  GameStateSnapshot,
  BettingActionResult,
  PlayerAction,
  GameConfig
} from '../types/gameTypes';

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
  private minBet: number = 0;
  private blinds: BlindStructure = { small: 0, big: 0 };
  private round: number = 0;
  private config: GameConfig;
  private readonly suits = ['hearts', 'diamonds', 'clubs', 'spades'] as const;
  private readonly ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'] as const;

  constructor(config?: Partial<GameConfig>) {
    this.config = {
      minBet: config?.minBet || 10,
      blinds: config?.blinds || { small: 5, big: 10 },
      maxPlayers: config?.maxPlayers || 6,
      startingChips: config?.startingChips || 1000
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
    this.minBet = this.config.minBet;
    this.blinds = this.config.blinds;
    this.round = 0;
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
   */
  public rotateDealer(): void {
    if (this.players.length < 2) return;
    
    // 找到当前庄家
    const currentDealerIndex = this.players.findIndex(p => p.isDealer);
    let nextDealerIndex: number;
    
    if (currentDealerIndex === -1) {
      // 如果没有庄家，设置第一个玩家为庄家
      nextDealerIndex = 0;
    } else {
      // 轮转到下一位玩家
      nextDealerIndex = (currentDealerIndex + 1) % this.players.length;
    }
    
    this.setDealer(this.players[nextDealerIndex].id);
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
      chips: player.chips || this.config.startingChips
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
   * @returns 是否开始成功
   */
  public startGame(): boolean {
    // 检查玩家数量
    if (this.players.length < 2) {
      return false;
    }

    // 重置游戏状态
    this.state = 'betting';
    this.round = 1;
    this.pot = 0;
    this.currentBet = this.blinds.big;
    this.communityCards = [];
    this.deck = this.createShuffledDeck();
    
    // 重置玩家状态
    for (const player of this.players) {
      player.inGame = true;
      player.chipsInPot = 0;
      player.isActive = true;
      player.hasActed = false;
      player.cards = [];
      // 保留庄家标记，在游戏开始时不重置
    }

    // 轮转庄家
    this.rotateDealer();
    this.dealHoleCards();

    // 处理盲注
    if (this.players.length >= 2) {
      const dealerIndex = this.players.findIndex(p => p.isDealer);
      const smallBlindIndex = this.getSmallBlindIndex(dealerIndex);
      const bigBlindIndex = this.getBigBlindIndex(dealerIndex);
      const smallBlindPlayer = this.players[smallBlindIndex];
      const smallBlindAmount = Math.min(this.blinds.small, smallBlindPlayer.chips);
      smallBlindPlayer.chips -= smallBlindAmount;
      smallBlindPlayer.chipsInPot += smallBlindAmount;
      this.pot += smallBlindAmount;

      // 大盲注
      const bigBlindPlayer = this.players[bigBlindIndex];
      const bigBlindAmount = Math.min(this.blinds.big, bigBlindPlayer.chips);
      bigBlindPlayer.chips -= bigBlindAmount;
      bigBlindPlayer.chipsInPot += bigBlindAmount;
      this.pot += bigBlindAmount;

      // 从大盲注玩家的下一位开始下注
      this.currentPlayerIndex = this.findNextActivePlayerIndex((bigBlindIndex + 1) % this.players.length);
    }

    return true;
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
      if (this.deck.length >= 2) {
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
    if (this.players.length === 2) {
      return dealerIndex;
    }
    return (dealerIndex + 1) % this.players.length;
  }

  private getBigBlindIndex(dealerIndex: number): number {
    if (this.players.length === 2) {
      return (dealerIndex + 1) % this.players.length;
    }
    return (dealerIndex + 2) % this.players.length;
  }

  /**
   * 进入下一游戏阶段
   */
  public nextState(): void {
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
      if (player.inGame && player.isActive) {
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
      !this.players[this.currentPlayerIndex].inGame || 
      !this.players[this.currentPlayerIndex].isActive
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
  public placeBet(playerId: number, amount: number): BettingActionResult {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame) {
      return { success: false, message: 'Invalid player or player not in game' };
    }

    // 计算实际下注金额（处理All-in情况）
    const actualAmount = Math.min(amount, player.chips);
    
    // 更新玩家状态
    player.chips -= actualAmount;
    player.chipsInPot += actualAmount;
    this.pot += actualAmount;
    
    // 使用epsilon比较避免浮点数精度问题
    const epsilon = 0.001;
    if (Math.abs(player.chipsInPot - this.currentBet) > epsilon) {
      this.currentBet = Math.max(this.currentBet, player.chipsInPot);
    }

    player.hasActed = true;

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
    if (!player) {
      return { success: false, message: 'Player not found' };
    }

    player.inGame = false;
    player.isActive = false;
    player.hasActed = true;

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
    if (!player) {
      return { success: false, message: 'Player not found' };
    }

    // 检查是否可以过牌（当前没有未跟上的下注）
    const epsilon = 0.001;
    if (Math.abs(player.chipsInPot - this.currentBet) > epsilon) {
      return { success: false, message: 'Cannot check when there is an outstanding bet' };
    }

    player.hasActed = true;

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
    if (!player) {
      return { success: false, message: 'Player not found' };
    }

    const amountToCall = this.currentBet - player.chipsInPot;
    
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
    const player = this.players.find(p => p.id === playerId);
    if (!player) {
      return { success: false, message: 'Player not found' };
    }

    const amountToCall = this.currentBet - player.chipsInPot;
    const totalAmount = amountToCall + amount;

    // 检查是否满足最小加注要求
    const minRaiseAmount = this.currentBet * 2;
    const epsilon = 0.001;
    if (totalAmount < minRaiseAmount - epsilon) {
      return { 
        success: false, 
        message: `Raise amount too small. Minimum raise is ${minRaiseAmount - this.currentBet}` 
      };
    }

    return this.placeBet(playerId, totalAmount);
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

    // 检查所有活跃玩家是否都已行动且下注金额相等
    const epsilon = 0.001;
    return activePlayers.every(p => 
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
   * 获取游戏状态快照
   * @returns 状态快照
   */
  public getSnapshot(): GameStateSnapshot {
    return {
      state: this.state,
      players: this.players.map(p => ({ ...p })),
      communityCards: this.communityCards.map(c => ({ ...c })),
      pot: this.pot,
      currentBet: this.currentBet,
      currentPlayerIndex: this.currentPlayerIndex,
      blinds: { ...this.blinds },
      round: this.round
    };
  }

  /**
   * 获取有效动作列表
   * @param playerId 玩家ID
   * @returns 有效动作列表
   */
  public getValidActions(playerId: number): string[] {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame) return [];

    const actions: string[] = [];
    const amountToCall = this.currentBet - player.chipsInPot;

    if (Math.abs(amountToCall) < 0.001) {
      // 没有待跟注金额
      actions.push('check');
      if (player.chips > this.minBet) {
        actions.push('bet');
      }
    } else {
      // 有待跟注金额
      actions.push('fold');
      actions.push('call');
      if (player.chips > amountToCall) {
        actions.push('raise');
      }
    }

    return actions;
  }

  // Getter方法
  public getState(): GameStage { return this.state; }
  public getPlayers(): PlayerState[] { return [...this.players]; }
  public getPot(): number { return this.pot; }
  public getCurrentBet(): number { return this.currentBet; }
  public getCurrentPlayerIndex(): number { return this.currentPlayerIndex; }
  public getCommunityCards(): Array<{ suit: string; rank: string; id?: string }> { return [...this.communityCards]; }
  public getBlinds(): BlindStructure { return { ...this.blinds }; }
  public getRound(): number { return this.round; }
}
