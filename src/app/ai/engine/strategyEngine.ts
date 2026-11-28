// strategy_engine.ts

import { AIPlayerState, AIGameState } from './aiTypes';
import { AIProfile, getAIProfile } from '../config/aiProfiles';
import { EquityCalculator } from '../evaluation/equityCalculator';
import { AbstractState, BoardTexture, buildAbstractState } from '../strategy/abstractions';
import { getHandCategory, HandCategory } from '../strategy/buckets';
import { OutsAnalyzer } from '../strategy/outsAnalyzer';
import { AIStyleProfile } from '../strategy/styleProfile';

export interface StrategyResult {
  distribution: Record<string, number>;
  handCategory: HandCategory;
  boardTexture: BoardTexture;
  validActions: string[];
  callAmount: number;
  abstractState: AbstractState;
}

export class StrategyEngine {
  private equityCalculator: EquityCalculator;
  private style: AIStyleProfile;
  private profile: AIProfile;
  private outsAnalyzer: OutsAnalyzer;

  constructor(style: AIStyleProfile, profile: AIProfile = getAIProfile('simple')) {
    this.equityCalculator = new EquityCalculator(600);
    this.style = style;
    this.profile = profile;
    this.outsAnalyzer = new OutsAnalyzer();
  }

  setProfile(profile: AIProfile): void {
    this.profile = profile;
    this.style = profile.style;
  }

  generateDecision(
    player: AIPlayerState,
    gameState: AIGameState,
    equityEstimate?: Pick<AbstractState, 'equity' | 'potOdds'> & { callAmount: number; validActions: string[] },
    /** 权益抽样随机流；AI 建议传入自己的一条，避免规则估值消耗全局随机数。 */
    random: () => number = Math.random
  ): StrategyResult {
    const callAmount = equityEstimate?.callAmount ?? Math.max(0, gameState.currentBet - player.chipsInPot);
    const bigBlind = Math.max(1, gameState.minBet);
    const validActions = equityEstimate?.validActions ?? this.getValidActions(player, gameState);

    const abstractState = buildAbstractState(
      player,
      gameState,
      callAmount,
      this.equityCalculator,
      equityEstimate,
      random
    );

    const handCategory = getHandCategory(
      abstractState.equity,
      abstractState.hasFlushDraw || abstractState.hasStraightDraw
    );

    const distribution = this.computeStrategyDistribution(
      player,
      gameState,
      abstractState,
      validActions,
      handCategory,
      callAmount,
      bigBlind
    );

    return {
      distribution,
      handCategory,
      boardTexture: abstractState.boardTexture,
      validActions,
      callAmount,
      abstractState
    };
  }

  private getValidActions(player: AIPlayerState, gameState: AIGameState): string[] {
    const actions: string[] = [];
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);

    if (player.chips <= 0) {
      return actions;
    }

    if (callAmount === 0) {
      actions.push('check');
      actions.push('raise');
    } else {
      actions.push('fold');
      actions.push('call');
      if (player.chips > callAmount) {
        actions.push('raise');
      }
    }

