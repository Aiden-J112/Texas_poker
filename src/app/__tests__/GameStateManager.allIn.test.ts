import assert from 'node:assert/strict';
import { GameStateManager } from '../services/GameStateManager';

const game = new GameStateManager();
game.addPlayer({ id: 0, name: 'A', chips: 100 });
game.addPlayer({ id: 1, name: 'B', chips: 100 });
assert.equal(game.startGame(), true);
assert.equal(game.raise(0, 90).success, true);
assert.equal(game.isBettingRoundComplete(), false, 'B must respond to the all-in before the street advances');
assert.equal(game.getCommunityCards().length, 0);
assert.deepEqual(game.getValidActions(1), ['fold', 'call']);
assert.equal(game.call(1).success, true);
assert.equal(game.isBettingRoundComplete(), true);
console.log('PASS: all-in waits for an outstanding call');

const coveringPlayer = new GameStateManager();
coveringPlayer.addPlayer({ id: 0, name: 'A', chips: 100 });
coveringPlayer.addPlayer({ id: 1, name: 'B', chips: 200 });
coveringPlayer.startGame();
coveringPlayer.raise(0, 90);
assert.deepEqual(coveringPlayer.getValidActions(1), ['fold', 'call'], 'no opponent can respond to a raise');
const beforeIllegalRaise = coveringPlayer.getSnapshot();
assert.equal(coveringPlayer.raise(1, 10).success, false);
assert.deepEqual(coveringPlayer.getSnapshot(), beforeIllegalRaise);
assert.equal(coveringPlayer.placeBet(1, 100).success, false, 'the public bet entry cannot bypass the no-opponent raise restriction');
assert.deepEqual(coveringPlayer.getSnapshot(), beforeIllegalRaise);
assert.equal(coveringPlayer.call(1).success, true);
assert.equal(coveringPlayer.isBettingRoundComplete(), true, 'the sole covering player need not check every street');
console.log('PASS: a covering player cannot raise into all-in opponents');
