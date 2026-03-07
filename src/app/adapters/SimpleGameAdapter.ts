import { GameStateManager } from '../services/GameStateManager';

export class SimpleGameAdapter {
  private gameStateManager: GameStateManager;
  private onUpdate: ((data: any) => void) | null = null;
  private readonly humanPlayerId = 0;
  private readonly maxAutoActionsPerTurn = 24;
  private pendingStageTransition: number | null = null;

  constructor() {
    this.gameStateManager = new GameStateManager({
      minBet: 10,
      blinds: { small: 5, big: 10 },
      maxPlayers: 6,
      startingChips: 1000
    });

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

  setOnUpdate(callback: (data: any) => void) {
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
      const currentPlayer = this.gameStateManager.getCurrentPlayer();
      if (!currentPlayer) return false;

      // Manual actions are only accepted when it is the human player's turn.
      if (currentPlayer.id !== this.humanPlayerId) {
        return false;
      }

      const result = this.executeAction(currentPlayer.id, action, amount);
      if (!result.success) {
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

  getCurrentState() {
    const snapshot = this.gameStateManager.getSnapshot();
    return {
      stage: this.mapStage(snapshot.state),
      players: snapshot.players.map(p => ({
        id: p.id,
        name: p.name,
        chips: p.chips,
        cards: p.cards,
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

  private executeAction(
    playerId: number,
    action: 'fold' | 'check' | 'call' | 'raise',
    amount: number
  ) {
    switch (action) {
      case 'fold':
        return this.gameStateManager.fold(playerId);
      case 'check':
        return this.gameStateManager.check(playerId);
      case 'call':
        return this.gameStateManager.call(playerId);
      case 'raise':
        return this.gameStateManager.raise(playerId, amount);
      default:
        return { success: false };
    }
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
      if (!currentPlayer) return;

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

    const amountToCall = this.gameStateManager.getCurrentBet() - player.chipsInPot;
    const result =
      amountToCall > 0
        ? this.gameStateManager.call(playerId)
        : this.gameStateManager.check(playerId);

    if (result.success) {
      return true;
    }

    return this.gameStateManager.fold(playerId).success;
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

  resetGame() {
    this.clearPendingStageTransition();
    this.gameStateManager.reset();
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
