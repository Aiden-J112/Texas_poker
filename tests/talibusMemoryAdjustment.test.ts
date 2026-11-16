import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  adjustOpponentDistribution,
  describeOpponentEvidence,
  estimateAggressionTendency,
  estimateContinuationRaiseTendency,
  estimateFoldTendency,
  hasUsableOpponentMemoryEvidence,
  type MemoryDistributionEntry
} from '../src/app/ai/talibus/memoryAdjustment';
import { usableMemoryPhases } from '../src/app/ai/learning/opponentMemory';

function pressureMemory(
  playerId: number,
  folded: boolean,
  count: number,
  options: { pressure?: number; firstHand?: number; street?: 'betting' | 'river' } = {}
): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  const pressure = options.pressure ?? 0.6;
  const amountToCall = pressure * 100;
  for (let index = 0; index < count; index++) {
    memory.record({
      playerId,
      hand: (options.firstHand ?? 1) + index,
      street: options.street ?? 'river',
      action: folded ? 'fold' : 'call',
      amountToCall,
      potBeforeAction: 100,
      amount: folded ? 0 : amountToCall,
      validActions: ['fold', 'call', 'raise']
    });
  }
  return memory.getSnapshot();
}

function aggressionMemory(playerId: number, raised: boolean, count: number): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= count; hand++) {
    memory.record({
      playerId,
      hand,
      street: 'flop',
      action: raised ? 'raise' : 'check',
      amountToCall: 0,
      potBeforeAction: 100,
      amount: raised ? 50 : 0,
      validActions: ['fold', 'check', 'raise']
    });
  }
  return memory.getSnapshot();
}

function distribution(): MemoryDistributionEntry[] {
  return [
    { action: 'fold', amount: 0, probability: 0.9 },
    { action: 'call', amount: 0, probability: 0.1 }
  ];
}

const context = {
  playerId: 1,
  phase: 'postflop' as const,
  pressure: 0.6,
  canRaise: true,
  currentHand: 20
};

test('记忆调整：无记忆、无适用证据或对手不匹配时保持路线一分布', () => {
  const base = distribution();
  assert.equal(
    adjustOpponentDistribution(base, { lastRecordedHand: 0, players: [] }, context),
    base
  );

  const otherPlayer = pressureMemory(2, false, 20);
  assert.equal(adjustOpponentDistribution(base, otherPlayer, context), base);

  const preflopOnly = pressureMemory(1, false, 20, { street: 'betting' });
  assert.equal(adjustOpponentDistribution(base, preflopOnly, context), base);
});

test('记忆调整：粘性对手降低弃牌概率，少量证据只做有限调整', () => {
  const strong = adjustOpponentDistribution(distribution(), pressureMemory(1, false, 20), context);
  const strongFold = strong.find(entry => entry.action === 'fold')!.probability;
  const strongCall = strong.find(entry => entry.action === 'call')!.probability;
  assert.ok(strongFold < 0.5, `弃牌概率应明显下降，实际 ${strongFold}`);
  assert.ok(strongCall > 0.5);
  assert.ok(Math.abs(strongFold + strongCall - 1) < 1e-9);

  const weak = adjustOpponentDistribution(distribution(), pressureMemory(1, false, 1), context);
  const weakFold = weak.find(entry => entry.action === 'fold')!.probability;
  assert.ok(weakFold > strongFold, '少量证据的调整幅度应更小');
  assert.ok(weakFold < 0.9);
});

test('记忆调整：弃牌过多的对手提高弃牌概率，单类调整不超过上限', () => {
  const adjusted = adjustOpponentDistribution(distribution(), pressureMemory(1, true, 20), context);
  const fold = adjusted.find(entry => entry.action === 'fold')!.probability;
  assert.ok(fold > 0.9);
  assert.ok(fold <= 1);

  const capped = adjustOpponentDistribution(
    [
      { action: 'fold', amount: 0, probability: 0.2 },
      { action: 'call', amount: 0, probability: 0.8 }
    ],
    pressureMemory(1, true, 20),
    context,
    { maxMassShift: 0.1, priorStrength: 6, pressureScale: 0.35, recencyHalfLifeHands: 10 }
  );
  assert.ok(Math.abs(capped.find(entry => entry.action === 'fold')!.probability - 0.3) < 1e-9);
});

