import test from 'node:test';
import assert from 'node:assert/strict';
import { GameStateManager } from '../src/app/services/GameStateManager';
import { settleShowdownHand } from '../src/app/services/showdownSettlement';
import { deck as fullDeck } from '../src/app/ai/evaluation/opponentRange';
import {
  sampleTalibusWorld,
  searchTalibusAction,
  type TalibusInference,
  type TalibusSearchConfig,
  type TalibusWorldSampler
} from '../src/app/ai/talibus/search';
import { AIDecisionService } from '../src/app/ai/engine/AIDecisionService';
import {
  BOARD,
  HERO,
  VILLAIN,
  WORLD_VILLAIN,
  buildHeadsUpTable,
  passiveInfer
} from './helpers/talibusPlusFixtures';
import type { Card, GameStateSnapshot } from '../src/app/types/gameTypes';

type FixtureOptions = {
  hero: [Card, Card];
  villain: [Card, Card];
  board: [Card, Card, Card, Card, Card];
  riverBet?: number;
  stacks?: [number, number];
  burns?: [Card, Card, Card];
};

const card = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });
const cardKey = (value: Card) => `${value.rank}:${value.suit}`;

function fixedMathRandom<T>(fn: () => T): T {
  const original = Math.random;
  Math.random = () => 0.999999;
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function defaultBurns(cards: readonly Card[]): [Card, Card, Card] {
  const used = new Set(cards.map(cardKey));
  const free = fullDeck.filter(value => !used.has(cardKey(value)));
  return [free[0], free[1], free[2]];
}

/** 用注入的底牌与牌堆搭出固定河牌局面：hero 在河牌面对 villain 的下注。 */
function buildRiverTable(options: FixtureOptions): GameStateManager {
  const stacks = options.stacks ?? [1000, 1000];
  const riverBet = options.riverBet ?? 60;
  const burns = options.burns ?? defaultBurns([...options.hero, ...options.villain, ...options.board]);
  const game = new GameStateManager();
  assert.equal(game.addPlayer({ id: 0, name: 'hero', chips: stacks[0] }), true);
  assert.equal(game.addPlayer({ id: 1, name: 'villain', chips: stacks[1] }), true);
  assert.equal(fixedMathRandom(() => game.startGame()), true);

  const deck = [
    burns[0], options.board[0], options.board[1], options.board[2],
    burns[1], options.board[3],
    burns[2], options.board[4]
  ];
  const table = game.createSimulationCopy({
    holeCards: new Map([[0, options.hero], [1, options.villain]]),
    deck
  });

  assert.equal(table.call(0).success, true);
  table.nextPlayer();
  assert.equal(table.check(1).success, true);
  table.nextState();

  assert.equal(table.check(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(0).success, true);
  table.nextState();

  assert.equal(table.check(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(0).success, true);
  table.nextState();

  assert.equal(table.raise(1, riverBet).success, true);
  table.nextPlayer();
  assert.equal(table.getCurrentPlayer()?.id, 0);
  return table;
}

function finishRiverHand(table: GameStateManager, action: 'call' | 'fold'): void {
  assert.equal(action === 'call' ? table.call(0).success : table.fold(0).success, true);
  if (table.getState() === 'river') table.nextState();
  assert.equal(table.getState(), 'showdown');
}

/** 三人桌：p1 短码全下进主池，p2 在边池击败 p0。 */
function buildThreeWaySidePotTable(): GameStateManager {
  const holes: [Card, Card][] = [
    [card('A', 'spades'), card('Q', 'diamonds')],
    [card('K', 'hearts'), card('Q', 'clubs')],
    [card('K', 'spades'), card('J', 'clubs')]
  ];
  const board: [Card, Card, Card, Card, Card] = [
    card('K', 'clubs'), card('K', 'diamonds'), card('7', 'spades'),
    card('4', 'hearts'), card('2', 'clubs')
  ];
  const burns = defaultBurns([...holes.flat(), ...board]);
  const game = new GameStateManager();
  assert.equal(game.addPlayer({ id: 0, name: 'p0', chips: 1000 }), true);
  assert.equal(game.addPlayer({ id: 1, name: 'p1', chips: 110 }), true);
  assert.equal(game.addPlayer({ id: 2, name: 'p2', chips: 1000 }), true);
  assert.equal(fixedMathRandom(() => game.startGame()), true);
  const table = game.createSimulationCopy({
    holeCards: new Map([[0, holes[0]], [1, holes[1]], [2, holes[2]]]),
    deck: [
      burns[0], board[0], board[1], board[2],
      burns[1], board[3],
      burns[2], board[4]
    ]
  });

  assert.equal(table.call(0).success, true);
  table.nextPlayer();
  assert.equal(table.call(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(2).success, true);
  table.nextState();

  for (const playerId of [1, 2, 0]) {
    assert.equal(table.check(playerId).success, true);
    table.nextPlayer();
  }
  table.nextState();

  for (const playerId of [1, 2, 0]) {
    assert.equal(table.check(playerId).success, true);
    table.nextPlayer();
  }
  table.nextState();

  assert.equal(table.check(1).success, true);
  table.nextPlayer();
  assert.equal(table.check(2).success, true);
  table.nextPlayer();
  assert.equal(table.raise(0, 190).success, true);
  table.nextPlayer();
  assert.equal(table.call(1).success, true);
  table.nextPlayer();
  assert.equal(table.call(2).success, true);
  if (table.getState() === 'river') table.nextState();
  assert.equal(table.getState(), 'showdown');
  return table;
}

function heroChips(table: GameStateManager): number {
  return table.getPlayers().find(player => player.id === 0)?.chips ?? Number.NaN;
}

function villainChips(table: GameStateManager): number {
  return table.getPlayers().find(player => player.id === 1)?.chips ?? Number.NaN;
}

function fixedInfer(slots: Record<number, number> = { 0: 1 }): TalibusInference {
  return async () => {
    const values = new Float32Array(13);
    for (const [slot, probability] of Object.entries(slots)) values[Number(slot)] = probability;
    return values;
  };
}

function fixedWorld(villainCards: [Card, Card], rounds?: number[]): TalibusWorldSampler {
  return context => {
    rounds?.push(context.round);
    return { holeCards: new Map([[1, villainCards]]), deck: [] };
  };
}

const fastConfig: Partial<TalibusSearchConfig> = {
  rounds: 8,
  minSamples: 4,
  batchSize: 2,
  advantageThreshold: 1,
  batchWinRatio: 0.6,
  timeLimitMs: 10_000
};

const heroFlush: [Card, Card] = [card('A', 'spades'), card('K', 'spades')];
const boardFlush: [Card, Card, Card, Card, Card] = [
  card('9', 'spades'), card('8', 'spades'), card('7', 'spades'),
  card('5', 'spades'), card('3', 'spades')
];

test('河牌跟注获胜、弃牌、平分与未跟注返还都按真实牌桌结算', async t => {
  await t.test('跟注获胜', () => {
    const table = buildRiverTable({ hero: heroFlush, villain: [card('Q', 'spades'), card('J', 'spades')], board: boardFlush });
    assert.equal(table.getPot(), 80);
    finishRiverHand(table, 'call');
    settleShowdownHand(table);
    assert.equal(heroChips(table), 1070);
    assert.equal(villainChips(table), 930);
    assert.equal(table.getPot(), 0);
  });

  await t.test('跟注失败', () => {
    const table = buildRiverTable({
      hero: [card('2', 'hearts'), card('3', 'hearts')],
      villain: [card('A', 'spades'), card('K', 'spades')],
      board: boardFlush
    });
    finishRiverHand(table, 'call');
    settleShowdownHand(table);
    assert.equal(heroChips(table), 930);
    assert.equal(villainChips(table), 1070);
    assert.equal(table.getPot(), 0);
  });

  await t.test('平分底池', () => {
    const table = buildRiverTable({
      hero: heroFlush,
      villain: [card('A', 'diamonds'), card('K', 'diamonds')],
      board: [
        card('9', 'spades'), card('8', 'hearts'), card('7', 'diamonds'),
        card('5', 'clubs'), card('3', 'spades')
      ]
    });
    finishRiverHand(table, 'call');
    settleShowdownHand(table);
    assert.equal(heroChips(table), 1000);
    assert.equal(villainChips(table), 1000);
    assert.equal(table.getPot(), 0);
  });

  await t.test('弃牌获胜', () => {
    const table = buildRiverTable({ hero: heroFlush, villain: [card('Q', 'spades'), card('J', 'spades')], board: boardFlush });
    finishRiverHand(table, 'fold');
    settleShowdownHand(table);
    assert.equal(heroChips(table), 990);
    assert.equal(villainChips(table), 1010);
    assert.equal(table.getPot(), 0);
  });

  await t.test('未跟注部分返还下注者', () => {
    const table = buildRiverTable({
      hero: [card('2', 'clubs'), card('2', 'diamonds')],
      villain: [card('A', 'spades'), card('K', 'spades')],
      board: [
        card('9', 'hearts'), card('8', 'hearts'), card('7', 'diamonds'),
        card('5', 'clubs'), card('3', 'spades')
      ],
      riverBet: 90,
      stacks: [100, 100]
    });
    const uncalled = table.getPotBreakdown().find(layer => layer.isUncalled);
    assert.equal(uncalled?.amount, 90);
    finishRiverHand(table, 'fold');
    settleShowdownHand(table);
    assert.equal(heroChips(table), 90);
    assert.equal(villainChips(table), 110);
    assert.equal(table.getPot(), 0);
  });

  await t.test('主池与边池分别结算', () => {
    const table = buildThreeWaySidePotTable();
    settleShowdownHand(table);
    assert.equal(table.getPlayers().find(player => player.id === 0)?.chips, 800);
    assert.equal(table.getPlayers().find(player => player.id === 1)?.chips, 330);
    assert.equal(table.getPlayers().find(player => player.id === 2)?.chips, 980);
    assert.equal(table.getPot(), 0);
  });

  await t.test('重复结算不会重复发筹码', () => {
    const table = buildRiverTable({ hero: heroFlush, villain: [card('Q', 'spades'), card('J', 'spades')], board: boardFlush });
    finishRiverHand(table, 'call');
    settleShowdownHand(table);
    const once = heroChips(table);
    settleShowdownHand(table);
    assert.equal(heroChips(table), once);
  });
});

test('createSimulationCopy 深拷贝私有状态且卡牌 id 确定', () => {
  const game = new GameStateManager();
  assert.equal(game.addPlayer({ id: 0, name: 'a', chips: 1000 }), true);
  assert.equal(game.addPlayer({ id: 1, name: 'b', chips: 1000 }), true);
  assert.equal(fixedMathRandom(() => game.startGame()), true);
  const snapshotBefore = JSON.stringify(game.getSnapshot());
  const heroCards = [card('A', 'spades'), card('K', 'spades')];
  const copy = game.createSimulationCopy({
    holeCards: new Map([[0, heroCards], [1, [card('Q', 'spades'), card('J', 'spades')]]]),
    deck: [card('2', 'clubs'), card('3', 'clubs'), card('4', 'clubs'), card('5', 'clubs')]
  });
  assert.notEqual(copy, game);
  assert.ok(copy.getPlayers().find(player => player.id === 0)?.cards.every(value => value.id?.startsWith('sim-hole-')));
  assert.equal(copy.call(0).success, true);
  copy.nextPlayer();
  assert.equal(copy.check(1).success, true);
  copy.nextState();
  assert.ok(copy.getSnapshot().communityCards.every(value => value.id?.startsWith('sim-')));
  assert.equal(game.getSnapshot().communityCards.length, 0);
  assert.equal(JSON.stringify(game.getSnapshot()), snapshotBefore);
});

test('同一轮候选共用一组假想底牌，且收益按世界计算', async () => {
  const table = buildRiverTable({ hero: heroFlush, villain: [card('Q', 'spades'), card('J', 'spades')], board: boardFlush });
  const rounds: number[] = [];
  const result = await searchTalibusAction({
    snapshot: table.getSnapshot(),
    playerId: 0,
    validActions: ['fold', 'call'],
    original: { action: 'fold', amount: 0 },
    infer: fixedInfer(),
    random: seededRandom(3),
    config: fastConfig,
    sampleWorld: fixedWorld([card('2', 'diamonds'), card('2', 'clubs')], rounds)
  });
  assert.equal(result.status, 'changed');
  assert.deepEqual(result.action, { action: 'call', amount: 0 });
  assert.equal(result.samples, 8);
  assert.equal(rounds.length, 8);
  assert.deepEqual(rounds, [0, 1, 2, 3, 4, 5, 6, 7]);
  const fold = result.candidates?.find(candidate => candidate.action === 'fold');
  const call = result.candidates?.find(candidate => candidate.action === 'call');
  assert.equal(fold?.averageProfit, 0);
  assert.equal(call?.averageProfit, 80);
});

test('默认抽牌排除行动者底牌与公共牌，且未知牌无重复', () => {
  const table = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'spades'), card('J', 'spades')],
    board: boardFlush
  });
  const snapshot = table.getSnapshot();
  const excluded = new Set([...heroFlush, ...boardFlush].map(cardKey));
  for (let seed = 1; seed <= 25; seed++) {
    const world = sampleTalibusWorld({ snapshot, playerId: 0, random: seededRandom(seed) });
    assert.ok(world);
    const opponent = world.holeCards.get(1);
    assert.equal(opponent?.length, 2);
    const all = [...(opponent ?? []), ...world.deck];
    assert.equal(all.length, 45);
    assert.equal(new Set(all.map(cardKey)).size, all.length);
    assert.ok(all.every(value => !excluded.has(cardKey(value))));
  }
});

