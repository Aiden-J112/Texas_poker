import assert from 'node:assert/strict';
import { settleBenchmarkHand } from '../scripts/bot-benchmark-table';
import { GameStateManager } from '../src/app/services/GameStateManager';

// A-K suited takes the main pot, Q-J suited takes the side pot, and T-9 suited
// receives the unmatched 60 back. The fixed shuffle puts four spades on board.
const game = new GameStateManager({ blinds: { small: 5, big: 10 } });
for (const [id, chips] of [20, 40, 100].entries()) {
  assert.equal(game.addPlayer({ id, chips, name: `Seat ${id}`, isAI: true }), true);
}
game.setDealer(1);
const originalRandom = Math.random;
try {
  Math.random = () => 0.999999;
  assert.equal(game.startGame(), true);
} finally {
  Math.random = originalRandom;
}
assert.equal(game.getCurrentPlayer()?.id, 2);
assert.equal(game.raise(2, 90).success, true);
game.nextPlayer();
assert.equal(game.call(0).success, true);
game.nextPlayer();
assert.equal(game.call(1).success, true);
while (game.getState() !== 'showdown') {
  assert.equal(game.isBettingRoundComplete(), true);
  game.nextState();
}
settleBenchmarkHand(game);
assert.deepEqual(game.getPlayers().map(player => player.chips), [60, 40, 60]);
assert.equal(game.getPot(), 0);

console.log('✓ Bot 对照使用主池、边池和未跟注返还结算固定三人手牌');
