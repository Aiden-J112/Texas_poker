import test from 'node:test';
import assert from 'node:assert/strict';
import { GameStateManager } from '../src/app/services/GameStateManager';
import {
  DEFAULT_TALIBUS_PLUS_CONFIG,
  searchTalibusAction,
  type TalibusSearchResult,
  type TalibusWorldSampler
} from '../src/app/ai/talibus/search';
import {
  BOARD,
  HERO,
  VILLAIN,
  WORLD_VILLAIN,
  aggressiveInfer,
  buildFourWayShortAllInTable,
  buildHeadsUpTable,
  card,
  foldInfer,
  heroChips,
  passiveInfer,
  pickSearchResult,
  privacyInfer,
  seededRandom,
  shortAllInWorld,
  worldDeck,
  type InferenceLogEntry,
  type Street
} from './helpers/talibusPlusFixtures';

const STREETS: Street[] = ['preflop', 'flop', 'turn', 'river'];

function chooseOriginal(validActions: readonly string[]): { action: 'check' | 'call'; amount: number } {
  return validActions.includes('check')
    ? { action: 'check', amount: 0 }
    : { action: 'call', amount: 0 };
}

function assertLegal(result: TalibusSearchResult, validActions: readonly string[]) {
  assert.ok(validActions.includes(result.action.action), `${result.action.action} 不在真实合法动作中`);
  if (result.action.action === 'raise') assert.ok(result.action.amount > 0);
}

test('四条街固定局面：动作合法、可复现，假想世界从当前街继续', async t => {
  for (const street of STREETS) {
    await t.test(street, async () => {
      const table = buildHeadsUpTable({ street, hero: HERO, villain: VILLAIN, board: BOARD });
      const snapshot = table.getSnapshot();
      const validActions = table.getValidActions(0);
      const original = chooseOriginal(validActions);
      const deck = worldDeck(street, [...HERO, ...VILLAIN, ...BOARD, ...WORLD_VILLAIN]);
      let samplerCalls = 0;
      const log: InferenceLogEntry[] = [];
      const sampleWorld: TalibusWorldSampler = context => {
        samplerCalls++;
        assert.ok(context.round >= 0 && context.round < 8);
        assert.equal(context.snapshot.communityCards.length, snapshot.communityCards.length);
        assert.equal(context.knownCards.length, 2 + snapshot.communityCards.length);
        assert.equal(deck.length, worldDeck(street, [...HERO, ...VILLAIN, ...BOARD, ...WORLD_VILLAIN]).length);
        return { holeCards: new Map([[1, WORLD_VILLAIN]]), deck };
      };
      const run = () => searchTalibusAction({
        snapshot,
        playerId: 0,
        validActions,
        original,
        infer: privacyInfer(log),
        random: seededRandom(31),
        config: fastStreetConfig,
        sampleWorld
      });

      const first = await run();
      const second = await run();

      assert.deepEqual(pickSearchResult(second), pickSearchResult(first));
      assert.notEqual(first.status, 'failed');
      assert.notEqual(first.reason, 'unsupported-state');
      assert.ok((first.candidates?.length ?? 0) > 0);
      assertLegal(first, validActions);

      // 每个候选共用一组世界：每轮只采样一次，而不是每个候选采样一次。
      const rounds = fastStreetConfig.rounds ?? 0;
      assert.equal(samplerCalls, rounds * 2);

      // 模拟座位只看到自己的底牌与公开公共牌，绝不包含真实对手底牌。
      assert.ok(log.length > 0);
      const currentBoard = snapshot.communityCards.length;
      for (const entry of log) {
        assert.equal(entry.heroCards, 2);
        assert.ok(entry.boardCards >= currentBoard && entry.boardCards <= 5);
      }
    });
  }
});

const fastStreetConfig = {
  rounds: 8,
  minSamples: 4,
  batchSize: 2,
  advantageThreshold: 1,
  batchWinRatio: 0.6,
  timeLimitMs: 10_000,
  maxSimulationActions: 80
};

test('多人短码全下：边池收益与直接结算一致', async () => {
  const table = buildFourWayShortAllInTable();
  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  // 短码全下不重开加注，但未全下的玩家仍保留跟注/加注权。
  assert.ok(validActions.includes('call'));
  assert.ok(validActions.includes('raise'));
  assert.deepEqual(snapshot.players.filter(player => player.id === 1 || player.id === 2).map(player => player.chips), [0, 0]);
  const result = await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'fold', amount: 0 },
    infer: foldInfer(),
    random: seededRandom(7),
    config: fastStreetConfig,
    sampleWorld: shortAllInWorld()
  });

  assert.notEqual(result.status, 'failed');
  assertLegal(result, validActions);
  const byAction = new Map(result.candidates?.map(candidate => [candidate.action, candidate]));
  assert.equal(byAction.get('fold')?.averageProfit, 0);
  assert.equal(byAction.get('call')?.averageProfit, -100);
});

test('平分底池：跟注收益等于直接结算的一半', async () => {
  const hero: [ReturnType<typeof card>, ReturnType<typeof card>] = [card('A', 'spades'), card('K', 'spades')];
  const villain: [ReturnType<typeof card>, ReturnType<typeof card>] = [card('A', 'diamonds'), card('K', 'diamonds')];
  const board = [card('9', 'spades'), card('8', 'hearts'), card('7', 'diamonds'), card('5', 'clubs'), card('3', 'spades')] as const;
  const table = buildHeadsUpTable({ street: 'river', hero, villain, board });
  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  const result = await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'call', amount: 0 },
    infer: passiveInfer(),
    random: seededRandom(11),
    config: fastStreetConfig,
    sampleWorld: (() => ({ holeCards: new Map([[1, [card('A', 'hearts'), card('K', 'hearts')]]]), deck: [] }))
  });

  assert.notEqual(result.status, 'failed');
  const call = result.candidates?.find(candidate => candidate.action === 'call');
  assert.ok(call);
  // 河牌开始底池 20，对手下注 60 后底池 80；英雄跟注 60 形成 140，平分各 70。
  // 决策时英雄剩 990（已投入 10），跟注后投入 70、收回 70，净收益 +10。
  assert.equal(call.averageProfit, 10);
});

