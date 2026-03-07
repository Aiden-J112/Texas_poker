// 其他工具函数
// 存放一些其他常用的辅助函数，如概率计算等
import { AICard } from '../engine/aiTypes';

// 计算组合数
function combination(n: number, k: number): number {
  if (k > n) return 0;
  if (k === 0 || k === n) return 1;
  k = Math.min(k, n - k); // 优化计算
  let result = 1;
  for (let i = 1; i <= k; i++) {
    result = result * (n - k + i) / i;
  }
  return result;
}

// 计算概率
export function calculateProbability(success: number, total: number): number {
  if (total === 0) return 0;
  return success / total;
}

// 计算手牌组合的概率
export function calculateHandProbability(handType: string): number {
  // 简化版：返回常见手牌的概率
  // 实际应用中应该根据牌池大小计算准确概率
  const probabilities: { [key: string]: number } = {
    'Royal Flush': 0.000154,
    'Straight Flush': 0.00139,
    'Four of a Kind': 0.0240,
    'Full House': 0.1441,
    'Flush': 0.1965,
    'Straight': 0.3925,
    'Three of a Kind': 2.1128,
    'Two Pair': 4.7539,
    'One Pair': 42.2569,
    'High Card': 50.1177
  };

  return probabilities[handType] || 0;
}

// 洗牌函数
export function shuffleCards(cards: AICard[]): AICard[] {
  const shuffled = [...cards];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

// 创建一副新牌
export function createDeck(): AICard[] {
  const suits = ['hearts', 'spades', 'clubs', 'diamonds'];
  const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const deck: AICard[] = [];

  for (const suit of suits) {
    for (const rank of ranks) {
      deck.push({ suit, rank });
    }
  }

  return shuffleCards(deck);
}

// 从牌池中抽取牌
export function drawCards(deck: AICard[], count: number): { cards: AICard[], remainingDeck: AICard[] } {
  if (count > deck.length) {
    return { cards: deck, remainingDeck: [] };
  }

  const cards = deck.slice(0, count);
  const remainingDeck = deck.slice(count);

  return { cards, remainingDeck };
}

// 计算牌值的数值
export function getRankValue(rank: string): number {
  const rankValues: { [key: string]: number } = {
    '2': 2,
    '3': 3,
    '4': 4,
    '5': 5,
    '6': 6,
    '7': 7,
    '8': 8,
    '9': 9,
    '10': 10,
    'J': 11,
    'Q': 12,
    'K': 13,
    'A': 14
  };

  return rankValues[rank] || 0;
}

// 检查是否为顺子
export function isStraight(cards: AICard[]): boolean {
  if (cards.length < 5) return false;

  // 提取牌值并排序
  const ranks = cards.map(card => getRankValue(card.rank)).sort((a, b) => a - b);

  // 检查是否有连续的5个牌值
  for (let i = 0; i <= ranks.length - 5; i++) {
    let isStraight = true;
    for (let j = 0; j < 4; j++) {
      if (ranks[i + j + 1] !== ranks[i + j] + 1) {
        isStraight = false;
        break;
      }
    }
    if (isStraight) return true;
  }

  return false;
}

// 检查是否为同花
export function isFlush(cards: AICard[]): boolean {
  if (cards.length < 5) return false;

  // 统计花色
  const suits: { [key: string]: number } = {};
  for (const card of cards) {
    suits[card.suit] = (suits[card.suit] || 0) + 1;
  }

  // 检查是否有5张或更多同花色的牌
  return Object.values(suits).some(count => count >= 5);
}

// 检查是否为对子
export function isPair(cards: AICard[]): boolean {
  if (cards.length < 2) return false;

  // 统计牌值
  const ranks: { [key: string]: number } = {};
  for (const card of cards) {
    ranks[card.rank] = (ranks[card.rank] || 0) + 1;
  }

  // 检查是否有对子
  return Object.values(ranks).some(count => count >= 2);
}

// 格式化概率为百分比
export function formatProbability(probability: number): string {
  return (probability * 100).toFixed(2) + '%';
}

// 计算期望价值
export function calculateExpectedValue(winProbability: number, winAmount: number, loseProbability: number, loseAmount: number): number {
  return (winProbability * winAmount) - (loseProbability * loseAmount);
}
