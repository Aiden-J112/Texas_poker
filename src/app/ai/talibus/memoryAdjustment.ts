import type {
  AggressionStats,
  OpponentMemoryPhase,
  OpponentMemorySnapshot,
  PressureObservation,
  PressureStats
} from '../learning/opponentMemory';

/**
 * 把逐玩家对手记忆折算成模拟行动概率的调整。
 *
 * 只读取公开行动积累的统计，不接触底牌、亮牌或上帝视角；
 * 没有适用证据时原样返回路线一的分布。
 */

export interface MemoryDistributionEntry {
  action: 'fold' | 'check' | 'call' | 'raise';
  amount: number;
  probability: number;
}

export interface OpponentMemoryTuning {
  /** 单类倾向一次调整可移动的最大概率质量。 */
  maxMassShift: number;
  /** 有效观察的先验强度：越大需要越多证据才能形成明显调整。 */
  priorStrength: number;
  /** 下注压力相似度的衰减尺度。 */
  pressureScale: number;
  /** 新旧程度半衰期（手）。 */
  recencyHalfLifeHands: number;
}

/** 首版参数，供 #34 的完整对局校准；不是长期牌力结论。 */
export const DEFAULT_OPPONENT_MEMORY_TUNING: OpponentMemoryTuning = {
  maxMassShift: 0.5,
  priorStrength: 6,
  pressureScale: 0.35,
  recencyHalfLifeHands: 10
};

export interface OpponentAdjustmentContext {
  playerId: number;
  phase: OpponentMemoryPhase;
  /** 当前决策点的跟注额 / 底池。 */
  pressure: number;
  canRaise: boolean;
  /**
   * 当前决策点是否面对下注。
   *
   * 主动下注与面对下注是两种机会，折算加注倾向时必须取对应口径；
   * 缺省时按 `pressure > 0` 推断，便于旧调用方保持原行为。
   */
  facingPressure?: boolean;
  /** 当前真实牌桌手牌序号，用于新旧程度加权。 */
  currentHand: number;
}

export interface MemoryEstimate {
  /** 观察加权的倾向比例。 */
  rate: number;
  /** 参与加权的观察条数（受观察窗口上限约束）。 */
  samples: number;
  /** 该类机会的累计次数，用于区分「样本窗口」与「实际观察机会」。 */
  opportunities: number;
  /** 按压力相似度与新旧程度折算后的有效权重。 */
  weight: number;
  /** 证据强度（0-1），用于控制调整幅度。 */
  strength: number;
}

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

function recencyWeight(hand: number, currentHand: number, halfLifeHands: number): number {
  const age = Math.max(0, currentHand - hand);
  return Math.pow(0.5, age / Math.max(1, halfLifeHands));
}

function evidenceStrength(weight: number, priorStrength: number): number {
  const prior = Math.max(0, priorStrength);
  return weight <= 0 ? 0 : weight / (weight + prior);
}

export interface OpponentEvidenceDescription {
  fold: MemoryEstimate | null;
  /**
   * 「已经选择继续」时的再加注倾向：分母只含有加注权且继续的观察，
   * 与模拟分布里「继续动作之间的加注份额」口径一致。
   */
  aggression: MemoryEstimate | null;
}

/** 只读描述当前决策点可用的对手证据，供复盘与校准统计使用。 */
export function describeOpponentEvidence(
  memory: OpponentMemorySnapshot,
  context: OpponentAdjustmentContext,
  tuning: OpponentMemoryTuning = DEFAULT_OPPONENT_MEMORY_TUNING
): OpponentEvidenceDescription | null {
  const player = memory.players.find(entry => entry.playerId === context.playerId);
  if (!player) return null;
  const phase = player[context.phase];
  const fold = estimateFoldTendency(phase.pressure, context, tuning);
  const facingPressure = context.facingPressure ?? context.pressure > 0;
  // 加注倾向必须取当前场景对应的机会口径：
  // - 面对下注时看「有加注权且继续」的观察，把弃牌也算进分母会把
  //   「面对压力更爱弃牌」误读成「继续时更不爱加注」，方向会反；
  //   这类观察不足时沿用基线加注份额，不改用总体进攻率顶替。
  // - 主动下注时只看主动进攻机会，否则会拿「面对下注且只跟注」的样本
  //   把零压力场景读成 0% 进攻倾向。
  const aggression = context.canRaise
    ? facingPressure
      ? estimateContinuationRaiseTendency(phase.pressure, context, tuning)
      : estimateAggressionTendency(phase.aggression, context.currentHand, tuning, false)
    : null;
  return fold || aggression ? { fold, aggression } : null;
}