test('记忆调整：激进对手提高加注概率，被动对手降低加注概率', () => {
  const base: MemoryDistributionEntry[] = [
    { action: 'check', amount: 0, probability: 0.5 },
    { action: 'raise', amount: 50, probability: 0.5 }
  ];
  const aggressive = adjustOpponentDistribution(base, aggressionMemory(1, true, 20), {
    ...context,
    pressure: 0
  });
  const passive = adjustOpponentDistribution(base, aggressionMemory(1, false, 20), {
    ...context,
    pressure: 0
  });
  assert.ok(aggressive.find(entry => entry.action === 'raise')!.probability > 0.8);
  assert.ok(passive.find(entry => entry.action === 'raise')!.probability < 0.2);
});

test('记忆调整：压力差距大或观察陈旧时权重下降', () => {
  const near = adjustOpponentDistribution(distribution(), pressureMemory(1, false, 20), context);
  const far = adjustOpponentDistribution(
    distribution(),
    pressureMemory(1, false, 20, { pressure: 2.5 }),
    context
  );
  const nearFold = near.find(entry => entry.action === 'fold')!.probability;
  const farFold = far.find(entry => entry.action === 'fold')!.probability;
  assert.ok(farFold > nearFold + 0.2, '压力差距大时应更接近路线一');

  const old = adjustOpponentDistribution(
    distribution(),
    pressureMemory(1, false, 20, { firstHand: 1 }),
    { ...context, currentHand: 60 }
  );
  const oldFold = old.find(entry => entry.action === 'fold')!.probability;
  assert.ok(oldFold > nearFold + 0.2, '陈旧观察应更接近路线一');
});

function openingMemory(playerId: number, bet: boolean, count: number): OpponentMemorySnapshot {
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= count; hand++) {
    memory.record({
      playerId,
      hand,
      street: 'flop',
      action: bet ? 'raise' : 'check',
      amountToCall: 0,
      potBeforeAction: 100,
      amount: bet ? 50 : 0,
      validActions: ['check', 'raise']
    });
  }
  return memory.getSnapshot();
}

test('记忆调整：证据估计只读取对应玩家与街的观察', () => {
  const memory = pressureMemory(1, false, 10);
  const player = memory.players.find(entry => entry.playerId === 1)!;
  const fold = estimateFoldTendency(player.postflop.pressure, { pressure: 0.6, currentHand: 10 });
  assert.ok(fold);
  assert.equal(fold!.rate, 0);
  assert.equal(fold!.samples, 10);
  assert.ok(fold!.strength > 0.5 && fold!.strength < 1);

  const miss = estimateFoldTendency(player.preflop.pressure, { pressure: 0.6, currentHand: 10 });
  assert.equal(miss, null);

  const aggression = estimateAggressionTendency(player.postflop.aggression, 10);
  assert.ok(aggression);
  assert.equal(aggression!.rate, 0);
});

test('记忆调整：主动下注取进攻机会口径，不被面对下注的跟注样本冲成 0', () => {
  // 审查意见 P2-2 的原始用例：20 次面对下注全跟注 + 20 次主动下注全下注。
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= 20; hand++) {
    memory.record({
      playerId: 1,
      hand,
      street: 'flop',
      action: 'call',
      amountToCall: 60,
      potBeforeAction: 100,
      amount: 60,
      validActions: ['fold', 'call', 'raise']
    });
    memory.record({
      playerId: 1,
      hand,
      street: 'turn',
      action: 'raise',
      amountToCall: 0,
      potBeforeAction: 100,
      amount: 50,
      validActions: ['check', 'raise']
    });
  }
  const snapshot = memory.getSnapshot();
  const player = snapshot.players.find(entry => entry.playerId === 1)!;
  assert.equal(player.postflop.aggression.openingOpportunities, 20);
  assert.equal(player.postflop.aggression.openingRaises, 20);
  assert.equal(player.postflop.aggression.facingOpportunities, 20);
  assert.equal(player.postflop.aggression.facingRaises, 0);

  const opening = estimateAggressionTendency(player.postflop.aggression, 20, undefined, false);
  assert.ok(opening, '主动下注口径应当有可用样本');
  assert.equal(opening!.rate, 1);
  assert.equal(opening!.opportunities, 20);

  const facing = estimateAggressionTendency(player.postflop.aggression, 20, undefined, true);
  assert.ok(facing);
  assert.equal(facing!.rate, 0);
  assert.equal(facing!.opportunities, 20);

  // 零压力（主动下注）场景必须读到 100% 进攻，而不是被面对下注的跟注样本拉成 0。
  const evidence = describeOpponentEvidence(snapshot, {
    playerId: 1,
    phase: 'postflop',
    pressure: 0,
    canRaise: true,
    facingPressure: false,
    currentHand: 20
  });
  assert.ok(evidence?.aggression);
  assert.equal(evidence!.aggression!.rate, 1);
  // 压力下的继续再加注倾向同样只取「继续」样本，这里是 0 而不是被弃牌污染。
  const continuation = estimateContinuationRaiseTendency(player.postflop.pressure, {
    pressure: 0.6,
    currentHand: 20
  });
  assert.ok(continuation);
  assert.equal(continuation!.rate, 0);
  assert.equal(continuation!.samples, 20);
});

