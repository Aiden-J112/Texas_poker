import test from 'node:test';
import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';
import type { GameStateManager } from '../src/app/services/GameStateManager';
import {
  BOARD,
  HERO,
  VILLAIN,
  buildHeadsUpTable,
  fastConfig,
  passiveInfer,
  seededRandom
} from './helpers/talibusPlusFixtures';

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
  // 抽样契约与记忆开关无关：Talibus+ 座位每个决策点都先从调用方的 random 流里抽一个种子（第 11 轮复审）。
  assert.equal(typeof offSeen[0].worldSeed, 'number');
  assert.ok(offSeen[0].searchRandom);

  const onAdapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(41) },
    memoryPairReview: { enabled: false }
  });
  t.after(() => onAdapter.dispose());
  const onSeen = startHeadsUp(onAdapter, [true]);
  await waitFor(() => onSeen.length > 0);
  assert.ok(onSeen[0].opponentMemory);
  assert.equal(typeof onSeen[0].currentHand, 'number');
  // 同一条注入流 + 同一个决策点 → 同一个种子：开关不再改变抽样。
  assert.equal(onSeen[0].worldSeed, offSeen[0].worldSeed);
});

test('开启记忆但没有观察时不把记忆交给搜索，有观察后才交', async t => {
  // 四座时首个行动者是 Bot（座位 3），此时记忆里一条观察都没有：
  // 空证据不得让搜索去参考记忆，但抽样种子照常从调用方随机流里抽（第 11 轮复审）。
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
  // 没有可用证据时不传记忆上下文；种子与证据无关，依然存在。
  assert.equal(emptySeen[0].opponentMemory, undefined);
  assert.equal(emptySeen[0].currentHand, undefined);
  assert.equal(typeof emptySeen[0].worldSeed, 'number');
  assert.ok(emptySeen[0].searchRandom);

  // 制造一条可用观察后，同样的入口才把记忆交给搜索。
  // 注意必须记在「对手」座位上：行动者自己的记录不会被用来调整自己的分布（复审问题 1 剩余边界）。
  const withEvidence = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(67) },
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
  assert.ok(seen[0].opponentMemory);
  assert.equal(typeof seen[0].currentHand, 'number');
  // 同一条流、同一个决策点：证据有无都不改变种子。
  assert.equal(seen[0].worldSeed, emptySeen[0].worldSeed);
});

test('只有行动者自身的记录时不把记忆交给搜索', async t => {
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
  assert.equal(seen[0].opponentMemory, undefined);
  assert.equal(typeof seen[0].worldSeed, 'number');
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
  assert.equal(seen[0].opponentMemory, undefined, 'all-in 对手的记录不能被当成可用证据');
});