    return actions;
  }

  private computeStrategyDistribution(
    player: AIPlayerState,
    gameState: AIGameState,
    state: AbstractState,
    validActions: string[],
    category: HandCategory,
    callAmount: number,
    bigBlind: number
  ): Record<string, number> {
    let dist = this.buildBaseDistribution(state, category, callAmount);

    if (this.profile.rules.usePreflopRangeFilter) {
      dist = this.applyPreflopRangeFilter(player, gameState, state, dist, callAmount);
    } else if (callAmount > 0 && state.stage === 'preflop' && bigBlind > 0) {
      dist = this.applyGenericThreeBbShift(state, category, dist, callAmount, bigBlind);
    }

    if (this.profile.rules.useThreeBbResponse) {
      dist = this.applyThreeBbResponse(player, gameState, state, dist, callAmount, bigBlind);
    }

    if (this.profile.rules.useMediumDrawMix) {
      dist = this.applyMediumDrawMix(state, category, dist, callAmount);
    }

    if (this.profile.rules.useOutsGate) {
      dist = this.applyOutsGate(player, gameState, state, category, dist, callAmount);
    }

    if (callAmount === 0) {
      const checkProbability = (dist['call'] || 0) + (dist['fold'] || 0);
      if (checkProbability > 0) {
        dist['check'] = (dist['check'] || 0) + checkProbability;
      }
      delete dist['call'];
      delete dist['fold'];
    }

    return this.normalize(dist, validActions);
  }

  private buildBaseDistribution(
    state: AbstractState,
    category: HandCategory,
    callAmount: number
  ): Record<string, number> {
    const { equity, potOdds } = state;
    const dist: Record<string, number> = {};
    const isPlusEV = equity > potOdds;

    if (!isPlusEV) {
      const foldCap = 0.75;
      const fold = Math.min(1 - this.style.looseFactor, foldCap);
      const call = 1 - fold;
      dist['fold'] = fold;
      dist['call'] = call;

      if (category === 'draw') {
        const raise = Math.min(0.12, this.style.semiBluffRate);
        dist['raise'] = raise;
        dist['call'] = Math.max(0, call - raise);
      }

      if (category === 'air') {
        const raise = Math.min(0.1, Math.max(0.05, this.style.bluffRate));
        dist['raise'] = raise;
        dist['call'] = Math.max(0, (dist['call'] || 0) - raise);
      }
      return dist;
    }

    switch (category) {
      case 'nuts':
        dist['raise'] = 0.95;
        dist['call'] = 0.05;
        break;
      case 'strongMade':
        dist['raise'] = Math.max(0.55, this.style.aggression);
        dist['call'] = 1 - dist['raise'];
        break;
      case 'mediumMade':
        dist['call'] = 0.55;
        dist['raise'] = Math.min(0.35, this.style.semiBluffRate + 0.1);
        dist['fold'] = Math.max(0, 1 - dist['call'] - dist['raise']);
        break;
      case 'draw':
        dist['raise'] = Math.min(0.4, this.style.semiBluffRate + 0.15);
        dist['call'] = 0.45;
        dist['fold'] = Math.max(0, 1 - dist['raise'] - dist['call']);
        break;
      case 'weak':
        dist['call'] = Math.max(this.style.looseFactor, 0.2);
        dist['fold'] = 1 - dist['call'];
        break;
      case 'air':
        dist['raise'] = Math.min(0.35, Math.max(this.style.bluffRate, 0.15));
        dist['fold'] = 1 - dist['raise'];
        break;
      default:
        if (callAmount === 0) {
          dist['check'] = 1;
        } else {
          dist['fold'] = 1;
        }
        break;
    }

    return dist;
  }

  private applyGenericThreeBbShift(
    state: AbstractState,
    category: HandCategory,
    dist: Record<string, number>,
    callAmount: number,
    bigBlind: number
  ): Record<string, number> {
    const openSize = callAmount / bigBlind;
    if (openSize > 3.5) {
      return dist;
    }

    const fold = dist['fold'] || 0;
    if (fold <= 0) {
      return dist;
    }

    const next = { ...dist };
    const shift = Math.min(0.2, fold * 0.6);
    if (category === 'nuts' || category === 'strongMade') {
      next['raise'] = (next['raise'] || 0) + shift * 0.5;
      next['call'] = (next['call'] || 0) + shift * 0.5;
    } else if (category === 'mediumMade' || category === 'draw') {
      next['call'] = (next['call'] || 0) + shift * 0.8;
      next['raise'] = (next['raise'] || 0) + shift * 0.2;
    } else if (category === 'weak') {
      next['call'] = (next['call'] || 0) + shift;
    } else {
      next['call'] = (next['call'] || 0) + shift * 0.4;
      next['raise'] = (next['raise'] || 0) + shift * 0.1;
    }
    next['fold'] = Math.max(0, fold - shift);
    return next;
  }

  private applyPreflopRangeFilter(
    player: AIPlayerState,
    gameState: AIGameState,
    state: AbstractState,
    dist: Record<string, number>,
    callAmount: number
  ): Record<string, number> {
    if (state.stage !== 'preflop' || player.cards.length < 2) {
      return dist;
    }

    const handGroup = this.classifyPreflopGroup(player.cards);
    const position = this.classifyTablePosition(player, gameState);
    const isLate = position === 'late';

    if (handGroup === 'trash') {
      return callAmount > 0 ? { fold: 1 } : { check: 1 };
    }

    if (handGroup === 'speculative' && !isLate && callAmount > 0) {
      return { fold: 1 };
    }

    if (callAmount === 0) {
      if (handGroup === 'speculative') {
        return isLate ? { raise: 0.7, check: 0.3 } : { check: 1 };
      }
      if (handGroup === 'medium') {
        return { raise: 0.85, check: 0.15 };
      }
      return { raise: 0.95, check: 0.05 };
    }

    if (handGroup === 'medium') {
      return {
        fold: Math.min(0.25, dist['fold'] || 0.1),
        call: Math.max(0.65, dist['call'] || 0.65),
        raise: Math.min(0.15, dist['raise'] || 0.15)
      };
    }

    if (handGroup === 'speculative') {
      if (isLate && state.spr >= 8) {
        return { call: 0.85, fold: 0.15 };
      }
      return { fold: 1 };
    }

    return dist;
  }

  private applyThreeBbResponse(
    player: AIPlayerState,
    gameState: AIGameState,
    state: AbstractState,
    dist: Record<string, number>,
    callAmount: number,
    bigBlind: number
  ): Record<string, number> {
    if (state.stage !== 'preflop' || callAmount <= 0 || bigBlind <= 0 || player.cards.length < 2) {
      return dist;
    }

    const openSize = callAmount / bigBlind;
    if (openSize < 2.5 || openSize > 3.5) {
      return dist;
    }

    const handGroup = this.classifyPreflopGroup(player.cards);
    const position = this.classifyTablePosition(player, gameState);
    const isLate = position === 'late';

    if (handGroup === 'medium') {
      return { call: 0.75, raise: 0.15, fold: 0.1 };
    }
    if (handGroup === 'premium') {
      return { raise: 0.65, call: 0.35 };
    }
    if (handGroup === 'speculative') {
      if (isLate && state.spr >= 8) {
        return { call: 0.8, fold: 0.2 };
      }
      return { fold: 1 };
    }
    return { fold: 1 };
  }

  private applyOutsGate(
    player: AIPlayerState,
    gameState: AIGameState,
    state: AbstractState,
    category: HandCategory,
    dist: Record<string, number>,
    callAmount: number
  ): Record<string, number> {
    if (callAmount <= 0) {
      return dist;
    }
    if (state.stage !== 'flop' && state.stage !== 'turn') {
      return dist;
    }
    if (category !== 'mediumMade' && category !== 'draw') {
      return dist;
    }

    const outs = this.outsAnalyzer.analyze({
      holeCards: player.cards,
      communityCards: gameState.communityCards,
      stage: state.stage,
      activePlayers: gameState.activePlayers,
      potOdds: state.potOdds,
      equity: state.equity
    });

    if (outs.meetsThreshold) {
      return dist;
    }

    const next = { ...dist };
    next['fold'] = Math.max(0.75, next['fold'] || 0);

    const remain = Math.max(0, 1 - next['fold']);
    const continueWeight = (next['call'] || 0) + (next['raise'] || 0);
    if (continueWeight > 0) {
      const scale = remain / continueWeight;
      next['call'] = (next['call'] || 0) * scale;
      next['raise'] = (next['raise'] || 0) * scale;
    } else {
      next['call'] = remain;
    }
    return next;
  }

  private applyMediumDrawMix(
    state: AbstractState,
    category: HandCategory,
    dist: Record<string, number>,
    callAmount: number
  ): Record<string, number> {
    if (state.stage === 'preflop') {
      return dist;
    }
    if (category !== 'mediumMade' && category !== 'draw') {
      return dist;
    }

    if (callAmount === 0) {
      return { check: 0.5, raise: 0.5 };
    }
    return { call: 0.5, raise: 0.5, fold: 0 };
  }

  private classifyPreflopGroup(cards: AIPlayerState['cards']): 'premium' | 'medium' | 'speculative' | 'trash' {
    if (cards.length < 2) {
      return 'trash';
    }

    const first = rankToValue(cards[0].rank);
    const second = rankToValue(cards[1].rank);
    const high = Math.max(first, second);
    const low = Math.min(first, second);
    const suited = cards[0].suit === cards[1].suit;
    const isPair = first === second;

    if (isPair) {
      if (high >= 12) return 'premium';
      if (high >= 7) return 'medium';
      return 'speculative';
    }

    if (high === 14 && low === 13) {
      return 'premium';
    }
    if (high === 14 && low === 12) {
      return 'medium';
    }
    if (high === 14 && low === 11 && suited) {
      return 'medium';
    }
    if (high === 14 && suited && low >= 2 && low <= 10) {
      return 'speculative';
    }
    if (suited && Math.abs(high - low) === 1) {
      return 'speculative';
    }

    return 'trash';
  }

  private classifyTablePosition(player: AIPlayerState, gameState: AIGameState): 'early' | 'middle' | 'late' {
    const label = player.position.toUpperCase();
    if (label.includes('BTN') || label.includes('CO')) {
      return 'late';
    }
    if (label.includes('HJ') || label.includes('MP')) {
      return 'middle';
    }
    if (label.includes('UTG') || label.includes('SB') || label.includes('BB')) {
      return 'early';
    }

    const seatCount = gameState.players.length;
    if (seatCount <= 1) {
      return 'early';
    }
    const playerIndex = gameState.players.findIndex(item => item.id === player.id);
    const dealerIndex = gameState.players.findIndex(item => item.id === gameState.dealerId);
    if (playerIndex < 0 || dealerIndex < 0) {
      return 'early';
    }

    const offset = (playerIndex - dealerIndex + seatCount) % seatCount;
    if (seatCount <= 3) {
      return offset === 0 ? 'late' : 'early';
    }
    if (seatCount === 4) {
      return offset === 0 || offset === seatCount - 1 ? 'late' : 'early';
    }
    if (offset === 0 || offset === seatCount - 1) {
      return 'late';
    }
    if (offset === 1 || offset === seatCount - 2) {
      return 'middle';
    }
    return 'early';
  }

  private normalize(
    dist: Record<string, number>,
    validActions: string[]
  ): Record<string, number> {
    if (validActions.length === 0) {
      return {};
    }

    let total = 0;

    for (const action of validActions) {
      total += dist[action] || 0;
    }

    if (total === 0) {
      const equal = 1 / validActions.length;
      const fallback: Record<string, number> = {};
      validActions.forEach(a => (fallback[a] = equal));
      return fallback;
    }

    const normalized: Record<string, number> = {};
    validActions.forEach(a => {
      normalized[a] = (dist[a] || 0) / total;
    });

    return normalized;
  }
}

const rankToValue = (rank: string): number => {
  const mapping: Record<string, number> = {
    '2': 2,
    '3': 3,
    '4': 4,
    '5': 5,
    '6': 6,
    '7': 7,
    '8': 8,
    '9': 9,
    '10': 10,
    J: 11,
    Q: 12,
    K: 13,
    A: 14
  };
  return mapping[rank] || 0;
};