test('记忆调整：面对下注没有继续样本时沿用基线加注份额，不改用总体进攻率', () => {
  // 20 次面对下注全部弃牌：面对压力没有任何「继续」观察。
  const memory = pressureMemory(1, true, 20);
  const player = memory.players.find(entry => entry.playerId === 1)!;
  const evidence = describeOpponentEvidence(memory, {
    playerId: 1,
    phase: 'postflop',
    pressure: 0.6,
    canRaise: true,
    facingPressure: true,
    currentHand: 20
  });
  assert.ok(evidence);
  assert.ok(evidence!.fold, '弃牌倾向应当可用');
  assert.equal(evidence!.aggression, null, '没有继续样本时不得用总体进攻率顶替');

  const base: MemoryDistributionEntry[] = [
    { action: 'fold', amount: 0, probability: 0.3 },
    { action: 'call', amount: 0, probability: 0.4 },
    { action: 'raise', amount: 50, probability: 0.3 }
  ];
  const adjusted = adjustOpponentDistribution(base, memory, {
    playerId: 1,
    phase: 'postflop',
    pressure: 0.6,
    canRaise: true,
    facingPressure: true,
    currentHand: 20
  });
  const fold = adjusted.find(entry => entry.action === 'fold')!.probability;
  const call = adjusted.find(entry => entry.action === 'call')!.probability;
  const raise = adjusted.find(entry => entry.action === 'raise')!.probability;
  assert.ok(fold > 0.3, '弃牌倾向应当抬高弃牌概率');
  // 加注维度沿用基线份额：继续动作之间的加注比例保持 3/7。
  assert.ok(Math.abs(raise / (raise + call) - 0.3 / 0.7) < 1e-9);
});

