// 游戏状态相关类型定义

export type GameStage = 'waiting' | 'betting' | 'flop' | 'turn' | 'river' | 'showdown';

export interface PlayerState {
  id: number;
  name: string;
  chips: number;
  cards: Card[];
  inGame: boolean;
  chipsInPot: number;
  isActive: boolean;
  hasActed: boolean;
  isAI?: boolean;
  position?: string; // 玩家座位位置
  isDealer?: boolean; // 是否为庄家
}

export interface BlindStructure {
  small: number;
  big: number;
}

export interface PublicHandAction {
  stage: GameStage;
  playerId: number;
  action: 'fold' | 'check' | 'call' | 'raise';
  amount: number;
  totalTo: number;
  previousBet: number;
  previousContribution: number;
  previousPot: number;
  minRaiseSize: number;
  allIn: boolean;
}

export interface PublicHand {
  startingStack: number;
  seats: readonly { playerId: number; totalContribution: number }[];
  actions: readonly PublicHandAction[];
}

export interface GameStateSnapshot {
  state: GameStage;
  players: PlayerState[];
  communityCards: Card[];
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  currentPlayerIndex: number;
  blinds: BlindStructure;
  round: number;
  publicHand?: PublicHand;
}

export interface Card {
  suit: string;
  rank: string;
  id?: string;
}

export interface BettingActionResult {
  success: boolean;
  message?: string;
  newState?: GameStateSnapshot;
}

export interface HandEvaluation {
  rank: number;  // 0-9 牌型等级
  name: string;  // 牌型名称
  kicker?: number[]; // 踢脚牌
  cards?: Card[]; // 构成牌型的牌
}

// 下注操作类型
export type BettingAction = 'fold' | 'check' | 'call' | 'bet' | 'raise';

// 玩家动作接口
export interface PlayerAction {
  playerId: number;
  action: BettingAction;
  amount?: number;
}

// 游戏配置接口
export interface GameConfig {
  minBet: number;
  blinds: BlindStructure;
  maxPlayers: number;
  startingChips: number;
}
