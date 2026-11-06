import assert from 'node:assert/strict';
import { GameStateManager } from '../services/GameStateManager';
import { AIDecisionService } from '../ai/engine/AIDecisionService';

const createGame = (chips: number[]) => {
  const game = new GameStateManager();
  chips.forEach((stack, id) => game.addPlayer({ id, name: `P${id}`, chips: stack }));
  assert.equal(game.startGame(), true);
  return game;
};

// Public rule seam: fixed stacks and actual actions; no private state injection.
{
  const game = createGame([1000, 150, 1000]);
  assert.equal(game.raise(0, 90).success, true); // 10 -> 100; full raise is 90
  assert.equal(game.raise(1, 50).success, true); // short all-in to 150
  assert.equal(game.call(2).success, true);
  assert.deepEqual(game.getValidActions(0), ['fold', 'call']);
  const before = game.getSnapshot();
  assert.equal(game.raise(0, 90).success, false);
  assert.deepEqual(game.getSnapshot(), before, 'rejected raise must not move chips');
  assert.equal(game.getSnapshot().lastRaiseSize, 90);
  console.log('PASS short all-in requires a response without reopening the raise');
}

{
  const game = createGame([1000, 1000, 1000]);
  game.nextState();
  assert.equal(game.getValidActions(1).includes('fold'), true, 'checking does not remove the existing right to fold');
  assert.equal(game.fold(1).success, true);
  console.log('PASS fold stays available when a check is legal');
}

{
  const game = createGame([1000, 150, 1000]);
  for (const amount of [NaN, Infinity, -Infinity, 0, -10]) {
    const before = game.getSnapshot();
    assert.equal(game.raise(0, amount).success, false, `reject invalid raise ${amount}`);
    assert.deepEqual(game.getSnapshot(), before);
    assert.equal(game.placeBet(0, amount).success, false, `reject invalid bet ${amount}`);
    assert.deepEqual(game.getSnapshot(), before);
  }
  game.raise(0, 90);
  game.raise(1, 50);
  game.call(2);
  const before = game.getSnapshot();
  assert.equal(game.placeBet(0, 140).success, false, 'public bet cannot bypass raise rights');
  assert.deepEqual(game.getSnapshot(), before);
  console.log('PASS invalid values and direct bet bypass leave the complete snapshot unchanged');
}

for (const [stack, reopened] of [[9, false], [10, true]] as const) {
  const game = createGame([1000, 1000, 16, stack, 1000]);
  game.nextState();
  game.check(1);
  game.raise(2, 6);
  game.raise(3, stack - 6);
  assert.equal(game.getValidActions(1).includes('raise'), reopened);
  assert.equal(game.getSnapshot().lastRaiseSize, 10);
  console.log(`PASS checked-player cumulative opening bets ${reopened ? 'meet' : 'miss'} BB threshold`);
}

{
  const game = createGame([1000, 150, 1000, 190, 1000]);
  game.raise(0, 90);
  game.raise(1, 50);
  game.call(2);
  game.raise(3, 40);
  game.call(4);
  assert.equal(game.getValidActions(0).includes('raise'), true);
  assert.deepEqual(game.getValidActions(2), ['fold', 'call'], 'the later caller has a distinct baseline at 150');
  console.log('PASS cumulative reopening is computed per player from the latest completed action');
}

{
  const game = createGame([1000, 1000, 16, 1000]);
  game.nextState(); // BB paid by player 2, leaving 6 for the opening all-in
  assert.equal(game.check(1).success, true);
  assert.equal(game.raise(2, 6).success, true);
  assert.equal(game.getCurrentBet(), 6);
  assert.equal(game.getSnapshot().lastRaiseSize, 10);
  assert.deepEqual(game.getValidActions(1), ['fold', 'call']);
  const before = game.getSnapshot();
  assert.equal(game.raise(1, 10).success, false);
  assert.deepEqual(game.getSnapshot(), before);
  assert.equal(game.getValidActions(3).includes('raise'), true);
  assert.equal(game.raise(3, 9).success, false, 'minimum full total is 6 + BB 10 = 16');
  assert.equal(game.raise(3, 10).success, true);
  assert.equal(game.getCurrentBet(), 16);
  assert.equal(game.getValidActions(1).includes('raise'), true);
  console.log('PASS short opening all-in preserves checked-player restriction and unacted minimum');
}

{
  const game = createGame([1000, 150, 1000]);
  game.raise(0, 90);
  game.raise(1, 50);
  game.call(2);
  assert.equal(game.call(0).success, true);
  assert.equal(game.isBettingRoundComplete(), true);
  game.nextState();
  assert.equal(game.getState(), 'flop');
  assert.deepEqual(game.getPotBreakdown(), [{ amount: 450, eligiblePlayerIds: [0, 1, 2] }]);
  assert.equal(game.getValidActions(2).includes('raise'), true);
  assert.equal(game.raise(2, 10).success, true);
  assert.equal(game.getValidActions(0).includes('raise'), true);
  assert.equal(game.call(0).success, true);
  assert.deepEqual(game.getPotBreakdown(), [
    { amount: 450, eligiblePlayerIds: [0, 1, 2] },
    { amount: 20, eligiblePlayerIds: [0, 2] }
  ]);
  console.log('PASS next street restores rights and permits a side pot excluding the all-in player');
}

for (const [thirdStack, reopened] of [[189, false], [190, true]] as const) {
  const game = createGame([1000, 150, thirdStack, 1000]);
  assert.equal(game.raise(0, 90).success, true);
  assert.equal(game.raise(1, 50).success, true);
  assert.equal(game.raise(2, thirdStack - 150).success, true);
  assert.equal(game.call(3).success, true); // retain an opponent with chips
  assert.equal(game.getValidActions(0).includes('raise'), reopened);
  assert.equal(game.getSnapshot().lastRaiseSize, 90);
  assert.equal(game.raise(0, 90).success, reopened);
  console.log(`PASS cumulative short all-ins ${reopened ? 'meet' : 'miss'} the full raise threshold`);
}

{
  const game = createGame([1000, 150, 1000]);
  game.raise(0, 90);
  game.raise(1, 50);
  game.call(2);
  const validActions = game.getValidActions(0);
  for (const profile of ['simple', 'jax'] as const) {
    const decision = AIDecisionService.fromProfile(profile).decideAction(game.getSnapshot(), 0, validActions);
    assert.equal(validActions.includes(decision.action), true);
    assert.deepEqual(decision.insights.strategy.validActions, validActions,
      `${profile} displayed legal actions must reflect the rule authority`);
  }
  console.log('PASS simple and jax obey and display only the current legal actions');
}

{
  const game = createGame([1000, 150, 1000]);
  assert.equal(game.raise(0, 90).success, true);
  assert.equal(game.raise(1, 50).success, true);
  assert.equal(game.getValidActions(2).includes('raise'), true, 'unacted player keeps raise rights');
  const before = game.getSnapshot();
  assert.equal(game.raise(2, 89).success, false, 'short all-in does not lower the full raise of 90');
  assert.deepEqual(game.getSnapshot(), before);
  assert.equal(game.raise(2, 90).success, true); // 150 -> 240
  assert.equal(game.getValidActions(0).includes('raise'), true);
  console.log('PASS full raise by unacted player reopens the original raiser');
}
