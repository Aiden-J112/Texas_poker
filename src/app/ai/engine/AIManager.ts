// AI manager
// Integrates AI modules and serves as the decision entry.
import { AIPlayerState, AIGameState } from './aiTypes';
import { StrategyEngine } from './strategyEngine';
import { ActionDecision, ActionSampler } from './actionSampler';
import { AIConfig, defaultConfig } from '../config/aiConfig';
import { AIProfile, AIProfileId, getAIProfile } from '../config/aiProfiles';
import { HandEvaluator } from '../evaluation/handEvaluator';
import { EquityCalculator } from '../evaluation/equityCalculator';
import type { JaxEquityEstimate, JaxRangeEquityInsights } from '../evaluation/jaxEquity';
import { BoardAnalyzer } from '../board/boardAnalyzer';
import { MonteCarloSimulator } from '../utils/monteCarlo';
import { AIStyleProfile } from '../strategy/styleProfile';
import { BoardTexture } from '../strategy/abstractions';
import { HandCategory } from '../strategy/buckets';

export interface AIDecisionContextInsights {
  equity: number;
  potOdds: number;
  spr: number;
  boardTexture: BoardTexture;
  handCategory: HandCategory;
  rangeEquity?: JaxRangeEquityInsights;
}

export interface AIDecisionStrategyInsights {
  distribution: Record<string, number>;
  validActions: string[];
  rules: AIProfile['rules'];
}

export interface AIDecisionInsights {
  context: AIDecisionContextInsights;
  strategy: AIDecisionStrategyInsights;
}

export interface AIDecision {
  action: string; // 'fold' | 'check' | 'call' | 'raise'
  amount: number; // raise extra amount
  confidence: number; // 0-1
  reasoning: string;
  insights: AIDecisionInsights;
}

export class AIManager {
  private config: AIConfig;
  private profile: AIProfile;
  private styleProfile: AIStyleProfile;
  private strategyEngine: StrategyEngine;
  private actionSampler: ActionSampler;
  private handEvaluator: HandEvaluator;
  private equityCalculator: EquityCalculator;
  private boardAnalyzer: BoardAnalyzer;
  private monteCarloSimulator: MonteCarloSimulator;

  constructor(config: AIConfig = defaultConfig, profile?: AIProfile) {
    const baseProfile = profile ? { ...profile } : getAIProfile('simple');
    this.config = { ...config };
    this.styleProfile = profile ? { ...baseProfile.style } : this.buildStyleProfile(config);
    this.profile = {
      ...baseProfile,
      config: { ...this.config },
      style: { ...this.styleProfile },
      rules: { ...baseProfile.rules }
    };

    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
    this.actionSampler = new ActionSampler(this.config, this.profile);
    this.handEvaluator = new HandEvaluator();
    this.equityCalculator = new EquityCalculator(this.config.monteCarloSamples);
    this.boardAnalyzer = new BoardAnalyzer();
    this.monteCarloSimulator = new MonteCarloSimulator();
  }