test('同公开局面与随机种子，替换真实对手底牌和余牌不改变搜索输入与结果', async () => {
  const burningA: [Card, Card, Card] = [card('2', 'clubs'), card('3', 'clubs'), card('4', 'clubs')];
  const burningB: [Card, Card, Card] = [card('6', 'clubs'), card('7', 'clubs'), card('8', 'clubs')];
  const tableA = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'spades'), card('J', 'spades')],
    board: boardFlush,
    burns: burningA
  });
  const tableB = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'hearts'), card('J', 'hearts')],
    board: boardFlush,
    burns: burningB
  });
  const run = (table: GameStateManager, seed: number) => searchTalibusAction({
    snapshot: table.getSnapshot(),
    playerId: 0,
    validActions: ['fold', 'call'],
    original: { action: 'fold', amount: 0 },
    infer: fixedInfer(),
    random: seededRandom(seed),
    config: fastConfig
  });
  const first = await run(tableA, 12345);
  const second = await run(tableA, 12345);
  const third = await run(tableB, 12345);
  const pick = (result: typeof first) => ({
    status: result.status,
    action: result.action,
    samples: result.samples,
    candidates: result.candidates
  });
  assert.deepEqual(pick(second), pick(first));
  assert.deepEqual(pick(third), pick(first));
});

