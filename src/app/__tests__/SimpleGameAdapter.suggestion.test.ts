import assert from 'node:assert/strict';
import { AIDecisionService } from '../ai/engine/AIDecisionService';
import { SimpleGameAdapter } from '../adapters/SimpleGameAdapter';
import { GameStateManager } from '../services/GameStateManager';
import type { BotTier } from '../ai/config/aiProfiles';

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const waitFor = async <T>(read: () => T, accept: (value: T) => boolean, label: string): Promise<T> => {
  const deadline = Date.now() + 3000;
  for (;;) {
    const value = read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await flush();
  }
};

const outputFor = (probabilities: Record<number, number>) => {
  const output = new Float32Array(13);
  for (const [slot, probability] of Object.entries(probabilities)) {
    output[Number(slot)] = probability;
  }
  return output;
};

const startModelTable = (
  tier: BotTier,
  options: ConstructorParameters<typeof SimpleGameAdapter>[0]
) => {
  const adapter = new SimpleGameAdapter({ decideBotAction: () => ({ action: 'call' }), ...options });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: [tier] });
  assert.equal(adapter.startGame(), true);
  return adapter;
};

// Low/Medium tables answer synchronously with the rule strategy, no waiting state.
for (const tier of ['low', 'medium'] as const) {
  const adapter = new SimpleGameAdapter();
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: [tier] });
  assert.equal(adapter.startGame(), true);
  const state = adapter.getCurrentState();
  assert.equal(state.humanSuggestion?.status, 'ready', `${tier} 建议同步出结果`);
  assert.equal(state.humanSuggestion?.source, 'rules');
  // 建议档位下限是 Medium：Low 桌也按 Medium 建议。
  assert.equal(state.humanSuggestion?.tier, 'medium');
  assert(state.humanValidActions.includes(state.humanSuggestion!.action!));
  assert(state.humanSuggestion?.insights, '规则建议保留参数面板');
  assert.equal(state.humanSuggestion?.distribution, undefined);
  assert.equal(state.humanSuggestion?.search, undefined);
  adapter.dispose();
}

// An all-Low table still suggests at Medium: the floor is Medium, not the table's strongest tier.
{
  const adapter = new SimpleGameAdapter();
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['low', 'low'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().humanSuggestion?.tier, 'medium');
  adapter.dispose();
}

// High shows loading immediately and a single inference serves every read of the same situation.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = startModelTable('high', {
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) }
  });
  const loading = adapter.getCurrentState();
  assert.equal(loading.humanSuggestion?.status, 'loading');
  assert.equal(loading.humanSuggestion?.source, 'model');
  assert.equal(loading.humanSuggestion?.tier, 'high');
  assert.equal(loading.humanSuggestion?.action, null);
  assert.equal(pending.length, 1);
  adapter.getCurrentState();
  adapter.getCurrentState();
  assert.equal(pending.length, 1, 'one inference per situation signature');

  pending[0](outputFor({ 0: 0.1, 2: 0.6, 7: 0.3 }));
  const ready = await waitFor(
    () => adapter.getCurrentState(),
    state => state.humanSuggestion?.status === 'ready',
    'High suggestion'
  );
  const suggestion = ready.humanSuggestion!;
  assert.equal(suggestion.source, 'model');
  assert.equal(suggestion.tier, 'high');
  assert.equal(suggestion.search, undefined, 'High 不做搜索');
  assert(ready.humanValidActions.includes(suggestion.action!));
  assert(suggestion.distribution && suggestion.distribution.length === 3);
  const total = suggestion.distribution!.reduce((sum, entry) => sum + entry.probability, 0);
  assert(Math.abs(total - 1) < 1e-6);
  assert.equal(suggestion.confidence, Math.max(...suggestion.distribution!.map(entry => entry.probability)));
  assert.equal(suggestion.action, 'call');
  assert.equal(suggestion.insights, undefined, '模型建议不伪造规则参数面板');
  adapter.dispose();
}

