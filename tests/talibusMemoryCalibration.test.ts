import assert from 'node:assert/strict';
import test from 'node:test';
import { OpponentMemory, type OpponentMemorySnapshot } from '../src/app/ai/learning/opponentMemory';
import {
  adjustOpponentDistribution,
  DEFAULT_OPPONENT_MEMORY_TUNING,
  estimateFoldTendency,
  type MemoryDistributionEntry
} from '../src/app/ai/talibus/memoryAdjustment';

const PRESSURE = 0.6;
const CONTEXT = {
  playerId: 1,
  phase: 'postflop' as const,
  pressure: PRESSURE,
  canRaise: true,
  currentHand: 30
};

function foldDistribution(): MemoryDistributionEntry[] {
  return [
    { action: 'fold', amount: 0, probability: 0.9 },
    { action: 'call', amount: 0, probability: 0.1 }
  ];
}

function recordPressure(
  memory: OpponentMemory,
  options: { from: number; to: number; folded: boolean; pressure?: number }
): void {
  for (let hand = options.from; hand <= options.to; hand++) {
    const pressure = options.pressure ?? PRESSURE;
    memory.record({
      playerId: 1,
      hand,
      street: 'river',
      action: options.folded ? 'fold' : 'call',
      amountToCall: pressure * 100,
      potBeforeAction: 100,
      amount: options.folded ? 0 : pressure * 100,
      validActions: ['fold', 'call', 'raise']
    });
  }
}

function foldProbability(memory: OpponentMemorySnapshot, currentHand = CONTEXT.currentHand): number {
  return adjustOpponentDistribution(foldDistribution(), memory, { ...CONTEXT, currentHand })[0].probability;
}

test('记忆校准：证据越多调整越大，并受单类上限约束', () => {
  const counts = [0, 1, 2, 4, 8, 16, 32];
  const folds = counts.map(count => {
    const memory = new OpponentMemory();
    recordPressure(memory, { from: 1, to: count, folded: false });
    return foldProbability(memory.getSnapshot());
  });

  assert.equal(folds[0], 0.9);
  for (let index = 1; index < folds.length; index++) {
    assert.ok(folds[index] <= folds[index - 1] + 1e-12, `第 ${index} 档不应反弹`);
  }
  assert.ok(folds[1] > folds[3], '1 条证据的调整应小于 8 条');
  assert.ok(folds[3] > folds[5], '8 条证据的调整应小于 16 条');
  const cap = 0.9 - DEFAULT_OPPONENT_MEMORY_TUNING.maxMassShift;
  assert.ok(Math.abs(folds[counts.length - 1] - cap) < 1e-9, '大样本应触及调整上限');
});

test('记忆校准：对手中途换风格后，近期观察逐步主导', () => {
  const memory = new OpponentMemory();
  recordPressure(memory, { from: 1, to: 10, folded: true });
  recordPressure(memory, { from: 11, to: 30, folded: false });
  const snapshot = memory.getSnapshot();
  const stats = snapshot.players.find(player => player.playerId === 1)!.postflop.pressure;

  const rates = [10, 15, 20, 25, 30].map(currentHand => {
    const estimate = estimateFoldTendency(stats, { pressure: PRESSURE, currentHand });
    assert.ok(estimate);
    return estimate!.rate;
  });

  assert.ok(Math.abs(rates[0] - 1) < 1e-9);
  for (let index = 1; index < rates.length; index++) {
    assert.ok(rates[index] < rates[index - 1], '新风格观察增加后弃牌率应逐步下降');
  }
  assert.ok(rates[rates.length - 1] < 0.2, '30 手后应明显转向粘性');
});

