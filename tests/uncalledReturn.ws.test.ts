import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GameClient, startWsGame } from './helpers/wsGame';
import { getShowdownDisplayWinnerIds } from '../src/app/utils/showdownUtils';

for (const response of ['call', 'fold']) {
  await test(`real WS returns departed BB's uncalled 3 after SB ${response}`, async () => {
    const poker = await startWsGame({ initialChips: [7, 100, 100], stageTransitionDelayMs: 10 });
    try {
      const clients = await Promise.all([0, 1, 2].map(() => GameClient.connect(poker.url)));
      clients[0].send({ type: 'create_room', seatCount: 3, botCount: 0 });
      const host = await clients[0].waitFor(message => message.type === 'room_joined');
      const ids = [host.playerId];
      const memberships = [host.membershipId];
      for (const client of clients.slice(1)) {
        client.send({ type: 'join_room', code: host.code });
        const joined = await client.waitFor(message => message.type === 'room_joined');
        ids.push(joined.playerId);
        memberships.push(joined.membershipId);
      }
      const originalRandom = Math.random;
      try {
        Math.random = () => 0.999999;
        clients[0].send({ type: 'start_game' });
        await clients[0].waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
      } finally { Math.random = originalRandom; }
      clients[0].send({ type: 'player_action', action: 'call' });
      await clients[1].waitFor(message => message.type === 'game_state' && message.state.canHumanAct);
      const beforeLeave = clients[1].messages.length;
      clients[2].send({ type: 'leave_room', membershipId: memberships[2] });
      const decision = (await clients[1].waitFor(message => message.type === 'game_state' && message.state.amountToCall === 2, beforeLeave)).state;
      assert.equal(decision.canHumanAct, true);
      assert.equal(decision.players[2].isActive, false);
      clients[1].send({ type: 'player_action', action: response });
      const results = await Promise.all(clients.slice(0, 2).map(async client =>
        (await client.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown')).state));
      for (const result of results) {
        const summary = result.showdownSummary;
        const returned = summary.pots.find((pot: any) => pot.isUncalled);
        assert.equal(returned.amount, 3);
        assert.deepEqual(returned.winnerIds, [ids[2]], 'uncalled layer returns to original contributor even after leaving');
        assert.equal(result.players[2].chips, 93, 'departed seat retains its 90 unspent plus 3 returned');
        assert.equal(result.pot, 0, 'settlement leaves no stranded chips');
        assert.equal(summary.totalPot, response === 'call' ? 24 : 22);
        assert.equal(summary.payouts.reduce((sum: number, payout: any) => sum + payout.amount, 0), summary.totalPot);
        assert.equal(result.players.reduce((sum: number, player: any) => sum + player.chips, 0), 207);
        assert.equal(result.canStartHand, true);
        assert.equal(getShowdownDisplayWinnerIds(summary.pots, summary.payouts).includes(ids[2]), false, 'return recipient is not a displayed winner');
        if (response === 'fold') {
          assert.equal(result.showdownWinnerId, ids[0]);
          assert.deepEqual(getShowdownDisplayWinnerIds(summary.pots, summary.payouts), [ids[0]]);
        }
        assert.equal(summary.handResults.some((hand: any) => hand.playerId === ids[2] && hand.isWinner), false);
      }
      assert.deepEqual(results[0].showdownSummary, results[1].showdownSummary);
      const stable = clients[0].latestState();
      const after = clients[0].messages.length;
      clients[0].send({ type: 'player_action', action: 'call' });
      await clients[0].waitFor(message => message.type === 'error', after);
      assert.deepEqual(clients[0].latestState(), stable, 'a repeated action preserves payouts and result');
      clients[0].send({ type: 'start_game', handNumber: stable.handNumber });
      const next = (await clients[0].waitFor(message => message.type === 'game_state' && message.state.stage === 'pre-flop', after)).state;
      assert.deepEqual(next.players.map((player: any) => player.id), ids.slice(0, 2));
      assert.equal(next.players[0].chips + next.players[1].chips + next.pot, 114, 'only the remaining stacks enter the next hand');
    } finally { await poker.close(); }
  });
}