/** 假想世界的可比较签名：各家底牌 + 剩余牌堆。 */
function worldSignature(world: { holeCards: Map<number, Card[]>; deck: Card[] }): string {
  const holes = [...world.holeCards.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([playerId, cards]) => `${playerId}:${cards.map(cardKey).join(',')}`)
    .join('|');
  return `${holes}#${world.deck.map(cardKey).join(',')}`;
}

test('未传世界种子时保持路线一随机契约，传入后才与调用方 random 解耦', async () => {
  const table = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'spades'), card('J', 'spades')],
    board: boardFlush
  });
  const run = async (seed: number, worldSeed?: number) => {
    const worlds: string[] = [];
    const result = await searchTalibusAction({
      snapshot: table.getSnapshot(),
      playerId: 0,
      validActions: ['fold', 'call'],
      original: { action: 'fold', amount: 0 },
      infer: fixedInfer(),
      random: seededRandom(seed),
      config: { ...fastConfig, rounds: 2 },
      worldSeed,
      onWorld: (_round, world) => worlds.push(worldSignature(world))
    });
    return { worlds, result };
  };

  // 路线一契约：不传世界种子时，假想发牌继续由调用方注入的 random 流决定。
  const legacySame = await run(1);
  const legacyRepeat = await run(1);
  const legacyOther = await run(2);
  assert.ok(legacySame.worlds.length > 0, '未传世界种子时也应当完成抽样');
  assert.deepEqual(legacyRepeat.worlds, legacySame.worlds, '同一条 random 流必须复现同一批假想世界');
  assert.notDeepEqual(legacyOther.worlds, legacySame.worlds, '路线一契约下不同 random 流必须抽出不同的假想世界');
  assert.deepEqual(legacyRepeat.result.action, legacySame.result.action);

  // 传入世界种子后：发牌只取决于局面与轮次，与调用方 random 无关（配对复核依赖这一点）。
  const seededA = await run(1, 424242);
  const seededB = await run(2, 424242);
  assert.ok(seededA.worlds.length > 0, '传入世界种子时也应当完成抽样');
  assert.deepEqual(seededB.worlds, seededA.worlds, '传入世界种子后发牌不再受调用方 random 影响');
});

