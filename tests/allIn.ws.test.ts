import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

const poker = await startWsGame({ initialChips: [100, 200], stageTransitionDelayMs: 25 });
try {
  const a = await GameClient.connect(poker.url);
  const b = await GameClient.connect(poker.url);
  a.send({ type: 'create_room', seatCount: 2, botCount: 0, initialChips: [9999, 9999] });
  const aJoined = await a.waitFor(message => message.type === 'room_joined');
  b.send({ type: 'join_room', code: aJoined.code });
  const bJoined = await b.waitFor(message => message.type === 'room_joined');
  a.send({ type: 'start_game' });
  const initial = (await a.waitFor(message => message.type === 'game_state')).state;
  assert.equal(initial.players.reduce((sum: number, player: any) => sum + player.chips, initial.pot), 300, 'remote messages cannot change startup chips');
  a.send({ type: 'player_action', action: 'raise', amount: 90 });
  const facingAllIn = (await b.waitFor(message => message.type === 'game_state' && message.state.currentPlayerId === bJoined.playerId)).state;
  assert.equal(facingAllIn.stage, 'pre-flop');
  assert.equal(facingAllIn.amountToCall, 90);
  assert.deepEqual(facingAllIn.humanValidActions, ['fold', 'call']);
  assert.equal(facingAllIn.communityCards.length, 0);
  assert.equal(facingAllIn.players.find((player: any) => player.id === aJoined.playerId).cards.length, 0, 'opponent cards remain private');
  const beforeInvalid = b.messages.length;
  b.send({ type: 'player_action', action: 'raise', amount: 10 });
  await b.waitFor(message => message.type === 'error', beforeInvalid);
  assert.deepEqual(b.latestState(), facingAllIn, 'an invalid raise changes no public state');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(b.latestState().stage, 'pre-flop', 'the server must wait beyond its stage delay for B to respond');

  const afterCall = b.messages.length;
  b.send({ type: 'player_action', action: 'call' });
  const waiting = (await b.waitFor(message => message.type === 'game_state', afterCall)).state;
  assert.equal(waiting.canHumanAct, false, 'completed streets reject further actions while advancing');
  assert.deepEqual(waiting.humanValidActions, []);
  b.send({ type: 'player_action', action: 'fold' });
  await b.waitFor(message => message.type === 'error', afterCall);
  const result = (await b.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state;
  assert.equal(result.communityCards.length, 5);
  assert.equal(result.showdownSummary.totalPot, 200);
  assert.equal(result.players.reduce((sum: number, player: any) => sum + player.chips, 0), 300);
  const stable = JSON.stringify(result);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(JSON.stringify(b.latestState()), stable, 'single settlement remains stable');
  assert.equal(a.latestState().pot, b.latestState().pot);
  assert.deepEqual(a.latestState().players.map((player: any) => player.chips), result.players.map((player: any) => player.chips));
  assert.equal(b.messages.filter(message => message.type === 'game_state' && message.state.stage === 'showdown').length, 1);
  console.log('PASS: real WebSocket all-in response, privacy, repeat rejection, automatic runout and settlement');
} finally {
  await poker.close();
}

for (const scenario of [
  { chips: [100, 100], action: 'call', totalPot: 200, pots: [200] },
  { chips: [100, 80], action: 'call', totalPot: 180, pots: [160, 20] },
  { chips: [100, 200], action: 'fold', totalPot: 110, pots: [20, 90] }
] as const) {
  const fixture = await startWsGame({ initialChips: scenario.chips, stageTransitionDelayMs: 5 });
  try {
    const a = await GameClient.connect(fixture.url);
    const b = await GameClient.connect(fixture.url);
    a.send({ type: 'create_room', seatCount: 2, botCount: 0 });
    const room = await a.waitFor(message => message.type === 'room_joined');
    b.send({ type: 'join_room', code: room.code });
    const joined = await b.waitFor(message => message.type === 'room_joined');
    a.send({ type: 'start_game' });
    await a.waitFor(message => message.type === 'game_state');
    a.send({ type: 'player_action', action: 'raise', amount: 90 });
    await b.waitFor(message => message.type === 'game_state' && message.state.currentPlayerId === joined.playerId);
    b.send({ type: 'player_action', action: scenario.action });
    const result = (await b.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state;
    assert.equal(result.showdownSummary.totalPot, scenario.totalPot);
    assert.equal(result.communityCards.length, scenario.action === 'fold' ? 0 : 5);
    assert.equal(result.players.reduce((sum: number, player: any) => sum + player.chips, 0), scenario.chips[0] + scenario.chips[1]);
    assert.deepEqual(result.showdownSummary.pots.map((pot: any) => pot.amount), scenario.pots);
    const stable = JSON.stringify(result);
    const afterResult = b.messages.length;
    b.send({ type: 'player_action', action: scenario.action });
    await b.waitFor(message => message.type === 'error', afterResult);
    assert.equal(JSON.stringify(b.latestState()), stable);
  } finally {
    await fixture.close();
  }
}
console.log('PASS: real WebSocket full/short calls, unmatched return and fold conserve chips');

const multiway = await startWsGame({ initialChips: [100, 200, 200], stageTransitionDelayMs: 5 });
try {
  const clients = await Promise.all([1, 2, 3].map(() => GameClient.connect(multiway.url)));
  clients[0].send({ type: 'create_room', seatCount: 3, botCount: 0 });
  const room = await clients[0].waitFor(message => message.type === 'room_joined');
  const joined = [room];
  for (const client of clients.slice(1)) {
    client.send({ type: 'join_room', code: room.code });
    joined.push(await client.waitFor(message => message.type === 'room_joined'));
  }
  clients[0].send({ type: 'start_game' });
  await clients[0].waitFor(message => message.type === 'game_state');
  clients[0].send({ type: 'player_action', action: 'raise', amount: 90 });
  for (const index of [1, 2]) {
    const facing = (await clients[index].waitFor(message => message.type === 'game_state' && message.state.currentPlayerId === joined[index].playerId)).state;
    assert.ok(facing.humanValidActions.includes('raise'), 'another opponent still has chips');
    clients[index].send({ type: 'player_action', action: 'call' });
  }
  const flop = (await clients[1].waitFor(message => message.type === 'game_state' && message.state.stage === 'flop')).state;
  assert.equal(flop.communityCards.length, 3);
  assert.equal(flop.canHumanAct, true);
  assert.ok(flop.humanValidActions.includes('raise'));
  assert.equal(flop.pot, 300);
  assert.deepEqual(flop.potBreakdown[0].eligiblePlayerIds, joined.map(player => player.playerId));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(clients[1].latestState().stage, 'flop', 'two players with chips must continue their ordinary betting rounds');
} finally {
  await multiway.close();
}
console.log('PASS: real WebSocket multiway all-in preserves later betting and pot eligibility');

const sidePot = await startWsGame({ initialChips: [100, 50, 100, 100], stageTransitionDelayMs: 10 });
try {
  const clients = await Promise.all([0, 1, 2, 3].map(() => GameClient.connect(sidePot.url)));
  clients[0].send({ type: 'create_room', seatCount: 4, botCount: 0 });
  const room = await clients[0].waitFor(message => message.type === 'room_joined');
  const ids = [room.playerId];
  for (const client of clients.slice(1)) {
    client.send({ type: 'join_room', code: room.code });
    ids.push((await client.waitFor(message => message.type === 'room_joined')).playerId);
  }
  clients[0].send({ type: 'start_game' });
  const acts = [[3, 'fold'], [0, 'raise'], [1, 'call'], [2, 'call']] as const;
  for (const [seat, action] of acts) {
    const client = clients[seat];
    await client.waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
    client.send({ type: 'player_action', action, amount: action === 'raise' ? 90 : undefined });
  }
  const settled = await Promise.all(clients.map(client => client.waitFor(message =>
    message.type === 'game_state' && message.state.stage === 'showdown')));
  const liveCards = settled[3].state.players.slice(0, 3).map((player: any) => player.cards);
  for (const [seat, client] of clients.entries()) {
    const states = client.messages.filter(message => message.type === 'game_state').map(message => message.state);
    const firstReveal = states.findIndex(state => state.players.some((player: any) =>
      player.id !== ids[seat] && player.cards.length > 0));
    assert.notEqual(firstReveal, -1);
    const revealed = states[firstReveal];
    assert.equal(revealed.stage, 'pre-flop', 'table all live hands before the automatic runout');
    assert.equal(revealed.communityCards.length, 0);
    assert.equal(revealed.canHumanAct, false);
    assert.equal(revealed.pot, 250, 'the last call must complete before any opponent is revealed');
    for (const state of states.slice(firstReveal)) {
      assert.deepEqual(state.players.slice(0, 3).map((player: any) => player.cards), liveCards);
    }
    assert.ok(liveCards.every((cards: any[]) => cards.length === 2));
    for (const state of states) {
      assert.equal(state.players[3].cards.length, seat === 3 ? 2 : 0, 'the folded hand stays private');
    }
    assert.deepEqual(settled[seat].state.showdownSummary.pots.map((pot: any) => pot.amount), [150, 100]);
    assert.deepEqual(settled[seat].state.showdownSummary.handResults.map((hand: any) => hand.playerId), ids.slice(0, 3));
  }
} finally {
  await sidePot.close();
}
console.log('PASS: real WebSocket all-in reveals every live main/side pot hand before the runout');

const blindAllIns = await startWsGame({ initialChips: [5, 5], stageTransitionDelayMs: 5 });
try {
  const client = await GameClient.connect(blindAllIns.url);
  client.send({ type: 'create_room', seatCount: 2, botCount: 1 });
  await client.waitFor(message => message.type === 'room_joined');
  client.send({ type: 'start_game' });
  const result = (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state;
  assert.equal(result.communityCards.length, 5);
  assert.equal(result.players.reduce((sum: number, player: any) => sum + player.chips, 0), 10);
} finally {
  await blindAllIns.close();
}
console.log('PASS: real WebSocket no-action blind all-ins automatically settle');
