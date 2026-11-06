import { GameStateManager } from '../services/GameStateManager';

const describe = (name: string, fn: () => void) => {
  console.log(`Running test suite: ${name}`);
  fn();
};

const test = (name: string, fn: () => void) => {
  try {
    console.log(`  Running test: ${name}`);
    fn();
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}:`, error);
    throw error;
  }
};

const expect = (actual: any) => ({
  toBe: (expected: any) => {
    if (actual !== expected) {
      throw new Error(`Expected ${expected} but got ${actual}`);
    }
  }
});

const createGame = (playerCount: number) => {
  const game = new GameStateManager();
  for (let i = 1; i <= playerCount; i += 1) {
    game.addPlayer({ id: i, name: `P${i}`, chips: 1000, position: `Seat ${i}` });
  }
  return game;
};

const getBlindAndTurnInfo = (game: GameStateManager) => {
  const snapshot = game.getSnapshot();
  const players = snapshot.players;
  const dealer = players.find(player => player.isDealer);
  const smallBlind = players.find(player => player.chipsInPot === snapshot.blinds.small);
  const bigBlind = players.find(player => player.chipsInPot === snapshot.blinds.big);
  const preflopFirst = players[snapshot.currentPlayerIndex];

  if (!dealer || !smallBlind || !bigBlind || !preflopFirst) {
    throw new Error('Missing dealer/blind/current player data in snapshot');
  }

  return {
    dealerId: dealer.id,
    smallBlindId: smallBlind.id,
    bigBlindId: bigBlind.id,
    preflopFirstId: preflopFirst.id
  };
};

const goToWaiting = (game: GameStateManager) => {
  while (game.getState() !== 'waiting') {
    // 轮转用例固定发放给首座，不比较牌力；新开手前必须通过公开接口结清底池。
    if (game.getState() === 'showdown') game.awardPot(game.getPlayers()[0].id);
    game.nextState();
  }
};

describe('GameStateManager turn order', () => {
  test('4-player game rotates dealer/blinds and first-to-act correctly', () => {
    const game = createGame(4);
    const expected = [
      { dealerId: 1, smallBlindId: 2, bigBlindId: 3, preflopFirstId: 4, postflopFirstId: 2 },
      { dealerId: 2, smallBlindId: 3, bigBlindId: 4, preflopFirstId: 1, postflopFirstId: 3 },
      { dealerId: 3, smallBlindId: 4, bigBlindId: 1, preflopFirstId: 2, postflopFirstId: 4 },
      { dealerId: 4, smallBlindId: 1, bigBlindId: 2, preflopFirstId: 3, postflopFirstId: 1 }
    ];

    expected.forEach(item => {
      expect(game.startGame()).toBe(true);
      const info = getBlindAndTurnInfo(game);
      expect(info.dealerId).toBe(item.dealerId);
      expect(info.smallBlindId).toBe(item.smallBlindId);
      expect(info.bigBlindId).toBe(item.bigBlindId);
      expect(info.preflopFirstId).toBe(item.preflopFirstId);

      game.nextState(); // flop
      const flopSnapshot = game.getSnapshot();
      expect(flopSnapshot.players[flopSnapshot.currentPlayerIndex]?.id).toBe(item.postflopFirstId);

      goToWaiting(game);
    });
  });

  test('heads-up uses dealer as small blind and big blind acts first postflop', () => {
    const game = createGame(2);
    const expected = [
      { dealerId: 1, smallBlindId: 1, bigBlindId: 2, preflopFirstId: 1, postflopFirstId: 2 },
      { dealerId: 2, smallBlindId: 2, bigBlindId: 1, preflopFirstId: 2, postflopFirstId: 1 }
    ];

    expected.forEach(item => {
      expect(game.startGame()).toBe(true);
      const info = getBlindAndTurnInfo(game);
      expect(info.dealerId).toBe(item.dealerId);
      expect(info.smallBlindId).toBe(item.smallBlindId);
      expect(info.bigBlindId).toBe(item.bigBlindId);
      expect(info.preflopFirstId).toBe(item.preflopFirstId);

      game.nextState(); // flop
      const flopSnapshot = game.getSnapshot();
      expect(flopSnapshot.players[flopSnapshot.currentPlayerIndex]?.id).toBe(item.postflopFirstId);

      goToWaiting(game);
    });
  });
});

