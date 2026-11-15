import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  adjustOpponentDistribution,
  describeOpponentEvidence,
  estimateAggressionTendency,
  estimateContinuationRaiseTendency,
  estimateFoldTendency,
  type MemoryDistributionEntry
} from '../src/app/ai/talibus/memoryAdjustment';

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