test('配对门槛：只承认本次搜索真的能用上的对手观察', () => {
  const empty = new OpponentMemory().getSnapshot();
  assert.equal(
    hasUsableOpponentMemoryEvidence(empty, {
      searcherId: 1,
      phases: ['preflop', 'postflop'],
      currentHand: 0,
      opponentIds: [0, 2, 3]
    }),
    false,
    '空快照不能算有证据'
  );

  // 只有行动者自己的记录：搜索会跳过自身记忆，等于没有证据。
  assert.equal(
    hasUsableOpponentMemoryEvidence(pressureMemory(1, false, 5), {
      searcherId: 1,
      phases: ['preflop', 'postflop'],
      currentHand: 5,
      opponentIds: [0, 2, 3]
    }),
    false,
    '自身记录不能被当成对手证据'
  );

  // 有记录的座位已经弃牌，不在 opponentIds 里，同样用不上。
  assert.equal(
    hasUsableOpponentMemoryEvidence(pressureMemory(0, false, 5), {
      searcherId: 1,
      phases: ['preflop', 'postflop'],
      currentHand: 5,
      opponentIds: [2, 3]
    }),
    false,
    '已弃牌座位的记录不能算证据'
  );

  // 仍在牌局的对手有观察时才成立。
  assert.equal(
    hasUsableOpponentMemoryEvidence(pressureMemory(0, false, 5), {
      searcherId: 1,
      phases: ['preflop', 'postflop'],
      currentHand: 5,
      opponentIds: [0, 2, 3]
    }),
    true
  );

  // 河牌决策只可能用到翻后观察：只有翻前观察时用不上。
  const preflopOnly = pressureMemory(0, false, 5, { street: 'betting' });
  assert.deepEqual(usableMemoryPhases('river'), ['postflop']);
  assert.equal(
    hasUsableOpponentMemoryEvidence(preflopOnly, {
      searcherId: 1,
      phases: usableMemoryPhases('river'),
      currentHand: 5,
      opponentIds: [0, 2, 3]
    }),
    false,
    '河牌搜索用不到翻前观察'
  );
  // 翻前决策会推进到翻后，所以翻前观察可用。
  assert.deepEqual(usableMemoryPhases('betting'), ['preflop', 'postflop']);
  assert.equal(
    hasUsableOpponentMemoryEvidence(preflopOnly, {
      searcherId: 1,
      phases: usableMemoryPhases('betting'),
      currentHand: 5,
      opponentIds: [0, 2, 3]
    }),
    true
  );

  // 观察衰减到权重门槛以下时，估计器返回 null，门槛也必须判为不可用。
  const stale = pressureMemory(0, false, 5, { firstHand: 1 });
  const staleContext = {
    searcherId: 1,
    phases: ['preflop', 'postflop'] as const,
    currentHand: 400,
    opponentIds: [0, 2, 3]
  };
  assert.equal(hasUsableOpponentMemoryEvidence(stale, staleContext), false, '衰减到不可用的观察不能算证据');
  assert.equal(
    describeOpponentEvidence(stale, {
      playerId: 0,
      phase: 'postflop',
      pressure: 0.6,
      canRaise: true,
      facingPressure: true,
      currentHand: 400
    }),
    null,
    '同一情形下估计器也应返回 null'
  );
});

test('配对门槛：压力桶与进攻桶不能合并累加（同一次跟注会同时写进两个桶）', () => {
  // 一次「有加注权的跟注」会同时进压力桶与进攻桶。默认半衰期 10 手下，
  // hand=1 的观察在 currentHand=301 时每桶权重是 0.5^30 ≈ 9.31e-10，各自都低于
  // 1e-9 的门槛；若把两桶合并累加会凑成 1.86e-9，门槛误判为「有证据」，
  // 而三个估计器实际都返回 null（复审第 6 轮问题 2）。
  const memory = new OpponentMemory();
  memory.record({
    playerId: 0,
    hand: 1,
    street: 'river',
    action: 'call',
    amountToCall: 60,
    potBeforeAction: 100,
    amount: 60,
    validActions: ['fold', 'call', 'raise']
  });
  const snapshot = memory.getSnapshot();
  const player = snapshot.players.find(entry => entry.playerId === 0)!;
  assert.equal(player.postflop.pressure.observations.length, 1, '同一次跟注应写入压力桶');
  assert.equal(player.postflop.aggression.observations.length, 1, '同一次跟注也应写入进攻桶');

  const evidenceContext = {
    playerId: 0,
    phase: 'postflop' as const,
    pressure: 0.6,
    canRaise: true,
    facingPressure: true,
    currentHand: 301
  };
  assert.equal(describeOpponentEvidence(snapshot, evidenceContext), null, '两桶各自都已衰减到门槛以下');

  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand: 301,
      opponentIds: [0]
    }),
    false,
    '合并两桶累加会越过门槛，必须按桶分别累加'
  );

  // 把同一批观察拉近到仍有有效权重时，门槛才成立。
  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand: 1,
      opponentIds: [0]
    }),
    true
  );
});

