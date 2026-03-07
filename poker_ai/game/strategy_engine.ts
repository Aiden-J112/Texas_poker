// strategy_engine.ts

import { PlayerState, GameState } from '../game/game_state';
import { EquityCalculator } from '../hand_evaluation/equity_calculator';
import { ActionDecision } from '../game/action_sampler';
import { AbstractState, buildAbstractState } from '../strategy/abstractions';
import { getHandCategory } from '../strategy/buckets';
import { AIStyleProfile } from '../strategy/style_profile';


export class StrategyEngine {
  private equityCalculator: EquityCalculator;
  private style: AIStyleProfile;

  constructor(style: AIStyleProfile) {
    this.equityCalculator = new EquityCalculator(600);
    this.style = style;
  }

  generateDecision(player: PlayerState, gameState: GameState): ActionDecision {
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);
    const validActions = this.getValidActions(player, gameState);

    const abstractState = buildAbstractState(
      player,
      gameState,
      callAmount,
      this.equityCalculator
    );

    const strategy = this.computeStrategyDistribution(
      abstractState,
      validActions
    );

    return this.sampleAction(strategy, callAmount, gameState);
  }

  private getValidActions(player: PlayerState, gameState: GameState): string[] {
    const actions: string[] = [];
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);

    if (callAmount > 0 && player.chips >= callAmount) {
      actions.push('call');
      actions.push('fold');
    } else {
      actions.push('check');
    }

    if (player.chips > callAmount) {
      actions.push('bet');
    }

    return actions;
  }

  private computeStrategyDistribution(
    state: AbstractState,
    validActions: string[]
  ): Record<string, number> {
    const { equity, potOdds } = state;



    const category = getHandCategory(
      state.equity,
      state.hasFlushDraw || state.hasStraightDraw
    );


    const dist: Record<string, number> = {};

    // --- 基础 EV 判断 ---
    const isPlusEV = equity > potOdds;

    if (!isPlusEV) {
      dist['fold'] = 1 - this.style.looseFactor;
      dist['call'] = this.style.looseFactor;
    } else {
      switch (category) {

        case 'nuts':
          dist['bet'] = 0.9;
          dist['call'] = 0.1;
          break;

        case 'strongMade':
          dist['bet'] = this.style.aggression;
          dist['call'] = 1 - this.style.aggression;
          break;

        case 'mediumMade':
          dist['call'] = 0.6;
          dist['bet'] = this.style.semiBluffRate;
          dist['fold'] = 1 - 0.6 - this.style.semiBluffRate;
          break;

        case 'draw':
          dist['bet'] = this.style.semiBluffRate;
          dist['call'] = 0.5;
          dist['fold'] = 1 - this.style.semiBluffRate - 0.5;
          break;

        case 'weak':
          dist['call'] = this.style.looseFactor;
          dist['fold'] = 1 - this.style.looseFactor;
          break;

        case 'air':
          dist['bet'] = this.style.bluffRate;
          dist['fold'] = 1 - this.style.bluffRate;
          break;
      }

    }

    return this.normalize(dist, validActions);
  }

  private sampleAction(
    distribution: Record<string, number>,
    callAmount: number,
    gameState: GameState
  ): ActionDecision {
    const action = this.weightedRandom(distribution);

    if (action === 'call') {
      return { action: 'call', amount: callAmount };
    }

    if (action === 'bet') {
      const betSize = Math.floor(gameState.pot * this.style.betSizing);
      return { action: 'bet', amount: betSize };
    }

    return { action, amount: 0 };
  }

  private weightedRandom(dist: Record<string, number>): string {
    const r = Math.random();
    let sum = 0;

    for (const key in dist) {
      sum += dist[key];
      if (r <= sum) return key;
    }

    return Object.keys(dist)[0];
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
