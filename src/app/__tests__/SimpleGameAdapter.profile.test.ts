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
  toEqual: (expected: any) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`Expected ${JSON.stringify(expected)} but got ${JSON.stringify(actual)}`);
    }
  }
});

describe('SimpleGameAdapter per-slot bot profiles', () => {
  test('defaults every bot slot to Talibus and exposes seat mappings', () => {
    const adapter = new SimpleGameAdapter();
    const initial = adapter.getCurrentState();
    expect(initial.botProfiles).toEqual(['talibus', 'talibus']);
    expect(initial.players.find(player => player.id === 1)?.botProfile).toBe('talibus');
    expect(initial.players.find(player => player.id === 2)?.botProfile).toBe('talibus');
    expect(initial.players.find(player => player.id === 0)?.botProfile).toBe(undefined);
  });

  test('keeps mixed per-slot profiles for the table', () => {
    const adapter = new SimpleGameAdapter();
    adapter.configurePlayers({
      seatCount: 4,
      botCount: 3,
      botProfiles: ['simple', 'jax', 'simple']
    });

    const state = adapter.getCurrentState();
    expect(state.botProfiles).toEqual(['simple', 'jax', 'simple']);
    expect(state.players.find(player => player.id === 1)?.botProfile).toBe('simple');
    expect(state.players.find(player => player.id === 2)?.botProfile).toBe('jax');
    expect(state.players.find(player => player.id === 3)?.botProfile).toBe('simple');
  });

  test('first bot from an empty table defaults to Talibus and later slots inherit the strongest', () => {
    const adapter = new SimpleGameAdapter();
    adapter.configurePlayers({ seatCount: 4, botCount: 0 });
    expect(adapter.getCurrentState().botProfiles).toEqual([]);

    adapter.configurePlayers({ seatCount: 4, botCount: 1 });
    expect(adapter.getCurrentState().botProfiles).toEqual(['talibus']);

    adapter.configurePlayers({ seatCount: 4, botCount: 3 });
    expect(adapter.getCurrentState().botProfiles).toEqual(['talibus', 'talibus', 'talibus']);
  });

  test('reconfiguring without profiles restores the default all-Talibus slots', () => {
    const adapter = new SimpleGameAdapter();
    adapter.configurePlayers({
      seatCount: 4,
      botCount: 3,
      botProfiles: ['simple', 'jax', 'simple']
    });
    adapter.configurePlayers({ seatCount: 4, botCount: 3 });
    expect(adapter.getCurrentState().botProfiles).toEqual(['talibus', 'talibus', 'talibus']);
  });

  test('new slots after shrinking inherit the strongest remaining profile', () => {
    const adapter = new SimpleGameAdapter();
    adapter.configurePlayers({
      seatCount: 4,
      botCount: 3,
      botProfiles: ['simple', 'jax', 'talibus']
    });

    adapter.configurePlayers({
      seatCount: 4,
      botCount: 2,
      botProfiles: adapter.getCurrentState().botProfiles
    });
    expect(adapter.getCurrentState().botProfiles).toEqual(['simple', 'jax']);

    adapter.configurePlayers({
      seatCount: 4,
      botCount: 3,
      botProfiles: adapter.getCurrentState().botProfiles
    });
    expect(adapter.getCurrentState().botProfiles).toEqual(['simple', 'jax', 'jax']);
  });
});
