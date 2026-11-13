import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  assert.fail(message);
}

// All-in 比牌：下注结束后、摊牌前公开全部在局手牌，包括最终败方。
{
  const adapter = new SimpleGameAdapter({
    initialChips: [10, 10],
    stageTransitionDelayMs: 250,
    decideBotAction: (_state, _playerId, actions) => ({
      action: actions.includes('check') ? 'check' : 'call'
    })
  });
  try {
    adapter.configurePlayers({ seatCount: 2, botCount: 1 });
    assert.equal(adapter.startGame(), true);
    await waitFor(() => adapter.getCurrentState().canHumanAct, 'human acts preflop');
    assert.equal(adapter.playerAction('call'), true);

    const runningOut = adapter.getCurrentState();
    assert.notEqual(runningOut.stage, 'showdown', 'all-in hands are revealed before showdown');
    assert.deepEqual([...runningOut.publicHandPlayerIds].sort((a, b) => a - b), [0, 1]);
    assert.ok(runningOut.players.every(player => player.cards.length === 2));

    await waitFor(() => adapter.getCurrentState().stage === 'showdown', 'hand reaches showdown');
    const settled = adapter.getCurrentState();
    assert.equal(settled.showdownSummary?.reason, 'cards');
    assert.deepEqual([...settled.publicHandPlayerIds].sort((a, b) => a - b), [0, 1]);
  } finally {
    adapter.dispose();
  }
}

// 弃牌获胜：不产生公开手牌，赢家保持牌背（#24 原有修复）。
{
  const adapter = new SimpleGameAdapter({
    initialChips: [100, 100],
    stageTransitionDelayMs: 5
  });
  try {
    adapter.configurePlayers({ seatCount: 2, botCount: 1 });
    assert.equal(adapter.startGame(), true);
    await waitFor(() => adapter.getCurrentState().canHumanAct, 'human acts preflop');
    assert.equal(adapter.playerAction('fold'), true);
    await waitFor(() => adapter.getCurrentState().stage === 'showdown', 'fold hand reaches showdown');
    const settled = adapter.getCurrentState();
    assert.equal(settled.showdownSummary?.reason, 'fold');
    assert.deepEqual(settled.publicHandPlayerIds, []);
  } finally {
    adapter.dispose();
  }
}

console.log('allInReveal.adapter.test.ts PASS');