// Xhigh suggestions carry search metadata; a Max table is computed as Xhigh (search on, memory off).
for (const tier of ['xhigh', 'max'] as const) {
  const adapter = startModelTable(tier, {
    talibus: { infer: async () => outputFor({ 2: 0.7, 0: 0.3 }) },
    talibusSearch: { timeLimitMs: 2000 }
  });
  const state = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'ready',
    `${tier} suggestion`
  );
  const suggestion = state.humanSuggestion!;
  assert.equal(suggestion.tier, 'xhigh', `${tier} 桌的建议档位封顶到 Xhigh`);
  assert.equal(suggestion.source, 'model');
  assert(suggestion.search, `${tier} 桌的建议带搜索元数据`);
  assert.equal(suggestion.search!.memory, undefined, '建议链路不传对手记忆');
  assert(['changed', 'kept', 'skipped', 'failed'].includes(suggestion.search!.status));
  adapter.dispose();
}

// Xhigh suggestions stay in the loading state while the search runs, then settle without blocking play.
{
  const adapter = startModelTable('xhigh', {
    talibus: { infer: async () => outputFor({ 2: 0.7, 0: 0.3 }) },
    // 只跑一轮、样本门槛极低：搜索一定能完成，用于固定「先 loading 再 ready」的时序。
    talibusSearch: { rounds: 1, minSamples: 1, batchSize: 1, timeLimitMs: 4000 },
    suggestionRandom: () => 0.5
  });
  const loading = adapter.getCurrentState();
  assert.equal(loading.humanSuggestion?.status, 'loading', 'Xhigh 建议先进入等待态');
  assert.equal(loading.humanSuggestion?.tier, 'xhigh');
  assert.equal(loading.humanSuggestion?.action, null);
  // 等待期间真人照常可以出牌。
  assert.equal(loading.canHumanAct, true, '建议等待不阻塞真人行动');

  const ready = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'ready',
    'Xhigh suggestion after search'
  );
  assert(ready.humanSuggestion?.search, '完成后带搜索结论');
  assert(ready.humanValidActions.includes(ready.humanSuggestion!.action!), '建议动作始终合法');
  adapter.dispose();
}

// 慢推理不得把建议推过面板承诺的总时长：推理与搜索共用同一条截止时间。
{
  // 全槽位等概率：模拟里的合法动作集与开局那一刻不同，只给单一槽位会让搜索以
  // 「分布为空」失败，测不到时间预算。
  const uniform = () => {
    const output = new Float32Array(13);
    output.fill(1 / 13);
    return output;
  };
  // 每次推理固定吃掉 60ms；搜索要跑满 64 轮，不受限时会远超总预算。
  const slowInfer = () => new Promise<Float32Array>(resolve => {
    setTimeout(() => resolve(uniform()), 60);
  });
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: slowInfer },
    talibusSearch: { rounds: 64, minSamples: 1, batchSize: 1, timeLimitMs: 6000 },
    suggestionRandom: () => 0.5,
    suggestionTotalTimeoutMs: 200
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  const startedAt = Date.now();
  assert.equal(adapter.startGame(), true);
  const ready = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'ready',
    '带总预算的 Xhigh 建议'
  );
  const spent = Date.now() - startedAt;
  // 推理与搜索各自计时时是「60ms 推理 + 最多 6 秒搜索」；共享总预算后必须明显更短。
  assert(spent < 1500, `建议总耗时 ${spent}ms 应受总预算约束，而不是推理与搜索各算各的`);
  const search = ready.humanSuggestion!.search;
  assert(search, '总预算内仍要给出搜索结论');
  assert(search!.status !== 'failed', `搜索不应因预算被记为失败：${search!.status}/${search!.reason}`);
  assert(ready.humanValidActions.includes(ready.humanSuggestion!.action!), '建议动作始终合法');
  adapter.dispose();
}

