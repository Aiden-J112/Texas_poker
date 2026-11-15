import test from 'node:test';
import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';
import { passiveInfer, seededRandom } from './helpers/talibusPlusFixtures';

type AdapterState = ReturnType<SimpleGameAdapter['getCurrentState']>;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor<T>(probe: () => T | null | undefined | false, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await sleep(5);
  }
  throw new Error('waitFor timeout');
}

const keptSearch = (memoryAdjustments?: number) => ({
  status: 'kept' as const,
  original: { action: 'call' as const, amount: 0 },
  changed: false,
  durationMs: 1,
  samples: 1,
  ...(memoryAdjustments === undefined
    ? {}
    : {
        memory: {
          adjustments: memoryAdjustments,
          shifted: memoryAdjustments,
          opponents: [0],
          references: []
        }
      })
});

/** 只关心「搜索被调用时拿到了什么」，用假决策替换真实搜索，避免长耗时。 */
function stubDecision(adapter: SimpleGameAdapter, search = keptSearch(1)) {
  const seen: Array<Record<string, unknown>> = [];
  const service = adapter['botDecisionService'];
  (service as unknown as {
    decideTalibusPlusAction: (snapshot: unknown, playerId: number, validActions: string[], options: Record<string, unknown>) => Promise<unknown>;
  }).decideTalibusPlusAction = async (_snapshot, _playerId, validActions, options) => {
    seen.push(options);
    const action = validActions.includes('call') ? 'call' : validActions[0];
    return {
      action,
      amount: 0,
      source: 'talibus',
      durationMs: 1,
      distribution: [],
      search: { ...search, original: { action, amount: 0 } }
    };
  };
  return seen;
}

/**
 * 配置牌桌并开局。
 * `applySetup` 会重建 `botDecisionService`，所以替身必须在 configurePlayers 之后、startGame 之前注入。
 */
function startHeadsUp(
  adapter: SimpleGameAdapter,
  memorySeats: boolean[],
  profiles: Array<'talibus' | 'talibus-plus'> = ['talibus-plus']
) {
  adapter.configurePlayers({
    seatCount: 2,
    botCount: 1,
    botProfiles: profiles,
    memorySeats
  });
  const seen = stubDecision(adapter);
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().currentPlayerId, 0);
  assert.equal(adapter.playerAction('call'), true);
  return seen;
}

test('逐座位开关：关闭时搜索不拿记忆，开启时才传观察与当前手数', async t => {
  const offAdapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(41) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => offAdapter.dispose());
  const offSeen = startHeadsUp(offAdapter, [false]);
  await waitFor(() => offSeen.length > 0);
  assert.equal(offSeen[0].opponentMemory, undefined);
  assert.equal(offSeen[0].currentHand, undefined);
  // 关闭记忆时绝不能注入配对种子，否则调用方的 random 会被架空（审查意见 P2-3）。
  assert.equal(offSeen[0].worldSeed, undefined);
  assert.equal(offSeen[0].searchRandom, undefined);

  const onAdapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(43) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => onAdapter.dispose());
  const onSeen = startHeadsUp(onAdapter, [true]);
  await waitFor(() => onSeen.length > 0);
  assert.ok(onSeen[0].opponentMemory);
  assert.equal(typeof onSeen[0].currentHand, 'number');
});

test('开启记忆但没有观察时不注入配对种子，有观察后才注入', async t => {
  // 四座时首个行动者是 Bot（座位 3），此时记忆里一条观察都没有：
  // `getSnapshot()` 仍会返回对象，但绝不能因此切换抽样契约（复审问题 1）。
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(67) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({
    seatCount: 4,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, true, true]
  });
  const emptySeen = stubDecision(adapter);
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().currentPlayerId, 3);
  await waitFor(() => emptySeen.length > 0);
  // 记忆仍然传给搜索（参考口径不变），但空证据不得注入 worldSeed/searchRandom。
  assert.deepEqual(emptySeen[0].opponentMemory, { lastRecordedHand: 0, players: [] });
  assert.equal(emptySeen[0].worldSeed, undefined);
  assert.equal(emptySeen[0].searchRandom, undefined);

  // 制造一条可用观察后，同样的入口才注入配对种子。
  // 注意必须记在「对手」座位上：行动者自己的记录不会被用来调整自己的分布（复审问题 1 剩余边界）。
  const withEvidence = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(71) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => withEvidence.dispose());
  withEvidence.configurePlayers({
    seatCount: 4,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, true, true]
  });
  withEvidence['opponentMemory'].record({
    playerId: 2,
    hand: 0,
    street: 'river',
    action: 'call',
    amountToCall: 60,
    potBeforeAction: 100,
    amount: 60,
    validActions: ['fold', 'call', 'raise']
  });
  const seen = stubDecision(withEvidence);
  assert.equal(withEvidence.startGame(), true);
  await waitFor(() => seen.length > 0);
  assert.equal(typeof seen[0].worldSeed, 'number');
  assert.ok(seen[0].searchRandom);
});

