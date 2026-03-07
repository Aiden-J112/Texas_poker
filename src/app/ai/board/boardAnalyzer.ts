// 牌面分析器
// 分析当前牌面，判断牌面是否湿润、是否有顺子/同花等潜力
import { AICard } from '../engine/aiTypes';

export interface BoardAnalysis {
  isWet: boolean; // 牌面是否湿润（有多种可能的强牌）
  hasFlushDraw: boolean; // 是否有同花听牌
  hasStraightDraw: boolean; // 是否有顺子听牌
  hasPair: boolean; // 牌面是否有对子
  hasThreeOfAKind: boolean; // 牌面是否有三条
  highCard: string; // 牌面最大的牌
  suits: { [key: string]: number }; // 各花色的数量
  ranks: { [key: string]: number }; // 各牌值的数量
  potential: number; // 牌面潜力值 (0-1)
}

export class BoardAnalyzer {
  // 分析牌面
  analyzeBoard(communityCards: AICard[]): BoardAnalysis {
    if (communityCards.length === 0) {
      return this.getEmptyBoardAnalysis();
    }

    // 统计花色和牌值
    const suits = this.countSuits(communityCards);
    const ranks = this.countRanks(communityCards);

    // 分析牌面特征
    const isWet = this.isBoardWet(communityCards, suits, ranks);
    const hasFlushDraw = this.hasFlushPotential(suits);
    const hasStraightDraw = this.hasStraightPotential(ranks);
    const hasPair = this.hasPairOnBoard(ranks);
    const hasThreeOfAKind = this.hasThreeOfAKindOnBoard(ranks);
    const highCard = this.getHighCard(communityCards);
    const potential = this.calculateBoardPotential(isWet, hasFlushDraw, hasStraightDraw, hasPair, hasThreeOfAKind);

    return {
      isWet,
      hasFlushDraw,
      hasStraightDraw,
      hasPair,
      hasThreeOfAKind,
      highCard,
      suits,
      ranks,
      potential
    };
  }

  // 获取空牌面分析
  private getEmptyBoardAnalysis(): BoardAnalysis {
    return {
      isWet: false,
      hasFlushDraw: false,
      hasStraightDraw: false,
      hasPair: false,
      hasThreeOfAKind: false,
      highCard: '2',
      suits: {},
      ranks: {},
      potential: 0
    };
  }

  // 统计花色
  private countSuits(cards: AICard[]): { [key: string]: number } {
    const suits: { [key: string]: number } = {};
    
    cards.forEach(card => {
      suits[card.suit] = (suits[card.suit] || 0) + 1;
    });
    
    return suits;
  }

  // 统计牌值
  private countRanks(cards: AICard[]): { [key: string]: number } {
    const ranks: { [key: string]: number } = {};
    
    cards.forEach(card => {
      ranks[card.rank] = (ranks[card.rank] || 0) + 1;
    });
    
    return ranks;
  }

  // 判断牌面是否湿润
  private isBoardWet(cards: AICard[], suits: { [key: string]: number }, ranks: { [key: string]: number }): boolean {
    // 简化版：基于牌面特征判断
    // 实际应用中应该有更复杂的逻辑
    return this.hasFlushPotential(suits) || this.hasStraightPotential(ranks) || this.hasPairOnBoard(ranks);
  }

  // 判断是否有同花潜力
  private hasFlushPotential(suits: { [key: string]: number }): boolean {
    // 如果有3种或更多同花色的牌，则有同花潜力
    return Object.values(suits).some(count => count >= 3);
  }

  // 判断是否有顺子潜力
  private hasStraightPotential(ranks: { [key: string]: number }): boolean {
    // 简化版：如果有3种或更多不同的牌，则有顺子潜力
    // 实际应用中应该检查牌值是否连续
    return Object.keys(ranks).length >= 3;
  }

  // 判断牌面是否有对子
  private hasPairOnBoard(ranks: { [key: string]: number }): boolean {
    return Object.values(ranks).some(count => count >= 2);
  }

  // 判断牌面是否有三条
  private hasThreeOfAKindOnBoard(ranks: { [key: string]: number }): boolean {
    return Object.values(ranks).some(count => count >= 3);
  }

  // 获取牌面最大的牌
  private getHighCard(cards: AICard[]): string {
    const rankOrder = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    let highCard = '2';
    let highIndex = 0;

    cards.forEach(card => {
      const index = rankOrder.indexOf(card.rank);
      if (index > highIndex) {
        highIndex = index;
        highCard = card.rank;
      }
    });

    return highCard;
  }

  // 计算牌面潜力值
  private calculateBoardPotential(
    isWet: boolean,
    hasFlushDraw: boolean,
    hasStraightDraw: boolean,
    hasPair: boolean,
    hasThreeOfAKind: boolean
  ): number {
    let potential = 0;

    if (isWet) potential += 0.3;
    if (hasFlushDraw) potential += 0.2;
    if (hasStraightDraw) potential += 0.2;
    if (hasPair) potential += 0.15;
    if (hasThreeOfAKind) potential += 0.25;

    return Math.min(1, potential);
  }

  // 分析牌面对特定手牌的影响
  analyzeBoardForHand(communityCards: AICard[], holeCards: AICard[]): BoardAnalysis {
    // 组合牌面和手牌进行分析
    const allCards = [...communityCards, ...holeCards];
    return this.analyzeBoard(allCards);
  }
}
