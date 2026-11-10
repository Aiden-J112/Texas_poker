import assert from 'node:assert/strict';
import pokersolver from 'pokersolver';
import type { GameStateManager } from '../src/app/services/GameStateManager';

// Mirror createPokerServer's ranking and physical-seat odd chips. The real
// engine supplies eligibility, uncalled layers, and chip accounting.
export function settleBenchmarkHand(game: GameStateManager): void {
  const { state, communityCards } = game.getSnapshot();
  const players = game.getActiveInGamePlayers();
  assert.equal(state, 'showdown');
  assert.ok(players.length > 0);
  const hands = new Map(players.length === 1 ? [] : players.map(player => {
    assert.equal(communityCards.length, 5);
    const cards = [...player.cards, ...communityCards].map(({ rank, suit }) => `${rank === '10' ? 'T' : rank}${suit[0]}`);
    return [player.id, pokersolver.Hand.solve(cards)] as const;
  }));
  let eligibleIds = [...hands.keys()];
  const payouts = game.getPotBreakdown().flatMap(layer => {
    if (layer.isUncalled) return [{ playerId: layer.eligiblePlayerIds[0], amount: layer.amount }];
    if (players.length === 1) return [{ playerId: players[0].id, amount: layer.amount }];
    const contributors = layer.eligiblePlayerIds.filter(id => hands.has(id));
    if (contributors.length) eligibleIds = contributors;
    const winningHands = pokersolver.Hand.winners(eligibleIds.map(id => hands.get(id)!));
    const winners = players.filter(player => winningHands.includes(hands.get(player.id)!));
    assert.ok(winners.length > 0);
    const share = Math.floor(layer.amount / winners.length);
    const remainder = layer.amount % winners.length;
    return winners.map((winner, index) => ({ playerId: winner.id, amount: share + Number(index < remainder) }));
  });
  assert.equal(payouts.reduce((total, payout) => total + payout.amount, 0), game.getPot());
  game.settlePayouts(payouts);
  assert.equal(game.getPot(), 0);
}
