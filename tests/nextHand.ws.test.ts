import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { GameClient, startWsGame } from './helpers/wsGame';

const nextState = (client: GameClient, predicate: (state: any) => boolean = () => true) =>
  client.waitFor(message => message.type === 'game_state' && predicate(message.state), client.messages.length)
    .then(message => message.state);

async function sync(client: GameClient) {
  const updated = nextState(client);
  client.send({ type: 'set_name' });
  return updated;
}

async function setup(t: TestContext, humans: number, botCount = 0) {
  const poker = await startWsGame({
    initialChips: [100, 100, 100],
    decideBotAction: () => ({ action: 'fold' })
  });
  t.after(() => poker.close());
  const clients = await Promise.all(Array.from({ length: humans }, () => GameClient.connect(poker.url)));
  const [host, ...guests] = clients;
  host.send({ type: 'create_room', seatCount: humans + botCount, botCount });
  const seats = [await host.waitFor(message => message.type === 'room_joined')];
  for (const guest of guests) {
    guest.send({ type: 'join_room', code: seats[0].code });
    seats.push(await guest.waitFor(message => message.type === 'room_joined'));
  }

  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const lobbyCursor = host.messages.length;
  t.mock.timers.tick(10_000);
  host.send({ type: 'set_name' });
  await host.waitFor(message => message.type === 'room_state', lobbyCursor);
  assert.equal(host.latestState(), undefined, 'opening a room never starts the first hand');

  const opened = clients.map(client => nextState(client));
  host.send({ type: 'start_game' });
  for (const state of await Promise.all(opened)) {
    assert.equal(state.stage, 'pre-flop');
    assert.equal(state.nextHandDeadline, null);
  }
  return { clients, host, seats };
}

async function foldUntilSettled(clients: GameClient[], ...actors: GameClient[]) {
  const settled = clients.map(client => nextState(client, state => state.stage === 'showdown'));
  for (const actor of actors) {
    await actor.waitFor(message => message.type === 'game_state' && message.state.canHumanAct &&
      message.state.handNumber === actor.latestState().handNumber);
    actor.send({ type: 'player_action', action: 'fold' });
  }
  return Promise.all(settled);
}

for (const first of ['timer', 'host'] as const) {
  await test(`${first} wins at the deadline boundary and a stale request cannot advance the following settlement`, async t => {
    const { clients, host, seats } = await setup(t, 2);
    const [guest] = clients.slice(1);
    const [result, peerResult] = await foldUntilSettled(clients, host);
    assert.equal(result.pot, 0);
    assert.equal(result.nextHandDeadline, Date.now() + 10_000);
    assert.equal(result.nextHandDeadline, peerResult.nextHandDeadline);

    t.mock.timers.tick(5_000);
    const revealed = clients.map(client => nextState(client));
    host.send({ type: 'show_hand', code: seats[0].code, handNumber: result.handNumber });
    for (const state of await Promise.all(revealed)) {
      assert.equal(state.nextHandDeadline, result.nextHandDeadline);
      assert.deepEqual(state.showdownSummary, result.showdownSummary);
    }

    t.mock.timers.tick(4_999);
    assert.equal((await sync(host)).handNumber, result.handNumber);
    const started = clients.map(client => nextState(client, state => state.stage === 'pre-flop'));
    const manual = { type: 'start_game', handNumber: result.handNumber };
    if (first === 'host') host.send(manual);
    else t.mock.timers.tick(1);
    for (const state of await Promise.all(started)) {
      assert.equal(state.handNumber, result.handNumber + 1);
      assert.equal(state.nextHandDeadline, null);
      assert.equal(state.pot, 15);
      assert.deepEqual(state.players.map((player: any) => [player.chips, player.chipsInPot]), [[85, 10], [100, 5]]);
    }

    const [second] = await foldUntilSettled(clients, guest);
    if (first === 'host') t.mock.timers.tick(1);
    host.send(manual);
    const afterRace = await sync(host);
    assert.equal(afterRace.handNumber, second.handNumber);
    assert.deepEqual(afterRace.showdownSummary, second.showdownSummary);
    assert.equal(afterRace.nextHandDeadline, second.nextHandDeadline);
  });
}

await test('a departed guest keeps the original deadline when the host and a bot can play', async t => {
  const { clients, host, seats } = await setup(t, 2, 1);
  const guest = clients[1];
  const [settled] = await foldUntilSettled(clients, host, guest);
  t.mock.timers.tick(9_999);
  const departed = nextState(host);
  guest.send({ type: 'leave_room', membershipId: seats[1].membershipId });
  const afterLeave = await departed;
  assert.equal(afterLeave.players[1].isDeparted, true);
  assert.equal(afterLeave.nextHandDeadline, settled.nextHandDeadline);
  const started = nextState(host, state => state.stage === 'pre-flop');
  t.mock.timers.tick(1);
  const next = await started;
  assert.equal(next.handNumber, settled.handNumber + 1);
  assert.deepEqual(next.players.map((player: any) => [player.seatIndex, player.isAI]), [[0, false], [2, true]]);
  assert.equal(next.pot, 15);
});

await test('a departure just before expiry cancels automatic dealing and retains the result', async t => {
  const { clients, host, seats } = await setup(t, 2);
  const [settled] = await foldUntilSettled(clients, host);
  t.mock.timers.tick(9_999);
  const departed = nextState(host);
  clients[1].send({ type: 'leave_room', membershipId: seats[1].membershipId });
  const afterLeave = await departed;
  assert.equal(afterLeave.nextHandDeadline, null);
  assert.equal(afterLeave.canStartHand, false);
  assert.match(afterLeave.startHandBlockedReason, /至少两名有筹码/);
  t.mock.timers.tick(1);
  assert.deepEqual(await sync(host), afterLeave);
  assert.deepEqual(afterLeave.showdownSummary, settled.showdownSummary);
});

await test('closing a room during the countdown leaves no state broadcasts after expiry', async t => {
  const { clients, host, seats } = await setup(t, 2);
  const guest = clients[1];
  await foldUntilSettled(clients, host);
  const cursor = guest.messages.length;
  host.send({ type: 'leave_room', membershipId: seats[0].membershipId });
  await guest.waitFor(message => message.type === 'room_closed', cursor);
  t.mock.timers.tick(10_000);
  guest.send({ type: 'create_room' });
  await guest.waitFor(message => message.type === 'room_joined', cursor);
  assert.equal(guest.messages.slice(cursor).some(message => message.type === 'game_state'), false);
});