/** 判断「本次搜索能否用上记忆」所需的最小上下文。 */
export interface UsableOpponentMemoryContext {
  /** 正在搜索的座位：自身记录不会被用来调整自己的分布。 */
  searcherId: number;
  /** 本次搜索可能走到的阶段；翻前决策还可能推进到翻后。 */
  phases: readonly OpponentMemoryPhase[];
  /** 当前真实牌桌手数，用于新旧程度衰减。 */
  currentHand: number;
  /** 当前仍在牌局中、之后仍可能行动的对手座位（all-in 玩家不算）。 */
  opponentIds: readonly number[];
}

/**
 * 记忆里是否存在「本次搜索真的可能用到」的对手观察。
 *
 * `getSnapshot()` 即使一条记录都没有也会返回对象，所以不能用「快照非空」判断；
 * 也不能只看全桌累计机会数——已弃牌或不在牌局的玩家、all-in 后再没有行动的玩家、
 * 行动者自己、以及本次搜索走不到的阶段都不会进入 `adjustForOpponentMemory`。
 * 判据与估计器一致：按新旧程度累加权重，衰减到阈值以下同样视为不可用。
 *
 * 注意门槛必须与估计器读的数据、以及估计器实际用的加权方式一一对应：
 * - 压力桶（`pressure.observations`）：弃牌倾向读全部压力观察、面对下注时的继续加注读
 *   其中 `continuation !== null` 的部分，两者都会按 `1/(1+distance²)` 折扣压力不相似的样本，
 *   所以门槛也不能只累计新旧权重（复审第 8 轮问题）。
 * - 进攻桶（`aggression.observations`）：估计器只读 `facingPressure === false` 的
 *   「主动下注」那一类，且只按新旧程度加权、不做压力折扣；面对下注的加注机会走的是
 *   压力桶，这一类观察不会被任何估计器读取，混进来只会把两类各自都已衰减到门槛以下的
 *   权重凑成「有证据」（复审第 6 轮问题 2 的同类错误，第 7 轮指出进攻桶内部仍有这个缺口）。
 *
 * 这里只做「阶段 + 座位 + 新旧 + 口径」这层过滤，不预判每个模拟决策的
 * `facingPressure`/`canRaise`：那两项由估计器按当次决策现场判定，
 * 放在这里只会把「对手仍可能加注」的正常情形误判成没有证据。
 */
export function hasUsableOpponentMemoryEvidence(
  memory: OpponentMemorySnapshot,
  context: UsableOpponentMemoryContext,
  tuning: OpponentMemoryTuning = DEFAULT_OPPONENT_MEMORY_TUNING
): boolean {
  const opponents = new Set(context.opponentIds);
  for (const player of memory.players) {
    if (player.playerId === context.searcherId || !opponents.has(player.playerId)) continue;
    for (const phase of context.phases) {
      const stats = player[phase];
      if (hasUsablePressureEvidence(stats.pressure.observations, context, tuning)) return true;
      const openingObservations = stats.aggression.observations.filter(observation => !observation.facingPressure);
      if (reachesRecencyThreshold(openingObservations, context, tuning)) return true;
    }
  }
  return false;
}

/** 只按新旧程度加权的口径（主动进攻）：越过估计器门槛即视为可用。 */
function reachesRecencyThreshold(
  observations: readonly { hand: number }[],
  context: UsableOpponentMemoryContext,
  tuning: OpponentMemoryTuning
): boolean {
  let weight = 0;
  for (const observation of observations) {
    if (observation.hand > context.currentHand) continue;
    weight += recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands);
    if (weight > 1e-9) return true;
  }
  return false;
}

/**
 * 压力桶是否真的能产生有效证据。
 *
 * 压力估计器还会按 `1/(1+distance²)` 折扣压力不相似的样本，而门槛不知道搜索过程中会遇到
 * 多大的压力，所以真正要回答的是「是否存在某个决策压力，使估计器的有效权重越过 `1e-9`」。
 * 这个总和是若干单峰函数的叠加、可以有多峰，只在网格最优点附近细化会漏掉略高的另一个峰
 * （复审第 9 轮反例：两簇样本的峰几乎等高，网格误差把略低的那个选成最优，结果漏判）。
 *
 * 改为对导数做符号扫描 + 二分求全部极值点：连续可导函数在闭区间上的最大值必在端点或
 * 导数为零处，且局部极大一定伴随导数由正变负。单样本导数的特征尺度由 `pressureScale`
 * 决定（相邻极值间距约 `0.4 × scale`），远大于网格步长，所以扫描不会跨过成对的零点。
 */
