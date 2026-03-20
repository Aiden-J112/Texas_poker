import { OutsAnalyzer } from '../ai/strategy/outsAnalyzer';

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
  toBeCloseTo: (expected: number, precision: number = 3) => {
    const diff = Math.abs(actual - expected);
    if (diff > Math.pow(10, -precision)) {
      throw new Error(`Expected ${actual} to be close to ${expected} with precision ${precision}`);
    }
  }
});

describe('OutsAnalyzer', () => {
  const analyzer = new OutsAnalyzer();

  test('calculates flop flush draw hit rate with exact formula', () => {
    const result = analyzer.analyze({
      holeCards: [
        { suit: 'hearts', rank: 'A' },
        { suit: 'hearts', rank: '7' }
      ],
      communityCards: [
        { suit: 'hearts', rank: 'K' },
        { suit: 'hearts', rank: '2' },
        { suit: 'clubs', rank: '9' }
      ],
      stage: 'flop',
      activePlayers: 2,
      potOdds: 0.3,
      equity: 0.36
    });

    const expectedHit = 1 - ((38 * 37) / (47 * 46));
    expect(result.outs).toBe(9);
    expect(result.hitRate).toBeCloseTo(expectedHit, 3);
  });

  test('calculates turn gutshot as outs / unseen', () => {
    const result = analyzer.analyze({
      holeCards: [
        { suit: 'clubs', rank: '5' },
        { suit: 'diamonds', rank: '9' }
      ],
      communityCards: [
        { suit: 'diamonds', rank: '6' },
        { suit: 'spades', rank: '7' },
        { suit: 'clubs', rank: 'Q' },
        { suit: 'hearts', rank: '2' }
      ],
      stage: 'turn',
      activePlayers: 2,
      potOdds: 0.1,
      equity: 0.12
    });

    expect(result.outs).toBe(4);
    expect(result.hitRate).toBeCloseTo(4 / 46, 3);
  });

  test('applies complex-board correction clamp in multiway pots', () => {
    const result = analyzer.analyze({
      holeCards: [
        { suit: 'hearts', rank: 'A' },
        { suit: 'hearts', rank: '7' }
      ],
      communityCards: [
        { suit: 'hearts', rank: 'K' },
        { suit: 'hearts', rank: '2' },
        { suit: 'clubs', rank: '9' }
      ],
      stage: 'flop',
      activePlayers: 4,
      potOdds: 0.2,
      equity: 0.7
    });

    expect(result.isComplex).toBe(true);
    expect(result.correctedHitRate).toBeGreaterThan(result.hitRate);
    expect(result.correctedHitRate - result.hitRate).toBeLessThan(0.121);
  });
});
