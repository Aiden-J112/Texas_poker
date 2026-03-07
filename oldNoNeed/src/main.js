import PokerEngine from './core/game/PokerEngine.js';
import GameState from './core/game/GameState.js';
import TurnManager from './core/game/TurnManager.js';
import CanvasRenderer from './core/CanvasRenderer.js';
import BaseAI from './core/ai/BaseAI.js';

class PokerGame {
  constructor() {
    this.engine = new PokerEngine();
    this.gameState = new GameState();
    this.turnManager = new TurnManager(this.gameState);
    this.renderer = new CanvasRenderer('gameCanvas');
    this.players = [];
    this.currentPlayerId = 1;
    this.currentUserId = 1; // 当前用户ID，默认为第一个玩家
    this.ai = new BaseAI();
  }

  init() {
    this.renderer.resizeCanvas(800, 600);
    this.setupEventListeners();
    this.addPlayer('Player 1'); // 当前用户
    this.addPlayer('Player 2');
    this.startGame();
  }

  setupEventListeners() {
    document.getElementById('foldBtn').addEventListener('click', () => this.handleAction('fold'));
    document.getElementById('checkBtn').addEventListener('click', () => this.handleAction('check'));
    document.getElementById('callBtn').addEventListener('click', () => this.handleAction('call'));
    document.getElementById('betBtn').addEventListener('click', () => this.handleBetAction());
    
    // 添加画布点击事件，处理结算界面的按钮点击
    document.getElementById('gameCanvas').addEventListener('click', (event) => {
      if (this.gameState.state === 'gameOver' && this.gameOverInfo) {
        this.handleCanvasClick(event);
      }
    });
  }

  handleCanvasClick(event) {
    // 获取点击位置相对于画布的坐标
    const canvas = document.getElementById('gameCanvas');
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    
    // 检查是否点击了当前用户的确认按钮
    if (this.gameOverInfo) {
      if (this.isButtonClicked(x, y, this.currentUserId)) {
        this.handlePlayerConfirm(this.currentUserId);
      }
    }
  }

  addPlayer(name) {
    const playerId = this.currentPlayerId++;
    const player = {
      id: playerId,
      name: name,
      chips: 1000,
      cards: [],
      inGame: true,
      chipsInPot: 0,
      isActive: false,
      hasActed: false,
      isAI: playerId !== this.currentUserId // 非当前用户ID的玩家为AI
    };
    this.engine.addPlayer(player);
    // 直接将玩家对象添加到gameState.players数组，而不是使用addPlayer方法
    this.gameState.players.push(player);
    this.players.push(player);
  }

  startGame() {
    this.engine.dealCards();
    this.gameState.startGame();
    this.turnManager.initializeTurn();
    this.render();
    
    // 检查游戏开始时的当前玩家是否为AI
    this.checkAndHandleAI();
  }

  handleAction(action) {
    const currentPlayer = this.gameState.getCurrentPlayer();
    if (currentPlayer) {
      this.turnManager.handlePlayerAction(currentPlayer.id, action);
      
      // 检查是否只剩一位玩家
      const activePlayers = this.gameState.players.filter(p => p.inGame && p.isActive);
      if (activePlayers.length === 1) {
        // 宣布最后一位玩家胜利
        this.declareWinner(activePlayers[0]);
        return;
      }
      
      if (this.turnManager.isTurnComplete()) {
        this.nextRound();
      } else {
        this.turnManager.nextTurn();
      }
      this.render();
      
      // 检查下一个玩家是否为AI
      this.checkAndHandleAI();
    }
  }

  handleBetAction() {
    const betAmount = parseInt(document.getElementById('betAmount').value) || 0;
    const currentPlayer = this.gameState.getCurrentPlayer();
    if (currentPlayer && betAmount > 0) {
      this.turnManager.handlePlayerAction(currentPlayer.id, 'bet', betAmount);
      
      // 检查是否只剩一位玩家
      const activePlayers = this.gameState.players.filter(p => p.inGame && p.isActive);
      if (activePlayers.length === 1) {
        // 宣布最后一位玩家胜利
        this.declareWinner(activePlayers[0]);
        return;
      }
      
      if (this.turnManager.isTurnComplete()) {
        this.nextRound();
      } else {
        this.turnManager.nextTurn();
      }
      this.render();
      
      // 检查下一个玩家是否为AI
      this.checkAndHandleAI();
    }
  }

  nextRound() {
    switch (this.gameState.state) {
      case 'betting':
        this.engine.flop();
        this.gameState.nextState();
        this.turnManager.initializeTurn();
        break;
      case 'flop':
        this.engine.turn();
        this.gameState.nextState();
        this.turnManager.initializeTurn();
        break;
      case 'turn':
        this.engine.river();
        this.gameState.nextState();
        this.turnManager.initializeTurn();
        break;
      case 'river':
        this.showdown();
        break;
    }
    
    // 检查当前玩家是否为AI
    this.checkAndHandleAI();
  }

