class BaseAI {
  constructor() {
    this.difficulty = 'easy';
  }

  /**
   * 为AI玩家选择动作
   * 初级AI逻辑：每一手牌都跟注
   * @param {Object} player - 玩家对象
   * @param {Object} gameState - 游戏状态
   * @param {Array} validActions - 有效动作列表
   * @returns {Object} 选择的动作和金额
   */
  chooseAction(player, gameState, validActions) {
    // 初级AI逻辑：优先选择跟注，如果不能跟注则选择check
    if (validActions.includes('call')) {
      return { action: 'call', amount: 0 };
    } else if (validActions.includes('check')) {
      return { action: 'check', amount: 0 };
    } else if (validActions.includes('bet')) {
      return { action: 'bet', amount: gameState.minBet };
    } else {
      // 只有fold可选时
      return { action: 'fold', amount: 0 };
    }
  }

  /**
   * 获取AI难度
   * @returns {string} 难度级别
   */
  getDifficulty() {
    return this.difficulty;
  }

  /**
   * 设置AI难度
   * @param {string} difficulty - 难度级别
   */
  setDifficulty(difficulty) {
    this.difficulty = difficulty;
  }
}

export default BaseAI;