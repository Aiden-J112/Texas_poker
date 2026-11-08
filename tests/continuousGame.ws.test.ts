import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

const poker = await startWsGame({ initialChips: [1000, 150, 1000], stageTransitionDelayMs: 10 });
try {
  const clients = await Promise.all([0, 1, 2].map(() => GameClient.connect(poker.url)));
  clients[0].send({ type: 'create_room', seatCount: 3, botCount: 0 });
  const host = await clients[0].waitFor(message => message.type === 'room_joined');
  const ids = [host.playerId];
  for (const client of clients.slice(1)) {
    client.send({ type: 'join_room', code: host.code });
    ids.push((await client.waitFor(message => message.type === 'room_joined')).playerId);
  }
  let cursors = clients.map(client => client.messages.length);
  let states: any[] = [];
  const publicState = (state: any) => {
    const { amountToCall: _amount, canHumanAct: _canAct, humanValidActions: _actions, canShowHand: _canShow, showdownSummary, ...shared } = state;
    const { handResults: _hands, ...settlement } = showdownSummary ?? {};
    return { ...shared, settlement, players: state.players.map(({ cards: _cards, ...player }: any) => player) };
  };
  async function sync() {
    const messages = await Promise.all(clients.map((client, index) => client.waitFor(message => message.type === 'game_state', cursors[index])));
    cursors = messages.map((message, index) => clients[index].messages.indexOf(message) + 1);
    states = messages.map(message => message.state);
    for (const state of states) {
      assert.deepEqual(publicState(state), publicState(states[0]), 'all three clients receive identical actor, board, pots, balances and settlement');
      assert.equal(state.pot + state.players.reduce((sum: number, player: any) => sum + player.chips, 0), 2150);
    }
  }
  async function ready() {
    while (states[0].stage !== 'showdown' && !states.some(state => state.canHumanAct)) await sync();
  }
  async function act(action: string, amount?: number) {
    await ready();
    const index = ids.indexOf(states[0].currentPlayerId);
    assert.equal(states[index].canHumanAct, true);
    clients[index].send({ type: 'player_action', action, amount });
    await sync();
    // The public protocol publishes the action result, then the next actor.
    // Consume both broadcasts before choosing the following request.
    if (states[0].stage !== 'showdown' && states[0].currentPlayerId === ids[index] && states.some(state => state.canHumanAct)) await sync();
  }
  async function start() {
    const random = Math.random;
    try {
      Math.random = () => 0.999999;
      clients[0].send({ type: 'start_game', handNumber: states[0]?.handNumber });
      await sync();
    }
    finally { Math.random = random; }
    await ready();
  }
  async function finish() {
    for (let step = 0; step < 40; step++) {
      await ready();
      if (states[0].stage === 'showdown') return states[0];
      const actor = states[ids.indexOf(states[0].currentPlayerId)];
      await act(actor.humanValidActions.includes('check') ? 'check' : 'call');
    }
    throw new Error('Continuous WS hand did not finish');
  }

  await start();
  const first = await finish();
  assert.equal(first.showdownSummary.reason, 'cards');
  assert.deepEqual(first.players.map((player: any) => player.chips), [1020, 140, 990]);
  assert.deepEqual(states.map(state => state.canShowHand), [false, true, true]);
  for (const [index, client] of clients.entries()) {
    for (const { state } of client.messages.filter(message => message.type === 'game_state')) {
      const isSettled = state.stage === 'showdown';
      for (const [seat, player] of state.players.entries()) {
        const canSee = seat === index || (isSettled && seat === 0);
        assert.equal(player.cards.length, canSee ? 2 : 0, 'ordinary showdown reveals only the winner to opponents');
        if (isSettled) {
          assert.equal(state.showdownSummary.handResults.some((hand: any) => hand.playerId === player.id), canSee,
            'a hidden hand must not leak its evaluated result');
        }
      }
    }
  }
  const revealedCards = states[1].players[1].cards;
  clients[1].send({ type: 'show_hand', code: host.code, handNumber: first.handNumber });
  await sync();
  assert.deepEqual(states.map(state => state.canShowHand), [false, false, true]);
  for (const [index, state] of states.entries()) {
    assert.deepEqual(publicState(state), publicState(first), 'showing a losing hand preserves the settlement');
    assert.deepEqual(state.players[1].cards, revealedCards, 'each client receives the same revealed hand');
    assert.deepEqual(state.showdownSummary.handResults.map((hand: any) => hand.playerId),
      index === 2 ? ids : ids.slice(0, 2), 'the remaining hidden hand stays private');
  }
  const secondHandStart = [...cursors];
  await start();
  await act('call'); // short button B
  await act('call'); // small blind C
  await act('raise', 90); // big blind A totalTo 100
  await act('raise', 40); // B totalTo 140, short all-in
  await act('call'); // C
  assert.deepEqual(states[0].humanValidActions, ['fold', 'call']);
  const beforeInvalid = clients[0].messages.length;
  const short = states[0];
  clients[0].send({ type: 'player_action', action: 'raise', amount: 90 });
  await clients[0].waitFor(message => message.type === 'error', beforeInvalid);
  assert.deepEqual(clients[0].latestState(), short);
  await act('call');
  const beforeRepeat = clients[0].messages.length;
  clients[0].send({ type: 'player_action', action: 'call' });
  await clients[0].waitFor(message => message.type === 'error', beforeRepeat);
  await ready();
  assert.equal(states[0].stage, 'flop');
  await act('check'); // C
  await act('raise', 10); // A: rights reset on next street
  await act('call'); // C forms side pot
  const second = await finish();
  assert.deepEqual(second.showdownSummary.pots.map((pot: any) => pot.amount), [420, 20]);
  assert.deepEqual(second.players.map((player: any) => player.chips), [1310, 0, 840]);
  assert.deepEqual(states.map(state => state.canShowHand), [false, false, false]);
  for (const [index, client] of clients.entries()) {
    const secondHandStates = client.messages.slice(secondHandStart[index])
      .filter(message => message.type === 'game_state').map(message => message.state);
    const firstReveal = secondHandStates.find(state => state.players.some((player: any) =>
      player.id !== ids[index] && player.cards.length > 0));
    assert.equal(firstReveal?.stage, 'river', 'side pot betting must finish before live hands are tabled');
    assert.equal(firstReveal.canHumanAct, false);
    assert.deepEqual(secondHandStates.at(-1).players.map((player: any) => player.cards.length), [2, 2, 2]);
  }

  await start();
  assert.equal(states[0].players[1].isSittingOut, true);
  assert.equal(states[1].players[1].cards.length, 0, 'busted client stays connected without a new hand');
  assert.equal(states[0].players.find((player: any) => player.isDealer)?.id, ids[2]);
  await act('call'); // heads-up button C
  const hero = states[0].players[0];
  await act('raise', hero.chips + hero.chipsInPot - states[0].currentBet);
  await act('call');
  const final = await finish();
  assert.deepEqual(final.players.map((player: any) => player.chips), [2150, 0, 0]);
  assert.equal(final.canStartHand, false);
  assert.equal(final.nextHandDeadline, null);
  assert.equal(states[1].canShowHand, false, 'a seated spectator did not receive any cards to show');
  const spectatorCursor = clients[1].messages.length;
  clients[1].send({ type: 'show_hand', code: host.code, handNumber: final.handNumber });
  await clients[1].waitFor(message => message.type === 'error', spectatorCursor);
  assert.deepEqual(clients[1].latestState(), states[1]);
  for (let repeat = 0; repeat < 2; repeat++) {
    const after = clients[0].messages.length;
    clients[0].send({ type: 'start_game', handNumber: final.handNumber });
    await clients[0].waitFor(message => message.type === 'error', after);
    assert.deepEqual(clients[0].latestState(), states[0]);
  }
  for (const client of clients) assert.equal(client.messages.filter(message => message.type === 'game_state' && message.state.stage === 'showdown').length, 4,
    'three settlements and one voluntary reveal');
  console.log('PASS three real WS clients on one table: normal hand -> short all-in/side pot -> bust spectator -> final stop; all broadcasts agree, cards private, repeats inert, 2150 conserved');
} finally { await poker.close(); }
