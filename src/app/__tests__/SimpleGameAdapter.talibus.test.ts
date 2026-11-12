import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';
import { AIDecisionService } from '../ai/engine/AIDecisionService';

const pending: Array<(output: Float32Array) => void> = [];
const adapter = new SimpleGameAdapter({
  talibus: {
    infer: () => new Promise(resolve => pending.push(resolve))
  }
});
adapter.configurePlayers({ seatCount: 6, botCount: 5, botProfiles: ['talibus', 'talibus', 'talibus', 'talibus', 'talibus'] });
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

const originalDecide = AIDecisionService.prototype.decideAction;
for (const failure of ['throws', 'rejected-action', 'policy-throws']) {
  AIDecisionService.prototype.decideAction = function (...args) {
    if (args[1] === 0) return originalDecide.apply(this, args);
    if (failure === 'throws') throw new Error('Jax calculation failed');
    return { ...originalDecide.apply(this, args), action: 'raise', amount: 1 };
  };
  const game = new SimpleGameAdapter({
    talibus: {
      infer: async () => {
        if (failure === 'policy-throws') return output;
        throw new Error('model failed to load');
      },
      random: () => { throw new Error('policy sampling failed'); }
    }
  });
  try {
    game.configurePlayers({ seatCount: 6, botCount: 5, botProfiles: ['talibus', 'talibus', 'talibus', 'talibus', 'talibus'] });
    assert.equal(game.startGame(), true);
    const applied = await new Promise<ReturnType<typeof game.getCurrentState>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('expected a committed Talibus fallback')), 1000);
      game.setOnUpdate(state => {
        if (!state.talibusStats?.last) return;
        clearTimeout(timer);
        resolve(state);
      });
    });
    assert.equal(applied.players[3].chipsInPot, 10);
    assert.equal(applied.talibusStats?.last?.source, 'safe-fallback');
    assert.equal(applied.talibusStats?.last?.action, 'call');
    assert.equal(applied.talibusStats?.last?.amount, 0);
    assert.equal(applied.talibusStats?.last?.reason, failure === 'policy-throws' ? 'decision-error' : 'model-unavailable');
  } finally {
    game.dispose();
    AIDecisionService.prototype.decideAction = originalDecide;
  }
}
console.log('PASS solo publishes the committed safe action when the Talibus or Jax decision fails');
