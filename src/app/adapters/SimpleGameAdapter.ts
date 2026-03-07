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

export class SimpleGameAdapter {
  private readonly gameStateManager: GameStateManager;
  private readonly aiDecisionService: AIDecisionService;
  private readonly humanPlayerId = 0;
  private readonly maxAutoActionsPerTurn = 24;
  private pendingStageTransition: ReturnType<typeof setTimeout> | null = null;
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

  setOnUpdate(callback: (data: AdapterState) => void) {
    this.onUpdate = callback;
  }

  startGame() {
    try {
      this.clearPendingStageTransition();
      const result = this.gameStateManager.startGame();
      if (result) {
        this.notifyUpdate();
        this.autoPlayFromCurrentTurn();
      }
      return result;
    } catch (error) {
      console.error('Failed to start game:', error);
      return false;
    }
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

      this.notifyUpdate();
      this.progressAfterSuccessfulAction();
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

  private progressAfterSuccessfulAction() {
    if (this.gameStateManager.isBettingRoundComplete()) {
      this.scheduleNextState();
      return;
    }

    this.gameStateManager.nextPlayer();
    this.notifyUpdate();
    this.autoPlayFromCurrentTurn();
  }

  private autoPlayFromCurrentTurn() {
    let autoActionCount = 0;

    while (autoActionCount < this.maxAutoActionsPerTurn) {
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
    if (this.pendingStageTransition !== null) {
      return;
    }

    this.pendingStageTransition = setTimeout(() => {
      this.pendingStageTransition = null;
      this.gameStateManager.nextState();
      this.notifyUpdate();
      this.autoPlayFromCurrentTurn();
    }, 600);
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
    const botDecision = this.aiDecisionService.decideAction(snapshot, playerId, validActions);
    const success = this.executeAction(playerId, botDecision.action, botDecision.amount);
    if (success) {
      return true;
    }

    const fallback: AIAction = validActions.includes('check')
      ? 'check'
      : validActions.includes('call')
        ? 'call'
        : 'fold';

    return this.executeAction(playerId, fallback, 0);
  }

  private executeAction(
    playerId: number,
    action: 'fold' | 'check' | 'call' | 'raise',
    amount: number
  ): boolean {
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

  resetGame() {
    this.clearPendingStageTransition();
    this.gameStateManager.reset();
    this.seedPlayers();
    this.notifyUpdate();
  }
}
