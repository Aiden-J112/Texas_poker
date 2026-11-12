import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { SimpleGameAdapter } from '../../src/app/adapters/SimpleGameAdapter';
import type { TalibusInference } from '../../src/app/ai/talibus/policy';

env.wasm.numThreads = 1;
const model = await readFile(new URL('../../public/talibus/strategy_shared_best_ring.onnx', import.meta.url));
const rssBefore = process.memoryUsage().rss;
const session = await InferenceSession.create(model, { executionProviders: ['wasm'] });
const infer: TalibusInference = async ({ features, actionMask }) => {
  const result = await session.run({
    input: new Tensor('float32', features, [1, 510]),
    action_mask: new Tensor('float32', actionMask, [1, 13])
  });
  assert(result.output.data instanceof Float32Array);
  return result.output.data;
};

const originalRandom = Math.random;
const cases = [
  [1000, 175],
  [1000, 7, 875],
  [1000, 75, 875, 1200],
  [1000, 75, 875, 1200, 550],
  [1000, 75, 875, 1200, 550, 725]
];

try {
  for (const stacks of cases) {
    let seed = 42;
    Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
    const adapter = new SimpleGameAdapter({
      initialChips: stacks,
      stageTransitionDelayMs: 0,
      talibus: { infer, random: () => 0.5 }
    });
    const n = stacks.length;
    adapter.configurePlayers({ seatCount: n, botCount: n - 1, botProfiles: Array.from({ length: n - 1 }, () => 'talibus') });
    try {
      assert.equal(adapter.startGame(), true);
      const deadline = performance.now() + 7000;
      let state = adapter.getCurrentState();
      while (state.stage !== 'showdown') {
        assert(performance.now() < deadline, 'Talibus table must settle without stalling');
        if (state.canHumanAct) {
          while (state.humanSuggestion?.status === 'loading') {
            assert(performance.now() < deadline, 'Talibus suggestion must settle');
            await sleep(2);
            state = adapter.getCurrentState();
          }
          assert.equal(state.humanSuggestion?.source, 'talibus');
          assert.equal(state.humanSuggestion?.status, 'ready');
          assert(adapter.playerAction(state.humanValidActions.includes('check') ? 'check' : 'call'));
        }
        await sleep(2);
        state = adapter.getCurrentState();
      }
      assert(state.showdownSummary);
      assert(state.talibusStats && state.talibusStats.model > 0);
      assert.equal(state.talibusStats.fallback, 0);
      assert.equal(state.pot, 0);
      assert.equal(state.players.reduce((total, player) => total + player.chips, 0), stacks.reduce((a, b) => a + b, 0));
      console.log(JSON.stringify({ seats: n, startingStacks: stacks, model: state.talibusStats.model, fallback: state.talibusStats.fallback }));
    } finally {
      adapter.dispose();
    }
  }
  console.log(JSON.stringify({ host: process.version, rssBefore, rssAfter: process.memoryUsage().rss }));
} finally {
  Math.random = originalRandom;
  await session.release();
}
