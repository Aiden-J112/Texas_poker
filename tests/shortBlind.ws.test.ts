import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

for (const stacks of [[100, 7], [100, 100, 7]]) {
  const poker = await startWsGame({ initialChips: stacks, stageTransitionDelayMs: 10 });
  try {
    const clients = await Promise.all(stacks.map(() => GameClient.connect(poker.url)));
    clients[0].send({ type: 'create_room', seatCount: stacks.length, botCount: 0 });
    const host = await clients[0].waitFor(message => message.type === 'room_joined');
    const ids = [host.playerId];
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: host.code });
      ids.push((await client.waitFor(message => message.type === 'room_joined')).playerId);
    }
    clients[0].send({ type: 'start_game' });
    await clients[0].waitFor(message => message.type === 'game_state');
    const caller = stacks.length === 2 ? 0 : 1;
    let after = clients[caller].messages.length;
    if (stacks.length === 3) {
      assert.equal(clients[0].latestState().currentBet, 10);
      assert.equal(clients[0].latestState().lastRaiseSize, 10);
      clients[0].send({ type: 'player_action', action: 'fold' });
    } else { after = 0; }
    const decision = (await clients[caller].waitFor(message => message.type === 'game_state' && message.state.canHumanAct, after)).state;
    assert.equal(decision.currentBet, 7);
    assert.equal(decision.amountToCall, 2, 'wire Call amount equals actual opposing commitment');
    assert.deepEqual(decision.humanValidActions, ['fold', 'call']);
    after = clients[caller].messages.length;
    clients[caller].send({ type: 'player_action', action: 'call' });
    const called = (await clients[caller].waitFor(message => message.type === 'game_state' && message.state.pot === 14, after)).state;
    assert.equal(called.players.find((player: any) => player.id === ids[caller]).chips, 93, 'authority deducts exactly 2');
    const settled = await Promise.all(clients.map(async client => (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state));
    for (const state of settled) {
      assert.deepEqual(state.showdownSummary.pots.map((pot: any) => pot.amount), [14]);
      assert.equal(state.showdownSummary.pots.some((pot: any) => pot.isUncalled), false);
      assert.equal(state.players.reduce((sum: number, player: any) => sum + player.chips, 0), stacks.length === 2 ? 107 : 207);
    }
    assert.deepEqual(settled[0].players.map((player: any) => player.chips), settled[1].players.map((player: any) => player.chips));
    console.log(`PASS real WS ${stacks.join('/')}: ${stacks.length === 3 ? 'after funded opponent folds, ' : ''}Call 2 deducts 2 and contests 14 without return`);
  } finally { await poker.close(); }
}

for (const stacks of [[100, 5], [100, 3], [100, 100, 3]]) {
  const poker = await startWsGame({ initialChips: stacks, stageTransitionDelayMs: 5 });
  try {
    const clients = await Promise.all(stacks.map(() => GameClient.connect(poker.url)));
    clients[0].send({ type: 'create_room', seatCount: stacks.length, botCount: 0 });
    const host = await clients[0].waitFor(message => message.type === 'room_joined');
    for (const client of clients.slice(1)) {
      client.send({ type: 'join_room', code: host.code });
      await client.waitFor(message => message.type === 'room_joined');
    }
    clients[0].send({ type: 'start_game' });
    const initial = (await clients[0].waitFor(message => message.type === 'game_state')).state;
    assert.equal(initial.currentBet, stacks.length === 3 ? 10 : stacks[1], 'effective target retains nominal BB only while two funded players remain');
    if (stacks.length === 3) {
      assert.equal(initial.amountToCall, 10);
      assert.equal(initial.canHumanAct, true, 'two funded players must respond to nominal BB');
    } else {
      assert.equal(initial.canHumanAct, false, 'covered all-in blind creates no artificial call');
      assert.deepEqual(initial.humanValidActions, []);
      const results = await Promise.all(clients.map(async client =>
        (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state));
      for (const result of results) {
        assert.equal(result.communityCards.length, 5);
        assert.deepEqual(result.showdownSummary.pots.map((pot: any) => pot.amount), stacks[1] === 5 ? [10] : [6, 2]);
        assert.equal(result.players.reduce((sum: number, player: any) => sum + player.chips, 0), 100 + stacks[1]);
      }
      assert.deepEqual(results[0].players.map((player: any) => player.chips), results[1].players.map((player: any) => player.chips));
    }
    console.log(`PASS real WS ${stacks.join('/')}: actual short-blind coverage and nominal multiway bring-in`);
  } finally { await poker.close(); }
}
