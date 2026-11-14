import assert from 'node:assert/strict';
import { GameStateManager } from '../../src/app/services/GameStateManager';
import { deck as fullDeck } from '../../src/app/ai/evaluation/opponentRange';
import type {
  TalibusInference,
  TalibusSearchConfig,
  TalibusSearchResult,
  TalibusWorldSampler
} from '../../src/app/ai/talibus/search';
import type { Card } from '../../src/app/types/gameTypes';

export const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
export const cardKey = (value: Card) => `${value.rank}:${value.suit}`;

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export function fixedMathRandom<T>(fn: () => T): T {
  const original = Math.random;
  Math.random = () => 0.999999;
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

export function defaultBurns(cards: readonly Card[]): [Card, Card, Card] {
  const used = new Set(cards.map(cardKey));
  const free = fullDeck.filter(value => !used.has(cardKey(value)));
  return [free[0], free[1], free[2]];
}

export function realDeckOrder(board: readonly Card[], burns: readonly Card[]): Card[] {
  return [burns[0], board[0], board[1], board[2], burns[1], board[3], burns[2], board[4]];
}

export const fastConfig: Partial<TalibusSearchConfig> = {
  rounds: 8,
  minSamples: 4,
  batchSize: 2,
  advantageThreshold: 1,
  batchWinRatio: 0.6,
  timeLimitMs: 10_000
};

export const HERO: [Card, Card] = [card('A', 'spades'), card('K', 'spades')];
export const VILLAIN: [Card, Card] = [card('Q', 'spades'), card('J', 'spades')];
export const BOARD: [Card, Card, Card, Card, Card] = [
  card('9', 'spades'), card('8', 'spades'), card('7', 'spades'),
  card('5', 'spades'), card('3', 'spades')
];
export const WORLD_VILLAIN: [Card, Card] = [card('A', 'diamonds'), card('K', 'diamonds')];

export type Street = 'preflop' | 'flop' | 'turn' | 'river';

export const futureDealCount: Record<Street, number> = {
  preflop: 8,
  flop: 4,
  turn: 2,
  river: 0
};

/** 生成只含未见牌的假想牌堆，长度恰好等于当前街还需要发出的牌数。 */
export function worldDeck(street: Street, excluded: readonly Card[]): Card[] {
  const used = new Set(excluded.map(cardKey));
  return fullDeck.filter(value => !used.has(cardKey(value))).slice(0, futureDealCount[street]);
}

export function fixedWorld(
  holeCards: ReadonlyMap<number, readonly Card[]>,
  deck: readonly Card[]
): TalibusWorldSampler {
  return () => ({ holeCards, deck });
}

interface HeadsUpOptions {
  street: Street;
  hero: readonly [Card, Card];
  villain: readonly [Card, Card];
  board: readonly [Card, Card, Card, Card, Card];
  burns?: readonly [Card, Card, Card];
  stacks?: readonly [number, number];
  riverAction?: 'bet' | 'check';
  riverBet?: number;
}

/** 固定牌序的两人桌；创建后按 street 打到目标街，并让玩家 0 成为当前行动者。 */
export function buildHeadsUpTable(options: HeadsUpOptions): GameStateManager {
  const stacks = options.stacks ?? [1000, 1000];
  const burns = options.burns ?? defaultBurns([...options.hero, ...options.villain, ...options.board]);
  const game = new GameStateManager();
  assert.equal(game.addPlayer({ id: 0, name: 'hero', chips: stacks[0] }), true);
  assert.equal(game.addPlayer({ id: 1, name: 'villain', chips: stacks[1] }), true);
  assert.equal(fixedMathRandom(() => game.startGame()), true);
  const table = game.createSimulationCopy({
    holeCards: new Map([[0, options.hero], [1, options.villain]]),
    deck: realDeckOrder(options.board, burns)
  });

  if (options.street === 'preflop') {
    assert.equal(table.call(0).success, true);
    table.nextPlayer();
    assert.equal(table.raise(1, 20).success, true);
    table.nextPlayer();
    return table;
  }

  assert.equal(table.call(0).success, true);
  table.nextPlayer();
  assert.equal(table.check(1).success, true);
  table.nextState();

  if (options.street === 'flop') {
    assert.equal(table.check(1).success, true);
    table.nextPlayer();
    return table;
  }

  assert.equal(table.check(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(0).success, true);
  table.nextState();

  if (options.street === 'turn') {
    assert.equal(table.check(1).success, true);
    table.nextPlayer();
    return table;
  }

  assert.equal(table.check(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(0).success, true);
  table.nextState();

  if (options.riverAction === 'check') {
    assert.equal(table.check(1).success, true);
    table.nextPlayer();
  } else {
    assert.equal(table.raise(1, options.riverBet ?? 60).success, true);
    table.nextPlayer();
  }
  return table;
}

export const SHORT_ALL_IN_BOARD: [Card, Card, Card, Card, Card] = [
  card('K', 'clubs'), card('K', 'diamonds'), card('7', 'spades'),
  card('4', 'hearts'), card('2', 'clubs')
];

/**
 * 四人桌：p1、p2 短码翻前全下，p3 河牌下注，p0 面对 100。
 * 结算期望：p1 拿主池，p3 拿边池，p0 跟注损失 100。
 */
export function buildFourWayShortAllInTable(): GameStateManager {
  const holes: [Card, Card][] = [
    [card('A', 'spades'), card('Q', 'diamonds')],
    [card('K', 'hearts'), card('Q', 'clubs')],
    [card('7', 'hearts'), card('6', 'hearts')],
    [card('K', 'spades'), card('J', 'clubs')]
  ];
  const stacks = [1000, 10, 10, 1000];
  const burns = defaultBurns([...holes.flat(), ...SHORT_ALL_IN_BOARD]);
  const game = new GameStateManager();
  stacks.forEach((chips, id) => {
    assert.equal(game.addPlayer({ id, name: `p${id}`, chips }), true);
  });
  assert.equal(fixedMathRandom(() => game.startGame()), true);
  const table = game.createSimulationCopy({
    holeCards: new Map(holes.map((hole, id) => [id, hole])),
    deck: realDeckOrder(SHORT_ALL_IN_BOARD, burns)
  });

  assert.equal(table.call(3).success, true);
  table.nextPlayer();
  assert.equal(table.call(0).success, true);
  table.nextPlayer();
  assert.equal(table.call(1).success, true);
  assert.equal(table.isBettingRoundComplete(), true);
  table.nextState();

  assert.equal(table.check(3).success, true);
  table.nextPlayer();
  assert.equal(table.check(0).success, true);
  table.nextState();

  assert.equal(table.check(3).success, true);
  table.nextPlayer();
  assert.equal(table.check(0).success, true);
  table.nextState();

  assert.equal(table.raise(3, 100).success, true);
  table.nextPlayer();
  assert.equal(table.getCurrentPlayer()?.id, 0);
  return table;
}

export function shortAllInWorld(): TalibusWorldSampler {
  return fixedWorld(new Map<number, readonly Card[]>([
    [1, [card('K', 'hearts'), card('Q', 'clubs')]],
    [2, [card('7', 'hearts'), card('6', 'hearts')]],
    [3, [card('K', 'spades'), card('J', 'clubs')]]
  ]), []);
}

export interface InferenceLogEntry {
  heroCards: number;
  boardCards: number;
}

/** 记录每次推理可见的底牌/公共牌数量，并始终选择最小合法的被动动作。 */
export function privacyInfer(log: InferenceLogEntry[] = []): TalibusInference {
  return async input => {
    let heroCards = 0;
    let boardCards = 0;
    for (let index = 0; index < 52; index++) if (input.features[index]) heroCards++;
    for (let index = 52; index < 104; index++) if (input.features[index]) boardCards++;
    log.push({ heroCards, boardCards });
    const values = new Float32Array(13);
    values[input.actionMask[1] ? 1 : input.actionMask[2] ? 2 : 0] = 1;
    return values;
  };
}

export function passiveInfer(): TalibusInference {
  return privacyInfer([]);
}

/** 面对下注时弃牌，其余情况过牌。 */
export function foldInfer(): TalibusInference {
  return async input => {
    const values = new Float32Array(13);
    values[!input.actionMask[1] && input.actionMask[0] ? 0 : input.actionMask[1] ? 1 : 2] = 1;
    return values;
  };
}

/** 只要还能加注就选最小加注档，制造接近行动上限的长分支。 */
export function aggressiveInfer(): TalibusInference {
  return async input => {
    const values = new Float32Array(13);
    let slot = -1;
    for (let index = 3; index < input.actionMask.length; index++) {
      if (input.actionMask[index]) {
        slot = index;
        break;
      }
    }
    if (slot < 0) slot = input.actionMask[2] ? 2 : input.actionMask[1] ? 1 : 0;
    values[slot] = 1;
    return values;
  };
}

export function fixedInfer(slots: Record<number, number> = { 0: 1 }): TalibusInference {
  return async () => {
    const values = new Float32Array(13);
    for (const [slot, probability] of Object.entries(slots)) values[Number(slot)] = probability;
    return values;
  };
}

export function foldDistribution(): Float32Array {
  const values = new Float32Array(13);
  values[0] = 1;
  return values;
}

export function pickSearchResult(result: TalibusSearchResult) {
  return {
    status: result.status,
    reason: result.reason,
    action: result.action,
    original: result.original,
    changed: result.changed,
    samples: result.samples,
    candidates: result.candidates
  };
}

export function heroChips(table: GameStateManager): number {
  return table.getPlayers().find(player => player.id === 0)?.chips ?? Number.NaN;
}
