import test from 'node:test';
import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';
import { GameStateManager } from '../src/app/services/GameStateManager';
import { computeShowdownSettlement, settleShowdownHand } from '../src/app/services/showdownSettlement';
import { card, defaultBurns, fixedMathRandom, realDeckOrder } from './helpers/talibusPlusFixtures';

const HERO = [card('A', 'spades'), card('K', 'diamonds')] as const;
const SMALL_BLIND = [card('2', 'clubs'), card('3', 'clubs')] as const;
const VILLAIN = [card('A', 'hearts'), card('K', 'clubs')] as const;
const BOARD = [
  card('9', 'spades'),
  card('8', 'hearts'),
  card('7', 'diamonds'),
  card('5', 'clubs'),
  card('3', 'spades')
] as const;

/**
 * 三人桌、小盲弃牌后两人平分底池：底池 25，按座位顺序 13/12 分配，
 * 余数落到座位 0，用来验证 adapter 与 settleShowdownHand 的平分余数一致。
 */
function buildOddSplitShowdown(): GameStateManager {
  const game = new GameStateManager();
  [0, 1, 2].forEach(id => {
    assert.equal(game.addPlayer({ id, name: `p${id}`, chips: 1000 }), true);
  });
  game.setDealer(2);
  assert.equal(fixedMathRandom(() => game.startGame()), true);
  const burns = defaultBurns([...HERO, ...SMALL_BLIND, ...VILLAIN, ...BOARD]);
  const table = game.createSimulationCopy({
    holeCards: new Map([
      [0, [...HERO]],
      [1, [...SMALL_BLIND]],
      [2, [...VILLAIN]]
    ]),
    deck: realDeckOrder(BOARD, burns)
  });

  assert.equal(table.getCurrentPlayer()?.id, 0);
  assert.equal(table.call(0).success, true);
  table.nextPlayer();
  assert.equal(table.fold(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(2).success, true);
  table.nextState();

  for (let street = 0; street < 3; street++) {
    assert.equal(table.getCurrentPlayer()?.id, 2);
    assert.equal(table.check(2).success, true);
    table.nextPlayer();
    assert.equal(table.check(0).success, true);
    table.nextState();
  }

  assert.equal(table.getState(), 'showdown');
  assert.equal(table.getPot(), 25);
  return table;
}

test('单机 adapter 与 settleShowdownHand 在同一平分余数局面 payouts 完全一致', () => {
  const expectedTable = buildOddSplitShowdown();
  const settlement = computeShowdownSettlement(expectedTable);
  assert.ok(settlement);
  assert.equal(settlement.totalPot, 25);
  assert.deepEqual(settlement.payouts, [
    { playerId: 0, amount: 13 },
    { playerId: 2, amount: 12 }
  ]);

  const settledTable = buildOddSplitShowdown();
  const chipsBefore = new Map(settledTable.getPlayers().map(player => [player.id, player.chips]));
  settleShowdownHand(settledTable);
  assert.equal(settledTable.getPot(), 0);
  assert.deepEqual(
    settledTable.getPlayers()
      .filter(player => player.id !== 1)
      .map(player => ({ playerId: player.id, amount: player.chips - (chipsBefore.get(player.id) ?? 0) })),
    settlement.payouts
  );
  assert.equal(settledTable.getPlayers().reduce((sum, player) => sum + player.chips, 0), 3000);

  const adapter = new SimpleGameAdapter();
  const internal = adapter as unknown as {
    gameStateManager: GameStateManager;
    showdownSummary: unknown;
    resolvedShowdownHandCounter: number;
  };
  internal.gameStateManager = buildOddSplitShowdown();
  internal.showdownSummary = null;
  internal.resolvedShowdownHandCounter = -1;
  const state = adapter.getCurrentState();
  assert.ok(state.showdownSummary);
  assert.deepEqual(state.showdownSummary!.payouts, settlement.payouts);
  assert.deepEqual(state.showdownSummary!.pots, settlement.pots);
  assert.equal(
    internal.gameStateManager.getPlayers().reduce((sum, player) => sum + player.chips, 0),
    3000
  );
  adapter.dispose();
});
