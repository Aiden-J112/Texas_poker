import assert from 'node:assert/strict';
import { GameStateManager } from '../services/GameStateManager';

const game = new GameStateManager({ blinds: { small: 5, big: 10 } });
for (const [id, chips] of [1000, 7, 1000].entries()) {
  game.addPlayer({ id, name: String(id), chips });
}
assert.equal(game.startGame(), true);
assert.equal(game.getCurrentPlayer()?.id, 0);
assert.equal(game.raise(0, 1).success, false);
assert.equal(game.call(0).success, true);
game.nextPlayer();
assert.equal(game.getCurrentPlayer()?.id, 1);
assert.equal(game.call(1).success, true);

assert.deepEqual(game.getSnapshot().publicHand?.actions, [
  { stage: 'betting', playerId: 0, action: 'call', amount: 10, totalTo: 10, previousBet: 10, previousContribution: 0, minRaiseSize: 10, previousPot: 15, allIn: false },
  { stage: 'betting', playerId: 1, action: 'call', amount: 2, totalTo: 7, previousBet: 10, previousContribution: 5, minRaiseSize: 10, previousPot: 25, allIn: true }
]);
game.forceShowdown();
game.settlePayouts([{ playerId: 0, amount: game.getPot() }]);
assert.equal(game.startGame(), true);
assert.deepEqual(game.getSnapshot().publicHand?.actions, []);
