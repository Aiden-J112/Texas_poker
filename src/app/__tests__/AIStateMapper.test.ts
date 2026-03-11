import { AIStateMapper } from '../ai/engine/AIStateMapper';
import { GameStateSnapshot } from '../types/gameTypes';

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
  },
  toBeGreaterThan: (value: number) => {
    if (!(actual > value)) {
      throw new Error(`Expected ${actual} to be greater than ${value}`);
    }
  }
});

describe('AIStateMapper', () => {
  const mapper = new AIStateMapper();

  test('maps snapshot to AI state with stage conversion', () => {
    const snapshot: GameStateSnapshot = {
      state: 'betting',
      players: [
        {
          id: 0,
          name: 'You',
          chips: 950,
          cards: [{ suit: 'hearts', rank: 'A' }, { suit: 'spades', rank: 'K' }],
          inGame: true,
          chipsInPot: 10,
          isActive: true,
          hasActed: false,
          isAI: false,
          position: 'UTG',
          isDealer: false
        },
        {
          id: 1,
          name: 'Bot',
          chips: 990,
          cards: [{ suit: 'clubs', rank: 'Q' }, { suit: 'diamonds', rank: 'J' }],
          inGame: true,
          chipsInPot: 10,
          isActive: true,
          hasActed: false,
          isAI: true,
          position: 'BTN',
          isDealer: true
        }
      ],
      communityCards: [],
      pot: 20,
      currentBet: 10,
      lastRaiseSize: 10,
      currentPlayerIndex: 0,
      blinds: { small: 5, big: 10 },
      round: 1
    };

    const mapped = mapper.mapSnapshot(snapshot, 0);
    expect(mapped.gameStage).toBe('preflop');
    expect(mapped.currentPlayerId).toBe(0);
    expect(mapped.dealerId).toBe(1);
    expect(mapped.activePlayers).toBeGreaterThan(1);
  });

  test('hides opponent hole cards for the viewer player', () => {
    const snapshot: GameStateSnapshot = {
      state: 'betting',
      players: [
        {
          id: 0,
          name: 'You',
          chips: 950,
          cards: [{ suit: 'hearts', rank: 'A' }, { suit: 'spades', rank: 'K' }],
          inGame: true,
          chipsInPot: 10,
          isActive: true,
          hasActed: false,
          isAI: false,
          position: 'UTG',
          isDealer: false
        },
        {
          id: 1,
          name: 'Bot',
          chips: 990,
          cards: [{ suit: 'clubs', rank: 'Q' }, { suit: 'diamonds', rank: 'J' }],
          inGame: true,
          chipsInPot: 10,
          isActive: true,
          hasActed: false,
          isAI: true,
          position: 'BTN',
          isDealer: true
        }
      ],
      communityCards: [],
      pot: 20,
      currentBet: 10,
      lastRaiseSize: 10,
      currentPlayerIndex: 1,
      blinds: { small: 5, big: 10 },
      round: 1
    };

    const mapped = mapper.mapSnapshot(snapshot, 0, 1);
    const human = mapped.players.find(player => player.id === 0);
    const bot = mapped.players.find(player => player.id === 1);
    expect(human?.cards.length || 0).toBe(0);
    expect(bot?.cards.length || 0).toBe(2);
  });
});
