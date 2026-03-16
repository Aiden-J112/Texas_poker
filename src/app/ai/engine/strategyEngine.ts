// strategy_engine.ts

import { AIPlayerState, AIGameState } from './aiTypes';
import { EquityCalculator } from '../evaluation/equityCalculator';
import { AbstractState, BoardTexture, buildAbstractState } from '../strategy/abstractions';
import { getHandCategory, HandCategory } from '../strategy/buckets';
import { AIStyleProfile } from '../strategy/styleProfile';

export interface StrategyResult {
  distribution: Record<string, number>;
  handCategory: HandCategory;
  boardTexture: BoardTexture;
  validActions: string[];
  callAmount: number;
}

export class StrategyEngine {
  private equityCalculator: EquityCalculator;
  private style: AIStyleProfile;

  constructor(style: AIStyleProfile) {
    this.equityCalculator = new EquityCalculator(600);
    this.style = style;
  }

  generateDecision(player: AIPlayerState, gameState: AIGameState): StrategyResult {
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);
    const bigBlind = Math.max(1, gameState.minBet);
    const validActions = this.getValidActions(player, gameState);

    const abstractState = buildAbstractState(
      player,
      gameState,
      callAmount,
      this.equityCalculator
    );

    const handCategory = getHandCategory(
      abstractState.equity,
      abstractState.hasFlushDraw || abstractState.hasStraightDraw
    );

    const distribution = this.computeStrategyDistribution(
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
      callAmount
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
    state: AbstractState,
    validActions: string[],
    category: HandCategory,
    callAmount: number,
    bigBlind: number
  ): Record<string, number> {
    const { equity, potOdds } = state;

    const dist: Record<string, number> = {};

    // --- Base EV check ---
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
    } else {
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
      }
    }

    if (callAmount === 0) {
      const checkProbability = (dist['call'] || 0) + (dist['fold'] || 0);
      if (checkProbability > 0) {
        dist['check'] = (dist['check'] || 0) + checkProbability;
      }
      delete dist['call'];
      delete dist['fold'];
    }

    if (callAmount > 0 && state.stage === 'preflop' && bigBlind > 0) {
      const openSize = callAmount / bigBlind;
      if (openSize <= 3.5) {
        const fold = dist['fold'] || 0;
        if (fold > 0) {
          const shift = Math.min(0.2, fold * 0.6);
          if (category === 'nuts' || category === 'strongMade') {
            dist['raise'] = (dist['raise'] || 0) + shift * 0.5;
            dist['call'] = (dist['call'] || 0) + shift * 0.5;
          } else if (category === 'mediumMade' || category === 'draw') {
            dist['call'] = (dist['call'] || 0) + shift * 0.8;
            dist['raise'] = (dist['raise'] || 0) + shift * 0.2;
          } else if (category === 'weak') {
            dist['call'] = (dist['call'] || 0) + shift;
          } else {
            dist['call'] = (dist['call'] || 0) + shift * 0.4;
            dist['raise'] = (dist['raise'] || 0) + shift * 0.1;
          }
          dist['fold'] = Math.max(0, fold - shift);
        }
      }
    }

    return this.normalize(dist, validActions);
  }

  private normalize(
    dist: Record<string, number>,
    validActions: string[]
  ): Record<string, number> {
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
