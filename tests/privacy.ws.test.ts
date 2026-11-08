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
  const opening = (await a.waitFor(message => message.type === 'game_state')).state;
  const showHand = { type: 'show_hand', code: host.code, handNumber: opening.handNumber };
  async function reject(client: GameClient, request: object) {
    const before = client.latestState();
    const after = client.messages.length;
    client.send(request);
    await client.waitFor(message => message.type === 'error', after);
    assert.deepEqual(client.latestState(), before, 'a rejected request does not change the hand');
  }
  await reject(a, showHand);
  a.send({ type: 'player_action', action: 'fold' });
  const results = await Promise.all([a, b].map(async client =>
    (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state));
  for (const [index, state] of results.entries()) {
    const ownId = index === 0 ? host.playerId : guest.playerId;
    assert.equal(state.showdownSummary.reason, 'fold');
    assert.deepEqual(state.showdownSummary.handResults.map((hand: any) => hand.description), ['All opponents folded']);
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

  assert.equal(results[0].canShowHand, true, 'the folded player can table their own hand');
  assert.equal(results[1].canShowHand, true, 'the fold winner can table their own hand');
  await reject(a, { ...showHand, code: 'WRONG' });
  await reject(a, { ...showHand, playerId: guest.playerId });

  async function reveal(client: GameClient, publicSeats: number[]) {
    const cursors = [a, b].map(peer => peer.messages.length);
    client.send(showHand);
    const snapshots = await Promise.all([a, b].map(async (peer, index) =>
      (await peer.waitFor(message => message.type === 'game_state', cursors[index])).state));
    for (const [viewer, state] of snapshots.entries()) {
      assert.equal(state.canShowHand, !publicSeats.includes(viewer));
      assert.equal(state.pot, 0);
      assert.deepEqual(state.showdownSummary, results[viewer].showdownSummary);
      assert.deepEqual(state.players.map((player: any) => player.chips), [95, 105]);
      for (const [seat, player] of state.players.entries()) {
        const expected = viewer === seat || publicSeats.includes(seat) ? results[seat].players[seat].cards : [];
        assert.deepEqual(player.cards, expected);
      }
    }
  }
  await reveal(a, [0]);
  const repeatCursors = [a, b].map(peer => peer.messages.length);
  a.send(showHand);
  a.send({ type: 'set_name' }); // A same-socket barrier for the duplicate request.
  await Promise.all([a, b].map(async (peer, index) => {
    await peer.waitFor(message => message.type === 'game_state', repeatCursors[index]);
    assert.equal(peer.messages[repeatCursors[index]].type, 'room_state', 'a duplicate causes no extra broadcast');
  }));
  await reveal(b, [0, 1]);

  const nextCursors = [a, b].map(peer => peer.messages.length);
  a.send({ type: 'start_game', handNumber: opening.handNumber });
  const next = await Promise.all([a, b].map(async (peer, index) =>
    (await peer.waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', nextCursors[index])).state));
  assert.notEqual(next[0].handNumber, opening.handNumber);
  assert.deepEqual(next.map(state => state.canShowHand), [false, false]);
  assert.deepEqual(next.map((state, index) => state.players[1 - index].cards), [[], []]);
  b.send({ type: 'player_action', action: 'fold' });
  await Promise.all([a, b].map((peer, index) =>
    peer.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown', nextCursors[index])));
  await reject(a, showHand);
  assert.equal(a.latestState().canShowHand, true, 'only a request for the new hand may reveal it');
  assert.deepEqual(b.latestState().players[0].cards, []);
  console.log('PASS real WS fold privacy, voluntary reveal for both players, duplicate/forged/stale requests and next-hand reset');
} finally { await poker.close(); }
