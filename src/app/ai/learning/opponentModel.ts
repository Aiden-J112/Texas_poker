import { GameStage } from '../../types/gameTypes';
import { AIStyleProfile } from '../strategy/styleProfile';

interface Metric {
  value: number;
  samples: number;
}

interface HandFlags {
  vpip: boolean;
  pfr: boolean;
}

interface PlayerStats {
  handsSeen: number;
  vpip: Metric;
  pfr: Metric;
  afq: Metric;
  foldToBet: Metric;
  current: HandFlags;
}

interface OpponentAggregate {
  vpip: number;
  pfr: number;
  afq: number;
  foldToBet: number;
  handsSeen: number;
}

export class OpponentModel {
  private readonly alpha = 0.1;
  private readonly minHandsForAdapt = 20;
  private stats = new Map<number, PlayerStats>();

  reset(): void {
    this.stats.clear();
  }

  beginHand(playerIds: number[]): void {
    for (const id of playerIds) {
      const stat = this.ensureStats(id);
      if (stat.handsSeen > 0) {
        this.updateMetric(stat.vpip, stat.current.vpip ? 1 : 0);
        this.updateMetric(stat.pfr, stat.current.pfr ? 1 : 0);
      }
      stat.handsSeen += 1;
      stat.current = { vpip: false, pfr: false };
    }
  }

  recordAction(playerId: number, stage: GameStage, action: string, amountToCall: number): void {
    const stat = this.ensureStats(playerId);

    if (stage === 'betting') {
      if ((action === 'call' || action === 'raise') && amountToCall > 0) {
        stat.current.vpip = true;
      }
      if (action === 'raise') {
        stat.current.pfr = true;
      }
    }

    if (stage === 'flop' || stage === 'turn' || stage === 'river') {
      if (action === 'raise') {
        this.updateMetric(stat.afq, 1);
      } else if (action === 'call' || action === 'check') {
        this.updateMetric(stat.afq, 0);
      }
    }

    if (amountToCall > 0) {
      if (action === 'fold') {
        this.updateMetric(stat.foldToBet, 1);
      } else if (action === 'call' || action === 'raise') {
        this.updateMetric(stat.foldToBet, 0);
      }
    }
  }

  getAdaptiveStyle(
    baseStyle: AIStyleProfile,
    viewerId: number,
    activePlayerIds: number[]
  ): AIStyleProfile {
    const aggregate = this.getOpponentAggregate(viewerId, activePlayerIds);
    if (!aggregate) {
      return baseStyle;
    }

    const style = { ...baseStyle };

    if (aggregate.foldToBet > 0.55) {
      style.bluffRate += 0.05;
      style.semiBluffRate += 0.05;
    } else if (aggregate.foldToBet < 0.35) {
      style.bluffRate -= 0.05;
    }

    if (aggregate.vpip > 0.35) {
      style.bluffRate -= 0.05;
      style.aggression += 0.05;
    } else if (aggregate.vpip < 0.22) {
      style.bluffRate += 0.05;
    }

    if (aggregate.afq > 0.45) {
      style.looseFactor -= 0.05;
    } else if (aggregate.afq < 0.25) {
      style.looseFactor += 0.05;
      style.aggression += 0.05;
    }

    style.aggression = this.clamp(style.aggression, 0.05, 0.95);
    style.bluffRate = this.clamp(style.bluffRate, 0.05, 0.95);
    style.semiBluffRate = this.clamp(style.semiBluffRate, 0.05, 0.95);
    style.looseFactor = this.clamp(style.looseFactor, 0.05, 0.95);
    style.betSizing = this.clamp(style.betSizing, 0.05, 0.95);

    return style;
  }

  private getOpponentAggregate(viewerId: number, activePlayerIds: number[]): OpponentAggregate | null {
    let weightSum = 0;
    let vpip = 0;
    let pfr = 0;
    let afq = 0;
    let foldToBet = 0;

    for (const id of activePlayerIds) {
      if (id === viewerId) {
        continue;
      }
      const stat = this.stats.get(id);
      if (!stat || stat.handsSeen < this.minHandsForAdapt) {
        continue;
      }
      const weight = stat.handsSeen;
      weightSum += weight;
      vpip += stat.vpip.value * weight;
      pfr += stat.pfr.value * weight;
      afq += stat.afq.value * weight;
      foldToBet += stat.foldToBet.value * weight;
    }

    if (weightSum <= 0) {
      return null;
    }

    return {
      vpip: vpip / weightSum,
      pfr: pfr / weightSum,
      afq: afq / weightSum,
      foldToBet: foldToBet / weightSum,
      handsSeen: weightSum
    };
  }

  private ensureStats(playerId: number): PlayerStats {
    const existing = this.stats.get(playerId);
    if (existing) {
      return existing;
    }

    const stat: PlayerStats = {
      handsSeen: 0,
      vpip: { value: 0, samples: 0 },
      pfr: { value: 0, samples: 0 },
      afq: { value: 0, samples: 0 },
      foldToBet: { value: 0, samples: 0 },
      current: { vpip: false, pfr: false }
    };

    this.stats.set(playerId, stat);
    return stat;
  }

  private updateMetric(metric: Metric, value: number): void {
    if (metric.samples === 0) {
      metric.value = value;
    } else {
      metric.value = this.alpha * value + (1 - this.alpha) * metric.value;
    }
    metric.samples += 1;
  }

  private clamp(value: number, min: number, max: number): number {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }
}