test('未跟注返还：加注后对手弃牌只赢下已有底池', async () => {
  const hero: [ReturnType<typeof card>, ReturnType<typeof card>] = [card('A', 'spades'), card('K', 'spades')];
  const villain: [ReturnType<typeof card>, ReturnType<typeof card>] = [card('Q', 'spades'), card('J', 'spades')];
  const board = [card('9', 'spades'), card('8', 'hearts'), card('7', 'diamonds'), card('5', 'clubs'), card('3', 'spades')] as const;
  const table = buildHeadsUpTable({
    street: 'river',
    hero,
    villain,
    board,
    stacks: [100, 100],
    riverAction: 'check'
  });
  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  const result = await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'check', amount: 0 },
    infer: foldInfer(),
    random: seededRandom(13),
    config: fastStreetConfig,
    sampleWorld: (() => ({ holeCards: new Map([[1, [card('A', 'hearts'), card('A', 'diamonds')]]]), deck: [] }))
  });

  assert.notEqual(result.status, 'failed');
  assert.equal(result.status, 'changed');
  assert.equal(result.action.action, 'raise');
  const raises = result.candidates?.filter(candidate => candidate.action === 'raise') ?? [];
  assert.ok(raises.length > 0);
  for (const raise of raises) assert.equal(raise.averageProfit, 20);
});

test('替换真实对手底牌与真实余牌不影响搜索结果', async () => {
  const firstTable = buildHeadsUpTable({ street: 'preflop', hero: HERO, villain: VILLAIN, board: BOARD });
  const secondTable = buildHeadsUpTable({
    street: 'preflop',
    hero: HERO,
    villain: [card('Q', 'hearts'), card('J', 'hearts')],
    board: BOARD,
    burns: [card('2', 'clubs'), card('3', 'clubs'), card('4', 'clubs')]
  });
  const firstSnapshot = firstTable.getSnapshot();
  const secondSnapshot = secondTable.getSnapshot();
  const validActions = firstTable.getValidActions(0);
  const deck = worldDeck('preflop', [...HERO, ...VILLAIN, ...BOARD]);
  const sampleWorld: TalibusWorldSampler = () => ({ holeCards: new Map([[1, WORLD_VILLAIN]]), deck });

  const run = (snapshot: ReturnType<GameStateManager['getSnapshot']>) => searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'call', amount: 0 },
    infer: passiveInfer(),
    random: seededRandom(23),
    config: fastStreetConfig,
    sampleWorld
  });

  const first = await run(firstSnapshot);
  const second = await run(secondSnapshot);
  assert.deepEqual(pickSearchResult(second), pickSearchResult(first));
});

test('默认 maxSimulationActions 能支撑翻前打到河牌的长分支', async () => {
  assert.equal(DEFAULT_TALIBUS_PLUS_CONFIG.maxSimulationActions, 80);

  const game = new GameStateManager();
  [200, 200, 200, 200].forEach((chips, id) => {
    assert.equal(game.addPlayer({ id, name: `p${id}`, chips }), true);
  });
  const originalRandom = Math.random;
  Math.random = () => 0.999999;
  try {
    assert.equal(game.startGame(), true);
  } finally {
    Math.random = originalRandom;
  }
  const table = game.createSimulationCopy({
    holeCards: new Map([
      [0, HERO],
      [1, [card('Q', 'hearts'), card('J', 'hearts')]],
      [2, [card('10', 'clubs'), card('9', 'clubs')]],
      [3, [card('8', 'diamonds'), card('7', 'diamonds')]]
    ]),
    deck: worldDeck('preflop', [...HERO, ...BOARD, card('Q', 'hearts'), card('J', 'hearts'),
      card('10', 'clubs'), card('9', 'clubs'), card('8', 'diamonds'), card('7', 'diamonds')])
  });
  assert.equal(table.call(3).success, true);
  table.nextPlayer();
  assert.equal(table.getCurrentPlayer()?.id, 0);

  const snapshot = table.getSnapshot();
  const validActions = table.getValidActions(0);
  const result = await searchTalibusAction({
    snapshot,
    playerId: 0,
    validActions,
    original: { action: 'call', amount: 0 },
    infer: aggressiveInfer(),
    random: seededRandom(29),
    config: {
      rounds: 2,
      minSamples: 1,
      batchSize: 1,
      advantageThreshold: 1_000_000,
      batchWinRatio: 0.625,
      timeLimitMs: 10_000
    },
    sampleWorld: () => ({
      holeCards: new Map([
        [1, [card('Q', 'hearts'), card('J', 'hearts')]],
        [2, [card('10', 'clubs'), card('9', 'clubs')]],
        [3, [card('8', 'diamonds'), card('7', 'diamonds')]]
      ]),
      deck: worldDeck('preflop', [...HERO, ...BOARD, card('Q', 'hearts'), card('J', 'hearts'),
        card('10', 'clubs'), card('9', 'clubs'), card('8', 'diamonds'), card('7', 'diamonds')])
    })
  });

  assert.notEqual(result.status, 'failed');
  assert.equal(result.samples, 2);
  assert.equal(result.changed, false);
  assert.equal(heroChips(table), 200);
});