test('记忆校准：已知风格对手的调整方向符合直觉', () => {
  const nit = new OpponentMemory();
  recordPressure(nit, { from: 1, to: 16, folded: true });
  assert.ok(foldProbability(nit.getSnapshot(), 16) > 0.95);

  const sticky = new OpponentMemory();
  recordPressure(sticky, { from: 1, to: 16, folded: false });
  assert.ok(foldProbability(sticky.getSnapshot(), 16) < 0.45);

  const base: MemoryDistributionEntry[] = [
    { action: 'check', amount: 0, probability: 0.5 },
    { action: 'raise', amount: 50, probability: 0.5 }
  ];
  const aggressive = new OpponentMemory();
  const passive = new OpponentMemory();
  for (let hand = 1; hand <= 16; hand++) {
    aggressive.record({
      playerId: 1,
      hand,
      street: 'flop',
      action: 'raise',
      amountToCall: 0,
      potBeforeAction: 100,
      amount: 50,
      validActions: ['fold', 'check', 'raise']
    });
    passive.record({
      playerId: 1,
      hand,
      street: 'flop',
      action: 'check',
      amountToCall: 0,
      potBeforeAction: 100,
      amount: 0,
      validActions: ['fold', 'check', 'raise']
    });
  }
  const aggressiveRaise = adjustOpponentDistribution(base, aggressive.getSnapshot(), {
    ...CONTEXT,
    pressure: 0,
    currentHand: 16
  }).find(entry => entry.action === 'raise')!.probability;
  const passiveRaise = adjustOpponentDistribution(base, passive.getSnapshot(), {
    ...CONTEXT,
    pressure: 0,
    currentHand: 16
  }).find(entry => entry.action === 'raise')!.probability;
  assert.ok(aggressiveRaise > 0.8);
  assert.ok(passiveRaise < 0.2);
});

test('记忆校准：压力越接近当前局面，参考权重越高', () => {
  const memory = new OpponentMemory();
  recordPressure(memory, { from: 1, to: 16, folded: false, pressure: 0.6 });
  const snapshot = memory.getSnapshot();
  const probabilities = [0.2, 0.4, 0.6, 0.9, 1.5].map(pressure =>
    adjustOpponentDistribution(foldDistribution(), snapshot, { ...CONTEXT, pressure })[0].probability
  );
  const closest = probabilities[2];
  assert.equal(Math.min(...probabilities), closest);
  assert.ok(probabilities[0] > closest);
  assert.ok(probabilities[4] > closest);
});

test('记忆校准：面对压力时用「继续后加注」口径，不被高弃牌率反向拉低', () => {
  // 90 次弃牌、10 次再加注、0 次跟注：这个对手弃牌很多，但一旦继续就全是再加注。
  // 旧口径拿「含弃牌的总体加注率 10%」去比「继续里的加注份额 40%」，会把它读成更不爱加注。
  const memory = new OpponentMemory();
  for (let hand = 1; hand <= 100; hand++) {
    const folded = hand <= 90;
    memory.record({
      playerId: 1,
      hand,
      street: 'river',
      action: folded ? 'fold' : 'raise',
      amountToCall: 60,
      potBeforeAction: 100,
      amount: folded ? 0 : 200,
      validActions: ['fold', 'call', 'raise']
    });
  }
  const base: MemoryDistributionEntry[] = [
    { action: 'fold', amount: 0, probability: 0.5 },
    { action: 'call', amount: 0, probability: 0.3 },
    { action: 'raise', amount: 50, probability: 0.2 }
  ];
  const context = { ...CONTEXT, pressure: PRESSURE, currentHand: 100 };
  const raiseShare = (entries: MemoryDistributionEntry[]) => {
    const raise = entries.find(entry => entry.action === 'raise')!.probability;
    const continueMass = entries
      .filter(entry => entry.action !== 'fold')
      .reduce((sum, entry) => sum + entry.probability, 0);
    return raise / continueMass;
  };
  const adjusted = adjustOpponentDistribution(base, memory.getSnapshot(), context);
  assert.ok(
    raiseShare(adjusted) > raiseShare(base),
    '继续后全是再加注的对手，继续动作里的加注份额应被上调而不是下调'
  );
});

test('记忆校准：调整不新增路线一之外的候选动作', () => {
  const memory = new OpponentMemory();
  recordPressure(memory, { from: 1, to: 16, folded: false });
  const base: MemoryDistributionEntry[] = [
    { action: 'fold', amount: 0, probability: 0.5 },
    { action: 'call', amount: 0, probability: 0.5 }
  ];
  const adjusted = adjustOpponentDistribution(base, memory.getSnapshot(), CONTEXT);
  assert.deepEqual(
    adjusted.map(entry => entry.action),
    ['fold', 'call']
  );
  assert.ok(Math.abs(adjusted.reduce((sum, entry) => sum + entry.probability, 0) - 1) < 1e-9);
});
