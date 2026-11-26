import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';
import type { TalibusDecisionEvent } from '../server/createPokerServer';

const events: TalibusDecisionEvent[] = [];
const rssBefore = process.memoryUsage().rss;
const poker = await startWsGame({
  stageTransitionDelayMs: 10,
  talibus: { random: () => 0.5 },
  onTalibusDecision: event => events.push(event)
});
try {
  const host = await GameClient.connect(poker.url);
  const guest = await GameClient.connect(poker.url);
  host.send({ type: 'create_room', seatCount: 6, botCount: 4, botProfile: 'talibus' });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  // 旧字段 `botProfile` 仍被忽略；缺省档位走大厅语义（Talibus+）。
  assert.deepEqual(joined.memorySeats, [false, false, false, false]);
  assert.deepEqual(joined.botProfiles, ['talibus-plus', 'talibus-plus', 'talibus-plus', 'talibus-plus'], 'legacy botProfile is ignored, lobby default applies');

  host.send({ type: 'configure_room', seatCount: 6, botCount: 4, botProfiles: ['talibus', 'talibus', 'talibus', 'talibus'] });
  const configured = await host.waitFor(message => message.type === 'room_state' && message.botProfiles.every(profile => profile === 'talibus'));
  assert.equal(configured.code, joined.code);
  assert.deepEqual(
    configured.players.filter(player => player.isAI).map(player => player.botProfile),
    ['talibus', 'talibus', 'talibus', 'talibus']
  );

  guest.send({ type: 'join_room', code: joined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(guestJoined.botProfiles, ['talibus', 'talibus', 'talibus', 'talibus']);

  const clients = [host, guest];
  const viewerIds = [joined.playerId, guestJoined.playerId];
  let cursors = clients.map(client => client.messages.length);
  let lastHand: number | undefined;
  const originalRandom = Math.random;
  Math.random = () => 0.999999;
  try {
    for (let hand = 0; hand < 3; hand++) {
      host.send({ type: 'start_game', handNumber: lastHand });
      let sentTurn: string | undefined;
      for (let step = 0; ; step++) {
        assert.ok(step < 120, 'hand finishes without stuck or repeated turns');
        const messages = await Promise.all(clients.map((client, index) => client.waitFor(message => message.type === 'game_state', cursors[index])));
        cursors = messages.map((message, index) => clients[index].messages.indexOf(message) + 1);
        const states = messages.map(message => message.state);
        const state = states[0];
        assert.ok(lastHand === undefined || state.handNumber > lastHand);
        for (const [index, view] of states.entries()) {
          assert.deepEqual(messages[index].botProfiles, ['talibus', 'talibus', 'talibus', 'talibus']);
          assert.deepEqual(view.botProfiles, ['talibus', 'talibus', 'talibus', 'talibus']);
          assert.equal(view.players.filter((player: any) => player.isAI).every((player: any) => player.botProfile === 'talibus'), true);
          assert.equal(view.players.length, 6);
          assert.equal(view.pot + view.players.reduce((sum: number, player: any) => sum + player.chips, 0), 6000);
          const hasLiveAllIn = view.players.some((player: any) => player.isActive && !player.isSittingOut && player.chips === 0);
          if (view.stage !== 'showdown' && !hasLiveAllIn) {
            for (const player of view.players) {
              const expected = player.id === viewerIds[index] && !player.isSittingOut ? 2 : 0;
              assert.equal(player.cards.length, expected);
            }
          }
        }
        if (state.stage === 'showdown') {
          lastHand = state.handNumber;
          assert.ok(events.some(event => event.handNumber === lastHand && event.source === 'talibus'),
            'each hand must contain an applied real-model action');
          break;
        }
        const turn = `${state.stage}:${state.currentPlayerId}`;
        if (turn === sentTurn) continue;
        sentTurn = undefined;
        const index = states.findIndex(view => view.canHumanAct);
        if (index < 0) continue;
        const view = states[index];
        const action = view.humanValidActions.includes('check') ? 'check' : view.amountToCall <= 40 ? 'call' : 'fold';
        clients[index].send({ type: 'player_action', action });
        sentTurn = turn;
      }
    }
  } finally {
    Math.random = originalRandom;
  }
  const decisions = events.filter(event => event.source === 'talibus');
  const fallback = events.length - decisions.length;
  assert.equal(fallback, 0, 'pinned local model serves every eligible decision in this fixture');
  const warm = decisions.slice(1).map(event => event.durationMs).sort((a, b) => a - b);
  console.log(JSON.stringify({
    model: decisions.length,
    fallback,
    coldMs: decisions[0].durationMs,
    warmP50Ms: warm[Math.ceil(warm.length * 0.5) - 1],
    warmP95Ms: warm[Math.ceil(warm.length * 0.95) - 1],
    rssBefore,
    rssAfter: process.memoryUsage().rss
  }));
  console.log('PASS real WebSocket six-seat Talibus game, three hands, private opening cards and conserved chips');
} finally {
  await poker.close();
}
