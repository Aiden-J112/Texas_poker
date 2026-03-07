// 简化游戏适配器 - 用于快速集成测试
import { GameStateManager } from '../services/GameStateManager';

// 简化版适配器
export class SimpleGameAdapter {
  private gameStateManager: GameStateManager;
  private onUpdate: ((data: any) => void) | null = null;

  constructor() {
    this.gameStateManager = new GameStateManager({
      minBet: 10,
      blinds: { small: 5, big: 10 },
      maxPlayers: 6,
      startingChips: 1000
    });
    
    // 初始化玩家 - 确保玩家对象包含所有必要属性
    this.gameStateManager.addPlayer({ 
      id: 0, 
      name: 'You', 
      chips: 1000,
      isDealer: false,
      position: 'UTG'
    });
    this.gameStateManager.addPlayer({ 
      id: 1, 
      name: 'Bot 1', 
      chips: 1000,
      isDealer: false,
      position: 'CO'
    });
    this.gameStateManager.addPlayer({ 
      id: 2, 
      name: 'Bot 2', 
      chips: 1000,
      isDealer: false,
      position: 'BTN'
    });
  }

  // 设置更新回调
  setOnUpdate(callback: (data: any) => void) {
    this.onUpdate = callback;
  }

  // 开始游戏
  startGame() {
    try {
      const result = this.gameStateManager.startGame();
      if (result) {
        this.notifyUpdate();
      }
      return result;
    } catch (error) {
      console.error('Failed to start game:', error);
      return false;
    }
  }

  // 玩家行动
  playerAction(action: 'fold' | 'check' | 'call' | 'raise', amount: number = 0) {
    try {
      const currentPlayer = this.gameStateManager.getCurrentPlayer();
      if (!currentPlayer) return false;

      let result: any;
      switch (action) {
        case 'fold':
          result = this.gameStateManager.fold(currentPlayer.id);
          break;
        case 'check':
          result = this.gameStateManager.check(currentPlayer.id);
          break;
        case 'call':
          result = this.gameStateManager.call(currentPlayer.id);
          break;
        case 'raise':
          result = this.gameStateManager.raise(currentPlayer.id, amount);
          break;
        default:
          return false;
      }

      if (result.success) {
        this.notifyUpdate();
        
        // 检查回合完成
        if (this.gameStateManager.isBettingRoundComplete()) {
          setTimeout(() => {
            this.gameStateManager.nextState();
            this.notifyUpdate();
          }, 1000);
        } else {
          this.gameStateManager.nextPlayer();
          this.notifyUpdate();
        }
      }
      
      return result.success;
    } catch (error) {
      console.error('Player action failed:', error);
      return false;
    }
  }

  // 获取当前状态
  getCurrentState() {
    const snapshot = this.gameStateManager.getSnapshot();
    return {
      stage: this.mapStage(snapshot.state),
      players: snapshot.players.map(p => ({
        id: p.id,
        name: p.name,
        chips: p.chips,
        cards: p.cards, // 移除 || [] 避免覆盖真实手牌
        isActive: p.inGame && p.isActive,
        chipsInPot: p.chipsInPot,
        isDealer: p.isDealer || false,
        position: p.position || 'Unknown'
      })),
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      currentPlayerIndex: snapshot.currentPlayerIndex
    };
  }

  // 映射游戏阶段
  private mapStage(stage: string): string {
    const mapping: Record<string, string> = {
      'waiting': 'idle',
      'betting': 'pre-flop',
      'flop': 'flop',
      'turn': 'turn',
      'river': 'river',
      'showdown': 'showdown'
    };
    return mapping[stage] || 'idle';
  }

  // 通知更新
  private notifyUpdate() {
    if (this.onUpdate) {
      this.onUpdate(this.getCurrentState());
    }
  }

  // 重置游戏
  resetGame() {
    this.gameStateManager.reset();
    // 重新添加玩家 - 包含完整属性
    this.gameStateManager.addPlayer({ 
      id: 0, 
      name: 'You', 
      chips: 1000,
      isDealer: false,
      position: 'UTG'
    });
    this.gameStateManager.addPlayer({ 
      id: 1, 
      name: 'Bot 1', 
      chips: 1000,
      isDealer: false,
      position: 'CO'
    });
    this.gameStateManager.addPlayer({ 
      id: 2, 
      name: 'Bot 2', 
      chips: 1000,
      isDealer: false,
      position: 'BTN'
    });
    this.notifyUpdate();
  }
}