test('河牌短码：没有任何记忆调整时，开关不改变实际出牌与金额', async t => {
  // 第十轮复审反例：同一公开局面（河牌、真人下注 60、Bot 恰剩 60，只能弃牌或跟注全下）、
  // 同一模型输出、同一随机输入下，旧实现只要门槛判定「有可用证据」就整体切走抽样契约，
  // 于是 memory.adjustments = 0 也会改牌。现在种子只由调用方随机流决定，两侧必须完全一致。
  const runOnce = async (memorySeats: boolean[]) => {
    const adapter = new SimpleGameAdapter({
      stageTransitionDelayMs: 0,
      talibus: { infer: passiveInfer(), random: seededRandom(101) },
      talibusSearch: fastConfig,
      memoryPairReview: { enabled: false }
    });
    t.after(() => adapter.dispose());
    adapter.configurePlayers({
      seatCount: 2,
      botCount: 1,
      botProfiles: ['talibus-plus'],
      memorySeats
    });

    // 直接换成「真人河牌下注 60、Bot 只剩 60」的局面：Bot 只能弃牌或跟注全下。
    const table = buildHeadsUpTable({
      street: 'river',
      hero: HERO,
      villain: VILLAIN,
      board: BOARD,
      stacks: [1000, 70],
      riverAction: 'check'
    });
    assert.equal(table.raise(0, 60).success, true);
    table.nextPlayer();
    assert.equal(table.getCurrentPlayer()?.id, 1);
    assert.deepEqual([...table.getValidActions(1)].sort(), ['call', 'fold']);

    const internal = adapter as unknown as {
      gameStateManager: GameStateManager;
      handCounter: number;
      opponentMemory: { record: (event: unknown) => boolean };
      autoPlayFromCurrentTurn: () => void;
    };
    internal.gameStateManager = table;
    internal.handCounter = 300;

    // 包住真实搜索入口，记录适配器实际交给搜索的抽样契约。
    // 只看最终动作会漏判：旧实现两侧碰巧都 kept 时动作相同，但抽样来源已经不同。
    const service = adapter['botDecisionService'] as unknown as {
      decideTalibusPlusAction: (...args: unknown[]) => Promise<unknown>;
    };
    const original = service.decideTalibusPlusAction.bind(service);
    const calls: Array<Record<string, unknown>> = [];
    service.decideTalibusPlusAction = async (...args: unknown[]) => {
      calls.push(args[3] as Record<string, unknown>);
      return original(...args);
    };

    if (memorySeats[0]) {
      // 一条「不面对压力时加注」的进攻观察：足以让可用证据门槛成立，
      // 但这一手 Bot 不能加注（canRaise = false），所以调整数仍然是 0。
      assert.equal(
        internal.opponentMemory.record({
          playerId: 0,
          hand: 300,
          street: 'river',
          action: 'raise',
          amountToCall: 0,
          potBeforeAction: 100,
          amount: 20,
          validActions: ['check', 'raise']
        }),
        true
      );
    }

    internal.autoPlayFromCurrentTurn();
    const state = await waitFor(() => {
      const current = adapter.getCurrentState();
      return current.botDecisions.length > 0 ? current : null;
    });
    const record = state.botDecisions[0];
    assert.equal(calls.length, 1, '这条轨迹必须真的走到 Talibus+ 搜索入口');
    return { action: record.action, amount: record.amount, search: record.search, options: calls[0] };
  };

  const off = await runOnce([false]);
  const on = await runOnce([true]);

  // 先证明这条轨迹真的踩到了「有可用证据」：记忆上下文只在门槛为真时交给搜索，
  // 而搜索只要拿到记忆上下文就会回传 memory 元数据。
  assert.equal(off.search?.memory, undefined, '关闭侧不该拿到记忆上下文');
  assert.ok(on.search?.memory, '开启侧必须踩到门槛，否则这条用例证明不了抽样已解耦');
  assert.equal(on.search?.memory?.adjustments ?? 0, 0, '这一手不该产生任何记忆调整');

  // 核心断言：抽样契约与开关无关。旧实现在这里给关闭侧 worldSeed = undefined、
  // 给开启侧一个由 hand/playerId/actionIndex 派生的种子，正是缺陷本身。
  assert.equal(typeof off.options.worldSeed, 'number', '关闭记忆也必须从调用方随机流抽种子');
  assert.equal(on.options.worldSeed, off.options.worldSeed, '同一条注入流必须给出同一个种子');
  assert.ok(off.options.searchRandom, '关闭记忆也必须派生独立的搜索随机流');

  assert.equal(on.search?.status, off.search?.status, '零调整时开关不能改变搜索结论');
  assert.equal(on.action, off.action, '零调整时开关不能改变实际动作');
  assert.equal(on.amount, off.amount, '零调整时开关不能改变下注金额');
});