test('上帝视角开关不改变搜索：快照含/不含其他座位底牌时输入、动作与收益一致', async () => {
  const table = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'spades'), card('J', 'spades')],
    board: boardFlush
  });
  const fullSnapshot = table.getSnapshot();
  const publicSnapshot: GameStateSnapshot = {
    ...fullSnapshot,
    players: fullSnapshot.players.map(player =>
      player.id === 0 ? player : { ...player, cards: [] }
    )
  };
  const worldVillain: [Card, Card] = [card('A', 'diamonds'), card('K', 'diamonds')];
  const run = async (snapshot: GameStateSnapshot) => {
    const inputs: Float32Array[] = [];
    const result = await searchTalibusAction({
      snapshot,
      playerId: 0,
      validActions: ['fold', 'call'],
      original: { action: 'fold', amount: 0 },
      infer: async input => {
        inputs.push(Float32Array.from(input.features));
        const values = new Float32Array(13);
        values[input.actionMask[2] ? 2 : 1] = 1;
        return values;
      },
      random: seededRandom(20261114),
      config: fastConfig,
      sampleWorld: () => ({ holeCards: new Map([[0, heroFlush], [1, worldVillain]]), deck: [] })
    });
    return { result, inputs };
  };

  const godView = await run(fullSnapshot);
  const publicView = await run(publicSnapshot);
  const pick = (result: typeof godView.result) => ({
    status: result.status,
    action: result.action,
    samples: result.samples,
    candidates: result.candidates
  });
  assert.deepEqual(pick(godView.result), pick(publicView.result));
  assert.deepEqual(godView.inputs, publicView.inputs);
  // 输入只编码英雄底牌（2 张）与公共牌；上帝视角的对手底牌、真实余牌都不进入特征。
  for (const features of godView.inputs) {
    const cardFeatures = features.slice(0, 104).reduce((sum, value) => sum + value, 0);
    assert.equal(cardFeatures, 2 + boardFlush.length);
  }
});

