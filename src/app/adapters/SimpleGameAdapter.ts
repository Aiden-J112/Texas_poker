import { AIDecisionService, AIAction } from '../ai/engine/AIDecisionService';
import { GameStateManager } from '../services/GameStateManager';

interface AdapterState {
  stage: string;
  players: Array<{
    id: number;
    name: string;
    chips: number;
    cards: Array<{ suit: string; rank: string; id?: string }>;
    isActive: boolean;
    chipsInPot: number;
    isDealer: boolean;
    isAI: boolean;
    position: string;
  }>;
  communityCards: Array<{ suit: string; rank: string; id?: string }>;
  pot: number;
  currentBet: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
  canHumanAct: boolean;
  humanValidActions: string[];
}

// 简化版适配器
export class SimpleGameAdapter {
  private readonly gameStateManager: GameStateManager;
  private readonly aiDecisionService: AIDecisionService;
  private readonly humanPlayerId = 0;
  private onUpdate: ((data: AdapterState) => void) | null = null;

  constructor() {
    this.gameStateManager = new GameStateManager({
      minBet: 10,
      blinds: { small: 5, big: 10 },
      maxPlayers: 6,
      startingChips: 1000
    });
    this.aiDecisionService = new AIDecisionService(undefined, this.humanPlayerId);
    this.seedPlayers();
  }

  // 设置更新回调
  setOnUpdate(callback: (data: AdapterState) => void) {
    this.onUpdate = callback;
  }

  // 开始游戏
  startGame() {
    try {
      const result = this.gameStateManager.startGame();
      if (result) {
        this.notifyUpdate();
        this.runBotTurns();
      }
      return result;
    } catch (error) {
      console.error('Failed to start game:', error);
      return false;
    }
  }

  // 人类玩家行动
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

      this.advanceAfterSuccessfulAction();
      this.runBotTurns();
      return true;
    } catch (error) {
      console.error('Player action failed:', error);
      return false;
    }
  }

  isHumanTurn(): boolean {
    const snapshot = this.gameStateManager.getSnapshot();
    if (snapshot.state === 'waiting' || snapshot.state === 'showdown') {
      return false;
    }

    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
    return !!currentPlayer && currentPlayer.id === this.humanPlayerId && currentPlayer.inGame && currentPlayer.isActive;
  }

  getHumanValidActions(): string[] {
    if (!this.isHumanTurn()) {
      return [];
    }

    return this.gameStateManager.getValidActions(this.humanPlayerId);
  }

  // 获取当前状态
  getCurrentState(): AdapterState {
    const snapshot = this.gameStateManager.getSnapshot();
    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];

    return {
      stage: this.mapStage(snapshot.state),
      players: snapshot.players.map(player => ({
        id: player.id,
        name: player.name,
        chips: player.chips,
        cards: player.cards,
        isActive: player.inGame && player.isActive,
        chipsInPot: player.chipsInPot,
        isDealer: player.isDealer || false,
        isAI: player.isAI ?? player.id !== this.humanPlayerId,
        position: player.position || 'Unknown'
      })),
      communityCards: snapshot.communityCards,
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      currentPlayerIndex: snapshot.currentPlayerIndex,
      currentPlayerId: currentPlayer?.id ?? null,
      canHumanAct: this.isHumanTurn(),
      humanValidActions: this.getHumanValidActions()
    };
  }

  // 映射游戏阶段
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

  // 通知更新
  private notifyUpdate() {
    if (this.onUpdate) {
      this.onUpdate(this.getCurrentState());
    }
  }

  private runBotTurns() {
    let guard = 0;
    while (guard < 64) {
      guard++;

      const snapshot = this.gameStateManager.getSnapshot();
      if (snapshot.state === 'waiting' || snapshot.state === 'showdown') {
        this.notifyUpdate();
        return;
      }

      const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
      if (!currentPlayer) {
        return;
      }

      const isAI = currentPlayer.isAI ?? currentPlayer.id !== this.humanPlayerId;
      if (!isAI) {
        this.notifyUpdate();
        return;
      }

      const validActions = this.gameStateManager.getValidActions(currentPlayer.id);
      const botDecision = this.aiDecisionService.decideAction(snapshot, currentPlayer.id, validActions);
      const success = this.executeAction(currentPlayer.id, botDecision.action, botDecision.amount);
      if (!success) {
        const fallback: AIAction = validActions.includes('check') ? 'check' : validActions.includes('call') ? 'call' : 'fold';
        this.executeAction(currentPlayer.id, fallback, 0);
      }

      this.advanceAfterSuccessfulAction();
    }

    this.notifyUpdate();
  }

  private advanceAfterSuccessfulAction() {
    if (this.gameStateManager.isBettingRoundComplete()) {
      this.gameStateManager.nextState();
      this.notifyUpdate();
      return;
    }

    this.gameStateManager.nextPlayer();
    this.notifyUpdate();
  }

  private executeAction(playerId: number, action: AIAction, amount: number): boolean {
    let result;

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

    return !!result?.success;
  }

  private seedPlayers() {
    this.gameStateManager.addPlayer({
      id: 0,
      name: 'You',
      chips: 1000,
      isDealer: false,
      isAI: false,
      position: 'UTG'
    });
    this.gameStateManager.addPlayer({
      id: 1,
      name: 'Bot 1',
      chips: 1000,
      isDealer: false,
      isAI: true,
      position: 'CO'
    });
    this.gameStateManager.addPlayer({
      id: 2,
      name: 'Bot 2',
      chips: 1000,
      isDealer: false,
      isAI: true,
      position: 'BTN'
    });
  }

  // 重置游戏
  resetGame() {
    this.gameStateManager.reset();
    this.seedPlayers();
    this.notifyUpdate();
  }
}
