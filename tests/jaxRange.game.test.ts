import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';
import type { JaxRangeEquityInsights } from '../src/app/ai/evaluation/jaxEquity';
import { GameClient, startWsGame } from './helpers/wsGame';

function report(mode: string, events: JaxRangeEquityInsights[]) {
  const durations = events.map(event => event.durationMs).sort((a, b) => a - b);
  const fallbackReasons = Object.fromEntries(
    [...new Set(events.flatMap(event => event.fallbackReason ? [event.fallbackReason] : []))]
      .map(reason => [reason, events.filter(event => event.fallbackReason === reason).length])
  );
  console.log(JSON.stringify({
    mode,
    decisions: events.length,
    weighted: events.filter(event => event.source === 'weighted').length,
    p50Ms: durations[Math.ceil(durations.length * 0.5) - 1],
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
    fallbackReasons,
    collisionFallbacks: events.reduce((sum, event) => sum + event.collisionFallbacks, 0)
  }));
}

function seeded(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const originalRandom = Math.random;
{
  const decisions: JaxRangeEquityInsights[] = [];
  let firstYield: Promise<number> | undefined;
  const scheduled = new SimpleGameAdapter({
    onJaxRangeDecision: event => {
      decisions.push(event);
      firstYield ??= new Promise(resolve => setTimeout(() => resolve(decisions.length), 0));
    }
  });
  try {
    Math.random = seeded(20261110);
    scheduled.configurePlayers({ seatCount: 6, botCount: 5, botProfiles: ['medium', 'medium', 'medium', 'medium', 'medium'] });
    assert.equal(scheduled.startGame(), true);
    assert.equal(decisions.length, 0);
    scheduled.resetGame();
    assert.equal(scheduled.startGame(), true);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(await firstYield, 1, 'only one enhanced decision runs before the next task');
    scheduled.dispose();
    await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(decisions.length, 1, 'disposal invalidates the queued continuation');
  } finally {
    scheduled.dispose();
    Math.random = originalRandom;
  }
}
const soloEvents: JaxRangeEquityInsights[] = [];
const adapter = new SimpleGameAdapter({
  stageTransitionDelayMs: 2,
  onJaxRangeDecision: event => soloEvents.push(event)
});
try {
  Math.random = seeded(20261110);
  adapter.configurePlayers({ seatCount: 6, botCount: 5, botProfiles: ['medium', 'medium', 'medium', 'medium', 'medium'] });
  for (let hand = 0; hand < 3; hand++) {
    const before = soloEvents.length;
    assert.equal(adapter.startGame(), true);
    const deadline = performance.now() + 5000;
    while (true) {
      assert.ok(performance.now() < deadline, 'Jax solo hand settles');
      const state = adapter.getCurrentState();
      assert.deepEqual(state.botProfiles, ['medium', 'medium', 'medium', 'medium', 'medium']);
      assert.equal(state.pot + state.players.reduce((sum, player) => sum + player.chips, 0), 6000);
      if (state.stage === 'showdown') {
        assert.ok(state.showdownSummary);
        assert.ok(soloEvents.slice(before).some(event => event.source === 'weighted'));
        break;
      }
      if (state.canHumanAct) {
        const action = state.humanValidActions.includes('check') ? 'check' : state.amountToCall <= 90 ? 'call' : 'fold';
        assert.equal(adapter.playerAction(action), true);
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  report('solo-adapter', soloEvents);
} finally {
  adapter.dispose();
  Math.random = originalRandom;
}

const onlineEvents: JaxRangeEquityInsights[] = [];
let firstOnlineYield: Promise<number> | undefined;
const poker = await startWsGame({
  stageTransitionDelayMs: 5,
  onJaxRangeDecision: event => {
    onlineEvents.push(event);
    firstOnlineYield ??= new Promise(resolve => setImmediate(() => resolve(onlineEvents.length)));
  }
});
try {
  const host = await GameClient.connect(poker.url);
  const guest = await GameClient.connect(poker.url);
  host.send({ type: 'create_room', seatCount: 6, botCount: 4, botProfiles: ['medium', 'medium', 'medium', 'medium'] });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(joined.botProfiles, ['medium', 'medium', 'medium', 'medium']);
  guest.send({ type: 'join_room', code: joined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(guestJoined.botProfiles, ['medium', 'medium', 'medium', 'medium']);
  const clients = [host, guest];
  const playerIds = [joined.playerId, guestJoined.playerId];
  let cursors = clients.map(client => client.messages.length);
  let lastHand: number | undefined;
  Math.random = seeded(20261110);
  for (let hand = 0; hand < 3; hand++) {
    const before = onlineEvents.length;
    host.send({ type: 'start_game', handNumber: lastHand });
    let sentTurn: string | undefined;
    for (let step = 0; ; step++) {
      assert.ok(step < 120, 'Jax WebSocket hand settles');
      const messages = await Promise.all(clients.map((client, index) =>
        client.waitFor(message => message.type === 'game_state', cursors[index])));
      cursors = messages.map((message, index) => clients[index].messages.indexOf(message) + 1);
      const views = messages.map(message => message.state);
      const state = views[0];
      assert.ok(lastHand === undefined || state.handNumber > lastHand);
      for (const [index, view] of views.entries()) {
        assert.deepEqual(view.botProfiles, ['medium', 'medium', 'medium', 'medium']);
        assert.equal(view.players.filter((player: { isAI: boolean }) => player.isAI).every((player: { botProfile: string }) => player.botProfile === 'medium'), true);
        assert.equal(view.players.length, 6);
        assert.equal(view.pot + view.players.reduce((sum: number, player: { chips: number }) => sum + player.chips, 0), 6000);
        if (view.stage === 'betting' && !view.players.some((player: { isActive: boolean; chips: number }) => player.isActive && player.chips === 0)) {
          for (const player of view.players) {
            assert.equal(player.cards.length, player.id === playerIds[index] && !player.isSittingOut ? 2 : 0);
          }
        }
      }
      if (state.stage === 'showdown') {
        lastHand = state.handNumber;
        assert.ok(state.showdownSummary);
        assert.ok(onlineEvents.slice(before).some(event => event.source === 'weighted'));
        break;
      }
      const turn = `${state.stage}:${state.currentPlayerId}:${state.pot}`;
      if (turn === sentTurn) continue;
      const index = views.findIndex(view => view.canHumanAct);
      if (index < 0) continue;
      const view = views[index];
      const action = view.humanValidActions.includes('check') ? 'check' : view.amountToCall <= 90 ? 'call' : 'fold';
      clients[index].send({ type: 'player_action', action });
      sentTurn = turn;
    }
  }
  assert.equal(await firstOnlineYield, 1, 'only one enhanced decision runs before the next server task');
  report('websocket', onlineEvents);
} finally {
  Math.random = originalRandom;
  await poker.close();
}
console.log('PASS three consecutive six-seat Jax hands in solo adapter and real two-client WebSocket room');
