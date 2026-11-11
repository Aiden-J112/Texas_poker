import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';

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
  toContain: (expected: any) => {
    if (!Array.isArray(actual) || !actual.includes(expected)) {
      throw new Error(`Expected ${JSON.stringify(actual)} to contain ${expected}`);
    }
  }
});

describe('SimpleGameAdapter profile wiring', () => {
  test('defaults to simple profile and can switch bot profile to jax', () => {
    const adapter = new SimpleGameAdapter();
    const initial = adapter.getCurrentState();
    expect(initial.botProfileId).toBe('simple');

    adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfileId: 'jax' });
    const switched = adapter.getCurrentState();
    expect(switched.botProfileId).toBe('jax');
  });

  test('human suggestion stays available with profile switching', () => {
    const adapter = new SimpleGameAdapter();
    adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfileId: 'jax' });
    adapter.startGame();

    const state = adapter.getCurrentState();
    if (state.canHumanAct) {
      if (!state.humanSuggestion) {
        throw new Error('Expected suggestion when human can act.');
      }
      expect(state.humanSuggestion.status).toBe('ready');
      expect(state.humanSuggestion.source).toBe('jax');
      expect(state.humanValidActions).toContain(state.humanSuggestion.action);
    } else {
      expect(state.humanSuggestion).toBe(null);
    }
  });
});
