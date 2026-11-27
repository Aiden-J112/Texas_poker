import test from 'node:test';
import assert from 'node:assert/strict';
import { SimpleGameAdapter } from '../src/app/adapters/SimpleGameAdapter';
import { getTalibusSearchBadge } from '../src/app/components/poker/talibusSearchDisplay';
import {
  getRuleProfileId,
  getSuggestionTier,
  normalizeBotTiers,
  resizeBotTiers
} from '../src/app/ai/config/aiProfiles';
import { fixedInfer, foldDistribution, passiveInfer, seededRandom } from './helpers/talibusPlusFixtures';

type AdapterState = ReturnType<SimpleGameAdapter['getCurrentState']>;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** 让已排队的微任务/回调跑完，替代固定 sleep。 */
const flushAsync = () => new Promise<void>(resolve => setImmediate(resolve));

async function waitFor<T>(probe: () => T | null | undefined | false, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await sleep(5);
  }
  throw new Error('waitFor timeout');
}

const fastSearch = {
  rounds: 2,
  minSamples: 1,
  batchSize: 1,
  advantageThreshold: 1_000,
  batchWinRatio: 0.625,
  timeLimitMs: 5_000
};

test('档位映射：五档共用，Xhigh 桌的建议按 Xhigh 计算并带搜索', () => {
  assert.deepEqual(resizeBotTiers(['xhigh'], 1), ['xhigh']);
  assert.deepEqual(normalizeBotTiers(['xhigh'], 1), ['xhigh']);
  assert.equal(getSuggestionTier(['xhigh']), 'xhigh');
  assert.equal(getSuggestionTier(['max']), 'xhigh', 'Max 不参与建议');
  assert.equal(getRuleProfileId('xhigh'), 'jax');
});

test('Talibus+ 座位记录 search 元数据，最终动作通过真实牌桌', async () => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(9) },
    talibusSearch: fastSearch
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().currentPlayerId, 0);
  assert.equal(adapter.playerAction('call'), true);

  const state = await waitFor(() => {
    const current = adapter.getCurrentState();
    return current.botDecisions.length > 0 ? current : null;
  });

  assert.deepEqual(state.botProfiles, ['xhigh']);
  assert.equal(state.players[1].botProfile, 'xhigh');
  assert.ok(state.talibusStats);
  assert.equal(state.talibusStats!.searchAttempts, 1);
  assert.equal(state.talibusStats!.searchKept, 1);
  assert.equal(state.talibusStats!.searchChanged, 0);
  assert.equal(state.talibusStats!.searchIncomplete, 0);
  assert.equal(state.talibusStats!.modelFallback, 0);
  assert.equal(state.talibusStats!.model, 1);
  assert.equal(state.talibusStats!.fallback, 0);

  const record = state.botDecisions[0];
  assert.equal(record.source, 'model');
  assert.ok(record.search);
  assert.equal(record.search!.status, 'kept');
  assert.equal(record.search!.changed, false);
  assert.equal(record.search!.original.action, record.action);
  assert.ok(Array.isArray(record.search!.candidates));

  const publicAction = state.handActions[record.actionIndex];
  assert.ok(publicAction);
  assert.equal(publicAction.playerId, record.playerId);
  assert.equal(publicAction.action, record.action);

  adapter.dispose();
});

test('重置牌桌后，迟到的 Talibus+ 模拟推理结果不会提交', async t => {
  const pending: Array<{ respond: () => Promise<void>; signal: AbortSignal }> = [];
  const infer = passiveInfer();
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: {
      infer: (input, signal) => new Promise(resolve => pending.push({
        respond: async () => resolve(await infer(input, signal)),
        signal
      })),
      random: seededRandom(17)
    },
    talibusSearch: fastSearch
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(adapter.startGame(), true);

  // 放行真人建议，再用合法动作掩码放行电脑的原模型推理。
  assert.equal(adapter.getCurrentState().currentPlayerId, 0);
  await waitFor(() => pending.length >= 1);
  await pending[0].respond();
  await flushAsync();

  assert.equal(adapter.playerAction('call'), true);
  await waitFor(() => pending.length >= 2);
  assert.equal(adapter.getCurrentState().currentPlayerId, 1);
  await pending[1].respond();
  const simulation = await waitFor(() => pending[2]);
  assert.equal(simulation.signal.aborted, false);

  adapter.resetGame();
  assert.equal(simulation.signal.aborted, true);
  assert.equal(adapter.getCurrentState().stage, 'idle');

  await simulation.respond();
  await flushAsync();

  const state = adapter.getCurrentState();
  assert.equal(state.stage, 'idle');
  assert.equal(state.botDecisions.length, 0);
  assert.equal(state.talibusStats?.searchAttempts ?? 0, 0);
});

