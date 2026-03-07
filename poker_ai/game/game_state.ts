// 游戏状态管理
// 负责保存和管理游戏状态，包括手牌、公共牌、筹码、底池等
export interface Card {
  suit: string;
  rank: string;
}

export interface PlayerState {
  id: number;
  name: string;
  chips: number;
  cards: Card[];
  isActive: boolean;
  inGame: boolean;
  chipsInPot: number;
  hasActed: boolean;
  isAI: boolean;
  position: string;
}

export interface GameState {
  players: PlayerState[];
  communityCards: Card[];
  pot: number;
  currentBet: number;
  minBet: number;
  gameStage: 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'idle'; // 游戏阶段
  currentPlayerId: number;
  dealerId: number;
  activePlayers: number;
}

// 游戏状态类
export class GameStateManager {
  private state: GameState;

  constructor(initialState: GameState) {
    this.state = initialState;
  }

  // 获取当前游戏状态
  getState(): GameState {
    return { ...this.state };
  }

  // 更新游戏状态
  updateState(newState: Partial<GameState>): void {
    this.state = { ...this.state, ...newState };
  }

  // 获取当前玩家
  getCurrentPlayer(): PlayerState | undefined {
    return this.state.players.find(p => p.id === this.state.currentPlayerId);
  }

  // 获取有效动作
  getValidActions(player: PlayerState): string[] {
    const actions: string[] = [];
    const callAmount = Math.max(0, this.state.currentBet - player.chipsInPot);

    if (player.chips > 0) {
      if (callAmount > 0) {
        actions.push('call');
      } else {
        actions.push('check');
      }

      if (this.state.currentBet === 0 || player.chips >= this.state.currentBet * 2) {
        actions.push('bet');
      }

      actions.push('fold');
    }

    return actions;
  }

  // 计算跟注金额
  calculateCallAmount(player: PlayerState): number {
    return Math.max(0, this.state.currentBet - player.chipsInPot);
  }

  // 计算最小加注金额
  calculateMinRaise(): number {
    return this.state.currentBet > 0 ? this.state.currentBet * 2 : this.state.minBet;
  }
}
