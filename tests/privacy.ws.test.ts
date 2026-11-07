import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

const poker = await startWsGame({ initialChips: [100, 100], stageTransitionDelayMs: 5 });
try {
  const a = await GameClient.connect(poker.url);
  const b = await GameClient.connect(poker.url);
  a.send({ type: 'create_room', seatCount: 2, botCount: 0 });
  const host = await a.waitFor(message => message.type === 'room_joined');
  b.send({ type: 'join_room', code: host.code });
  const guest = await b.waitFor(message => message.type === 'room_joined');
  a.send({ type: 'start_game' });
  await a.waitFor(message => message.type === 'game_state');
  a.send({ type: 'player_action', action: 'fold' });
  const results = await Promise.all([a, b].map(async client =>
    (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state));
  for (const [index, state] of results.entries()) {
    const ownId = index === 0 ? host.playerId : guest.playerId;
    assert.equal(state.showdownSummary.reason, 'fold');
    assert.equal(state.showdownSummary.pots[0].eligiblePlayerIds.length, 1);
    assert.equal(state.showdownSummary.pots[0].isUncalled, undefined, 'folded contributions keep the main pot contested, not an uncalled return');
    assert.equal(state.showdownSummary.pots[1].isUncalled, true, 'only the unmatched big-blind layer is returned');
    assert.equal(state.players.find((player: any) => player.id === ownId).cards.length, 2);
    assert.equal(state.players.find((player: any) => player.id !== ownId).cards.length, 0, 'fold win does not table opponent cards');
    assert.equal(state.communityCards.length, 0);
    assert.deepEqual(state.players.map((player: any) => player.chips), [95, 105]);
  }
  const after = a.messages.length;
  a.send({ type: 'player_action', action: 'fold' });
  await a.waitFor(message => message.type === 'error', after);
  assert.deepEqual(a.latestState(), results[0], 'repeated fold cannot repay or reveal cards');
  console.log('PASS real WS fold winner stays private to every opponent and repeated action preserves settlement');
} finally { await poker.close(); }