// If JS resumes after the deadline, a ready Promise must not beat the expired timer.
for (const tier of ['high', 'xhigh'] as const) {
  const adapter = startModelTable(tier, {
    suggestionTotalTimeoutMs: 10,
    talibus: { infer: async () => {
      const lateAt = performance.now() + 35;
      while (performance.now() < lateAt) {
        // Simulate synchronous work delaying both the model result and the timer.
      }
      return new Float32Array(13).fill(1);
    } }
  });
  try {
    const state = await waitFor(
      () => adapter.getCurrentState(),
      current => current.humanSuggestion?.status !== 'loading',
      `late ${tier} inference`
    );
    assert.equal(state.humanSuggestion?.status, 'fallback');
    assert.equal(state.humanSuggestion?.reason, 'timeout');
    assert.equal(state.humanSuggestion?.search, undefined, 'late inference cannot seed a search');
  } finally {
    adapter.dispose();
  }
}

// An Xhigh suggestion whose model is unavailable still falls back instead of hanging in loading.
{
  const adapter = startModelTable('xhigh', {
    talibus: { infer: async () => { throw new Error('model unavailable'); } },
    talibusSearch: { timeLimitMs: 1500 }
  });
  const state = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'fallback',
    'Xhigh fallback suggestion'
  );
  assert.equal(state.humanSuggestion?.tier, 'xhigh');
  assert.equal(state.humanSuggestion?.source, 'model');
  assert.equal(state.humanSuggestion?.reason, 'model-unavailable');
  assert.equal(state.humanSuggestion?.search, undefined, '模型都没跑起来时没有搜索结论');
  assert(state.humanValidActions.includes(state.humanSuggestion!.action!), '回退动作仍然合法');
  adapter.dispose();
}

// Every model failure falls back to the rule strategy and keeps the fallback reason on the suggestion.
for (const scenario of [
  { label: 'missing inference', options: {}, reason: 'model-unavailable' },
  {
    label: 'model error',
    options: { talibus: { infer: async () => { throw new Error('model failed to load'); } } },
    reason: 'model-unavailable'
  },
  {
    label: 'invalid output',
    options: { talibus: { infer: async () => new Float32Array(2) } },
    reason: 'invalid-output'
  },
  {
    label: 'timeout',
    options: { talibus: { timeoutMs: 1, infer: () => new Promise<Float32Array>(() => {}) } },
    reason: 'timeout'
  }
] as const) {
  const adapter = startModelTable('high', {
    ...(scenario.options as object),
    decideBotAction: () => ({ action: 'call' })
  });
  const state = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'fallback',
    scenario.label
  );
  const suggestion = state.humanSuggestion!;
  assert.equal(suggestion.source, 'model');
  assert.equal(suggestion.reason, scenario.reason, scenario.label);
  assert(state.humanValidActions.includes(suggestion.action!), scenario.label);
  assert.equal(suggestion.distribution, undefined);
  assert.equal(suggestion.insights, undefined);
  adapter.dispose();
}

// An unexpected decision failure leaves the table playable and marks the suggestion unavailable.
{
  const adapter = new SimpleGameAdapter({
    decideBotAction: () => ({ action: 'call' }),
    talibus: { infer: async () => outputFor({ 2: 1 }) }
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['high'] });
  (adapter as unknown as { suggestionDecisionService: AIDecisionService }).suggestionDecisionService.decideSuggestionAction = async () => {
    throw new Error('unexpected decision failure');
  };
  assert.equal(adapter.startGame(), true);
  const state = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'unavailable',
    'unavailable suggestion'
  );
  assert.equal(state.humanSuggestion?.source, 'model');
  assert.equal(state.humanSuggestion?.action, null);
  assert(state.canHumanAct, 'the player can still act without a suggestion');
  adapter.dispose();
}

// A completed request from a previous hand never reaches the new situation.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = startModelTable('high', {
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) },
    stageTransitionDelayMs: 0
  });
  assert.equal(adapter.getCurrentState().humanSuggestion?.status, 'loading');
  adapter.resetGame();
  assert.equal(adapter.getCurrentState().humanSuggestion, null);
  pending[0](outputFor({ 0: 1 }));
  await flush();
  assert.equal(adapter.getCurrentState().humanSuggestion, null, 'stale hand result is discarded');
  adapter.dispose();
}

