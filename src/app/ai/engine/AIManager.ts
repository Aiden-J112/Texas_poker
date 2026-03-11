// AI管理器
// 整合所有AI模块，作为AI的核心入口
import { AIPlayerState, AIGameState } from './aiTypes';
import { StrategyEngine } from './strategyEngine';
import { ActionSampler } from './actionSampler';
import { AIConfig, defaultConfig } from '../config/aiConfig';
import { HandEvaluator } from '../evaluation/handEvaluator';
import { EquityCalculator } from '../evaluation/equityCalculator';
import { BoardAnalyzer } from '../board/boardAnalyzer';
import { MonteCarloSimulator } from '../utils/monteCarlo';
import { AIStyleProfile } from '../strategy/styleProfile';

export interface AIDecision {
  action: string; // 动作类型: 'fold', 'check', 'call', 'bet', 'raise'
  amount: number; // 动作金额
  confidence: number; // 决策置信度 (0-1)
  reasoning: string; // 决策理由
}

export class AIManager {
  private config: AIConfig;
  private strategyEngine: StrategyEngine;
  private actionSampler: ActionSampler;
  private handEvaluator: HandEvaluator;
  private equityCalculator: EquityCalculator;
  private boardAnalyzer: BoardAnalyzer;
  private monteCarloSimulator: MonteCarloSimulator;

  constructor(config: AIConfig = defaultConfig) {
    this.config = config;
    
    // 从 AIConfig 构建 AIStyleProfile
    const styleProfile: AIStyleProfile = {
      aggression: config.aggression,
      bluffRate: config.bluffRate,
      semiBluffRate: 0.2, // 默认值
      looseFactor: 0.1, // 默认值
      betSizing: 0.6 // 默认值
    };
    
    this.strategyEngine = new StrategyEngine(styleProfile);
    this.actionSampler = new ActionSampler(config);
    this.handEvaluator = new HandEvaluator();
    this.equityCalculator = new EquityCalculator(config.monteCarloSamples);
    this.boardAnalyzer = new BoardAnalyzer();
    this.monteCarloSimulator = new MonteCarloSimulator();
  }

  // 为AI玩家选择动作
  chooseAction(player: AIPlayerState, gameState: AIGameState): AIDecision {
    // 分析牌面
    const boardAnalysis = this.boardAnalyzer.analyzeBoard(gameState.communityCards);
    
    // 评估手牌强度
    const handRank = this.handEvaluator.evaluateHand(player.cards, gameState.communityCards);
    
    // 计算胜率
    const equityResult = this.equityCalculator.calculateEquity(player.cards, gameState.communityCards);
    
    // 使用策略引擎生成决策
    const strategyDecision = this.strategyEngine.generateDecision(player, gameState);
    
    // 获取有效动作
    const validActions = this.getValidActions(player, gameState);
    
    // 计算跟注金额和最小加注金额
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);
    const minRaise = Math.max(1, gameState.lastRaiseSize || gameState.minBet);
    
    // 使用动作采样器生成最终决策
    const samplerDecision = this.actionSampler.makeDecision(player, callAmount, minRaise, validActions);
    
    // 整合决策
    const finalDecision = this.integrateDecisions(strategyDecision, samplerDecision, handRank, equityResult, boardAnalysis);
    
    return finalDecision;
  }

  // 获取有效动作
  private getValidActions(player: AIPlayerState, gameState: AIGameState): string[] {
    const actions: string[] = [];
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);

    if (player.chips > 0) {
      if (callAmount > 0) {
        actions.push('call');
        if (player.chips > callAmount) {
          actions.push('bet');
        }
      } else {
        actions.push('check');
        if (player.chips > 0) {
          actions.push('bet');
        }
      }

      actions.push('fold');
    }

    return actions;
  }

  // 整合多个决策源的结果
  private integrateDecisions(
    strategyDecision: any,
    samplerDecision: any,
    handRank: any,
    equityResult: any,
    boardAnalysis: any
  ): AIDecision {
    // 简化版：使用策略引擎的决策
    // 实际应用中应该基于多个决策源的权重进行整合
    const action = strategyDecision.action;
    const amount = strategyDecision.amount;
    
    // 计算置信度
    const confidence = this.calculateConfidence(handRank, equityResult, boardAnalysis);
    
    // 生成决策理由
    const reasoning = this.generateReasoning(action, handRank, equityResult, boardAnalysis);

    return {
      action,
      amount,
      confidence,
      reasoning
    };
  }

  // 计算决策置信度
  private calculateConfidence(handRank: any, equityResult: any, boardAnalysis: any): number {
    // 基于手牌强度、胜率和牌面分析计算置信度
    const handStrength = handRank.strength || 0.5;
    const winRate = equityResult.winRate || 0.5;
    const boardPotential = boardAnalysis.potential || 0.5;
    
    return (handStrength + winRate + boardPotential) / 3;
  }

  // 生成决策理由
  private generateReasoning(action: string, handRank: any, equityResult: any, boardAnalysis: any): string {
    switch (action) {
      case 'call':
        return `基于手牌强度 ${(handRank.strength * 100).toFixed(0)}% 和胜率 ${(equityResult.winRate * 100).toFixed(0)}%，选择跟注。`;
      case 'check':
        return `当前无需跟注，选择check。`;
      case 'bet':
        return `基于牌面潜力 ${(boardAnalysis.potential * 100).toFixed(0)}%，选择下注。`;
      case 'fold':
        return `手牌强度不足，选择弃牌。`;
      default:
        return `基于游戏状态选择 ${action}。`;
    }
  }

  // 获取AI配置
  getConfig(): AIConfig {
    return { ...this.config };
  }

  // 设置AI配置
  setConfig(config: AIConfig): void {
    this.config = config;
    
    // 从 AIConfig 构建 AIStyleProfile
    const styleProfile: AIStyleProfile = {
      aggression: config.aggression,
      bluffRate: config.bluffRate,
      semiBluffRate: 0.2, // 默认值
      looseFactor: 0.1, // 默认值
      betSizing: 0.6 // 默认值
    };
    
    // 重新初始化依赖配置的模块
    this.strategyEngine = new StrategyEngine(styleProfile);
    this.actionSampler = new ActionSampler(config);
    this.equityCalculator = new EquityCalculator(config.monteCarloSamples);
  }

  // 获取AI难度
  getDifficulty(): string {
    if (this.config.aggression < 0.4 && this.config.bluffRate < 0.2) {
      return 'easy';
    } else if (this.config.aggression < 0.7 && this.config.bluffRate < 0.4) {
      return 'medium';
    } else {
      return 'hard';
    }
  }

  // 设置AI难度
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
}