test('搜索不修改真实牌桌快照', async () => {
  const table = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'spades'), card('J', 'spades')],
    board: boardFlush
  });
  const snapshot = table.getSnapshot();
  const before = JSON.stringify(snapshot);
  const tableBefore = JSON.stringify(table.getSnapshot());
  await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions: ['fold', 'call'],
    original: { action: 'fold', amount: 0 },
    infer: fixedInfer(),
    random: seededRandom(5),
    config: fastConfig
  });
  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(JSON.stringify(table.getSnapshot()), tableBefore);
});

test('收益领先时改选，接近门槛或样本不足时保留原动作', async t => {
  const table = buildRiverTable({ hero: heroFlush, villain: [card('Q', 'spades'), card('J', 'spades')], board: boardFlush });
  await t.test('稳定领先时改选', async () => {
    const result = await searchTalibusAction({
      snapshot: table.getSnapshot(),
      playerId: 0,
      validActions: ['fold', 'call'],
      original: { action: 'fold', amount: 0 },
      infer: fixedInfer(),
      random: seededRandom(7),
      config: fastConfig,
      sampleWorld: fixedWorld([card('2', 'diamonds'), card('2', 'clubs')])
    });
    assert.equal(result.status, 'changed');
    assert.equal(result.changed, true);
    assert.equal(result.action.action, 'call');
  });

  await t.test('优势未超过门槛时保留', async () => {
    const result = await searchTalibusAction({
      snapshot: table.getSnapshot(),
      playerId: 0,
      validActions: ['fold', 'call'],
      original: { action: 'fold', amount: 0 },
      infer: fixedInfer(),
      random: seededRandom(7),
      config: { ...fastConfig, advantageThreshold: 1000 },
      sampleWorld: fixedWorld([card('2', 'diamonds'), card('2', 'clubs')])
    });
    assert.equal(result.status, 'kept');
    assert.equal(result.action.action, 'fold');
  });

  await t.test('样本不足时保留', async () => {
    const result = await searchTalibusAction({
      snapshot: table.getSnapshot(),
      playerId: 0,
      validActions: ['fold', 'call'],
      original: { action: 'fold', amount: 0 },
      infer: fixedInfer(),
      random: seededRandom(7),
      config: { ...fastConfig, rounds: 2, minSamples: 5 },
      sampleWorld: fixedWorld([card('2', 'diamonds'), card('2', 'clubs')])
    });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'insufficient-samples');
    assert.equal(result.action.action, 'fold');
    assert.equal(result.samples, 2);
  });

  await t.test('假想世界无法还原时保留', async () => {
    const result = await searchTalibusAction({
      snapshot: table.getSnapshot(),
      playerId: 0,
      validActions: ['fold', 'call'],
      original: { action: 'fold', amount: 0 },
      infer: fixedInfer(),
      random: seededRandom(7),
      config: fastConfig,
      sampleWorld: () => ({ holeCards: new Map([[1, [card('A', 'spades'), card('2', 'diamonds')]]]), deck: [] })
    });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'unsupported-state');
    assert.equal(result.action.action, 'fold');
  });
});

