import assert from 'node:assert/strict';
import { GameClient, startWsGame } from './helpers/wsGame';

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
    assert.equal(initial.currentBet, 10, 'nominal BB remains the table bring-in');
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