test('抽种抛错时 Bot 走安全出牌并推进回合，不卡在行动位', async t => {
  // 第 12 轮复审 P2：drawSeed 在异步决策的异常回退之前同步执行，
  // 注入一条抛错的 random 时回合会停在 Bot 行动位。修复后取种失败必须接入
  // 既有安全出牌路径：提交 check/call/fold 之一、写入 botDecisions，并让牌桌继续前进。
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: {
      infer: passiveInfer(),
      // 每次调用都抛错：drawSeed 抽种首当其冲，若旧实现继续调用决策服务，模型 roll 还会再抛一次。
      random: () => {
        throw new Error('injected random failure');
      }
    },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({
    seatCount: 2,
    botCount: 1,
    botProfiles: ['talibus-plus'],
    memorySeats: [false]
  });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().currentPlayerId, 0);
  assert.equal(adapter.playerAction('call'), true);

  // 配合拍阶段（翻牌前跟注 20 后 Bot 过牌）：等待 Bot 的动作记录出现。
  const state = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.botDecisions.length > 0 ? current : null;
  });

  // 安全出牌真的落地：合法动作中的 check（无下注可跟时）被提交进公开动作流。
  const record = state.botDecisions[0];
  assert.equal(record.source, 'safe-fallback');
  assert.equal(record.fallbackReason, 'decision-error');
  assert.ok(['check', 'call', 'fold'].includes(record.action));
  const publicAction = state.handActions[record.actionIndex];
  assert.ok(publicAction, '安全动作必须写入公开动作流');
  assert.equal(publicAction.playerId, record.playerId);
  assert.equal(publicAction.action, record.action);
  assert.equal(state.talibusStats!.model + state.talibusStats!.fallback, state.botDecisions.length);
  assert.equal(state.talibusStats!.model, 0, '取种失败不该再走模型决策');

  // 回合不再停在 Bot：等待它把行动交回真人或进入下一街。
  const progressed = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.canHumanAct || current.stage !== state.stage ? current : null;
  });
  assert.ok(progressed.canHumanAct || progressed.stage !== state.stage);
});

test('抽样口径：决策点先抽搜索种子，原模型 roll 再读注入流的下一个值', async t => {
  // 第 12 轮复审要求兼容性说明与实现对齐。实测口径是：`drawSeed` 消耗注入流的第一个值，
  // 原模型动作的 roll 仍直接读注入流的下一个值——种子只派生搜索侧（worldSeed/searchRandom）。
  // 这条用例把该口径钉住，防止文档与实现再次各说各话。
  const drawLog: number[] = [];
  const ledger = seededRandom(202);
  const recording = () => {
    const value = ledger();
    drawLog.push(value);
    return value;
  };
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: recording },
    memoryPairReview: { enabled: false }
  });
  t.after(() => adapter.dispose());

  const seen: Array<Record<string, unknown>> = [];
  adapter.configurePlayers({
    seatCount: 2,
    botCount: 1,
    botProfiles: ['talibus-plus'],
    memorySeats: [false]
  });
  const service = adapter['botDecisionService'] as unknown as {
    decideTalibusPlusAction: (...args: unknown[]) => Promise<unknown>;
  };
  const original = service.decideTalibusPlusAction.bind(service);
  service.decideTalibusPlusAction = async (...args: unknown[]) => {
    seen.push(args[3] as Record<string, unknown>);
    return original(...args);
  };

  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.playerAction('call'), true);
  await waitFor(() => seen.length > 0);
  // stub 在原始决策之前记录参数，因此必须等真正的决策跑完再看取了几个值。
  await waitFor(() => drawLog.length >= 2);

  const options = seen[0];
  // 种子取自注入流的第一个值，并与搜索入口收到的 worldSeed 一致。
  assert.equal(options.worldSeed, Math.floor(drawLog[0] * 0x100000000) >>> 0);
  // 搜索侧由同一种子派生：worldSeed 与 searchRandom 同源（这正是模型 roll 不经种子派生的反证）。
  assert.ok(options.searchRandom, '搜索侧必须拿到独立随机流');
  assert.ok(drawLog.length >= 2, '同一决策点应连取两个值：先种子、后模型 roll');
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
