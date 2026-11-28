// action_sampler.ts
// Sample a final action and amount from a strategy distribution.

import { AIConfig } from '../config/aiConfig';
import { AIProfile, getAIProfile } from '../config/aiProfiles';
import { BoardTexture } from '../strategy/abstractions';
import { HandCategory } from '../strategy/buckets';
import { AIStyleProfile } from '../strategy/styleProfile';

export interface ActionDecision {
  action: string;
  amount: number;
}

export interface ActionSamplingContext {
  distribution: Record<string, number>;
  callAmount: number;
  minRaiseSize: number;
  maxRaise: number;
  currentBet: number;
  bigBlind: number;
  gameStage: 'preflop' | 'flop' | 'turn' | 'river' | 'showdown' | 'idle';
  pot: number;
  handCategory: HandCategory;
  boardTexture: BoardTexture;
  style: AIStyleProfile;
}

export class ActionSampler {
  private config: AIConfig;
  private profile: AIProfile;

  constructor(config: AIConfig, profile: AIProfile = getAIProfile('simple')) {
    this.config = config;
    this.profile = profile;
  }

  setProfile(profile: AIProfile): void {
    this.profile = profile;
  }

  /**
   * @param random 动作抽样随机流。缺省用 `Math.random`；AI 建议会传入自己的一条，
   *               避免「打开建议面板」消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  makeDecision(context: ActionSamplingContext, random: () => number = Math.random): ActionDecision {
    const fallback = context.callAmount > 0 ? 'call' : 'check';
    const action = this.pickAction(context.distribution, fallback, random);

    if (action === 'call') {
      return { action: 'call', amount: context.callAmount };
    }

    if (action === 'raise') {
      const amount = this.calculateRaiseAmount(context);
      if (amount <= 0) {
        return {
          action: fallback,
          amount: fallback === 'call' ? context.callAmount : 0
        };
      }
      return { action: 'raise', amount };
    }

    return { action, amount: 0 };
  }

  private pickAction(distribution: Record<string, number>, fallback: string, random: () => number): string {
    const entries = Object.entries(distribution).filter(([, value]) => value > 0);
    if (entries.length === 0) {
      return fallback;
    }

    const total = entries.reduce((sum, [, value]) => sum + value, 0);
    if (total <= 0) {
      return fallback;
    }

    let roll = random() * total;
    for (const [action, value] of entries) {
      roll -= value;
      if (roll <= 0) {
        return action;
      }
    }

    return entries[0][0];
  }

  private calculateRaiseAmount(context: ActionSamplingContext): number {
    if (context.maxRaise <= 0) {
      return 0;
    }

    const preflopQuickRaise = this.getPreflopThreeBbRaise(context);
    if (preflopQuickRaise > 0) {
      return Math.min(preflopQuickRaise, context.maxRaise);
    }

    let baseAmount = 0;

    switch (context.handCategory) {
      case 'nuts':
      case 'strongMade':
        baseAmount = context.pot * 0.9;
        break;
      case 'mediumMade':
      case 'draw':
        baseAmount = context.pot * 0.6;
        break;
      case 'weak':
      case 'air':
        baseAmount = context.pot * 0.4;
        break;
      default:
        baseAmount = context.pot * 0.5;
        break;
    }

    const minPotBasedAmount =
      context.gameStage === 'preflop'
        ? 0
        : Math.floor(context.pot * this.profile.rules.minPostflopRaisePotRatio);

    const rawAmount = Math.max(context.minRaiseSize, Math.floor(baseAmount), minPotBasedAmount);
    return Math.min(rawAmount, context.maxRaise);
  }

  private getPreflopThreeBbRaise(context: ActionSamplingContext): number {
    if (context.gameStage !== 'preflop') {
      return 0;
    }
    if (context.bigBlind <= 0) {
      return 0;
    }

    const targetTotal = context.bigBlind * 3;
    const targetRaiseSize = targetTotal - context.currentBet;
    if (targetRaiseSize < context.minRaiseSize) {
      return 0;
    }
    return targetRaiseSize;
  }
}
