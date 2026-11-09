import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import { encodeTalibusDecision, getTalibusDistribution } from '../../src/app/ai/talibus/policy';
import type { Card, GameStage, GameStateSnapshot, PublicHandAction } from '../../src/app/types/gameTypes';

type Fixture = {
  turn: number;
  actor: number;
  street: string;
  hole: string[];
  board: string[];
  players: Array<{
    stack: number;
    folded: boolean;
    totalContribution: number;
    streetContribution: number;
  }>;
  history: Array<{
    actor: number;
    street: string;
    paid: number;
    streetTotal: number;
    potBefore: number;
    betBefore: number;
    action: string;
  }>;
  input: Array<[number, number]>;
  mask: number[];
  output: number[];
  options: Array<{ slot: number; action: string; total: number; probability: number }>;
};

const stages: Record<string, GameStage> = { Preflop: 'betting', Flop: 'flop', Turn: 'turn', River: 'river' };
const ranks = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const symbols = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function parseCard(raw: string): Card {
  const [rank, suit] = raw.split(':');
  return { rank: symbols[ranks.indexOf(rank)], suit: suit.toLowerCase() };
}

function actionType(action: string): PublicHandAction['action'] {
  switch (action) {
    case 'Fold': return 'fold';
    case 'Check': return 'check';
    case 'Call': return 'call';
    default:
      assert.match(action, /^(RaiseTo|Bet)\(/);
      return 'raise';
  }
}

const fixtures: Fixture[] = JSON.parse(await readFile(new URL('./upstream-6max.json', import.meta.url), 'utf8'));
assert.deepEqual([...new Set(fixtures.map(fixture => fixture.street))], ['Preflop', 'Flop', 'Turn', 'River']);

env.wasm.numThreads = 1;
const model = await readFile(new URL('../../public/talibus/strategy_shared_best_ring.onnx', import.meta.url));
assert.equal(createHash('sha256').update(model).digest('hex'), 'b3473f08c0dda9611babaa14f646b2ec5bb0d28b225fc10f599a45b472842af2');
const start = performance.now();
const session = await InferenceSession.create(model, { executionProviders: ['wasm'] });
const coldLoadMs = performance.now() - start;

try {
  for (const fixture of fixtures) {
    const stage = stages[fixture.street];
    const currentBet = Math.max(...fixture.players.map(player => player.streetContribution));
    let lastRaiseSize = 20;
    let previousStreet = 'Preflop';
    const actions: PublicHandAction[] = fixture.history.map(event => {
      if (event.street !== previousStreet) lastRaiseSize = 20;
      previousStreet = event.street;
      const action = actionType(event.action);
      const record: PublicHandAction = {
        stage: stages[event.street],
        playerId: event.actor,
        action,
        amount: event.paid,
        totalTo: event.streetTotal,
        previousBet: event.betBefore,
        previousContribution: event.streetTotal - event.paid,
        previousPot: event.potBefore,
        minRaiseSize: lastRaiseSize,
        allIn: false
      };
      if (action === 'raise') lastRaiseSize = Math.max(20, event.streetTotal - event.betBefore);
      return record;
    });
    if (fixture.street !== previousStreet) lastRaiseSize = 20;

    const snapshot: GameStateSnapshot = {
      state: stage,
      players: fixture.players.map((player, index) => ({
        id: index,
        name: String(index),
        chips: player.stack,
        cards: index === fixture.actor ? fixture.hole.map(parseCard) : [],
        inGame: true,
        chipsInPot: player.streetContribution,
        isActive: !player.folded,
        hasActed: false,
        isDealer: index === 5
      })),
      communityCards: fixture.board.map(parseCard),
      pot: fixture.players.reduce((sum, player) => sum + player.totalContribution, 0),
      currentBet,
      lastRaiseSize,
      currentPlayerIndex: fixture.actor,
      blinds: { small: 10, big: 20 },
      round: 1,
      publicHand: {
        startingStack: 2000,
        seats: fixture.players.map((player, playerId) => ({ playerId, totalContribution: player.totalContribution })),
        actions
      }
    };
    const valid = [...new Set(fixture.options.map(option => actionType(option.action)))];
    const decision = encodeTalibusDecision(snapshot, fixture.actor, valid);
    const label = `${fixture.street} decision ${fixture.turn}`;
    assert.ok(decision, label);
    const { input, actions: moves } = decision;
    const expectedFeatures = new Float32Array(510);
    for (const [index, value] of fixture.input) expectedFeatures[index] = value;
    assert.deepEqual(input.features, expectedFeatures, label);
    assert.deepEqual(Array.from(input.actionMask), fixture.mask, label);

    const result = await session.run({
      input: new Tensor('float32', input.features, [1, 510]),
      action_mask: new Tensor('float32', input.actionMask, [1, 13])
    });
    const output = result.output.data;
    assert.ok(output instanceof Float32Array);
    assert.equal(output.length, fixture.output.length);
    output.forEach((probability, slot) => {
      assert.ok(Math.abs(probability - fixture.output[slot]) < 1e-5, `${label}, slot ${slot}: ${probability}`);
    });
    const distribution = getTalibusDistribution(output, moves);
    assert.ok(distribution, label);
    assert.equal(distribution.length, fixture.options.length, label);
    fixture.options.forEach((option, index) => {
      const action = actionType(option.action);
      const amount = action === 'raise' ? option.total - currentBet : 0;
      assert.deepEqual(moves.get(option.slot), { action, amount }, label);
      assert.ok(Math.abs(distribution[index].probability - option.probability) < 1e-5, label);
    });
  }
} finally {
  await session.release();
}
console.log(`PASS ${fixtures.length} upstream Talibus decisions across four streets, ONNX/WASM cold load ${coldLoadMs.toFixed(1)} ms`);
