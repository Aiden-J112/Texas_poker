import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

const originalRandom = Math.random;
let seed = 20261112;
Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);

let talibusCalls = 0;
const adapter = new SimpleGameAdapter({
  stageTransitionDelayMs: 2,
  talibus: {
    infer: async () => {
      talibusCalls += 1;
      const output = new Float32Array(13);
      output[2] = 1;
      return output;
    }
  }
});

try {
  adapter.configurePlayers({ seatCount: 4, botCount: 3, botProfiles: ['talibus', 'jax', 'simple'] });
  assert.equal(adapter.startGame(), true);

  const expectedProfiles = ['talibus', 'jax', 'simple'];
  const expectedByPlayer = [['Bot 1', 'talibus'], ['Bot 2', 'jax'], ['Bot 3', 'simple']];
  const deadline = performance.now() + 5000;
  while (true) {
    assert.ok(performance.now() < deadline, 'mixed solo hand settles');
    const state = adapter.getCurrentState();
    assert.deepEqual(state.botProfiles, expectedProfiles);
    assert.deepEqual(
      state.players.filter(player => player.isAI).map(player => [player.name, player.botProfile]),
      expectedByPlayer
    );
    if (state.stage === 'showdown') {
      break;
    }
    if (state.canHumanAct) {
      const action = state.humanValidActions.includes('check') ? 'check' : state.amountToCall <= 90 ? 'call' : 'fold';
      assert.equal(adapter.playerAction(action), true);
    }
    await sleep(2);
  }

  assert.ok(talibusCalls > 0, 'the Talibus seat uses the model while the other seats keep their own rules');
  console.log('PASS mixed solo table keeps per-slot profiles and settles');
} finally {
  adapter.dispose();
  Math.random = originalRandom;
}
