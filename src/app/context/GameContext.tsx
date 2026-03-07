import React, { createContext, useContext, useReducer, ReactNode } from 'react';
import { GameStateManager } from '../services/GameStateManager';
import { 
  GameStage, 
  PlayerState as NewPlayerState, 
  GameStateSnapshot,
  BettingAction,
  GameConfig
} from '../types/gameTypes';

// 现有的接口定义（用于向后兼容）
interface LegacyPlayerState {
  id: number;
  name: string;
  chips: number;
  cards: any[];
  isActive: boolean;
  position: 'bottom' | 'top' | 'left' | 'right' | 'top-left' | 'top-right';
}

interface LegacyGameState {
  stage: 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';
  players: LegacyPlayerState[];
  pot: number;
  communityCards: any[];
  currentPlayerId: number | null;
  winnerId: number | null;
  handResults: any[];
}

// 游戏动作类型
type GameAction = 
  | { type: 'START_GAME' }
  | { type: 'FOLD' }
  | { type: 'CHECK' }
  | { type: 'CALL' }
  | { type: 'RAISE'; amount: number }
  | { type: 'NEXT_STAGE' }
  | { type: 'RESET_GAME' };

// Context类型定义
interface GameContextType {
  gameState: LegacyGameState;
  dispatch: React.Dispatch<GameAction>;
  isLoading: boolean;
  error: string | null;
}

// 创建Context
const GameContext = createContext<GameContextType | undefined>(undefined);

// 初始状态
const initialLegacyState: LegacyGameState = {
  stage: 'idle',
  players: [
    { id: 0, name: 'You', chips: 1000, cards: [], isActive: true, position: 'bottom' },
    { id: 1, name: 'Bot 1', chips: 1000, cards: [], isActive: true, position: 'top-left' },
    { id: 2, name: 'Bot 2', chips: 1000, cards: [], isActive: true, position: 'top-right' },
  ],
  pot: 0,
  communityCards: [],
  currentPlayerId: null,
  winnerId: null,
  handResults: []
};

// 游戏适配器类
export class GameAdapter {
  private gameStateManager: GameStateManager;
  private onStateChange: ((state: LegacyGameState) => void) | null = null;

  constructor(config?: Partial<GameConfig>) {
    this.gameStateManager = new GameStateManager(config);
  }

  // 设置状态变化回调
  setOnStateChange(callback: (state: LegacyGameState) => void) {
    this.onStateChange = callback;
  }

  // 转换新状态到遗留接口
  convertToLegacyState(newState: GameStateSnapshot): LegacyGameState {
    // 映射游戏阶段
    const stageMapping: Record<string, LegacyGameState['stage']> = {
      'waiting': 'idle',
      'betting': 'pre-flop',
      'flop': 'flop',
      'turn': 'turn',
      'river': 'river',
      'showdown': 'showdown'
    };

    // 转换玩家状态
    const legacyPlayers: LegacyPlayerState[] = newState.players.map(player => ({
      id: player.id,
      name: player.name,
      chips: player.chips,
      cards: player.cards || [],
      isActive: player.inGame && player.isActive,
      position: this.getPlayerPosition(player.id)
    }));

    return {
      stage: stageMapping[newState.state] || 'idle',
      players: legacyPlayers,
      pot: newState.pot,
      communityCards: [], // 需要从其他地方获取
      currentPlayerId: newState.currentPlayerIndex !== undefined ? 
        newState.players[newState.currentPlayerIndex]?.id || null : null,
      winnerId: null, // 需要在摊牌时设置
      handResults: [] // 需要在摊牌时计算
    };
  }

  // 根据玩家ID获取位置
  private getPlayerPosition(playerId: number): LegacyPlayerState['position'] {
    const positions: LegacyPlayerState['position'][] = [
      'bottom', 'top-left', 'top-right', 'top', 'left', 'right'
    ];
    return positions[playerId % positions.length] || 'bottom';
  }

