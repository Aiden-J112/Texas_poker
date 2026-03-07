class GameState {
  constructor() {
    this.state = 'waiting'; // waiting, betting, flop, turn, river, showdown
    this.players = [];
    this.currentPlayerIndex = 0;
    this.pot = 0;
    this.currentBet = 0;
    this.minBet = 10;
    this.blinds = { small: 5, big: 10 };
    this.round = 0;
  }

  addPlayer(player) {
    this.players.push({
      id: player.id,
      name: player.name,
      chips: player.chips || 1000,
      cards: [],
      inGame: true,
      chipsInPot: 0,
      isActive: false,
      hasActed: false
    });
  }

  removePlayer(playerId) {
    this.players = this.players.filter(player => player.id !== playerId);
  }

  startGame() {
    this.state = 'betting';
    this.round = 1;
    this.pot = 0;
    this.currentBet = this.blinds.big;
    
    // 重置玩家状态
    for (const player of this.players) {
      player.inGame = true;
      player.chipsInPot = 0;
      player.isActive = true;
      player.hasActed = false;
    }

    // 处理 blinds
    if (this.players.length >= 2) {
      this.players[0].chips -= this.blinds.small;
      this.players[0].chipsInPot += this.blinds.small;
      this.pot += this.blinds.small;

      this.players[1].chips -= this.blinds.big;
      this.players[1].chipsInPot += this.blinds.big;
      this.pot += this.blinds.big;

      // 从大盲注玩家的下一位开始下注
      this.currentPlayerIndex = 2 % this.players.length;
    }
  }

  nextState() {
    const states = ['betting', 'flop', 'turn', 'river', 'showdown'];
    const currentIndex = states.indexOf(this.state);
    
    if (currentIndex < states.length - 1) {
      this.state = states[currentIndex + 1];
      this.round++;
      this.resetBettingRound();
    } else {
      this.state = 'waiting';
    }
  }

  resetBettingRound() {
    this.currentBet = 0;
    for (const player of this.players) {
      player.chipsInPot = 0;
      player.hasActed = false;
    }
    this.currentPlayerIndex = 0;
  }

  nextPlayer() {
    do {
      this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;
    } while (!this.players[this.currentPlayerIndex].inGame || !this.players[this.currentPlayerIndex].isActive);
  }

  getCurrentPlayer() {
    return this.players[this.currentPlayerIndex];
  }

  placeBet(playerId, amount) {
    const player = this.players.find(p => p.id === playerId);
    if (!player || !player.inGame) return false;

    const actualAmount = Math.min(amount, player.chips);
    player.chips -= actualAmount;
    player.chipsInPot += actualAmount;
    this.pot += actualAmount;
    this.currentBet = Math.max(this.currentBet, player.chipsInPot);

    player.hasActed = true;
    return true;
  }

  fold(playerId) {
    const player = this.players.find(p => p.id === playerId);
    if (!player) return false;

    player.inGame = false;
    player.isActive = false;
    player.hasActed = true;
    return true;
  }

  check(playerId) {
    const player = this.players.find(p => p.id === playerId);
    if (!player) return false;

    if (player.chipsInPot < this.currentBet) {
      return false; // 不能check，因为有未跟上的下注
    }

    player.hasActed = true;
    return true;
  }

  call(playerId) {
    const player = this.players.find(p => p.id === playerId);
    if (!player) return false;

    const amountToCall = this.currentBet - player.chipsInPot;
    if (amountToCall <= 0) return this.check(playerId);

    return this.placeBet(playerId, amountToCall);
  }

  raise(playerId, amount) {
    const player = this.players.find(p => p.id === playerId);
    if (!player) return false;

    const amountToCall = this.currentBet - player.chipsInPot;
    const totalAmount = amountToCall + amount;

    if (totalAmount < this.currentBet * 2) {
      return false; //  raise至少要翻倍当前下注
    }

    return this.placeBet(playerId, totalAmount);
  }

  isBettingRoundComplete() {
    const activePlayers = this.players.filter(p => p.inGame && p.isActive);
    if (activePlayers.length <= 1) return true;

    return activePlayers.every(p => p.hasActed && p.chipsInPot === this.currentBet);
  }

  awardPot(winner) {
    if (winner) {
      winner.chips += this.pot;
    } else {
      // 平分底池
      const activePlayers = this.players.filter(p => p.inGame);
      const splitAmount = Math.floor(this.pot / activePlayers.length);
      activePlayers.forEach(player => {
        player.chips += splitAmount;
      });
    }
    this.pot = 0;
  }

  getGameStatus() {
    return {
      state: this.state,
      players: this.players.map(p => ({
        id: p.id,
        name: p.name,
        chips: p.chips,
        chipsInPot: p.chipsInPot,
        inGame: p.inGame,
        isActive: p.isActive
      })),
      pot: this.pot,
      currentBet: this.currentBet,
      currentPlayerIndex: this.currentPlayerIndex,
      blinds: this.blinds
    };
  }
}

export default GameState;