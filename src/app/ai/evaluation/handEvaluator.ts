// 手牌评估器
// 判断当前手牌的强度，生成牌型
import { AICard } from '../engine/aiTypes';

export interface HandRank {
  rank: number; // 牌型等级 (0-9，从高到低)
  name: string; // 牌型名称
  description: string; // 详细描述
  strength: number; // 手牌强度值 (0-1)
}

export class HandEvaluator {
  // 牌型等级定义 (从高到低)
  private static readonly HAND_RANKS = {
    ROYAL_FLUSH: 9,
    STRAIGHT_FLUSH: 8,
    FOUR_OF_A_KIND: 7,
    FULL_HOUSE: 6,
    FLUSH: 5,
    STRAIGHT: 4,
    THREE_OF_A_KIND: 3,
    TWO_PAIR: 2,
    ONE_PAIR: 1,
    HIGH_CARD: 0
  };

  // 评估手牌强度
  evaluateHand(holeCards: AICard[], communityCards: AICard[]): HandRank {
    // 组合手牌和公共牌
    const allCards = [...holeCards, ...communityCards];
    
    // 简化版：基于牌的数量返回一个基础强度
    // 实际应用中应该实现完整的手牌评估逻辑
    const cardCount = allCards.length;
    
    if (cardCount === 7) {
      // 河牌阶段，完整手牌
      return this.evaluateCompleteHand(allCards);
    } else if (cardCount === 5) {
      // 翻牌阶段
      return this.evaluateFlopHand(allCards);
    } else if (cardCount === 6) {
      // 转牌阶段
      return this.evaluateTurnHand(allCards);
    } else {
      // 翻牌前，只有两张手牌
      return this.evaluatePreflopHand(holeCards);
    }
  }

  // 评估完整手牌（河牌阶段）
  private evaluateCompleteHand(cards: AICard[]): HandRank {
    // 简化版：返回一个中等强度的牌型
    // 实际应用中应该实现完整的手牌评估逻辑
    return {
      rank: 4, // STRAIGHT
      name: 'Straight',
      description: '五张连续的牌',
      strength: 0.6
    };
  }

  // 评估翻牌阶段手牌
  private evaluateFlopHand(cards: AICard[]): HandRank {
    // 简化版：返回一个基础强度的牌型
    return {
      rank: 2, // TWO_PAIR
      name: 'Two Pair',
      description: '两对',
      strength: 0.4
    };
  }

  // 评估转牌阶段手牌
  private evaluateTurnHand(cards: AICard[]): HandRank {
    // 简化版：返回一个中等强度的牌型
    return {
      rank: 3, // THREE_OF_A_KIND
      name: 'Three of a Kind',
      description: '三条',
      strength: 0.5
    };
  }

  // 评估翻牌前手牌
  private evaluatePreflopHand(holeCards: AICard[]): HandRank {
    // 简化版：基于手牌的基本情况返回强度
    if (holeCards.length !== 2) {
      return {
        rank: 0, // HIGH_CARD
        name: 'High Card',
        description: '高牌',
        strength: 0.2
      };
    }

    // 简化版：假设是一对
    return {
      rank: 1, // ONE_PAIR
      name: 'One Pair',
      description: '一对',
      strength: 0.3
    };
  }

  // 比较两手牌的强度
  compareHands(hand1: HandRank, hand2: HandRank): number {
    if (hand1.rank > hand2.rank) return 1;
    if (hand1.rank < hand2.rank) return -1;
    if (hand1.strength > hand2.strength) return 1;
    if (hand1.strength < hand2.strength) return -1;
    return 0;
  }
}