  // 处理游戏动作
  handleAction(action: GameAction): boolean {
    try {
      switch (action.type) {
        case 'START_GAME':
          return this.handleStartGame();
        case 'FOLD':
          return this.handlePlayerAction('fold', 0);
        case 'CHECK':
          return this.handlePlayerAction('check', 0);
        case 'CALL':
          return this.handlePlayerAction('call', 0);
        case 'RAISE':
          return this.handlePlayerAction('raise', action.amount);
        case 'NEXT_STAGE':
          this.gameStateManager.nextState();
          this.notifyStateChange();
          return true;
        case 'RESET_GAME':
          this.gameStateManager.reset();
          // 重新添加玩家
          initialLegacyState.players.forEach(player => {
            this.gameStateManager.addPlayer({
              id: player.id,
              name: player.name,
              chips: player.chips
            });
          });
          this.notifyStateChange();
          return true;
        default:
          return false;
      }
    } catch (error) {
      console.error('Game action failed:', error);
      return false;
    }
  }

  // 处理开始游戏
  private handleStartGame(): boolean {
    const result = this.gameStateManager.startGame();
    if (result) {
      this.notifyStateChange();
    }
    return result;
  }

  // 处理玩家动作
  private handlePlayerAction(action: BettingAction, amount: number): boolean {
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
      this.notifyStateChange();
      
      // 检查回合是否完成
      if (this.gameStateManager.isBettingRoundComplete()) {
        // 自动进入下一阶段
        setTimeout(() => {
          this.gameStateManager.nextState();
          this.notifyStateChange();
        }, 1000);
      } else {
        // 移动到下一个玩家
        this.gameStateManager.nextPlayer();
        this.notifyStateChange();
      }
    }
    
    return result.success;
  }

  // 通知状态变化
  private notifyStateChange() {
    if (this.onStateChange) {
      const newState = this.gameStateManager.getSnapshot();
      const legacyState = this.convertToLegacyState(newState);
      this.onStateChange(legacyState);
    }
  }

  // 获取当前游戏状态
  getCurrentState(): LegacyGameState {
    const newState = this.gameStateManager.getSnapshot();
    return this.convertToLegacyState(newState);
  }

  // 添加社区牌（用于测试）
  setCommunityCards(cards: any[]) {
    // 这里需要扩展GameStateManager来支持社区牌管理
    console.log('Setting community cards:', cards);
  }

  // 设置赢家（用于测试）
  setWinner(winnerId: number) {
    // 这里需要扩展GameStateManager来支持赢家管理
    console.log('Setting winner:', winnerId);
  }
}

// Reducer函数
const gameReducer = (state: LegacyGameState, action: GameAction): LegacyGameState => {
  // 注意：实际的状态更新由GameAdapter处理
  // 这里主要是为了保持与现有组件的兼容性
  switch (action.type) {
    case 'RESET_GAME':
      return { ...initialLegacyState };
    default:
      return state;
  }
};

// Provider组件Props
interface GameProviderProps {
  children: ReactNode;
  config?: Partial<GameConfig>;
}

// Game Provider组件
export const GameProvider: React.FC<GameProviderProps> = ({ children, config }) => {
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const adapterRef = React.useRef<GameAdapter | null>(null);

  // 初始化适配器
  if (!adapterRef.current) {
    adapterRef.current = new GameAdapter(config);
  }

  const [gameState, dispatch] = useReducer(
    gameReducer,
    initialLegacyState
  );

  // 设置状态变化监听
  React.useEffect(() => {
    if (adapterRef.current) {
      adapterRef.current.setOnStateChange((newState) => {
        // 这里可以更新本地状态或触发其他副作用
        console.log('Game state updated:', newState);
      });
    }
  }, []);

  // 增强的dispatch函数
  const enhancedDispatch = React.useCallback((action: GameAction) => {
    setIsLoading(true);
    setError(null);
    
    try {
      if (adapterRef.current) {
        const success = adapterRef.current.handleAction(action);
        if (!success) {
          setError('Action failed');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const contextValue: GameContextType = {
    gameState,
    dispatch: enhancedDispatch,
    isLoading,
    error
  };

  return (
    <GameContext.Provider value={contextValue}>
      {children}
    </GameContext.Provider>
  );
};

// 自定义Hook
export const useGame = (): GameContextType => {
  const context = useContext(GameContext);
  if (context === undefined) {
    throw new Error('useGame must be used within a GameProvider');
  }
  return context;
};

// 导出类型
export type { GameContextType, GameAction, LegacyGameState, LegacyPlayerState };