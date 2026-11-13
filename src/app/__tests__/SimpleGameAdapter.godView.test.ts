import assert from 'node:assert/strict';
import { AIDecisionService } from '../ai/engine/AIDecisionService';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const waitFor = async <T>(read: () => T, accept: (value: T) => boolean, label: string): Promise<T> => {
  const deadline = Date.now() + 3000;
  for (;;) {
    const value = read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await flush();
  }
};

const startSimpleTable = () => {
  const adapter = new SimpleGameAdapter({ decideBotAction: () => ({ action: 'call' }) });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['simple'] });
  assert.equal(adapter.startGame(), true);
  return adapter;
};

// God view starts hidden and the public state reflects every explicit change.
{
  const adapter = new SimpleGameAdapter();
  assert.equal(adapter.getCurrentState().godViewEnabled, false);

  const published: Array<boolean> = [];
  adapter.setOnUpdate(state => published.push(state.godViewEnabled));
  adapter.setGodView(true);
  assert.equal(adapter.getCurrentState().godViewEnabled, true);
  adapter.setGodView(false);
  assert.equal(adapter.getCurrentState().godViewEnabled, false);
  assert.deepEqual(published, [true, false], 'each toggle publishes the new state');
  adapter.dispose();
}

// A new hand always hides the bot hole cards again.
{
  const adapter = new SimpleGameAdapter({ decideBotAction: () => ({ action: 'call' }) });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['simple'] });
  adapter.setGodView(true);
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().godViewEnabled, false, 'dealing a new hand resets god view');
  adapter.dispose();
}

// Reconfiguring or resetting the table also hides it.
{
  const adapter = startSimpleTable();
  adapter.setGodView(true);
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['simple', 'simple'] });
  assert.equal(adapter.getCurrentState().godViewEnabled, false, 'configurePlayers resets god view');

  adapter.startGame();
  adapter.setGodView(true);
  adapter.resetGame();
  assert.equal(adapter.getCurrentState().godViewEnabled, false, 'resetGame resets god view');
  adapter.dispose();
}

// Leaving the table hides it too.
{
  const adapter = startSimpleTable();
  adapter.setGodView(true);
  adapter.dispose();
  assert.equal(adapter.getCurrentState().godViewEnabled, false, 'dispose resets god view');
}

// Toggling never reruns the rule-based suggestion, so the visible advice stays identical.
{
  const originalDecide = AIDecisionService.prototype.decideAction;
  let humanDecisions = 0;
  AIDecisionService.prototype.decideAction = function (...args) {
    if (args[1] === 0) humanDecisions += 1;
    return originalDecide.apply(this, args);
  };
  const adapter = startSimpleTable();
  try {
    const before = adapter.getCurrentState().humanSuggestion;
    assert(before, 'the human has a suggestion while waiting to act');
    const decisionsBefore = humanDecisions;

    const published: Array<boolean> = [];
    adapter.setOnUpdate(state => published.push(state.godViewEnabled));
    adapter.setGodView(true);
    const afterOn = adapter.getCurrentState().humanSuggestion;
    adapter.setGodView(false);
    const afterOff = adapter.getCurrentState().humanSuggestion;

    assert.equal(humanDecisions, decisionsBefore, 'toggling god view does not rerun the decision service');
    assert.deepEqual(afterOn, before, 'the suggestion survives god view on');
    assert.deepEqual(afterOff, before, 'the suggestion survives god view off');
    assert.deepEqual(published, [true, false]);
  } finally {
    adapter.dispose();
    AIDecisionService.prototype.decideAction = originalDecide;
  }
}

// A Talibus table never asks the model again just because the toggle changed.
{
  const pending: Array<(output: Float32Array) => void> = [];
  let inferCalls = 0;
  const adapter = new SimpleGameAdapter({
    decideBotAction: () => ({ action: 'call' }),
    talibus: {
      infer: () => {
        inferCalls += 1;
        return new Promise(resolve => pending.push(resolve));
      }
    }
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['talibus'] });
  assert.equal(adapter.startGame(), true);

  const published: Array<boolean> = [];
  adapter.setOnUpdate(state => published.push(state.godViewEnabled));
  const loading = adapter.getCurrentState().humanSuggestion;
  assert.equal(loading?.status, 'loading');

  const callsBeforeToggle = inferCalls;
  adapter.setGodView(true);
  adapter.setGodView(false);
  assert.equal(inferCalls, callsBeforeToggle, 'toggling while loading does not start another inference');

  const output = new Float32Array(13);
  output[2] = 1;
  pending[0](output);
  const ready = await waitFor(
    () => adapter.getCurrentState(),
    state => state.humanSuggestion?.status === 'ready',
    'Talibus suggestion'
  );
  const readySuggestion = ready.humanSuggestion;
  const callsBeforeReadyToggle = inferCalls;

  adapter.setGodView(true);
  const toggled = adapter.getCurrentState();
  assert.equal(toggled.godViewEnabled, true);
  assert.equal(inferCalls, callsBeforeReadyToggle, 'toggling with a cached suggestion does not infer again');
  assert.deepEqual(toggled.humanSuggestion, readySuggestion);
  assert.deepEqual(published.slice(0, 2), [true, false]);
  assert.equal(published[published.length - 1], true, 'the last published state carries the toggle');
  adapter.dispose();
}

console.log('PASS solo god view toggles without recomputing suggestions');