  /**
   * @param random 规则策略的抽样随机流（权益模拟 + 动作采样）。
   *               AI 建议会传入自己的一条，避免规则估值与回退消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  chooseAction(
    player: AIPlayerState,
    gameState: AIGameState,
    equityEstimate?: JaxEquityEstimate & { validActions: string[] },
    random: () => number = Math.random
  ): AIDecision {
    const boardAnalysis = this.boardAnalyzer.analyzeBoard(gameState.communityCards);
    const handRank = this.handEvaluator.evaluateHand(player.cards, gameState.communityCards);
    const equityResult = equityEstimate
      ?? this.equityCalculator.calculateEquity(player.cards, gameState.communityCards, 1, random);

    const strategyResult = this.strategyEngine.generateDecision(player, gameState, equityEstimate, random);
    const callAmount = strategyResult.callAmount;
    const minRaiseSize = Math.max(1, gameState.lastRaiseSize || gameState.minBet);
    const maxRaise = Math.max(0, player.chips - callAmount);

    const samplerDecision = this.actionSampler.makeDecision({
      distribution: strategyResult.distribution,
      callAmount,
      minRaiseSize,
      maxRaise,
      currentBet: gameState.currentBet,
      bigBlind: gameState.minBet,
      gameStage: gameState.gameStage,
      pot: gameState.pot,
      handCategory: strategyResult.handCategory,
      boardTexture: strategyResult.boardTexture,
      style: this.styleProfile
    }, random);

    const decision = this.integrateDecisions(
      samplerDecision,
      handRank,
      equityResult,
      boardAnalysis,
      strategyResult
    );
    if (equityEstimate) decision.insights.context.rangeEquity = equityEstimate.diagnostics;
    return decision;
  }

  private integrateDecisions(
    samplerDecision: ActionDecision,
    handRank: any,
    equityResult: any,
    boardAnalysis: any,
    strategyResult: ReturnType<StrategyEngine['generateDecision']>
  ): AIDecision {
    const action = samplerDecision.action;
    const amount = samplerDecision.amount;
    const confidence = this.calculateConfidence(handRank, equityResult, boardAnalysis);
    const reasoning = this.generateReasoning(action, handRank, equityResult, boardAnalysis);
    const insights: AIDecisionInsights = {
      context: {
        equity: strategyResult.abstractState.equity,
        potOdds: strategyResult.abstractState.potOdds,
        spr: strategyResult.abstractState.spr,
        boardTexture: strategyResult.boardTexture,
        handCategory: strategyResult.handCategory
      },
      strategy: {
        distribution: { ...strategyResult.distribution },
        validActions: [...strategyResult.validActions],
        rules: { ...this.profile.rules }
      }
    };

    return {
      action,
      amount,
      confidence,
      reasoning,
      insights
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
        return `手牌强度约 ${(handStrength * 100).toFixed(0)}%，胜率约 ${(winRate * 100).toFixed(0)}%，因此选择跟注。`;
      case 'check':
        return '当前无需投入筹码，选择过牌以控制底池。';
      case 'raise':
        return `牌面潜力约 ${(boardPotential * 100).toFixed(0)}%，预计可通过加注获得更高收益。`;
      case 'fold':
        return '当前牌力与赔率不支持继续投入，选择弃牌。';
      default:
        return `根据当前局势选择 ${action}。`;
    }
  }

  getConfig(): AIConfig {
    return { ...this.config };
  }

  setConfig(config: AIConfig): void {
    this.config = { ...config };
    this.styleProfile = this.buildStyleProfile(config);
    this.profile = {
      ...this.profile,
      config: { ...this.config },
      style: { ...this.styleProfile }
    };

    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
    this.actionSampler = new ActionSampler(this.config, this.profile);
    this.equityCalculator = new EquityCalculator(config.monteCarloSamples);
  }

  getDifficulty(): string {
    return this.profile.id === 'jax' ? 'hard' : 'easy';
  }

  setDifficulty(difficulty: string): void {
    switch (difficulty) {
      case 'easy':
        this.setProfile(getAIProfile('simple'));
        break;
      case 'medium':
      case 'hard':
        this.setProfile(getAIProfile('jax'));
        break;
      default:
        this.setProfile(getAIProfile('simple'));
        break;
    }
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
    this.styleProfile = { ...style };
    this.profile = {
      ...this.profile,
      style: { ...this.styleProfile }
    };
    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
  }

  setProfile(profile: AIProfile): void {
    this.profile = {
      ...profile,
      config: { ...profile.config },
      style: { ...profile.style },
      rules: { ...profile.rules }
    };
    this.config = { ...this.profile.config };
    this.styleProfile = { ...this.profile.style };
    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
    this.actionSampler = new ActionSampler(this.config, this.profile);
    this.equityCalculator = new EquityCalculator(this.config.monteCarloSamples);
  }

  getProfileId(): AIProfileId {
    return this.profile.id;
  }
}
