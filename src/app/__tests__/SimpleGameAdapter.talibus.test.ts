import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';

const pending: Array<(output: Float32Array) => void> = [];
const adapter = new SimpleGameAdapter({
  talibus: {
    infer: () => new Promise(resolve => pending.push(resolve))
  }
});
adapter.configurePlayers({ seatCount: 6, botCount: 5, botProfileId: 'talibus' });
assert.equal(adapter.startGame(), true);
assert.equal(adapter.getCurrentState().currentPlayerId, 3);
adapter.resetGame();
assert.equal(adapter.startGame(), true);
assert.equal(adapter.getCurrentState().currentPlayerId, 3);
assert.equal(pending.length, 2);

const output = new Float32Array(13);
output[0] = 1;
pending[0](output);
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(adapter.getCurrentState().currentPlayerId, 3);
assert.equal(adapter.getCurrentState().players[3].isActive, true);
assert.equal(adapter.getCurrentState().talibusStats?.model, 0);

pending[1](output);
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(adapter.getCurrentState().currentPlayerId, 4);
assert.equal(adapter.getCurrentState().players[3].isActive, false);
assert.equal(adapter.getCurrentState().talibusStats?.model, 1);
adapter.dispose();