test('已完成足够轮次后超时：仍回退原模型动作并记为搜索未完成', async t => {
  const deck = [card('2', 'diamonds'), card('2', 'hearts')];
  const world = () => ({ holeCards: new Map([[1, WORLD_VILLAIN]]), deck });
  const config: Partial<TalibusSearchConfig> = {
    rounds: 32,
    minSamples: 16,
    batchSize: 8,
    advantageThreshold: 1,
    batchWinRatio: 0.5,
    maxSimulationActions: 80
  };
  const prepare = () => {
    const table = buildHeadsUpTable({ street: 'turn', hero: HERO, villain: VILLAIN, board: BOARD });
    const validActions = table.getValidActions(0);
    assert.ok(validActions.includes('check'));
    return {
      snapshot: table.getSnapshot(),
      validActions,
      original: { action: 'check' as const, amount: 0 }
    };
  };
  const assertFallback = (result: Awaited<ReturnType<typeof searchTalibusAction>>) => {
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'timeout');
    assert.equal(result.changed, false);
    assert.equal(result.samples, 16);
    assert.deepEqual(result.action, { action: 'check', amount: 0 });
    const check = result.candidates?.find(candidate => candidate.action === 'check');
    assert.ok(check);
    assert.ok(
      (result.candidates ?? []).some(candidate =>
        candidate.action === 'raise' && candidate.averageProfit > check.averageProfit + 1
      ),
      '完整跑完时该局面会改选，超时回退不是因为收益不足'
    );
  };

  await t.test('下一轮模拟推理超时', async () => {
    const { snapshot, validActions, original } = prepare();
    let hang = false;
    const infer: TalibusInference = async input => {
      if (hang) return new Promise<Float32Array>(() => {});
      const values = new Float32Array(13);
      values[input.actionMask[1] ? 1 : input.actionMask[2] ? 2 : 0] = 1;
      return values;
    };
    const result = await searchTalibusAction({
      snapshot,
      playerId: 0,
      validActions,
      original,
      infer,
      random: seededRandom(41),
      config: { ...config, timeLimitMs: 60_000, inferenceTimeoutMs: 20 },
      sampleWorld: context => {
        hang = context.round >= 16;
        return world();
      }
    });
    assertFallback(result);
  });

  await t.test('整段搜索时间上限到达', async () => {
    const { snapshot, validActions, original } = prepare();
    const realNow = performance.now;
    let now = 0;
    performance.now = () => now;
    try {
      const result = await searchTalibusAction({
        snapshot,
        playerId: 0,
        validActions,
        original,
        infer: async input => {
          const values = new Float32Array(13);
          values[input.actionMask[1] ? 1 : input.actionMask[2] ? 2 : 0] = 1;
          return values;
        },
        random: seededRandom(43),
        config: { ...config, timeLimitMs: 1_650, inferenceTimeoutMs: 3_000 },
        sampleWorld: () => {
          now += 100;
          return world();
        }
      });
      assertFallback(result);
    } finally {
      performance.now = realNow;
    }
  });
});

