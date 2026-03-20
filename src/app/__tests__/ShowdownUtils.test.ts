import {
  getPrimaryShowdownWinnerId,
  getShowdownDisplayWinnerIds,
  getWinnerIdSetForHandResults,
  isShowdownSplitPot
} from '../utils/showdownUtils';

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
  },
  toEqual: (expected: any) => {
    const actualJson = JSON.stringify(actual);
    const expectedJson = JSON.stringify(expected);
    if (actualJson !== expectedJson) {
      throw new Error(`Expected ${expectedJson} but got ${actualJson}`);
    }
  }
});

describe('showdownUtils', () => {
  test('single contested winner should not be marked as split when another uncontested pot exists', () => {
    const pots = [
      { amount: 55, eligiblePlayerIds: [0, 2], winnerIds: [2] },
      { amount: 923, eligiblePlayerIds: [0], winnerIds: [0] }
    ];
    const payouts = [
      { playerId: 2, amount: 55 },
      { playerId: 0, amount: 923 }
    ];

    expect(getShowdownDisplayWinnerIds(pots, payouts)).toEqual([2]);
    expect(getPrimaryShowdownWinnerId(pots, payouts)).toBe(2);
    expect(isShowdownSplitPot(pots)).toBe(false);
    expect(Array.from(getWinnerIdSetForHandResults(pots, [2, 0]))).toEqual([2]);
  });

  test('tied contested pot should be marked as split', () => {
    const pots = [
      { amount: 200, eligiblePlayerIds: [0, 1], winnerIds: [0, 1] }
    ];
    const payouts = [
      { playerId: 0, amount: 100 },
      { playerId: 1, amount: 100 }
    ];

    expect(getShowdownDisplayWinnerIds(pots, payouts)).toEqual([0, 1]);
    expect(getPrimaryShowdownWinnerId(pots, payouts)).toBe(null);
    expect(isShowdownSplitPot(pots)).toBe(true);
  });

  test('different contested pots can have different winners without split', () => {
    const pots = [
      { amount: 300, eligiblePlayerIds: [0, 1, 2], winnerIds: [1] },
      { amount: 120, eligiblePlayerIds: [0, 1], winnerIds: [0] }
    ];

    expect(getShowdownDisplayWinnerIds(pots, [])).toEqual([1, 0]);
    expect(getPrimaryShowdownWinnerId(pots, [])).toBe(null);
    expect(isShowdownSplitPot(pots)).toBe(false);
    expect(Array.from(getWinnerIdSetForHandResults(pots, [1, 0]))).toEqual([1, 0]);
  });

  test('falls back to payouts when no pots are present', () => {
    const payouts = [{ playerId: 7, amount: 50 }];

    expect(getShowdownDisplayWinnerIds([], payouts)).toEqual([7]);
    expect(getPrimaryShowdownWinnerId([], payouts)).toBe(7);
    expect(isShowdownSplitPot([])).toBe(false);
  });
});