// Acting on the suggestion drops it before any late model output can be applied.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = startModelTable('high', {
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) }
  });
  assert.equal(adapter.getCurrentState().humanSuggestion?.status, 'loading');
  assert.equal(adapter.playerAction('call'), true);
  assert.equal(adapter.getCurrentState().humanSuggestion, null);
  pending[0](outputFor({ 7: 1 }));
  await flush();
  assert.equal(adapter.getCurrentState().humanSuggestion, null, 'late result does not override the played action');
  adapter.dispose();
}

// A mixed table uses the strongest slot for suggestions: one High bot makes them High.
{
  const pending: Array<(output: Float32Array) => void> = [];
  const adapter = new SimpleGameAdapter({
    decideBotAction: () => ({ action: 'call' }),
    talibus: { infer: () => new Promise(resolve => pending.push(resolve)) }
  });
  adapter.configurePlayers({ seatCount: 3, botCount: 2, botProfiles: ['medium', 'high'] });
  assert.equal(adapter.startGame(), true);
  const loading = adapter.getCurrentState();
  assert.equal(loading.humanSuggestion?.status, 'loading');
  assert.equal(loading.humanSuggestion?.tier, 'high');
  assert.deepEqual(loading.botProfiles, ['medium', 'high']);
  adapter.dispose();
}

// The decision service treats the same visible situation the same regardless of hidden opponent cards.
{
  const service = AIDecisionService.fromProfile('jax');
  const game = new GameStateManager();
  for (let id = 0; id < 3; id++) game.addPlayer({ id, name: String(id), chips: 1000 });
  assert.equal(game.startGame(), true);
  const snapshot = game.getSnapshot();
  const actor = game.getCurrentPlayer()!.id;
  const legal = game.getValidActions(actor);
  const infer = async () => outputFor({ 2: 0.8, 0: 0.2 });
  const visible = await service.decideSuggestionAction(snapshot, actor, legal, { infer });
  const hiddenChanged = {
    ...snapshot,
    players: snapshot.players.map(player => player.id === actor ? player : {
      ...player,
      cards: [{ rank: 'K', suit: 'clubs' }, { rank: 'A', suit: 'clubs' }]
    })
  };
  const hidden = await service.decideSuggestionAction(hiddenChanged, actor, legal, { infer });
  assert(visible.source === 'talibus' && hidden.source === 'talibus');
  assert.deepEqual(visible.distribution, hidden.distribution);
  assert.equal(visible.action, 'call');
  assert.equal(visible.confidence, 0.8);
  assert.equal(visible.search, undefined, '没开 withSearch 时不做搜索');
}

// The suggestion must not consume the bot's random stream: opening the panel cannot change bot play.
{
  let botDraws = 0;
  let suggestionDraws = 0;
  const botLedger = () => {
    botDraws += 1;
    return 0.5;
  };
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    // 模型与搜索共用这条流；建议若读它，botDraws 会被建议消耗。
    talibus: { infer: async () => outputFor({ 2: 1 }), random: botLedger },
    suggestionRandom: () => {
      suggestionDraws += 1;
      return 0.25;
    },
    talibusSearch: { timeLimitMs: 1500 }
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  assert.equal(adapter.startGame(), true);
  assert.equal(adapter.getCurrentState().canHumanAct, true);

  const ready = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'ready',
    'Xhigh suggestion'
  );
  assert.equal(ready.humanSuggestion?.tier, 'xhigh');
  assert.ok(suggestionDraws > 0, '建议用的是自己那条流');
  assert.equal(botDraws, 0, '打开建议面板不得消耗电脑玩家的随机流');
  adapter.dispose();
}

// 生产默认路径（不注入任何随机源）同样不得触碰全局 Math.random：
// 发牌与未注入时的 Bot 抽样都走它，建议读一次就等于改了后续发牌与出牌。
{
  const original = Math.random;
  let globalDraws = 0;
  Math.random = () => {
    globalDraws += 1;
    return original();
  };
  try {
    const adapter = new SimpleGameAdapter({
      stageTransitionDelayMs: 0,
      talibus: { infer: async () => outputFor({ 2: 1 }) },
      talibusSearch: { rounds: 1, minSamples: 1, batchSize: 1, timeLimitMs: 1500 }
    });
    adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
    assert.equal(adapter.startGame(), true);
    // startGame 自己会洗牌，先把这段基线消耗量记下来。
    const baseline = globalDraws;
    const ready = await waitFor(
      () => adapter.getCurrentState(),
      current => current.humanSuggestion?.status === 'ready',
      '默认随机流下的 Xhigh 建议'
    );
    assert.equal(ready.humanSuggestion?.tier, 'xhigh');
    assert(ready.humanSuggestion?.search, '默认路径也要带搜索结论');
    assert.equal(globalDraws, baseline, '建议不得从全局 Math.random 取数');
    adapter.dispose();
  } finally {
    Math.random = original;
  }
}