test('改选与原动作均被拒绝时，单机复盘显示实际来源并保留搜索统计', async t => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer() }
  });
  t.after(() => adapter.dispose());
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });

  const service = adapter['botDecisionService'];
  t.mock.method(service, 'decideTalibusPlusAction', async () => ({
    action: 'raise',
    amount: 10,
    source: 'talibus',
    durationMs: 1,
    distribution: [],
    search: {
      status: 'changed',
      original: { action: 'fold', amount: 0 },
      changed: true,
      durationMs: 1,
      samples: 32
    }
  }));
  t.mock.method(service, 'decideAction', () => { throw new Error('Jax unavailable'); });
  const game = adapter['gameStateManager'];
  const reject = () => ({ success: false, message: 'test rejection' });
  const rejectedRaise = t.mock.method(game, 'raise', reject);
  const rejectedFold = t.mock.method(game, 'fold', reject);
  let firstDecision: { state: AdapterState; raises: number; folds: number } | undefined;
  adapter.setOnUpdate(state => {
    if (state.botDecisions.length && !firstDecision) {
      firstDecision = { state, raises: rejectedRaise.mock.callCount(), folds: rejectedFold.mock.callCount() };
    }
  });

  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.playerAction('call'), true);
  const { state, raises, folds } = await waitFor(() => firstDecision);
  const record = state.botDecisions[0];
  assert.equal(record.source, 'safe-fallback');
  assert.equal(record.action, 'check');
  assert.equal(record.fallbackReason, 'engine-rejected');
  assert.equal(record.search?.changed, false);
  assert.equal(getTalibusSearchBadge(record)?.label, '搜索未完成（引擎拒绝）');
  assert.equal(state.talibusStats?.searchAttempts, 1);
  assert.equal(state.talibusStats?.searchIncomplete, 1);
  assert.equal(state.talibusStats?.modelFallback, 1);
  assert.equal(state.talibusStats?.searchChanged, 0);
  assert.equal(raises, 1);
  assert.equal(folds, 1);
  const botActions = state.handActions.filter(action => action.playerId === record.playerId);
  assert.deepEqual(botActions.map(action => action.action), ['check']);
});

test('重配置会中止未完成的搜索，过期结果不写入统计或决策记录', async () => {
  const pending: Array<{ resolve: (value: Float32Array) => void; reject: (error: Error) => void }> = [];
  const signals: AbortSignal[] = [];
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: {
      infer: (_input, signal) => {
        signals.push(signal);
        return new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
      random: seededRandom(23)
    },
    talibusSearch: fastSearch
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.playerAction('call'), true);

  await waitFor(() => pending.length >= 1);
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['xhigh', 'high'] });
  assert.equal(signals[0].aborted, true);

  for (const item of pending) item.resolve(foldDistribution());
  await flushAsync();
  await flushAsync();

  const state = adapter.getCurrentState();
  assert.equal(state.stage, 'idle');
  assert.equal(state.botDecisions.length, 0);
  assert.equal(state.talibusStats?.searchAttempts ?? 0, 0);
  assert.deepEqual(state.botProfiles, ['xhigh', 'high']);
  adapter.dispose();
});

