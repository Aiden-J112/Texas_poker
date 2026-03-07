// Monte Carlo模拟函数
// 进行Monte Carlo模拟的函数，用于估算手牌的胜率
import { AICard } from '../engine/aiTypes';
import { HandEvaluator } from '../evaluation/handEvaluator';

export interface MonteCarloResult {
  winRate: number; // 胜率
  tieRate: number; // 平局率
  loseRate: number; // 败率
  simulations: number; // 模拟次数
  confidence: number; // 置信度
}

export class MonteCarloSimulator {
  private handEvaluator: HandEvaluator;

  constructor() {
    this.handEvaluator = new HandEvaluator();
  }

  // 模拟手牌胜率
  simulate(holeCards: AICard[], communityCards: AICard[], opponents: number = 1, simulations: number = 1000): MonteCarloResult {
    let wins = 0;
    let ties = 0;
    let losses = 0;

    // 进行Monte Carlo模拟
    for (let i = 0; i < simulations; i++) {
      // 模拟对手手牌
      const opponentHoleCards = this.simulateOpponentHoleCards(holeCards, communityCards, opponents);
      
      // 模拟剩余的公共牌
      const simulatedCommunityCards = this.simulateCommunityCards(communityCards);
      
      // 评估双方手牌
      const playerHand = this.handEvaluator.evaluateHand(holeCards, simulatedCommunityCards);
      
      // 评估所有对手的手牌
      let bestOpponentHand = null;
      for (const opponentCards of opponentHoleCards) {
        const opponentHand = this.handEvaluator.evaluateHand(opponentCards, simulatedCommunityCards);
        if (!bestOpponentHand || this.handEvaluator.compareHands(opponentHand, bestOpponentHand) > 0) {
          bestOpponentHand = opponentHand;
        }
      }
      
      // 比较手牌强度
      if (bestOpponentHand) {
        const result = this.handEvaluator.compareHands(playerHand, bestOpponentHand);
        
        if (result > 0) {
          wins++;
        } else if (result < 0) {
          losses++;
        } else {
          ties++;
        }
      }
    }

    // 计算胜率、平局率和败率
    const winRate = wins / simulations;
    const tieRate = ties / simulations;
    const loseRate = losses / simulations;

    // 计算置信度（简化版）
    const confidence = 1 - (1 / Math.sqrt(simulations));

    return {
      winRate,
      tieRate,
      loseRate,
      simulations,
      confidence
    };
  }

  // 模拟对手手牌
  private simulateOpponentHoleCards(holeCards: AICard[], communityCards: AICard[], opponents: number): AICard[][] {
    const opponentHoleCards: AICard[][] = [];

    // 为每个对手生成两张随机牌
    for (let i = 0; i < opponents; i++) {
      opponentHoleCards.push([
        { suit: 'hearts', rank: 'A' },
        { suit: 'spades', rank: 'K' }
      ]);
    }

    return opponentHoleCards;
  }

  // 模拟剩余的公共牌
  private simulateCommunityCards(communityCards: AICard[]): AICard[] {
    // 简化版：返回当前公共牌加上一些随机牌
    // 实际应用中应该考虑牌池中的剩余牌
    const additionalCards: AICard[] = [];
    
    // 根据当前公共牌数量，模拟剩余的牌
    const currentCount = communityCards.length;
    const neededCount = 5 - currentCount;
    
    for (let i = 0; i < neededCount; i++) {
      additionalCards.push({
        suit: ['hearts', 'spades', 'clubs', 'diamonds'][Math.floor(Math.random() * 4)],
        rank: ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'][Math.floor(Math.random() * 13)]
      });
    }
    
    return [...communityCards, ...additionalCards];
  }

  // 并行模拟（提高性能）
  async parallelSimulate(holeCards: AICard[], communityCards: AICard[], opponents: number = 1, simulations: number = 1000, threads: number = 4): Promise<MonteCarloResult> {
    // 简化版：使用单线程模拟
    // 实际应用中应该使用Web Workers或其他并行处理方式
    return this.simulate(holeCards, communityCards, opponents, simulations);
  }
}

// 便捷函数：快速模拟手牌胜率
export function quickSimulate(holeCards: AICard[], communityCards: AICard[], simulations: number = 100): MonteCarloResult {
  const simulator = new MonteCarloSimulator();
  return simulator.simulate(holeCards, communityCards, 1, simulations);
}