// 规则建议（Medium 桌，同步出结果）同样不得消耗全局 Math.random。
// 权益模拟默认 600 次抽样、每次抽多张牌，泄漏时一眼就能数出来。
{
  const original = Math.random;
  let globalDraws = 0;
  Math.random = () => {
    globalDraws += 1;
    return original();
  };
  try {
    const adapter = new SimpleGameAdapter({ stageTransitionDelayMs: 0 });
    adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['medium'] });
    assert.equal(adapter.startGame(), true);
    const baseline = globalDraws;
    const state = adapter.getCurrentState();
    assert.equal(state.humanSuggestion?.status, 'ready', 'Medium 桌同步给出规则建议');
    assert.equal(state.humanSuggestion?.source, 'rules');
    assert(state.humanSuggestion?.action, '规则建议给出具体动作');
    assert.equal(globalDraws, baseline, '规则建议不得从全局 Math.random 取数');
    adapter.dispose();
  } finally {
    Math.random = original;
  }
}

// 模型不可用时的规则回退同样走建议随机流：这是审查实测泄漏 1345 次的路径。
{
  const original = Math.random;
  let globalDraws = 0;
  Math.random = () => {
    globalDraws += 1;
    return original();
  };
  try {
    const adapter = new SimpleGameAdapter({
      stageTransitionDelayMs: 0,
      talibus: { infer: async () => { throw new Error('model unavailable'); } },
      talibusSearch: { timeLimitMs: 1000 }
    });
    adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
    assert.equal(adapter.startGame(), true);
    const baseline = globalDraws;
    const state = await waitFor(
      () => adapter.getCurrentState(),
      current => current.humanSuggestion?.status === 'fallback',
      '模型不可用后的规则回退'
    );
    assert.equal(state.humanSuggestion?.reason, 'model-unavailable');
    assert(state.humanSuggestion?.action, '回退也给出具体动作');
    assert.equal(globalDraws, baseline, '模型回退不得从全局 Math.random 取数');
    adapter.dispose();
  } finally {
    Math.random = original;
  }
}

// 调用方设定的更短搜索上限不能被总预算放宽。
{
  const uniform = () => {
    const output = new Float32Array(13);
    output.fill(1 / 13);
    return output;
  };
  const slowInfer = () => new Promise<Float32Array>(resolve => {
    setTimeout(() => resolve(uniform()), 40);
  });
  const adapter = new SimpleGameAdapter({
    stageTransitionDelayMs: 0,
    talibus: { infer: slowInfer },
    // 搜索上限 25ms 远小于总预算 350ms：应取 25ms，而不是被放宽到剩余的 ~310ms。
    talibusSearch: { rounds: 512, minSamples: 1, batchSize: 1, timeLimitMs: 25 },
    suggestionRandom: () => 0.5,
    suggestionTotalTimeoutMs: 350
  });
  adapter.configurePlayers({ seatCount: 2, botCount: 1, botProfiles: ['xhigh'] });
  const startedAt = Date.now();
  assert.equal(adapter.startGame(), true);
  const ready = await waitFor(
    () => adapter.getCurrentState(),
    current => current.humanSuggestion?.status === 'ready',
    '搜索上限更紧时的建议'
  );
  const spent = Date.now() - startedAt;
  assert(spent < 200, `搜索上限 25ms 应被遵守，实际耗时 ${spent}ms`);
  assert(ready.humanSuggestion?.search, '仍要给出搜索结论');
  adapter.dispose();
}

console.log('PASS solo suggestion follows the table tier without blocking play');
