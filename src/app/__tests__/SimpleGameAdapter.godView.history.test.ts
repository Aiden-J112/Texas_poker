import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';
import type { BotProfileId } from '../ai/config/aiProfiles';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const waitFor = async <T>(read: () => T, accept: (value: T) => boolean, label: string): Promise<T> => {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await flush();
  }
};

/** Mirrors the simple bots used by the responsive checks: check when possible, otherwise call. */
const passiveBot = (_snapshot: unknown, _playerId: number, validActions: readonly string[]) => ({
  action: (validActions.includes('check') ? 'check' : 'call') as 'check' | 'call'
});

const startTable = (
  botProfiles: BotProfileId[],
  options: ConstructorParameters<typeof SimpleGameAdapter>[0] = {}
) => {
  const adapter = new SimpleGameAdapter(options);
  adapter.configurePlayers({ seatCount: botProfiles.length + 1, botCount: botProfiles.length, botProfiles });
  assert.equal(adapter.startGame(), true);
  return adapter;
};

// The adapter publishes the same public hand log the table already records, human rows included.
{
  const adapter = startTable(['simple'], { decideBotAction: passiveBot });
  try {
    assert.deepEqual(adapter.getCurrentState().handActions, [], 'nothing is published before the first action');
    assert.equal(adapter.playerAction('call'), true);
    const state = adapter.getCurrentState();
    assert.equal(state.handActions.length, 2, 'the human call and the bot reply are both published');
    assert.equal(state.handActions[0].playerId, 0);
    assert.equal(state.handActions[0].action, 'call');
    assert.equal(state.handActions[0].stage, 'betting');

    const record = state.botDecisions[0];
    assert.equal(record.actionIndex, 1);
    const botAction = state.handActions[record.actionIndex];
    assert.equal(botAction.playerId, record.playerId, 'the record points at the action it produced');
    assert.equal(botAction.action, record.action);

    state.handActions.pop();
    assert.equal(adapter.getCurrentState().handActions.length, 2, 'readers cannot mutate the hand log');
  } finally {
    adapter.dispose();
  }
}

const finishHandByFolding = async (adapter: SimpleGameAdapter) => {
  await waitFor(() => adapter.getCurrentState(), current => current.canHumanAct, 'human turn');
  assert.equal(adapter.playerAction('fold'), true);
  await waitFor(() => adapter.getCurrentState(), current => current.stage === 'showdown', 'showdown');
};

// A new hand and a reconfigured table start with an empty timeline.
{
  const adapter = startTable(['simple'], { decideBotAction: passiveBot });
  try {
    assert.equal(adapter.playerAction('call'), true);
    assert.equal(adapter.getCurrentState().handActions.length, 2);
    await finishHandByFolding(adapter);
    const published: Array<ReturnType<typeof adapter.getCurrentState>> = [];
    adapter.setOnUpdate(state => published.push(state));
    assert.equal(adapter.startGame(), true);
    assert(published[0], 'dealing a hand publishes state before the bots act');
    assert.deepEqual(published[0].handActions, [], 'dealing a new hand clears the log');
  } finally {
    adapter.dispose();
  }
}

{
  const adapter = startTable(['simple'], { decideBotAction: passiveBot });
  try {
    assert.equal(adapter.playerAction('call'), true);
    assert.equal(adapter.getCurrentState().handActions.length, 2);
    adapter.resetGame();
    assert.deepEqual(adapter.getCurrentState().handActions, [], 'resetGame clears the log');
  } finally {
    adapter.dispose();
  }
}

// At showdown the timeline covers every bot action of the hand and lines up with the log.
{
  const adapter = startTable(['simple', 'simple'], {
    decideBotAction: passiveBot,
    stageTransitionDelayMs: 0
  });
  try {
    assert.equal(adapter.playerAction('call'), true);
    await finishHandByFolding(adapter);
    const state = adapter.getCurrentState();
    assert.equal(state.stage, 'showdown');
    const botActions = state.handActions.filter(action => action.playerId !== 0);
    assert(botActions.length >= 2, 'the bots acted on more than one street');
    assert.equal(state.botDecisions.length, botActions.length, 'every bot action owns exactly one record');
    for (const record of state.botDecisions) {
      const action = state.handActions[record.actionIndex];
      assert(action, `record ${record.actionIndex} points inside the log`);
      assert.equal(action.playerId, record.playerId, 'the record stays with its own seat');
      assert.equal(action.action, record.action, 'the record describes the action it produced');
    }
    assert.equal(
      new Set(state.botDecisions.map(record => record.actionIndex)).size,
      state.botDecisions.length,
      'each record keeps a unique index'
    );
    assert(
      state.handActions.some(action => action.playerId === 0 && action.action === 'fold'),
      'the human fold stays in the timeline as context'
    );

    const before = { handActions: state.handActions, botDecisions: state.botDecisions };
    adapter.setGodView(true);
    const revealed = adapter.getCurrentState();
    assert.deepEqual(revealed.handActions, before.handActions, 'the toggle never rewrites the log');
    assert.deepEqual(revealed.botDecisions, before.botDecisions, 'the toggle never rewrites the records');
    adapter.setGodView(false);
    assert.deepEqual(adapter.getCurrentState().handActions, before.handActions);
  } finally {
    adapter.dispose();
  }
}

console.log('PASS solo god view exposes the current hand action log');
