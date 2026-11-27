import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TalibusDecisionEvent } from '../server/createPokerServer';
import { GameClient, startWsGame } from './helpers/wsGame';

const events: TalibusDecisionEvent[] = [];
const poker = await startWsGame({
  stageTransitionDelayMs: 5,
  talibus: { infer: async () => { const output = new Float32Array(13); output[2] = 1; return output; } },
  onTalibusDecision: event => events.push(event)
});

const originalRandom = Math.random;
let seed = 20261112;
Math.random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296);
try {
  const host = await GameClient.connect(poker.url);
  host.send({ type: 'create_room', seatCount: 4, botCount: 3, botProfiles: ['low', 'medium', 'high'] });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(joined.botProfiles, ['low', 'medium', 'high']);

  const initialRoom = await host.waitFor(message => message.type === 'room_state');
  assert.deepEqual(initialRoom.botProfiles, ['low', 'medium', 'high']);
  assert.deepEqual(
    initialRoom.players.filter((player: any) => player.isAI).map((player: any) => [player.name, player.botProfile]),
    [['Bot 1', 'low'], ['Bot 2', 'medium'], ['Bot 3', 'high']]
  );
  // 房间配置不再下发 memorySeats：记忆已并入 Max 档位。
  assert.equal('memorySeats' in initialRoom, false);
  assert.equal('memoryEnabled' in initialRoom.players[0], false);

  // Missing slots in partial create and configure requests use the lobby default Xhigh.
  const shortHand = await GameClient.connect(poker.url);
  shortHand.send({ type: 'create_room', seatCount: 4, botCount: 3, botProfiles: ['medium'] });
  const shortJoined = await shortHand.waitFor(message => message.type === 'room_joined');
  assert.deepEqual(shortJoined.botProfiles, ['medium', 'xhigh', 'xhigh']);
  const shortStateAt = shortHand.messages.length;
  shortHand.send({ type: 'configure_room', seatCount: 4, botCount: 3, botProfiles: ['high', 'medium'] });
  const shortState = await shortHand.waitFor(message => message.type === 'room_state', shortStateAt);
  assert.deepEqual(shortState.botProfiles, ['high', 'medium', 'xhigh']);
  assert.deepEqual(
    shortState.players.filter((player: any) => player.isAI).map((player: any) => player.botProfile),
    ['high', 'medium', 'xhigh']
  );
  shortHand.ws.close();

  host.send({ type: 'start_game' });
  const opening = await host.waitFor(message => message.type === 'game_state');
  assert.deepEqual(opening.botProfiles, ['low', 'medium', 'high']);
  assert.deepEqual(
    opening.state.players.filter((player: any) => player.isAI).map((player: any) => player.botProfile),
    ['low', 'medium', 'high']
  );

  let lastHand: number | undefined;
  let sentTurn: string | undefined;
  for (let step = 0; step < 160; step++) {
    await sleep(5);
    const state = host.latestState();
    if (!state || (lastHand !== undefined && state.handNumber <= lastHand)) continue;
    assert.deepEqual(state.botProfiles, ['low', 'medium', 'high']);
    assert.deepEqual(
      state.players.filter((player: any) => player.isAI).map((player: any) => player.botProfile),
      ['low', 'medium', 'high']
    );
    if (state.stage === 'showdown') {
      lastHand = state.handNumber;
      break;
    }
    const turn = `${state.handNumber}:${state.stage}:${state.currentPlayerId}`;
    if (state.canHumanAct && turn !== sentTurn) {
      host.send({ type: 'player_action', action: state.humanValidActions.includes('check') ? 'check' : 'call' });
      sentTurn = turn;
    }
  }
  assert.ok(lastHand, 'the hand settles');

  // Only the third bot owns the High seat; the Low and Medium bots never call the model.
  const modelBotId = opening.state.players.filter((player: any) => player.isAI)[2].id;
  assert.ok(events.length > 0, 'the model bot acts at least once');
  assert.equal(events.every(event => event.playerId === modelBotId), true);

  // Started rooms reject any tier change with an explicit error.
  const lockAt = host.messages.length;
  host.send({ type: 'configure_room', seatCount: 4, botCount: 3, botProfiles: ['low', 'low', 'low'] });
  const locked = await host.waitFor(message => message.type === 'error', lockAt);
  assert.match(locked.message, /档位保持不变/);
  assert.deepEqual(host.latestState().botProfiles, ['low', 'medium', 'high']);

  const nextAt = host.messages.length;
  host.send({ type: 'start_game', handNumber: lastHand });
  const nextHand = await host.waitFor(message => message.type === 'game_state' && message.state.handNumber > lastHand!, nextAt);
  assert.deepEqual(nextHand.state.botProfiles, ['low', 'medium', 'high']);

  console.log('PASS per-slot tiers stay mapped to their bots, only model tiers call the model, and started rooms lock tiers');
} finally {
  Math.random = originalRandom;
  await poker.close();
}
