import { StrategyEngine } from '../ai/engine/strategyEngine';
import { AIGameState, AIPlayerState } from '../ai/engine/aiTypes';
import { getAIProfile } from '../ai/config/aiProfiles';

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
  toBeGreaterThan: (value: number) => {
    if (!(actual > value)) {
      throw new Error(`Expected ${actual} > ${value}`);
    }
  },
  toBeGreaterThanOrEqual: (value: number) => {
    if (!(actual >= value)) {
      throw new Error(`Expected ${actual} >= ${value}`);
    }
  },
  toBeLessThan: (value: number) => {
    if (!(actual < value)) {
      throw new Error(`Expected ${actual} < ${value}`);
    }
  },
  toBeCloseTo: (expected: number, precision: number = 2) => {
    const diff = Math.abs(actual - expected);
    if (diff > Math.pow(10, -precision)) {
      throw new Error(`Expected ${actual} to be close to ${expected}`);
    }
  }
});

const createPlayer = (partial: Partial<AIPlayerState>): AIPlayerState => ({
  id: partial.id ?? 1,
  name: partial.name ?? 'Bot',
  chips: partial.chips ?? 1000,
  cards: partial.cards ?? [],
  isActive: partial.isActive ?? true,
  inGame: partial.inGame ?? true,
  chipsInPot: partial.chipsInPot ?? 0,
  hasActed: partial.hasActed ?? false,
  isAI: partial.isAI ?? true,
  position: partial.position ?? 'Seat 1'
});

const createGameState = (partial: Partial<AIGameState>): AIGameState => ({
  players: partial.players ?? [],
  communityCards: partial.communityCards ?? [],
  pot: partial.pot ?? 20,
  currentBet: partial.currentBet ?? 0,
  lastRaiseSize: partial.lastRaiseSize ?? 10,
  minBet: partial.minBet ?? 10,
  gameStage: partial.gameStage ?? 'preflop',
  currentPlayerId: partial.currentPlayerId ?? 1,
  dealerId: partial.dealerId ?? 2,
  activePlayers: partial.activePlayers ?? 2
});

describe('StrategyEngine(Jax)', () => {
  const profile = getAIProfile('jax');
  const engine = new StrategyEngine(profile.style, profile);

  test('folds trash hand against preflop raise', () => {
    const hero = createPlayer({
      id: 1,
      cards: [
        { suit: 'clubs', rank: '7' },
        { suit: 'diamonds', rank: '2' }
      ],
      chipsInPot: 0,
      position: 'UTG'
    });
    const villain = createPlayer({
      id: 2,
      cards: [
        { suit: 'spades', rank: 'A' },
        { suit: 'spades', rank: 'K' }
      ],
      chipsInPot: 30
    });
    const gameState = createGameState({
      players: [hero, villain],
      currentBet: 30,
      gameStage: 'preflop',
      dealerId: 2
    });

    const result = engine.generateDecision(hero, gameState);
    expect(result.distribution.fold || 0).toBeGreaterThan(0.99);
  });

  test('prefers call over raise for medium hand versus 3BB open', () => {
    const hero = createPlayer({
      id: 1,
      cards: [
        { suit: 'clubs', rank: '9' },
        { suit: 'diamonds', rank: '9' }
      ],
      chipsInPot: 0,
      position: 'MP'
    });
    const villain = createPlayer({ id: 2, chipsInPot: 30 });
    const gameState = createGameState({
      players: [hero, villain],
      currentBet: 30,
      gameStage: 'preflop',
      dealerId: 2
    });

    const result = engine.generateDecision(hero, gameState);
    expect(result.distribution.call || 0).toBeGreaterThan(result.distribution.raise || 0);
    expect(result.distribution.fold || 0).toBeLessThan(0.2);
  });

  test('uses 50/50 check-raise mix postflop for medium/draw when no call required', () => {
    const hero = createPlayer({
      id: 1,
      cards: [
        { suit: 'hearts', rank: 'A' },
        { suit: 'diamonds', rank: '8' }
      ],
      chipsInPot: 20
    });
    const villain = createPlayer({ id: 2, chipsInPot: 20 });
    const gameState = createGameState({
      players: [hero, villain],
      communityCards: [
        { suit: 'hearts', rank: '6' },
        { suit: 'spades', rank: '7' },
        { suit: 'clubs', rank: '8' }
      ],
      pot: 60,
      currentBet: 20,
      gameStage: 'flop',
      dealerId: 2
    });

    const result = engine.generateDecision(hero, gameState);
    expect(result.distribution.check || 0).toBeCloseTo(0.5, 2);
    expect(result.distribution.raise || 0).toBeCloseTo(0.5, 2);
  });

  test('enforces high fold floor when outs gate fails', () => {
    const hero = createPlayer({
      id: 1,
      cards: [
        { suit: 'hearts', rank: 'A' },
        { suit: 'diamonds', rank: '8' }
      ],
      chipsInPot: 0
    });
    const villain = createPlayer({ id: 2, chipsInPot: 60 });
    const gameState = createGameState({
      players: [hero, villain],
      communityCards: [
        { suit: 'hearts', rank: '6' },
        { suit: 'spades', rank: '7' },
        { suit: 'clubs', rank: '8' }
      ],
      pot: 20,
      currentBet: 60,
      gameStage: 'flop',
      dealerId: 2
    });

    const result = engine.generateDecision(hero, gameState);
    expect(result.distribution.fold || 0).toBeGreaterThanOrEqual(0.75);
  });
});
