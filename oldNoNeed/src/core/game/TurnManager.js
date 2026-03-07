class TurnManager {
  constructor(gameState) {
    this.gameState = gameState;
    this.actionOrder = [];
    this.currentActionIndex = 0;
  }

  initializeTurn() {
    this.actionOrder = this.gameState.players
      .filter(player => player.inGame && player.isActive)
      .map(player => player.id);
    this.currentActionIndex = 0;
  }

  getCurrentPlayerId() {
    if (this.actionOrder.length === 0) return null;
    return this.actionOrder[this.currentActionIndex];
  }

  nextTurn() {
    this.currentActionIndex = (this.currentActionIndex + 1) % this.actionOrder.length;
    return this.getCurrentPlayerId();
  }

  isTurnComplete() {
    return this.gameState.isBettingRoundComplete();
  }

  handlePlayerAction(playerId, action, amount = 0) {
    switch (action) {
      case 'fold':
        return this.gameState.fold(playerId);
      case 'check':
        return this.gameState.check(playerId);
      case 'call':
        return this.gameState.call(playerId);
      case 'bet':
      case 'raise':
        return this.gameState.placeBet(playerId, amount);
      default:
        return false;
    }
  }

  getValidActions(playerId) {
    const player = this.gameState.players.find(p => p.id === playerId);
    if (!player || !player.inGame) return [];

    const actions = [];
    const amountToCall = this.gameState.currentBet - player.chipsInPot;

    if (amountToCall === 0) {
      actions.push('check', 'bet');
    } else {
      actions.push('fold', 'call');
      if (player.chips > amountToCall) {
        actions.push('raise');
      }
    }

    return actions;
  }

  getActionOrder() {
    return this.actionOrder.map(playerId => {
      return this.gameState.players.find(p => p.id === playerId);
    });
  }

  reset() {
    this.actionOrder = [];
    this.currentActionIndex = 0;
  }
}

export default TurnManager;