test('最后一轮的最后一次推理越过截止时间时，原动作仍然生效', async t => {
  const table = buildHeadsUpTable({ street: 'river', hero: HERO, villain: VILLAIN, board: BOARD });
  const original = { action: 'fold' as const, amount: 0 };
  const rounds = 17;
  const run = (config: Partial<TalibusSearchConfig>, infer: TalibusInference) =>
    searchTalibusAction({
      snapshot: table.getSnapshot(),
      playerId: 0,
      validActions: table.getValidActions(0),
      original,
      infer,
      random: seededRandom(9),
      config: { ...config, rounds },
      sampleWorld: () => ({ holeCards: new Map([[1, VILLAIN]]), deck: [] })
    });
  const infer = passiveInfer();
  let totalCalls = 0;
  const control = await run({ timeLimitMs: undefined, inferenceTimeoutMs: Infinity }, (input, signal) => {
    totalCalls++;
    return infer(input, signal);
  });
  assert.equal(control.status, 'changed');
  assert.equal(control.samples, rounds);
  assert.ok(totalCalls > 0);

  const cases = [
    { name: '搜索段上限', timeLimitMs: 100, inferenceTimeoutMs: Infinity },
    { name: '单次模拟推理上限', timeLimitMs: undefined, inferenceTimeoutMs: 100 }
  ];
  for (const { name, ...config } of cases) {
    await t.test(name, async () => {
      const realNow = performance.now;
      let now = 0;
      let calls = 0;
      performance.now = () => now;
      try {
        const result = await run(config, (input, signal) => {
          // 模拟计时器还没执行，但单调时钟已越过截止时间。
          if (++calls === totalCalls) now = 101;
          return infer(input, signal);
        });
        assert.equal(calls, totalCalls);
        assert.equal(result.status, 'skipped');
        assert.equal(result.reason, 'timeout');
        assert.deepEqual(result.action, original);
        assert.equal(result.changed, false);
        assert.equal(result.samples, rounds - 1);
      } finally {
        performance.now = realNow;
      }
    });
  }
});

test('固定河牌局面：普通 Talibus 与 Talibus+ 对照可重复', async () => {
  const table = buildRiverTable({
    hero: heroFlush,
    villain: [card('Q', 'spades'), card('J', 'spades')],
    board: boardFlush
  });
  const snapshot: GameStateSnapshot = table.getSnapshot();
  const validActions = ['fold', 'call'];
  const normal = await AIDecisionService.fromProfile('jax', 99).decideBotAction(
    snapshot,
    0,
    validActions,
    { infer: fixedInfer({ 0: 1 }), random: seededRandom(11) }
  );
  assert.equal(normal.action, 'fold');

  const result = await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: normal.action, amount: normal.amount },
    infer: fixedInfer({ 0: 1 }),
    random: seededRandom(2),
    config: fastConfig,
    sampleWorld: fixedWorld([card('2', 'diamonds'), card('2', 'clubs')])
  });

  const fold = result.candidates?.find(candidate => candidate.action === 'fold');
  const call = result.candidates?.find(candidate => candidate.action === 'call');
  console.log(
    `[河牌对照] 普通Talibus=${normal.action}(${normal.amount}) ` +
    `Talibus+=${result.action.action}(${result.action.amount}) 改选=${result.changed} ` +
    `样本=${result.samples} 收益 fold=${fold?.averageProfit} call=${call?.averageProfit}`
  );
  assert.equal(result.status, 'changed');
  assert.deepEqual(result.action, { action: 'call', amount: 0 });
});