test('配对门槛：进攻桶内部也要按机会口径分开，面对下注的加注机会不计入主动进攻', () => {
  // 估计器只读 `aggression` 里 `facingPressure === false` 的主动下注观察；
  // 面对下注的加注机会走的是压力桶。两类各自在 currentHand=301 时都是 9.31e-10，
  // 混在一起会凑成 1.86e-9 越过门槛，而三个估计器与 describeOpponentEvidence 都返回 null
  // （复审第 7 轮：进攻桶内部仍混合累计两种机会）。
  const memory = new OpponentMemory();
  memory.record({
    playerId: 0,
    hand: 1,
    street: 'turn',
    action: 'check',
    amountToCall: 0,
    potBeforeAction: 100,
    amount: 0,
    validActions: ['fold', 'check', 'raise']
  });
  memory.record({
    playerId: 0,
    hand: 1,
    street: 'river',
    action: 'call',
    amountToCall: 60,
    potBeforeAction: 100,
    amount: 60,
    validActions: ['fold', 'call', 'raise']
  });
  const snapshot = memory.getSnapshot();
  const player = snapshot.players.find(entry => entry.playerId === 0)!;
  const opening = player.postflop.aggression.observations.filter(observation => !observation.facingPressure);
  const facing = player.postflop.aggression.observations.filter(observation => observation.facingPressure);
  assert.equal(opening.length, 1, '主动下注观察应在进攻桶里单独一类');
  assert.equal(facing.length, 1, '面对下注的加注机会也在进攻桶里，但估计器不读');
  assert.equal(player.postflop.pressure.observations.length, 1);

  const currentHand = 301;
  const noPressureContext = {
    playerId: 0,
    phase: 'postflop' as const,
    pressure: 0,
    canRaise: true,
    facingPressure: false,
    currentHand
  };
  assert.equal(describeOpponentEvidence(snapshot, noPressureContext), null, '主动进攻样本已衰减到门槛以下');
  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand,
      opponentIds: [0]
    }),
    false,
    '进攻桶内部混合两类机会会越过门槛，必须按估计器实际读取的口径累加'
  );

  // 拉近到仍有有效权重时，主动下注这一类才真正可用。
  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand: 1,
      opponentIds: [0]
    }),
    true
  );
});

test('配对门槛：压力桶也要算上压力相似度折扣，不能只累计新旧权重', () => {
  // 两条压力相差很大的观察，各自新旧权重都低于 1e-9、合计 1.27e-9 越过门槛；
  // 但估计器对每条样本还要乘 1/(1+distance²)，任何决策压力下有效权重都达不到 1e-9，
  // 三个估计器都返回 null。门槛只累计新旧权重就会误判为「有证据」（复审第 8 轮）。
  const memory = new OpponentMemory();
  memory.record({
    playerId: 0,
    hand: 1,
    street: 'river',
    action: 'fold',
    amountToCall: 10,
    potBeforeAction: 100,
    amount: 0,
    validActions: ['fold', 'call', 'raise']
  });
  memory.record({
    playerId: 0,
    hand: 2,
    street: 'river',
    action: 'fold',
    amountToCall: 90,
    potBeforeAction: 100,
    amount: 0,
    validActions: ['fold', 'call', 'raise']
  });
  const snapshot = memory.getSnapshot();
  const player = snapshot.players.find(entry => entry.playerId === 0)!;
  assert.equal(player.postflop.pressure.observations.length, 2);
  assert.deepEqual(
    player.postflop.pressure.observations.map(observation => observation.pressure),
    [0.1, 0.9]
  );
  assert.equal(player.postflop.aggression.observations.length, 2, '弃牌也会进进攻桶，但都是面对下注');

  const currentHand = 307;
  for (const pressure of [0, 0.1, 0.5, 0.9, 1.5]) {
    assert.equal(
      describeOpponentEvidence(snapshot, {
        playerId: 0,
        phase: 'postflop',
        pressure,
        canRaise: true,
        facingPressure: true,
        currentHand
      }),
      null,
      `压力 ${pressure} 下压力估计器没有有效证据`
    );
  }
  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand,
      opponentIds: [0]
    }),
    false,
    '压力不相似的样本不能靠累计新旧权重凑过门槛'
  );

  // 压力相近时折扣接近 1，同样的观察就真的可用。
  const aligned = new OpponentMemory();
  for (const hand of [1, 2]) {
    aligned.record({
      playerId: 0,
      hand,
      street: 'river',
      action: 'fold',
      amountToCall: 60,
      potBeforeAction: 100,
      amount: 0,
      validActions: ['fold', 'call', 'raise']
    });
  }
  assert.equal(
    hasUsableOpponentMemoryEvidence(aligned.getSnapshot(), {
      searcherId: 1,
      phases: ['postflop'],
      currentHand,
      opponentIds: [0]
    }),
    true,
    '压力相近时样本的新旧权重可以直接生效'
  );
});