test('只有行动者自身的记录时不注入配对种子', async t => {
  // 首行动者是座位 3；搜索会跳过自身记忆，所以只有它自己的记录时等于没有可用证据。
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(73) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({
    seatCount: 4,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, true, true]
  });
  adapter['opponentMemory'].record({
    playerId: 3,
    hand: 0,
    street: 'river',
    action: 'call',
    amountToCall: 60,
    potBeforeAction: 100,
    amount: 60,
    validActions: ['fold', 'call', 'raise']
  });
  const seen = stubDecision(adapter);
  assert.equal(adapter.startGame(), true);
  await waitFor(() => seen.length > 0);
  assert.equal(seen[0].worldSeed, undefined);
  assert.equal(seen[0].searchRandom, undefined);
});

test('已经 all-in 的对手不能再算作可用证据', async t => {
  // 四座桌里让座位 2 只带 10 筹码开局，发大盲后 all-in：它的 `inGame/isActive` 仍是 true，
  // 但 `chips === 0` 不会再行动，与 `GameStateManager.canPlayerActInCurrentRound` 的口径一致。
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    initialChips: [1000, 1000, 10, 1000],
    talibus: { infer: passiveInfer(), random: seededRandom(79) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({
    seatCount: 4,
    botCount: 3,
    botProfiles: ['talibus-plus', 'talibus-plus', 'talibus-plus'],
    memorySeats: [true, true, true]
  });
  adapter['opponentMemory'].record({
    playerId: 2,
    hand: 0,
    street: 'river',
    action: 'call',
    amountToCall: 60,
    potBeforeAction: 100,
    amount: 60,
    validActions: ['fold', 'call', 'raise']
  });
  const seen = stubDecision(adapter);
  assert.equal(adapter.startGame(), true);
  const state = adapter.getCurrentState();
  const allIn = state.players.find(player => player.id === 2)!;
  assert.equal(allIn.chips, 0, '座位 2 应当已经 all-in');
  assert.equal(state.currentPlayerId, 3, '首行动者仍是座位 3 的 Bot');
  await waitFor(() => seen.length > 0);
  assert.equal(seen[0].worldSeed, undefined, 'all-in 对手的记录不能被当成可用证据');
  assert.equal(seen[0].searchRandom, undefined);
});

test('逐座位开关：非 Talibus+ 座位即使勾了开关也不参考记忆', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(47) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  const seen = startHeadsUp(adapter, [true], ['talibus']);
  await waitFor(() => adapter.getCurrentState().botDecisions.length > 0);
  // Talibus（非 Talibus+）走 decideBotAction，不经过带记忆的搜索入口。
  assert.equal(seen.length, 0);
  assert.equal(adapter.getCurrentState().botDecisions[0].search?.memory, undefined);
});

test('参考记忆与配对归因计入统计，决策记录带 memoryPair', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(53) },
    memoryPairReview: { budgetMs: 100 }
  });
  t.after(() => adapter.dispose());
  startHeadsUp(adapter, [true]);

  const state = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.botDecisions[0]?.memoryPair ? current : null;
  });
  const stats = state.talibusStats!;
  assert.equal(stats.memoryReferenced, 1);
  assert.equal(stats.memoryPairSkipped, 1);
  assert.equal(stats.memoryPairConfirmed, 0);
  assert.equal(stats.memoryPairUnconfirmed, 0);

  const record = state.botDecisions[0];
  assert.equal(record.memoryPair?.status, 'skipped');
  assert.equal(record.memoryPair?.reason, 'budget');
});

test('关闭配对复核时不产生归因记录，记忆参考仍照常显示', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(59) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  startHeadsUp(adapter, [true]);

  const state = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.botDecisions.length > 0 ? current : null;
  });
  const stats = state.talibusStats!;
  assert.equal(stats.memoryReferenced, 1);
  assert.equal(stats.memoryPairConfirmed + stats.memoryPairUnconfirmed + stats.memoryPairSkipped, 0);
  assert.equal(state.botDecisions[0].memoryPair, undefined);
});

test('重开牌桌把逐座位开关复位为默认关闭并清空记忆统计', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(61) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  startHeadsUp(adapter, [true]);
  await waitFor(() => adapter.getCurrentState().botDecisions.length > 0);

  adapter.resetGame();
  const state: AdapterState = adapter.getCurrentState();
  assert.equal(state.stage, 'idle');
  assert.deepEqual(state.memorySeats, [false]);
  assert.equal(state.talibusStats?.memoryReferenced ?? 0, 0);
  assert.equal(state.talibusStats?.memoryPairConfirmed ?? 0, 0);
  assert.equal(state.botDecisions.length, 0);
});
