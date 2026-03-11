import { AIDecisionService } from '../ai/engine/AIDecisionService';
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
  toContain: (expected: any) => {
    if (!actual.includes(expected)) {
      throw new Error(`Expected ${actual} to contain ${expected}`);
    }
  },
  toBe: (expected: any) => {
    if (actual !== expected) {
      throw new Error(`Expected ${expected} but got ${actual}`);
    }
  },
  toBeGreaterThanOrEqual: (value: number) => {
    if (!(actual >= value)) {
      throw new Error(`Expected ${actual} >= ${value}`);
    }
  }
});

describe('AIDecisionService', () => {
  const service = new AIDecisionService();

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
        chips: 900,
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

  test('falls back to check when only check is valid', () => {
    const decision = service.decideAction(snapshot, 1, ['check']);
    expect(decision.action).toBe('check');
  });

  test('decision action is constrained to valid action set', () => {
    const validActions = ['fold', 'call', 'raise'];
    const decision = service.decideAction(snapshot, 1, validActions);
    expect(validActions).toContain(decision.action);
    expect(decision.amount).toBeGreaterThanOrEqual(0);
  });
});