function hasUsablePressureEvidence(
  observations: readonly PressureObservation[],
  context: UsableOpponentMemoryContext,
  tuning: OpponentMemoryTuning
): boolean {
  const scale = Math.max(0.01, tuning.pressureScale);
  const samples: Array<{ pressure: number; weight: number }> = [];
  let total = 0;
  for (const observation of observations) {
    if (observation.hand > context.currentHand) continue;
    const weight = recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands);
    samples.push({ pressure: observation.pressure, weight });
    total += weight;
  }
  if (!samples.length) return false;
  // 折扣项 `1/(1+distance²)` 不超过 1，所以有效权重不会超过新旧权重之和；
  // 陈旧到连上界都低于门槛时不存在任何决策压力能让估计器给出证据。
  if (total <= 1e-9) return false;
  // 当前决策压力正好落在某个样本上时，该样本的权重就是有效权重。
  for (const sample of samples) {
    if (sample.weight > 1e-9) return true;
  }

  const weightAt = (pressure: number): number => {
    let sum = 0;
    for (const sample of samples) {
      const distance = (sample.pressure - pressure) / scale;
      sum += sample.weight / (1 + distance * distance);
    }
    return sum;
  };
  // `dF/dp = (2/scale) · Σ wᵢ·uᵢ/(1+uᵢ²)²`，常数因子为正，只取符号即可。
  const derivativeAt = (pressure: number): number => {
    let sum = 0;
    for (const sample of samples) {
      const u = (sample.pressure - pressure) / scale;
      const denominator = 1 + u * u;
      sum += (sample.weight * u) / (denominator * denominator);
    }
    return sum;
  };

  const lowest = Math.min(...samples.map(sample => sample.pressure));
  const highest = Math.max(...samples.map(sample => sample.pressure));
  if (highest - lowest < 1e-12) return weightAt(lowest) > 1e-9;
  // 区间外的总和单调（越远离样本越小），最大值必落在样本压力区间内。
  const steps = Math.max(600, Math.ceil((highest - lowest) / (scale / 50)));
  let best = weightAt(lowest);
  let previousPressure = lowest;
  let previousDerivative = derivativeAt(lowest);
  for (let index = 1; index <= steps; index++) {
    const pressure = lowest + ((highest - lowest) * index) / steps;
    const derivative = derivativeAt(pressure);
    best = Math.max(best, weightAt(pressure));
    if (previousDerivative > 0 !== derivative > 0) {
      let left = previousPressure;
      let right = pressure;
      let leftDerivative = previousDerivative;
      for (let iteration = 0; iteration < 100; iteration++) {
        const middle = (left + right) / 2;
        const middleDerivative = derivativeAt(middle);
        if (middleDerivative === 0) {
          left = middle;
          right = middle;
          break;
        }
        if (middleDerivative > 0 === leftDerivative > 0) {
          left = middle;
          leftDerivative = middleDerivative;
        } else {
          right = middle;
        }
      }
      best = Math.max(best, weightAt((left + right) / 2));
    }
    if (best > 1e-9) return true;
    previousPressure = pressure;
    previousDerivative = derivative;
  }
  return best > 1e-9;
}

/** 面对压力时弃牌的倾向。 */
export function estimateFoldTendency(
  stats: PressureStats,
  context: Pick<OpponentAdjustmentContext, 'pressure' | 'currentHand'>,
  tuning: OpponentMemoryTuning = DEFAULT_OPPONENT_MEMORY_TUNING
): MemoryEstimate | null {
  const scale = Math.max(0.01, tuning.pressureScale);
  let weight = 0;
  let foldWeight = 0;
  for (const observation of stats.observations) {
    if (observation.hand > context.currentHand) continue;
    const distance = (observation.pressure - context.pressure) / scale;
    const sampleWeight =
      recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands) /
      (1 + distance * distance);
    weight += sampleWeight;
    if (observation.folded) foldWeight += sampleWeight;
  }
  if (weight <= 1e-9) return null;
  return {
    rate: foldWeight / weight,
    samples: stats.observations.length,
    opportunities: stats.opportunities,
    weight,
    strength: evidenceStrength(weight, tuning.priorStrength)
  };
}

/**
 * 面对压力且已经选择继续时，进一步再加注的倾向。
 *
 * 分母只取「有加注权且未弃牌」的观察，避免把弃牌算进分母：
 * 面对压力更爱弃牌的对手不该被读成「继续时更不爱加注」。
 */
export function estimateContinuationRaiseTendency(
  stats: PressureStats,
  context: Pick<OpponentAdjustmentContext, 'pressure' | 'currentHand'>,
  tuning: OpponentMemoryTuning = DEFAULT_OPPONENT_MEMORY_TUNING
): MemoryEstimate | null {
  const scale = Math.max(0.01, tuning.pressureScale);
  let weight = 0;
  let raiseWeight = 0;
  let samples = 0;
  for (const observation of stats.observations) {
    if (observation.continuation === null) continue;
    if (observation.hand > context.currentHand) continue;
    const distance = (observation.pressure - context.pressure) / scale;
    const sampleWeight =
      recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands) /
      (1 + distance * distance);
    weight += sampleWeight;
    if (observation.continuation === 'raise') raiseWeight += sampleWeight;
    samples++;
  }
  if (weight <= 1e-9) return null;
  return {
    rate: raiseWeight / weight,
    samples,
    opportunities: stats.calls + stats.raises,
    weight,
    strength: evidenceStrength(weight, tuning.priorStrength)
  };
}

