// AI manager
// Integrates AI modules and serves as the decision entry.
import { AIPlayerState, AIGameState } from './aiTypes';
import { StrategyEngine } from './strategyEngine';
import { ActionDecision, ActionSampler } from './actionSampler';
import { AIConfig, defaultConfig } from '../config/aiConfig';
import { HandEvaluator } from '../evaluation/handEvaluator';
import { EquityCalculator } from '../evaluation/equityCalculator';
import { BoardAnalyzer } from '../board/boardAnalyzer';
import { MonteCarloSimulator } from '../utils/monteCarlo';
import { AIStyleProfile } from '../strategy/styleProfile';

export interface AIDecision {
  action: string; // 'fold' | 'check' | 'call' | 'raise'
  amount: number; // raise extra amount
  confidence: number; // 0-1
  reasoning: string;
}

export class AIManager {
  private config: AIConfig;
  private styleProfile: AIStyleProfile;
  private strategyEngine: StrategyEngine;
  private actionSampler: ActionSampler;
  private handEvaluator: HandEvaluator;
  private equityCalculator: EquityCalculator;
  private boardAnalyzer: BoardAnalyzer;
  private monteCarloSimulator: MonteCarloSimulator;

  constructor(config: AIConfig = defaultConfig) {
    this.config = config;
    this.styleProfile = this.buildStyleProfile(config);

    this.strategyEngine = new StrategyEngine(this.styleProfile);
    this.actionSampler = new ActionSampler(config);
    this.handEvaluator = new HandEvaluator();
    this.equityCalculator = new EquityCalculator(config.monteCarloSamples);
    this.boardAnalyzer = new BoardAnalyzer();
    this.monteCarloSimulator = new MonteCarloSimulator();
  }

  chooseAction(player: AIPlayerState, gameState: AIGameState): AIDecision {
    const boardAnalysis = this.boardAnalyzer.analyzeBoard(gameState.communityCards);
    const handRank = this.handEvaluator.evaluateHand(player.cards, gameState.communityCards);
    const equityResult = this.equityCalculator.calculateEquity(player.cards, gameState.communityCards);

    const strategyResult = this.strategyEngine.generateDecision(player, gameState);
    const callAmount = strategyResult.callAmount;
    const minRaiseSize = Math.max(1, gameState.lastRaiseSize || gameState.minBet);
    const maxRaise = Math.max(0, player.chips - callAmount);

    const samplerDecision = this.actionSampler.makeDecision({
      distribution: strategyResult.distribution,
      callAmount,
      minRaiseSize,
      maxRaise,
      pot: gameState.pot,
      handCategory: strategyResult.handCategory,
      boardTexture: strategyResult.boardTexture,
      style: this.styleProfile
    });

    return this.integrateDecisions(
      samplerDecision,
      handRank,
      equityResult,
      boardAnalysis
    );
  }

  private integrateDecisions(
    samplerDecision: ActionDecision,
    handRank: any,
    equityResult: any,
    boardAnalysis: any
  ): AIDecision {
    const action = samplerDecision.action;
    const amount = samplerDecision.amount;
    const confidence = this.calculateConfidence(handRank, equityResult, boardAnalysis);
    const reasoning = this.generateReasoning(action, handRank, equityResult, boardAnalysis);

    return {
      action,
      amount,
      confidence,
      reasoning
    };
  }

  private calculateConfidence(handRank: any, equityResult: any, boardAnalysis: any): number {
    const handStrength = handRank.strength || 0.5;
    const winRate = equityResult.winRate || 0.5;
    const boardPotential = boardAnalysis.potential || 0.5;

    return (handStrength + winRate + boardPotential) / 3;
  }

  private generateReasoning(action: string, handRank: any, equityResult: any, boardAnalysis: any): string {
    const safeRatio = (value: any) => {
      const num = typeof value === 'number' && Number.isFinite(value) ? value : 0.5;
      return Math.min(1, Math.max(0, num));
    };
    const handStrength = safeRatio(handRank?.strength);
    const winRate = safeRatio(equityResult?.winRate);
    const boardPotential = safeRatio(boardAnalysis?.potential);

    switch (action) {
      case 'call':
        return `手牌强度约 ${(handStrength * 100).toFixed(0)}%，胜率约 ${(winRate * 100).toFixed(0)}%，建议跟注。`;
      case 'check':
        return '当前无需跟注，选择过牌以控制底池。';
      case 'raise':
        return `牌面潜力约 ${(boardPotential * 100).toFixed(0)}%，具备进攻价值，建议加注。`;
      case 'fold':
        return '手牌强度与胜率偏低，选择弃牌。';
      default:
        return `根据当前局面选择 ${action}。`;
    }
  }
  getConfig(): AIConfig {
    return { ...this.config };
  }

  setConfig(config: AIConfig): void {
    this.config = config;
    this.styleProfile = this.buildStyleProfile(config);

    this.strategyEngine = new StrategyEngine(this.styleProfile);
    this.actionSampler = new ActionSampler(config);
    this.equityCalculator = new EquityCalculator(config.monteCarloSamples);
  }

  getDifficulty(): string {
    if (this.config.aggression < 0.4 && this.config.bluffRate < 0.2) {
      return 'easy';
    } else if (this.config.aggression < 0.7 && this.config.bluffRate < 0.4) {
      return 'medium';
    } else {
      return 'hard';
    }
  }

  setDifficulty(difficulty: string): void {
    let newConfig: AIConfig;

    switch (difficulty) {
      case 'easy':
        newConfig = {
          ...defaultConfig,
          aggression: 0.3,
          bluffRate: 0.1,
          tightness: 0.2,
          callThreshold: 0.1,
          raiseThreshold: 0.8,
          foldThreshold: 0.05
        };
        break;
      case 'medium':
        newConfig = {
          ...defaultConfig,
          aggression: 0.5,
          bluffRate: 0.2,
          tightness: 0.5,
          callThreshold: 0.3,
          raiseThreshold: 0.6,
          foldThreshold: 0.2
        };
        break;
      case 'hard':
        newConfig = {
          ...defaultConfig,
          aggression: 0.7,
          bluffRate: 0.3,
          tightness: 0.7,
          callThreshold: 0.5,
          raiseThreshold: 0.4,
          foldThreshold: 0.3
        };
        break;
      default:
        newConfig = defaultConfig;
    }

    this.setConfig(newConfig);
  }

  private buildStyleProfile(config: AIConfig): AIStyleProfile {
    return {
      aggression: config.aggression,
      bluffRate: config.bluffRate,
      semiBluffRate: 0.2,
      looseFactor: 0.1,
      betSizing: 0.6
    };
  }

  setStyleProfile(style: AIStyleProfile): void {
    this.styleProfile = style;
    this.strategyEngine = new StrategyEngine(this.styleProfile);
  }
}



