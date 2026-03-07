import { GameStateManager } from '../services/GameStateManager';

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

const expect = (actual: any) => ({
  toBe: (expected: any) => {
    if (actual !== expected) {
      throw new Error(`Expected ${expected} but got ${actual}`);
    }
  }
});

describe('GameStateManager community cards', () => {
  test('deals community cards across streets from core manager', () => {
    const gameState = new GameStateManager();
    gameState.addPlayer({ id: 1, name: 'Player1', chips: 1000, isDealer: false, isAI: false });
    gameState.addPlayer({ id: 2, name: 'Player2', chips: 1000, isDealer: false, isAI: true });
    gameState.addPlayer({ id: 3, name: 'Player3', chips: 1000, isDealer: false, isAI: true });

    gameState.startGame();
    expect(gameState.getSnapshot().communityCards.length).toBe(0);

    gameState.nextState();
    expect(gameState.getSnapshot().state).toBe('flop');
    expect(gameState.getSnapshot().communityCards.length).toBe(3);

    gameState.nextState();
    expect(gameState.getSnapshot().state).toBe('turn');
    expect(gameState.getSnapshot().communityCards.length).toBe(4);

    gameState.nextState();
    expect(gameState.getSnapshot().state).toBe('river');
    expect(gameState.getSnapshot().communityCards.length).toBe(5);
  });
});