/**
 * 可以主动下注或加注时真正加注的倾向。
 *
 * `facingPressure` 指定取哪一类机会的分母：
 * - `false` 只看主动下注机会（没有需要跟注的注额）；
 * - `true` 只看面对下注时的加注机会；
 * - 省略则沿用全部进攻机会的总体口径。
 */
export function estimateAggressionTendency(
  stats: AggressionStats,
  currentHand: number,
  tuning: OpponentMemoryTuning = DEFAULT_OPPONENT_MEMORY_TUNING,
  facingPressure?: boolean
): MemoryEstimate | null {
  let weight = 0;
  let raiseWeight = 0;
  let samples = 0;
  for (const observation of stats.observations) {
    if (observation.hand > currentHand) continue;
    if (facingPressure !== undefined && observation.facingPressure !== facingPressure) continue;
    const sampleWeight = recencyWeight(observation.hand, currentHand, tuning.recencyHalfLifeHands);
    weight += sampleWeight;
    if (observation.raised) raiseWeight += sampleWeight;
    samples++;
  }
  if (weight <= 1e-9) return null;
  const opportunities =
    facingPressure === undefined
      ? stats.opportunities
      : facingPressure
        ? stats.facingOpportunities
        : stats.openingOpportunities;
  return {
    rate: raiseWeight / weight,
    samples,
    opportunities,
    weight,
    strength: evidenceStrength(weight, tuning.priorStrength)
  };
}

/**
 * 按对手倾向调整模拟分布：
 * 1. 先移动弃牌与继续之间的概率质量；
 * 2. 再在继续的动作里移动加注与跟注/过牌之间的质量。
 * 只缩放已存在的合法动作，不新增路线一之外的候选动作。
 */
export function adjustOpponentDistribution<T extends MemoryDistributionEntry>(
  distribution: T[],
  memory: OpponentMemorySnapshot,
  context: OpponentAdjustmentContext,
  tuning: OpponentMemoryTuning = DEFAULT_OPPONENT_MEMORY_TUNING
): T[] {
  const evidence = describeOpponentEvidence(memory, context, tuning);
  if (!evidence) return distribution;
  const fold = evidence.fold;
  const aggression = evidence.aggression;

  const total = distribution.reduce((sum, entry) => sum + Math.max(0, entry.probability), 0);
  if (!(total > 1e-9)) return distribution;

  const sumMass = (predicate: (entry: T) => boolean) =>
    distribution.reduce((sum, entry) => (predicate(entry) ? sum + entry.probability : sum), 0);
  const foldMass = sumMass(entry => entry.action === 'fold');
  const raiseMass = sumMass(entry => entry.action === 'raise');
  const continueMass = total - foldMass;

  let targetFoldMass = foldMass;
  if (fold && foldMass > 1e-9 && continueMass > 1e-9) {
    const shift = clamp(
      (fold.rate - foldMass / total) * fold.strength,
      -tuning.maxMassShift,
      tuning.maxMassShift
    );
    targetFoldMass = clamp(foldMass + shift * total, 0, total);
  }

  const remaining = total - targetFoldMass;
  let targetRaiseMass = continueMass > 1e-9 ? (raiseMass / continueMass) * remaining : 0;
  if (aggression && raiseMass > 1e-9 && continueMass - raiseMass > 1e-9 && remaining > 1e-9) {
    const baseRaiseShare = raiseMass / continueMass;
    const shift = clamp(
      (aggression.rate - baseRaiseShare) * aggression.strength,
      -tuning.maxMassShift,
      tuning.maxMassShift
    );
    targetRaiseMass = clamp(remaining * (baseRaiseShare + shift), 0, remaining);
  }

  const targetOtherMass = remaining - targetRaiseMass;
  const otherMass = continueMass - raiseMass;
  const scaleFold = foldMass > 1e-9 ? targetFoldMass / foldMass : 1;
  const scaleRaise = raiseMass > 1e-9 ? targetRaiseMass / raiseMass : 1;
  const scaleOther = otherMass > 1e-9 ? targetOtherMass / otherMass : 1;

  const adjusted = distribution.map(entry => ({
    ...entry,
    probability:
      entry.probability *
      (entry.action === 'fold' ? scaleFold : entry.action === 'raise' ? scaleRaise : scaleOther)
  }));
  const adjustedTotal = adjusted.reduce((sum, entry) => sum + entry.probability, 0);
  return adjustedTotal > 1e-9
    ? adjusted.map(entry => ({ ...entry, probability: entry.probability / adjustedTotal }))
    : distribution;
}
