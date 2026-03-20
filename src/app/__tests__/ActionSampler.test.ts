import { ActionSampler } from '../ai/engine/actionSampler';
import { defaultConfig } from '../ai/config/aiConfig';
import { getAIProfile } from '../ai/config/aiProfiles';
import { AIStyleProfile } from '../ai/strategy/styleProfile';

const describe = (name: string, fn: () => void) => {
  console.log(`Running test suite: ${name}`);
  fn();
};

const test = (name: string, fn: () => void) => {
  try {
    console.log(`  Running test: ${name}`);
    fn();
    console.log(`  ? ${name}`);
  } catch (error) {
    console.error(`  ? ${name}:`, error);
    throw error;
  }
};

const expect = (actual: any) => ({
  toBe: (expected: any) => {
    if (actual !== expected) {
      throw new Error(`Expected ${expected} but got ${actual}`);
    }
  },
  toBeGreaterThanOrEqual: (value: number) => {
    if (!(actual >= value)) {
      throw new Error(`Expected ${actual} to be >= ${value}`);
    }
  },
  toBeLessThanOrEqual: (value: number) => {
    if (!(actual <= value)) {
      throw new Error(`Expected ${actual} to be <= ${value}`);
    }
  }
});

describe('ActionSampler', () => {
  const sampler = new ActionSampler(defaultConfig);
  const style: AIStyleProfile = {
    aggression: 0.5,
    bluffRate: 0.2,
    semiBluffRate: 0.2,
    looseFactor: 0.1,
    betSizing: 0.6
  };

  test('produces a raise amount within limits', () => {
    const decision = sampler.makeDecision({
      distribution: { raise: 1 },
      callAmount: 10,
      minRaiseSize: 20,
      maxRaise: 50,
      currentBet: 20,
      bigBlind: 10,
      gameStage: 'flop',
      pot: 100,
      handCategory: 'strongMade',
      boardTexture: 'dry',
      style
    });

    expect(decision.action).toBe('raise');
    expect(decision.amount).toBeGreaterThanOrEqual(20);
    expect(decision.amount).toBeLessThanOrEqual(50);
  });

  test('prefers a 3BB preflop raise when available', () => {
    const decision = sampler.makeDecision({
      distribution: { raise: 1 },
      callAmount: 10,
      minRaiseSize: 10,
      maxRaise: 100,
      currentBet: 10,
      bigBlind: 10,
      gameStage: 'preflop',
      pot: 15,
      handCategory: 'mediumMade',
      boardTexture: 'dry',
      style
    });

    expect(decision.action).toBe('raise');
    expect(decision.amount).toBe(20);
  });

  test('uses check when no call amount and distribution prefers check', () => {
    const decision = sampler.makeDecision({
      distribution: { check: 1 },
      callAmount: 0,
      minRaiseSize: 10,
      maxRaise: 100,
      currentBet: 10,
      bigBlind: 10,
      gameStage: 'flop',
      pot: 50,
      handCategory: 'weak',
      boardTexture: 'dry',
      style
    });

    expect(decision.action).toBe('check');
  });

  test('falls back to call when distribution is empty and call is required', () => {
    const decision = sampler.makeDecision({
      distribution: {},
      callAmount: 15,
      minRaiseSize: 20,
      maxRaise: 40,
      currentBet: 20,
      bigBlind: 10,
      gameStage: 'flop',
      pot: 80,
      handCategory: 'mediumMade',
      boardTexture: 'semiWet',
      style
    });

    expect(decision.action).toBe('call');
    expect(decision.amount).toBe(15);
  });

  test('jax profile enforces >= 0.5 pot raise sizing postflop', () => {
    const jaxSampler = new ActionSampler(defaultConfig, getAIProfile('jax'));
    const decision = jaxSampler.makeDecision({
      distribution: { raise: 1 },
      callAmount: 0,
      minRaiseSize: 10,
      maxRaise: 200,
      currentBet: 0,
      bigBlind: 10,
      gameStage: 'flop',
      pot: 100,
      handCategory: 'weak',
      boardTexture: 'dry',
      style
    });

    expect(decision.action).toBe('raise');
    expect(decision.amount).toBeGreaterThanOrEqual(50);
  });
});
