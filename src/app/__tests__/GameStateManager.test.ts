import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { GameStateManager } from '../services/GameStateManager';

// Each test owns its table. Setups run before each case, including nested suites.
describe('GameStateManager 公开规则入口', () => {
  let game: GameStateManager;
  beforeEach(() => { game = new GameStateManager(); });
  const add = (id: number, chips = 1000) => game.addPlayer({ id, name: `Player${id}`, chips });
  const start = (stacks = [1000, 1000]) => {
    stacks.forEach((chips, index) => assert.equal(add(index + 1, chips), true));
    assert.equal(game.startGame(), true);
  };

  describe('玩家管理', () => {
    test('添加玩家保留身份和筹码', () => {
      assert.equal(add(1), true);
      assert.equal(game.getPlayers().length, 1);
      assert.equal(game.getPlayers()[0].id, 1);
      assert.equal(game.getPlayers()[0].chips, 1000);
    });
    test('重复 ID 不增加玩家', () => {
      add(1);
      assert.equal(add(1), false);
      assert.equal(game.getPlayers().length, 1);
    });
    test('移除存在的玩家', () => {
      add(1); add(2);
      assert.equal(game.removePlayer(1), true);
      assert.deepEqual(game.getPlayers().map(player => player.id), [2]);
    });
    test('移除不存在的玩家保留本例独立的名单', () => {
      add(1);
      assert.equal(game.removePlayer(999), false);
      assert.equal(game.getPlayers().length, 1);
    });
  });

  describe('初始化与按钮位', () => {
    test('双人按钮位兼小盲并先行动', () => {
      start();
      assert.equal(game.getState(), 'betting');
      assert.equal(game.getPot(), 15);
      assert.equal(game.getCurrentBet(), 10);
      assert.deepEqual(game.getPlayers().map(player => player.chips), [995, 990]);
      assert.equal(game.getCurrentPlayer()?.id, 1);
    });
    test('每位参与者获发两张手牌', () => {
      start([1000, 1000, 1000]);
      assert.deepEqual(game.getPlayers().map(player => player.cards.length), [2, 2, 2]);
    });
    test('完成并结算一手后按钮和盲注顺时针轮转', () => {
      start([1000, 1000, 1000]);
      assert.equal(game.getPlayers().find(player => player.isDealer)?.id, 1);
      assert.deepEqual(game.getPlayers().map(player => player.chipsInPot), [0, 5, 10]);
      assert.equal(game.fold(1).success, true);
      assert.equal(game.fold(2).success, true);
      game.awardPot(3);
      assert.equal(game.startGame(), true);
      assert.equal(game.getPlayers().find(player => player.isDealer)?.id, 2);
      assert.deepEqual(game.getPlayers().map(player => player.chipsInPot), [10, 0, 5]);
    });
    test('不足两人时拒绝开手且没有合法动作', () => {
      add(1);
      assert.equal(game.startGame(), false);
      assert.equal(game.getState(), 'waiting');
      assert.deepEqual(game.getValidActions(1), []);
    });
  });

  describe('下注操作', () => {
    beforeEach(() => { start(); });
    test('投入 50 只在已有盲注 15 上累加一次', () => {
      assert.equal(game.placeBet(1, 50).success, true);
      assert.equal(game.getPlayers()[0].chips, 945);
      assert.equal(game.getPlayers()[0].chipsInPot, 55);
      assert.equal(game.getPot(), 65);
      assert.equal(game.getCurrentBet(), 55);
    });
    test('弃牌退出本手并标记已行动', () => {
      assert.equal(game.fold(1).success, true);
      const player = game.getPlayers()[0];
      assert.equal(player.inGame, false);
      assert.equal(player.isActive, false);
      assert.equal(player.hasActed, true);
    });
    test('小盲跟齐后大盲可以过牌', () => {
      assert.equal(game.call(1).success, true);
      assert.equal(game.check(2).success, true);
      assert.equal(game.getPlayers()[1].hasActed, true);
      assert.equal(game.getPot(), 20);
    });
    test('面对加注时只补齐差额', () => {
      assert.equal(game.raise(1, 20).success, true); // totalTo 30
      assert.equal(game.call(2).success, true);
      assert.deepEqual(game.getPlayers().map(player => player.chips), [970, 970]);
      assert.deepEqual(game.getPlayers().map(player => player.chipsInPot), [30, 30]);
      assert.equal(game.getPot(), 60);
    });
    test('再加注使用跟注额加 raiseSize 增量', () => {
      assert.equal(game.call(1).success, true);
      assert.equal(game.raise(2, 10).success, true); // totalTo 20
      assert.equal(game.raise(1, 30).success, true); // totalTo 50
      assert.equal(game.getPlayers()[0].chipsInPot, 50);
      assert.equal(game.getCurrentBet(), 50);
    });
    test('小盲翻前最小加注总额为 20', () => {
      assert.equal(game.raise(1, 10).success, true);
      assert.equal(game.getPlayers()[0].chipsInPot, 20);
      assert.equal(game.getCurrentBet(), 20);
    });
    test('不足最小增量的非全下加注被拒绝且不扣款', () => {
      assert.equal(game.raise(1, 10).success, true);
      const before = game.getSnapshot();
      assert.equal(game.raise(2, 5).success, false);
      assert.deepEqual(game.getSnapshot(), before);
      assert.equal(game.raise(2, 30).success, true);
      assert.equal(game.getCurrentBet(), 50);
    });
  });

  describe('下注轮管理', () => {
    beforeEach(() => { start([1000, 1000, 1000]); });
    test('全部回应且大盲过牌后完成', () => {
      assert.equal(game.call(1).success, true);
      assert.equal(game.call(2).success, true);
      assert.equal(game.check(3).success, true);
      assert.equal(game.isBettingRoundComplete(), true);
    });
    test('弃牌者不阻塞其余玩家完成', () => {
      assert.equal(game.fold(1).success, true);
      assert.equal(game.call(2).success, true);
      assert.equal(game.check(3).success, true);
      assert.equal(game.isBettingRoundComplete(), true);
    });
    test('仍有玩家欠注时未完成', () => {
      assert.equal(game.call(1).success, true);
      assert.equal(game.isBettingRoundComplete(), false);
    });
    test('仅剩有筹码玩家已跟齐全下时完成', () => {
      game = new GameStateManager();
      start([100, 200, 1000]);
      assert.equal(game.raise(1, 90).success, true);
      assert.equal(game.call(2).success, true);
      assert.equal(game.fold(3).success, true);
      assert.equal(game.getPlayers()[1].chips, 100, 'one responding player still has chips');
      assert.equal(game.isBettingRoundComplete(), true);
    });
  });

  describe('边界条件', () => {
    test('超额下注只投入扣盲后剩余筹码', () => {
      start([100, 1000]);
      assert.equal(game.placeBet(1, 200).success, true);
      assert.equal(game.getPlayers()[0].chips, 0);
      assert.equal(game.getPlayers()[0].chipsInPot, 100);
      assert.equal(game.getPot(), 110);
    });
    test('公开下注中的浮点微差不阻塞轮结束', () => {
      game = new GameStateManager({ blinds: { small: 0.1, big: 0.2 }, minBet: 0.2 });
      start([1, 1]);
      assert.equal(game.placeBet(1, 0.2).success, true); // 0.30000000000000004
      assert.equal(game.placeBet(2, 0.1000000000000001).success, true);
      assert.notEqual(game.getPlayers()[0].chipsInPot, game.getPlayers()[1].chipsInPot);
      assert.equal(game.isBettingRoundComplete(), true);
      assert(Math.abs(game.getPot() - 0.6) < 1e-9);
    });
    test('不存在的玩家不能操作', () => {
      add(1);
      assert.equal(game.fold(999).success, false);
    });
    test('全下玩家不再有可行动作', () => {
      start([10, 1000]);
      assert.equal(game.call(1).success, true);
      assert.equal(game.getPlayers()[0].chips, 0);
      assert.deepEqual(game.getValidActions(1), []);
    });
  });

  test('完整翻前回应后进入翻牌并增加轮次', () => {
    start([1000, 1000, 1000]);
    assert.equal(game.call(1).success, true);
    assert.equal(game.call(2).success, true);
    assert.equal(game.check(3).success, true);
    assert.equal(game.isBettingRoundComplete(), true);
    game.nextState();
    assert.equal(game.getState(), 'flop');
    assert.equal(game.getRound(), 2);
    assert.equal(game.getCommunityCards().length, 3);
  });
  test('查询当前玩家', () => {
    add(1); add(2);
    assert.equal(game.getCurrentPlayer()?.id, 1);
  });
  test('成功开手后查询实际行动者的合法动作', () => {
    start();
    assert.deepEqual(game.getValidActions(1), ['fold', 'call', 'raise']);
  });
  test('快照提供公开状态与筹码字段', () => {
    add(1);
    const snapshot = game.getSnapshot();
    for (const key of ['state', 'players', 'pot', 'currentBet']) assert(key in snapshot);
  });
});