  showdown() {
    // 确定获胜者
    const winner = this.engine.determineWinner();
    
    // 计算所有玩家的牌型
    const playerHands = [];
    this.gameState.players.forEach(player => {
      if (player.inGame) {
        const hand = this.engine.evaluateHand(player.cards);
        // AI玩家自动确认
        const hasConfirmed = player.isAI || false;
        playerHands.push({ ...player, hand, hasConfirmed });
      } else {
        // AI玩家自动确认
        const hasConfirmed = player.isAI || false;
        playerHands.push({ ...player, hand: { name: 'Folded' }, hasConfirmed });
      }
    });
    
    // 奖励底池
    this.gameState.awardPot(winner);
    
    // 设置游戏状态为结算状态
    this.gameState.state = 'gameOver';
    
    // 存储结算信息
    this.gameOverInfo = {
      playerHands,
      winner
    };
    
    // 检查是否只有AI玩家，如果是则自动开始下一轮
    const hasHumanPlayers = playerHands.some(p => !p.isAI);
    if (!hasHumanPlayers) {
      setTimeout(() => {
        this.startGame();
      }, 1000);
    } else {
      // 渲染结算界面
      this.render();
    }
  }

  declareWinner(winner) {
    // 计算所有玩家的牌型
    const playerHands = [];
    this.gameState.players.forEach(player => {
      if (player.inGame) {
        const hand = this.engine.evaluateHand(player.cards);
        // AI玩家自动确认
        const hasConfirmed = player.isAI || false;
        playerHands.push({ ...player, hand, hasConfirmed });
      } else {
        // AI玩家自动确认
        const hasConfirmed = player.isAI || false;
        playerHands.push({ ...player, hand: { name: 'Folded' }, hasConfirmed });
      }
    });
    
    // 奖励底池
    this.gameState.awardPot(winner);
    
    // 设置游戏状态为结算状态
    this.gameState.state = 'gameOver';
    
    // 存储结算信息
    this.gameOverInfo = {
      playerHands,
      winner
    };
    
    // 检查是否只有AI玩家，如果是则自动开始下一轮
    const hasHumanPlayers = playerHands.some(p => !p.isAI);
    if (!hasHumanPlayers) {
      setTimeout(() => {
        this.startGame();
      }, 1000);
    } else {
      // 渲染结算界面
      this.render();
    }
  }

  handlePlayerConfirm(playerId) {
    // 标记玩家已确认
    if (this.gameOverInfo) {
      const player = this.gameOverInfo.playerHands.find(p => p.id === playerId);
      if (player) {
        player.hasConfirmed = true;
        
        // 检查是否所有玩家都已确认
        const allConfirmed = this.gameOverInfo.playerHands.every(p => p.hasConfirmed);
        if (allConfirmed) {
          // 所有玩家都已确认，开始下一轮
          this.startGame();
        } else {
          // 重新渲染界面，更新按钮状态
          this.render();
        }
      }
    }
  }

  isButtonClicked(x, y, playerId) {
    // 检查点击位置是否在按钮上（现在按钮只在屏幕中下方显示一个）
    if (this.gameOverInfo && playerId === this.currentUserId) {
      const buttonX = 350;
      const buttonY = 500;
      const buttonWidth = 100;
      const buttonHeight = 40;
      
      return x >= buttonX && x <= buttonX + buttonWidth && y >= buttonY && y <= buttonY + buttonHeight;
    }
    return false;
  }

  render() {
    this.renderer.clearCanvas();
    
    // 检查游戏是否处于结算状态
    if (this.gameState.state === 'gameOver' && this.gameOverInfo) {
      this.renderGameOver();
      return;
    }
    
    // 绘制公共牌（稍微小一点，往左上方移动）
    this.renderer.drawCommunityCards(this.engine.communityCards, 230, 80, 0.9);
    
    // 绘制底池信息
    this.renderer.drawPot(this.gameState.pot, 400, 50);
    
    // 绘制游戏状态
    this.renderer.drawGameState(this.gameState.state, 400, 550);
    
    // 绘制玩家信息和手牌
    this.gameState.players.forEach((player, index) => {
      // 绘制玩家信息，突出显示当前用户
      const isCurrentUser = player.id === this.currentUserId;
      const playerName = isCurrentUser ? `${player.name} (你)` : player.name;
      
      // 绘制玩家信息
      this.renderer.drawPlayerInfo({ ...player, name: playerName }, 50, 50 + index * 60);
      
      // 绘制其他玩家的手牌（背面，小一倍）
      if (!isCurrentUser && player.inGame) {
        this.renderer.drawPlayerCards(player, 50, 80 + index * 60, false, 0.5);
      }
    });
    
    // 绘制当前用户的手牌（正面，在底部，手牌区，稍大一点，往左上方移动）
    const currentUser = this.gameState.players.find(p => p.id === this.currentUserId);
    if (currentUser && currentUser.inGame) {
      this.renderer.drawPlayerCards(currentUser, 310, 400, true, 0.8);
    }
    
    // 绘制当前回合玩家的手牌（如果不是当前用户，小一倍）
    const currentPlayer = this.gameState.getCurrentPlayer();
    if (currentPlayer && currentPlayer.id !== this.currentUserId && currentPlayer.inGame) {
      this.renderer.drawPlayerCards(currentPlayer, 350, 220, false, 0.5);
    }
  }