test('退出牌桌会中止未完成的搜索', async () => {
  const pending: Array<{ resolve: (value: Float32Array) => void; reject: (error: Error) => void }> = [];
  const signals: AbortSignal[] = [];
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: {
      infer: (_input, signal) => {
        signals.push(signal);
        return new Promise((resolve, reject) => {
          pending.push({ resolve, reject });
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
      random: seededRandom(29)
    },
    talibusSearch: fastSearch
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.playerAction('call'), true);

  await waitFor(() => pending.length >= 1);
  adapter.dispose();
  assert.equal(signals[0].aborted, true);
  for (const item of pending) item.resolve(foldDistribution());
  await flushAsync();
  await flushAsync();
  assert.equal(adapter.getCurrentState().botDecisions.length, 0);
});

test('新一手开始后上一手决策记录清空，搜索统计保留整桌口径', async () => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(31) },
    talibusSearch: fastSearch
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(adapter.startGame(), true);

  let firstHand: AdapterState = adapter.getCurrentState();
  const deadline = Date.now() + 8_000;
  while (firstHand.stage !== 'showdown' && Date.now() < deadline) {
    firstHand = adapter.getCurrentState();
    if (firstHand.canHumanAct) {
      adapter.playerAction(firstHand.humanValidActions.includes('check') ? 'check' : 'call');
    }
    await sleep(5);
  }

  assert.equal(firstHand.stage, 'showdown');
  assert.ok(firstHand.botDecisions.length > 0);
  const attemptsAfterFirstHand = firstHand.talibusStats!.searchAttempts;

  // startGame() 同步清空上一手记录后才自动出牌，因此从首个新一手更新即可验证。
  let clearedOnStart = false;
  adapter.setOnUpdate(state => {
    if (state.stage !== 'idle' && state.botDecisions.length === 0) clearedOnStart = true;
  });
  assert.equal(adapter.startGame(), true);
  assert.equal(clearedOnStart, true);
  await waitFor(() => adapter.getCurrentState().currentPlayerId === 0);
  const nextHand = adapter.getCurrentState();
  assert.equal(nextHand.talibusStats!.searchAttempts >= attemptsAfterFirstHand, true);
  adapter.dispose();
});

test('Xhigh 桌的 AI 建议带搜索，High 桌的建议不触发搜索', async () => {
  let inferCalls = 0;
  const buildAdapter = () => new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: {
      infer: async input => {
        inferCalls++;
        return passiveInfer()(input);
      },
      random: seededRandom(19)
    },
    talibusSearch: fastSearch
  });

  // High：建议只取模型 argmax，不进入搜索。
  const highAdapter = buildAdapter();
  highAdapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['high'] });
  assert.equal(highAdapter.startGame(), true);
  assert.equal(highAdapter.getCurrentState().canHumanAct, true);
  const highState = await waitFor(() => {
    const current = highAdapter.getCurrentState();
    return current.humanSuggestion?.status === 'ready' ? current : null;
  });
  assert.equal(inferCalls, 1, 'High 建议只跑一次推理');
  assert.equal(highState.humanSuggestion?.tier, 'high');
  assert.equal(highState.humanSuggestion?.source, 'model');
  assert.equal(highState.humanSuggestion?.search, undefined, 'High 建议不触发搜索');
  assert.ok(highState.humanValidActions.includes(highState.humanSuggestion?.action ?? ''));
  highAdapter.dispose();

  // Xhigh：建议在模型 argmax 之上再跑一轮只读搜索，因此推理次数多于一次。
  inferCalls = 0;
  const xhighAdapter = buildAdapter();
  xhighAdapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(xhighAdapter.startGame(), true);
  const xhighState = await waitFor(() => {
    const current = xhighAdapter.getCurrentState();
    return current.humanSuggestion?.status === 'ready' ? current : null;
  }, 15_000);
  assert.equal(xhighState.humanSuggestion?.tier, 'xhigh');
  assert.equal(xhighState.humanSuggestion?.source, 'model');
  assert.ok(xhighState.humanSuggestion?.search, 'Xhigh 建议带搜索元数据');
  assert.equal(xhighState.humanSuggestion?.search?.memory, undefined, '建议链路不传记忆');
  assert.ok(xhighState.humanValidActions.includes(xhighState.humanSuggestion?.action ?? ''));
  xhighAdapter.dispose();
});

