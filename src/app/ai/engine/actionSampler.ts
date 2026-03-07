// 动作采样器
// 根据策略引擎输出的概率分布，采样动作并加入一定随机性，避免过于机械的决策
import { AIPlayerState } from './aiTypes';
import { AIConfig } from '../config/aiConfig';

export interface ActionProbability {
  action: string;
  probability: number;
}

export interface ActionDecision {
  action: string;
  amount: number;
}

export class ActionSampler {
  private config: AIConfig;

  constructor(config: AIConfig) {
    this.config = config;
  }

  // 从概率分布中采样动作
  sampleAction(probabilities: ActionProbability[]): string {
    // 归一化概率
    const totalProbability = probabilities.reduce((sum, p) => sum + p.probability, 0);
    const normalizedProbabilities = probabilities.map(p => ({
      action: p.action,
      probability: p.probability / totalProbability
    }));

    // 生成随机数
    const random = Math.random();
    let cumulativeProbability = 0;

    // 根据概率选择动作
    for (const p of normalizedProbabilities) {
      cumulativeProbability += p.probability;
      if (random <= cumulativeProbability) {
        return p.action;
      }
    }

    // 默认返回第一个动作
    return probabilities[0]?.action || 'fold';
  }

  // 生成动作概率分布
  generateProbabilities(player: AIPlayerState, callAmount: number, validActions: string[]): ActionProbability[] {
    const probabilities: ActionProbability[] = [];

    // 根据AI配置和游戏状态生成概率
    validActions.forEach(action => {
      let probability = 0;

      switch (action) {
        case 'call':
          // 初级AI几乎总是跟注
          probability = 0.8;
          break;
        case 'check':
          // 可以check时优先check
          probability = 0.9;
          break;
        case 'bet':
          // 偶尔下注
          probability = 0.2;
          break;
        case 'fold':
          // 很少弃牌
          probability = 0.05;
          break;
      }

      probabilities.push({ action, probability });
    });

    return probabilities;
  }

  // 计算动作金额
  calculateActionAmount(action: string, player: AIPlayerState, callAmount: number, minRaise: number): number {
    switch (action) {
      case 'call':
        return callAmount;
      case 'bet':
      case 'raise':
        return Math.min(minRaise, player.chips);
      default:
        return 0;
    }
  }

  // 生成最终决策
  makeDecision(player: AIPlayerState, callAmount: number, minRaise: number, validActions: string[]): ActionDecision {
    const probabilities = this.generateProbabilities(player, callAmount, validActions);
    const action = this.sampleAction(probabilities);
    const amount = this.calculateActionAmount(action, player, callAmount, minRaise);

    return { action, amount };
  }
}