test('配对门槛：多个压力峰时不能只看网格选中的那一个峰', () => {
  // 四条压力各不相同的观察叠出多个峰，其中一簇的有效权重刚过 1e-9；
  // 只在等距网格的最优点附近细化会停在被选中的那个略低的峰上，漏掉真正过阈值的峰
  // （复审第 9 轮反例）。这里要求门槛与估计器在同一个决策压力上给出同样的结论。
  const memory = new OpponentMemory();
  const amountsToCall = [332791, 767209, 2013821, 2586179];
  amountsToCall.forEach((amountToCall, index) => {
    memory.record({
      playerId: 0,
      hand: index + 1,
      street: 'river',
      action: 'fold',
      amountToCall,
      potBeforeAction: 1000000,
      amount: 0,
      validActions: ['fold', 'call', 'raise']
    });
  });
  const snapshot = memory.getSnapshot();
  const player = snapshot.players.find(entry => entry.playerId === 0)!;
  assert.equal(player.postflop.pressure.observations.length, 4);
  assert.deepEqual(
    player.postflop.pressure.observations.map(observation => observation.pressure),
    [0.332791, 0.767209, 2.013821, 2.586179]
  );

  const currentHand = 307;
  const pressure = 0.6872489729674369;
  const evidence = describeOpponentEvidence(snapshot, {
    playerId: 0,
    phase: 'postflop',
    pressure,
    canRaise: true,
    facingPressure: true,
    currentHand
  });
  assert.notEqual(evidence, null, '估计器在 0.687 附近确实能给出弃牌倾向');
  assert.ok(
    evidence!.fold.weight > 1e-9,
    `估计器有效权重 ${evidence!.fold.weight} 应越过 1e-9 门槛`
  );
  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand,
      opponentIds: [0]
    }),
    true,
    '有任意决策压力能让估计器给出证据时，门槛就必须判为可用'
  );
});

test('配对门槛：网格加单次二分在多零点区间里仍会漏判', () => {
  // 48 条观察让有效权重曲线在 [0.99965, 1.00043] 这一段里既有峰又贴近阈值；
  // 固定网格只会在其中一段触发二分，而首个中点的导数并不为零，二分停在略低于
  // 阈值的一侧，把真正越线的峰漏掉（复审第 10 轮反例）。
  const memory = new OpponentMemory();
  const currentHand = 1100;
  const potBeforeAction = 1073741824;
  const ages = [310, 330, 340, 360, 370, 380, 400, 470, 540, 550, 560, 570, 580, 590, 600, 610, 620, 640, 670, 740, 750, 770, 810];
  const events: Array<{
    hand: number;
    street: 'river' | 'flop' | 'turn';
    action: 'fold' | 'call';
    amountToCall: number;
  }> = [
    { hand: 1, street: 'river', action: 'fold', amountToCall: 1352808272 },
    { hand: 470, street: 'river', action: 'call', amountToCall: 856767920 }
  ];
  for (const age of ages) {
    events.push({ hand: currentHand - age, street: 'flop', action: 'call', amountToCall: 856767920 });
    events.push({ hand: currentHand - age, street: 'turn', action: 'call', amountToCall: 1290715728 });
  }
  events.sort((left, right) => left.hand - right.hand);
  for (const event of events) {
    memory.record({
      playerId: 0,
      hand: event.hand,
      street: event.street,
      action: event.action,
      amountToCall: event.amountToCall,
      potBeforeAction,
      amount: 0,
      validActions: ['fold', 'call', 'raise']
    });
  }
  const snapshot = memory.getSnapshot();
  const player = snapshot.players.find(entry => entry.playerId === 0)!;
  assert.ok(player.postflop.pressure.observations.length > 0);

  const pressure = 0.9997426124254287;
  const evidence = describeOpponentEvidence(snapshot, {
    playerId: 0,
    phase: 'postflop',
    pressure,
    canRaise: true,
    facingPressure: true,
    currentHand
  });
  assert.notEqual(evidence, null, '估计器在 0.99974 附近确实能给出弃牌倾向');
  assert.ok(
    evidence!.fold.weight > 1e-9,
    `估计器有效权重 ${evidence!.fold.weight} 应越过 1e-9 门槛`
  );
  assert.equal(
    hasUsableOpponentMemoryEvidence(snapshot, {
      searcherId: 1,
      phases: ['postflop'],
      currentHand,
      opponentIds: [0]
    }),
    true,
    '有任意决策压力能让估计器给出证据时，门槛就必须判为可用'
  );
});