test('混搭同桌：原模型回退只统计 Talibus+ 座位，普通 Talibus 回退留在整桌统计', async () => {
  let failOnce = true;
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: {
      infer: async input => {
        if (failOnce) {
          failOnce = false;
          throw new Error('model unavailable');
        }
        return passiveInfer()(input);
      },
      random: seededRandom(37)
    },
    talibusSearch: fastSearch
  });
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['high', 'xhigh'] });
  assert.equal(adapter.startGame(), true);
  // 不先构建界面状态，避免真人 AI 建议消耗掉首次推理失败。
  assert.equal(adapter.isHumanTurn(), true);
  assert.equal(adapter.playerAction('call'), true);

  const deadline = Date.now() + 12_000;
  let state: AdapterState = adapter.getCurrentState();
  while (state.stage !== 'showdown' && Date.now() < deadline) {
    state = adapter.getCurrentState();
    if (state.canHumanAct) {
      adapter.playerAction(state.humanValidActions.includes('check') ? 'check' : 'fold');
    }
    await sleep(5);
  }

  assert.equal(state.stage, 'showdown');
  const stats = state.talibusStats;
  assert.ok(stats);
  const plainFallbacks = state.botDecisions.filter(
    record => record.botProfile === 'high' && record.source !== 'model'
  ).length;
  const plusFallbacks = state.botDecisions.filter(
    record => record.botProfile === 'xhigh' && record.source !== 'model'
  ).length;
  assert.ok(plainFallbacks >= 1, '普通 Talibus 应发生一次原模型回退');
  // 整桌 fallback 仍包含普通 Talibus；搜索统计行的原模型回退只算 Talibus+ 座位。
  assert.equal(stats!.fallback, plainFallbacks + plusFallbacks);
  assert.equal(stats!.modelFallback, plusFallbacks);
  assert.ok(stats!.modelFallback < stats!.fallback);
  assert.ok(state.botDecisions.some(record => record.botProfile === 'xhigh' && record.search));
  assert.ok(state.botDecisions.some(record => record.botProfile === 'high' && !record.search));
  adapter.dispose();
});

test('自动对局能区分搜索尝试/改选/沿用/回退，动作全部经真实牌桌校验', async () => {
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: passiveInfer(), random: seededRandom(21) },
    talibusSearch: { ...fastSearch, rounds: 4 }
  });
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['xhigh', 'xhigh'] });
  assert.equal(adapter.startGame(), true);

  const deadline = Date.now() + 12_000;
  let state: AdapterState = adapter.getCurrentState();
  while (state.stage !== 'showdown' && Date.now() < deadline) {
    state = adapter.getCurrentState();
    if (state.canHumanAct) {
      const action = state.humanValidActions.includes('check')
        ? 'check'
        : state.humanValidActions.includes('call') && state.amountToCall <= 100
          ? 'call'
          : 'fold';
      adapter.playerAction(action);
    }
    await sleep(5);
  }

  assert.equal(state.stage, 'showdown');
  const stats = state.talibusStats;
  assert.ok(stats);
  assert.ok(stats!.searchAttempts > 0);
  assert.equal(stats!.searchChanged + stats!.searchKept + stats!.searchIncomplete, stats!.searchAttempts);
  assert.equal(stats!.model + stats!.fallback, state.botDecisions.length);

  const changed = state.botDecisions.filter(record => record.search?.status === 'changed').length;
  const kept = state.botDecisions.filter(record => record.search?.status === 'kept').length;
  const fallback = state.botDecisions.filter(
    record => record.search?.status === 'skipped' || record.search?.status === 'failed'
  ).length;
  assert.equal(changed, stats!.searchChanged);
  assert.equal(kept, stats!.searchKept);
  assert.equal(fallback, stats!.searchIncomplete);
  assert.equal(
    state.botDecisions.filter(record => record.source !== 'model').length,
    stats!.modelFallback
  );

  for (const record of state.botDecisions) {
    assert.ok(['fold', 'check', 'call', 'raise'].includes(record.action));
    const publicAction = state.handActions[record.actionIndex];
    assert.ok(publicAction, `缺少动作记录 ${record.actionIndex}`);
    assert.equal(publicAction.playerId, record.playerId);
    assert.equal(publicAction.action, record.action);
  }
  adapter.dispose();
});
