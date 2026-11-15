import type { GameStage } from '../../types/gameTypes';

/**
 * 单机 Talibus+ 的逐玩家对手记忆。
 *
 * 口径：
 * - 只接收真实牌桌成功执行过的公开行动，模拟搜索、底牌与亮牌都不会进入这里。
 * - 翻前与翻后分开积累；翻后各街共享同一份记忆。
 * - 面对压力时先记弃牌或继续；只有拥有加注权且继续时才进一步区分跟注或再加注。
 * - 可以主动下注或加注的每个机会都计入主动进攻分母。
 */

export type OpponentMemoryPhase = 'preflop' | 'postflop';
export type OpponentMemoryStreet = 'preflop' | 'flop' | 'turn' | 'river';
export type OpponentMemoryAction = 'fold' | 'check' | 'call' | 'raise';
export type OpponentContinuation = 'call' | 'raise';

/** 真实牌桌一次成功公开行动的行动前上下文。 */
export interface OpponentMemoryEvent {
  playerId: number;
  /** 同桌内递增的手牌序号，用于后续按新旧程度加权。 */
  hand: number;
  street: GameStage;
  action: OpponentMemoryAction;
  /** 行动前需要跟注的筹码；大于 0 表示面对下注压力。 */
  amountToCall: number;
  /** 行动前的底池。 */
  potBeforeAction: number;
  /** 加注时引擎接受的增量；其他动作为 0。 */
  amount: number;
  /** 行动前引擎给出的合法动作。 */
  validActions: readonly string[];
}

export interface PressureObservation {
  hand: number;
  street: OpponentMemoryStreet;
  /** 跟注额 / 行动前底池，越大代表下注压力越大。 */
  pressure: number;
  folded: boolean;
  /** 有加注权且继续时的选择；无加注权继续或弃牌时为 null。 */
  continuation: OpponentContinuation | null;
}

export interface AggressionObservation {
  hand: number;
  street: OpponentMemoryStreet;
  /** 本次投入底池的筹码 / 行动前底池。 */
  size: number;
  raised: boolean;
  /**
   * 这次进攻机会是否同时面对下注。
   *
   * 主动下注与面对下注是两种不同的机会：前者看「愿不愿意开火」，
   * 后者看「愿不愿意再加注」。折算进攻倾向时必须分开取分母，
   * 否则只用「面对下注且继续」的样本会把主动下注场景读成 0% 进攻。
   */
  facingPressure: boolean;
}

export interface PressureStats {
  opportunities: number;
  folds: number;
  continues: number;
  /** 仅统计拥有加注权且选择跟注的次数。 */
  calls: number;
  /** 仅统计拥有加注权且选择再加注的次数。 */
  raises: number;
  /** 无加注权（如短码全下后只能跟注或弃牌）时选择继续的次数，不计入跟注或再加注。 */
  limitedContinues: number;
  /** 最近观察窗口，供翻后相似压力加权使用。 */
  observations: PressureObservation[];
}

export interface AggressionStats {
  opportunities: number;
  raises: number;
  /** 其中主动下注（没有需要跟注的注额）的机会数。 */
  openingOpportunities: number;
  /** 其中主动下注且真的下注的次数。 */
  openingRaises: number;
  /** 其中面对下注时的加注机会数。 */
  facingOpportunities: number;
  /** 其中面对下注且选择再加注的次数。 */
  facingRaises: number;
  observations: AggressionObservation[];
}

export interface OpponentPhaseStats {
  pressure: PressureStats;
  aggression: AggressionStats;
}

export interface OpponentPlayerMemory {
  playerId: number;
  preflop: OpponentPhaseStats;
  postflop: OpponentPhaseStats;
}

export interface OpponentMemorySnapshot {
  /** 已记录的最大手牌序号。 */
  lastRecordedHand: number;
  players: OpponentPlayerMemory[];
}

const MAX_OBSERVATIONS = 240;
const MAX_PRESSURE = 3;

const STREET_LABELS: Partial<Record<GameStage, OpponentMemoryStreet>> = {
  betting: 'preflop',
  flop: 'flop',
  turn: 'turn',
  river: 'river'
};

export function opponentMemoryStreet(stage: GameStage): OpponentMemoryStreet | null {
  return STREET_LABELS[stage] ?? null;
}

/**
 * 快照里是否真的存在可用观察。
 *
 * `getSnapshot()` 即使一条记录都没有也会返回对象（`players: []`），
 * 因此不能用「快照非空」判断记忆是否可用：没有证据时记忆不可能改变分布，
 * 调用方必须保持路线一的抽样契约（复审问题 1）。
 */
export function hasOpponentMemoryEvidence(snapshot: OpponentMemorySnapshot): boolean {
  return snapshot.players.some(player =>
    player.preflop.pressure.opportunities > 0
    || player.preflop.aggression.opportunities > 0
    || player.postflop.pressure.opportunities > 0
    || player.postflop.aggression.opportunities > 0
  );
}

export function opponentMemoryPhase(street: OpponentMemoryStreet): OpponentMemoryPhase {
  return street === 'preflop' ? 'preflop' : 'postflop';
}

