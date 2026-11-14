export interface AICard {
  suit: string;
  rank: string;
}

export type AIAction = 'fold' | 'check' | 'call' | 'raise';

export interface AIPlayerState {
  id: number;
  name: string;
  chips: number;
  cards: AICard[];
  isActive: boolean;
  inGame: boolean;
  chipsInPot: number;
  hasActed: boolean;
  isAI: boolean;
  position: string;
}

export interface AIGameState {
  players: AIPlayerState[];
  communityCards: AICard[];
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  minBet: number;
  gameStage: 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'idle';
  currentPlayerId: number;
  dealerId: number;
  activePlayers: number;
}