  renderGameOver() {
    if (!this.gameOverInfo) return;
    
    const { playerHands, winner } = this.gameOverInfo;
    
    // 绘制公共牌
    this.renderer.drawCommunityCards(this.engine.communityCards, 230, 80, 0.9);
    
    // 绘制底池信息
    this.renderer.drawPot(this.gameState.pot, 400, 50);
    
    // 绘制游戏状态
    this.renderer.drawGameState('Game Over', 400, 550);
    
    // 绘制所有玩家的信息和手牌（留足够的空位）
    playerHands.forEach((player, index) => {
      // 绘制玩家信息，突出显示当前用户
      const isCurrentUser = player.id === this.currentUserId;
      const playerName = isCurrentUser ? `${player.name} (你)` : player.name;
      
      // 绘制玩家信息
      this.renderer.drawPlayerInfo({ ...player, name: playerName }, 50, 50 + index * 200); // 增加间距到100px
      
      // 绘制所有玩家的手牌（正面）
      if (player.inGame) {
        this.renderer.drawPlayerCards(player, 50, 90 + index * 100, true, 0.5); // 增加间距到100px
      }
      
      // 绘制牌型说明（位置调整，避免与牌重叠）
      this.renderer.drawHandDescription(player, 200, 120 + index * 50); // 增加间距到100px，调整X坐标
    });
    
    // 绘制当前用户的手牌（正面，在底部，手牌区，稍大一点，往左上方移动）
    const currentUser = playerHands.find(p => p.id === this.currentUserId);
    if (currentUser && currentUser.inGame) {
      this.renderer.drawPlayerCards(currentUser, 310, 400, true, 0.8);
    }
    
    // 只为当前用户绘制确认按钮，位置在屏幕中下方，不遮挡State信息
    const currentUserInfo = playerHands.find(p => p.id === this.currentUserId);
    if (currentUserInfo) {
      const buttonText = currentUserInfo.id === winner.id ? 'nice' : 'nice try';
      this.renderer.drawButton(350, 300, buttonText); // 调整按钮位置，避免遮挡State信息
    }
  }

  /**
   * 检查当前玩家是否为AI，如果是则自动执行AI动作
   */
  checkAndHandleAI() {
    const currentPlayerId = this.turnManager.getCurrentPlayerId();
    if (currentPlayerId) {
      const currentPlayer = this.gameState.players.find(p => p.id === currentPlayerId);
      if (currentPlayer && currentPlayer.isAI && currentPlayer.inGame && currentPlayer.isActive) {
        // 延迟执行AI动作，让用户有时间看到游戏状态变化
        setTimeout(() => {
          const validActions = this.turnManager.getValidActions(currentPlayer.id);
          const aiDecision = this.ai.chooseAction(currentPlayer, this.gameState, validActions);
          
          if (aiDecision.action === 'bet' || aiDecision.action === 'raise') {
            this.turnManager.handlePlayerAction(currentPlayer.id, aiDecision.action, aiDecision.amount);
          } else {
            this.turnManager.handlePlayerAction(currentPlayer.id, aiDecision.action);
          }
          
          // 检查是否只剩一位玩家
          const activePlayers = this.gameState.players.filter(p => p.inGame && p.isActive);
          if (activePlayers.length === 1) {
            // 宣布最后一位玩家胜利
            this.declareWinner(activePlayers[0]);
            return;
          }
          
          if (this.turnManager.isTurnComplete()) {
            this.nextRound();
          } else {
            this.turnManager.nextTurn();
          }
          this.render();
          
          // 检查下一个玩家是否也为AI
          this.checkAndHandleAI();
        }, 1000); // 1秒延迟，让用户有时间看到AI动作
      }
    }
  }
}

// 初始化游戏
window.addEventListener('DOMContentLoaded', () => {
  const game = new PokerGame();
  game.init();
});