function createPressureStats(): PressureStats {
  return {
    opportunities: 0,
    folds: 0,
    continues: 0,
    calls: 0,
    raises: 0,
    limitedContinues: 0,
    observations: []
  };
}

function createAggressionStats(): AggressionStats {
  return {
    opportunities: 0,
    raises: 0,
    openingOpportunities: 0,
    openingRaises: 0,
    facingOpportunities: 0,
    facingRaises: 0,
    observations: []
  };
}

function createPhaseStats(): OpponentPhaseStats {
  return {
    pressure: createPressureStats(),
    aggression: createAggressionStats()
  };
}

function clonePhaseStats(stats: OpponentPhaseStats): OpponentPhaseStats {
  return {
    pressure: {
      ...stats.pressure,
      observations: stats.pressure.observations.map(observation => ({ ...observation }))
    },
    aggression: {
      ...stats.aggression,
      observations: stats.aggression.observations.map(observation => ({ ...observation }))
    }
  };
}

export class OpponentMemory {
  private hands = 0;
  private readonly players = new Map<number, OpponentPlayerMemory>();

  /** 重新开桌时清空全部记忆。 */
  reset(): void {
    this.players.clear();
    this.hands = 0;
  }

  /**
   * 记录一次真实公开行动。返回是否产生了观察样本。
   * 调用方必须先确认该行动已写入公开行动日志且仅执行一次。
   */
  record(event: OpponentMemoryEvent): boolean {
    const street = opponentMemoryStreet(event.street);
    if (!street) return false;
    if (!Number.isSafeInteger(event.playerId) || event.playerId < 0) return false;
    if (!Number.isSafeInteger(event.hand) || event.hand < 0) return false;
    if (!Number.isFinite(event.amountToCall) || event.amountToCall < 0) return false;
    if (!Number.isFinite(event.potBeforeAction) || event.potBeforeAction < 0) return false;
    if (!Number.isFinite(event.amount) || event.amount < 0) return false;
    if (!event.validActions.includes(event.action)) return false;

    const canRaise = event.validActions.includes('raise');
    const facingPressure = event.amountToCall > 0 && event.validActions.includes('call');
    if (!facingPressure && !canRaise) return false;

    const phase = this.ensurePlayer(event.playerId)[opponentMemoryPhase(street)];

    if (facingPressure) {
      const pressure =
        event.potBeforeAction > 0
          ? Math.min(MAX_PRESSURE, event.amountToCall / event.potBeforeAction)
          : MAX_PRESSURE;
      const folded = event.action === 'fold';
      const stats = phase.pressure;
      stats.opportunities += 1;
      if (folded) {
        stats.folds += 1;
      } else {
        stats.continues += 1;
        if (canRaise) {
          if (event.action === 'raise') {
            stats.raises += 1;
          } else {
            stats.calls += 1;
          }
        } else {
          stats.limitedContinues += 1;
        }
      }
      stats.observations.push({
        hand: event.hand,
        street,
        pressure,
        folded,
        continuation: !folded && canRaise ? (event.action === 'raise' ? 'raise' : 'call') : null
      });
      if (stats.observations.length > MAX_OBSERVATIONS) {
        stats.observations.shift();
      }
    }

    if (canRaise) {
      const raised = event.action === 'raise';
      const invested = (raised ? event.amount : 0) + (raised || event.action === 'call' ? event.amountToCall : 0);
      const size = event.potBeforeAction > 0 ? invested / event.potBeforeAction : 0;
      const stats = phase.aggression;
      stats.opportunities += 1;
      if (raised) {
        stats.raises += 1;
      }
      if (facingPressure) {
        stats.facingOpportunities += 1;
        if (raised) stats.facingRaises += 1;
      } else {
        stats.openingOpportunities += 1;
        if (raised) stats.openingRaises += 1;
      }
      stats.observations.push({ hand: event.hand, street, size, raised, facingPressure });
      if (stats.observations.length > MAX_OBSERVATIONS) {
        stats.observations.shift();
      }
    }

    this.hands = Math.max(this.hands, event.hand);
    return true;
  }

  getPlayerStats(playerId: number): OpponentPlayerMemory | null {
    const player = this.players.get(playerId);
    if (!player) return null;
    return {
      playerId: player.playerId,
      preflop: clonePhaseStats(player.preflop),
      postflop: clonePhaseStats(player.postflop)
    };
  }

  getSnapshot(): OpponentMemorySnapshot {
    return {
      lastRecordedHand: this.hands,
      players: [...this.players.values()]
        .sort((left, right) => left.playerId - right.playerId)
        .map(player => this.getPlayerStats(player.playerId) as OpponentPlayerMemory)
    };
  }

  private ensurePlayer(playerId: number): OpponentPlayerMemory {
    const existing = this.players.get(playerId);
    if (existing) return existing;

    const created: OpponentPlayerMemory = {
      playerId,
      preflop: createPhaseStats(),
      postflop: createPhaseStats()
    };
    this.players.set(playerId, created);
    return created;
  }
}
