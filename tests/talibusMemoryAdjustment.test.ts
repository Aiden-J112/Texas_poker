import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  adjustOpponentDistribution,
  estimateAggressionTendency,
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
