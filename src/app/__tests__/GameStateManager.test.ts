import { GameStateManager } from '../services/GameStateManager';

// Mock测试函数（临时解决方案）
const describe = (name: string, fn: () => void) => {
  console.log(`Running test suite: ${name}`);
  fn();
};

const test = (name: string, fn: () => void) => {
  try {
    console.log(`  Running test: ${name}`);
    fn();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}:`, error);
    throw error;
  }
};

const beforeEach = (fn: () => void) => {
  // 在每个测试前执行
  fn();
};

const expect = (actual: any) => ({
  toBe: (expected: any) => {
    if (actual !== expected) {
      throw new Error(`Expected ${expected} but got ${actual}`);
    }
  },
  toContain: (expected: any) => {
    if (!actual.includes(expected)) {
      throw new Error(`Expected array to contain ${expected}`);
    }
  },
  toHaveProperty: (property: string) => {
    if (!(property in actual)) {
      throw new Error(`Expected object to have property ${property}`);
    }
  },
  toBeDefined: () => {
    if (actual === undefined || actual === null) {
      throw new Error('Expected value to be defined');
    }
  }
});

describe('GameStateManager', () => {
  let gameState: GameStateManager;

  beforeEach(() => {
    gameState = new GameStateManager();
  });

  describe('玩家管理', () => {
    test('添加玩家功能', () => {
      const player = { id: 1, name: 'Player1', chips: 1000 };
      
      const result = gameState.addPlayer(player);
      
      expect(result).toBe(true);
      expect(gameState.getPlayers().length).toBe(1);
      expect(gameState.getPlayers()[0].id).toBe(1);
      expect(gameState.getPlayers()[0].chips).toBe(1000); // 默认筹码
    });

    test('添加重复玩家ID失败', () => {
      const player1 = { id: 1, name: 'Player1', chips: 1000 };
      const player2 = { id: 1, name: 'Player2', chips: 1000 }; // 相同ID
      
      gameState.addPlayer(player1);
      const result = gameState.addPlayer(player2);
      
      expect(result).toBe(false);
      expect(gameState.getPlayers().length).toBe(1);
    });

    test('移除玩家功能', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      
      const result = gameState.removePlayer(1);
      
      expect(result).toBe(true);
      expect(gameState.getPlayers().length).toBe(1);
      expect(gameState.getPlayers()[0].id).toBe(2);
    });

    test('移除不存在的玩家', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      
      const result = gameState.removePlayer(999);
      
      expect(result).toBe(false);
      expect(gameState.getPlayers().length).toBe(1);
    });
  });

  describe('游戏初始化', () => {
    test('游戏开始 - 盲注处理', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      
      const result = gameState.startGame();
      
      expect(result).toBe(true);
      expect(gameState.getState()).toBe('betting');
      expect(gameState.getPot()).toBe(15); // 5 + 10
      expect(gameState.getCurrentBet()).toBe(10);
      
      const players = gameState.getPlayers();
      expect(players[0].chips).toBe(995); // 扣除小盲5
      expect(players[1].chips).toBe(990); // 扣除大盲10
      expect(gameState.getCurrentPlayerIndex()).toBe(0); // 从第一位玩家开始（因为只有2人）
    });

    test('游戏开始后每位玩家应发两张手牌', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.addPlayer({ id: 3, name: 'Player3', chips: 1000 });

      const result = gameState.startGame();

      expect(result).toBe(true);
      const players = gameState.getPlayers();
      expect(players[0].cards.length).toBe(2);
      expect(players[1].cards.length).toBe(2);
      expect(players[2].cards.length).toBe(2);
    });

    test('盲注位置应随庄家轮转变化', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.addPlayer({ id: 3, name: 'Player3', chips: 1000 });

      gameState.startGame();
      let players = gameState.getPlayers();

      // 首局：dealer=1, sb=2, bb=3
      expect(players[0].isDealer).toBe(true);
      expect(players[1].chipsInPot).toBe(5);
      expect(players[2].chipsInPot).toBe(10);

      gameState.startGame();
      players = gameState.getPlayers();

      // 次局：dealer=2, sb=3, bb=1
      expect(players[1].isDealer).toBe(true);
      expect(players[2].chipsInPot).toBe(5);
      expect(players[0].chipsInPot).toBe(10);
    });

    test('玩家不足无法开始游戏', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      
      const result = gameState.startGame();
      
      expect(result).toBe(false);
      expect(gameState.getState()).toBe('waiting');
    });
  });

  describe('下注操作', () => {
    beforeEach(() => {
      // 设置测试环境
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.startGame();
    });

    test('标准下注操作', () => {
      const result = gameState.placeBet(1, 50);
      
      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].chips).toBe(945); // 1000 - 5 - 50
      expect(gameState.getPlayers()[0].chipsInPot).toBe(55); // 5 + 50
      expect(gameState.getPot()).toBe(70); // 15 + 55
      expect(gameState.getCurrentBet()).toBe(55);
    });

    test('弃牌操作', () => {
      const result = gameState.fold(1);
      
      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].inGame).toBe(false);
      expect(gameState.getPlayers()[0].isActive).toBe(false);
      expect(gameState.getPlayers()[0].hasActed).toBe(true);
    });

    test('过牌操作', () => {
      // 设置可以过牌的情况
      gameState.placeBet(2, 5); // Player2下注使currentBet=15
      gameState.getPlayers()[0].chipsInPot = 15; // Player1也投入15
      
      const result = gameState.check(1);
      
      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].hasActed).toBe(true);
    });

    test('跟注操作', () => {
      gameState.placeBet(2, 20); // Player2下注使currentBet=30
      
      const result = gameState.call(1);
      
      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].chips).toBe(970); // 1000 - 5 - 25
      expect(gameState.getPlayers()[0].chipsInPot).toBe(30); // 5 + 25
      expect(gameState.getPot()).toBe(45); // 15 + 30
    });

    test('加注操作', () => {
      gameState.placeBet(2, 10); // Player2下注使currentBet=20
      
      const result = gameState.raise(1, 30); // raise 30，在跟注15的基础上
      
      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].chipsInPot).toBe(50); // 5 + 15 + 30
      expect(gameState.getCurrentBet()).toBe(50);
    });

    test('小盲翻前最小加注可用', () => {
      const players = gameState.getPlayers();
      expect(players[0].chipsInPot).toBe(5); // 小盲
      expect(gameState.getCurrentBet()).toBe(10); // 大盲

      const result = gameState.raise(1, 10); // raiseSize=10，总额到20

      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].chipsInPot).toBe(20); // 5 + 15
      expect(gameState.getCurrentBet()).toBe(20);
    });

    test('最小加注验证', () => {
      gameState.placeBet(2, 10); // currentBet = 20
      
      // 尝试不满足最小加注的raise
      const result1 = gameState.raise(1, 5); // 只加注5，总共25，不满足最小40的要求
      
      expect(result1.success).toBe(false);
      
      // 正确的加注
      const result2 = gameState.raise(1, 30); // 加注30，总共50，满足最小要求
      
      expect(result2.success).toBe(true);
    });
  });

  describe('回合管理', () => {
    beforeEach(() => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.addPlayer({ id: 3, name: 'Player3', chips: 1000 });
      gameState.startGame();
    });

    test('回合完成判断 - 正常情况', () => {
      // 设置所有玩家都行动完毕且下注相等
      gameState.getPlayers().forEach(player => {
        player.hasActed = true;
        player.chipsInPot = 10;
      });
      gameState['currentBet'] = 10;
      
      const result = gameState.isBettingRoundComplete();
      
      expect(result).toBe(true);
    });

    test('回合完成判断 - 玩家弃牌', () => {
      const players = gameState.getPlayers();
      players[0].hasActed = true;
      players[0].chipsInPot = 10;
      players[0].inGame = false; // 弃牌
      players[1].hasActed = true;
      players[1].chipsInPot = 10;
      players[2].hasActed = true;
      players[2].chipsInPot = 10;
      gameState['currentBet'] = 10;
      
      const result = gameState.isBettingRoundComplete();
      
      expect(result).toBe(true);
    });

    test('回合未完成', () => {
      const players = gameState.getPlayers();
      players[0].hasActed = true;
      players[0].chipsInPot = 10;
      players[1].hasActed = false; // 未行动
      players[1].chipsInPot = 5;
      players[2].hasActed = true;
      players[2].chipsInPot = 10;
      gameState['currentBet'] = 10;
      
      const result = gameState.isBettingRoundComplete();
      
      expect(result).toBe(false);
    });

    test('存在全下玩家时，若只剩一名可行动玩家应直接完成回合', () => {
      const players = gameState.getPlayers();
      players[0].chips = 0;
      players[0].chipsInPot = 100;
      players[0].hasActed = true;
      players[0].inGame = true;
      players[0].isActive = true;

      players[1].chips = 300;
      players[1].chipsInPot = 100;
      players[1].hasActed = true;
      players[1].inGame = true;
      players[1].isActive = true;

      players[2].inGame = false;
      players[2].isActive = false;
      players[2].hasActed = true;

      gameState['currentBet'] = 100;

      const result = gameState.isBettingRoundComplete();

      expect(result).toBe(true);
    });
  });

  describe('边界条件', () => {
    test('All-in情况处理', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 100 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.startGame();
      
      const result = gameState.placeBet(1, 200); // 尝试下注超过筹码
      
      expect(result.success).toBe(true);
      expect(gameState.getPlayers()[0].chips).toBe(0); // All-in
      expect(gameState.getPlayers()[0].chipsInPot).toBe(105); // 5 + 100
    });

    test('浮点数精度处理', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.startGame();
      
      // 模拟浮点数精度问题
      gameState.getPlayers()[0].chipsInPot = 10.0000001;
      gameState.getPlayers()[1].chipsInPot = 10.0000002;
      gameState['currentBet'] = 10;
      
      const result = gameState.isBettingRoundComplete();
      
      expect(result).toBe(true); // 应该正确处理微小差异
    });

    test('无效玩家操作', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      
      const result = gameState.fold(999); // 不存在的玩家
      
      expect(result.success).toBe(false);
    });

    test('全下玩家不应再有可行动作', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 10 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.startGame();

      gameState.call(1); // 玩家1补齐并可能进入全下
      gameState.placeBet(2, 500); // 抬高下注，制造玩家1无法再跟注的局面
      const player1 = gameState.getPlayers().find(p => p.id === 1)!;
      player1.chips = 0;

      const validActions = gameState.getValidActions(1);
      expect(validActions.length).toBe(0);
    });
  });

  describe('游戏流程', () => {
    test('完整游戏流程测试', () => {
      // 添加玩家
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      gameState.addPlayer({ id: 3, name: 'Player3', chips: 1000 });
      
      // 开始游戏
      const startResult = gameState.startGame();
      expect(startResult).toBe(true);
      expect(gameState.getState()).toBe('betting');
      expect(gameState.getPot()).toBe(15);
      
      // 模拟一轮下注
      gameState.call(3); // Player3跟注
      gameState.call(1); // Player1跟注
      gameState.call(2); // Player2跟注（大盲）
      
      expect(gameState.isBettingRoundComplete()).toBe(true);
      
      // 进入下一阶段
      gameState.nextState();
      
      expect(gameState.getState()).toBe('flop');
      expect(gameState.getRound()).toBe(2);
    });
  });

  describe('状态查询', () => {
    test('获取当前玩家', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000 });
      
      const currentPlayer = gameState.getCurrentPlayer();
      
      expect(currentPlayer).toBeDefined();
      expect(currentPlayer?.id).toBe(1);
    });

    test('获取有效动作', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      gameState.startGame();
      
      const validActions = gameState.getValidActions(1);
      
      expect(validActions).toContain('call');
      expect(validActions).toContain('fold');
      expect(validActions).toContain('raise');
    });

    test('获取状态快照', () => {
      gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000 });
      const snapshot = gameState.getSnapshot();
      
      expect(snapshot).toHaveProperty('state');
      expect(snapshot).toHaveProperty('players');
      expect(snapshot).toHaveProperty('pot');
      expect(snapshot).toHaveProperty('currentBet');
    });
  });
});
