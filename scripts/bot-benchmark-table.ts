import assert from 'node:assert/strict';
import type { GameStateManager } from '../src/app/services/GameStateManager';
import { allocateShowdownPots, solveShowdownHand } from '../src/app/services/potPayouts';

export function settleBenchmarkHand(game: GameStateManager): void {
  const { state, communityCards, players: seats } = game.getSnapshot();
  const players = game.getActiveInGamePlayers();
  assert.equal(state, 'showdown');
  assert.ok(players.length > 0);
  const hands = new Map(players.length === 1 ? [] : players.map(player => {
    assert.equal(communityCards.length, 5);
    return [player.id, solveShowdownHand(player, communityCards)] as const;
  }));
  const layers = game.getPotBreakdown();
  const payouts = players.length === 1
    ? layers.map(layer => ({ playerId: layer.isUncalled ? layer.eligiblePlayerIds[0] : players[0].id, amount: layer.amount }))
    : [...allocateShowdownPots(layers, hands, seats.map(player => player.id)).payouts]
      .map(([playerId, amount]) => ({ playerId, amount }));
  assert.equal(payouts.reduce((total, payout) => total + payout.amount, 0), game.getPot());
  game.settlePayouts(payouts);
  assert.equal(game.getPot(), 0);
}
