// equity_calculator.ts
// 完整 Monte Carlo 胜率计算器（支持多对手 + 无重复牌）

import { AICard } from '../engine/aiTypes';
import { HandEvaluator } from './handEvaluator';
import pokersolver from 'pokersolver';

export interface EquityResult {
  winRate: number;
  tieRate: number;
  loseRate: number;
  equity: number; // win + tie*0.5
  simulations: number;
}

export class EquityCalculator {
  private handEvaluator: HandEvaluator;
  private simulations: number;

  private suits = ['hearts', 'spades', 'clubs', 'diamonds'];
  private ranks = [
    '2', '3', '4', '5', '6', '7',
    '8', '9', '10', 'J', 'Q', 'K', 'A'
  ];

  constructor(simulations: number = 600) {
    this.handEvaluator = new HandEvaluator();
    this.simulations = simulations;
  }

  // =========================
  // 主接口
  // =========================
  /**
   * @param random 抽样随机流。缺省用 `Math.random`；AI 建议会传入自己的一条流，
   *               避免规则估值顺手消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  calculateEquity(
    holeCards: AICard[],
    communityCards: AICard[],
    opponents: number = 1,
    random: () => number = Math.random
  ): EquityResult {

    let wins = 0;
    let ties = 0;

    for (let i = 0; i < this.simulations; i++) {

      const knownCards = [...holeCards, ...communityCards];

      const deck = this.buildDeckExcluding(knownCards);

      // 发对手牌
      const opponentHands: AICard[][] = [];
      for (let o = 0; o < opponents; o++) {
        opponentHands.push(this.drawRandomCards(deck, 2, random));
      }

      // 补全公共牌
      const remainingBoardCount = 5 - communityCards.length;
      const fullBoard = [
        ...communityCards,
        ...this.drawRandomCards(deck, remainingBoardCount, random)
      ];

      // 评估玩家
      const playerHand = this.solveWithPokerSolver(holeCards, fullBoard);

      let playerBeaten = false;
      let tie = false;

      for (const opp of opponentHands) {
        const oppHand = this.solveWithPokerSolver(opp, fullBoard);
        // @ts-ignore pokersolver typing is loose
        const winners = SolverHand.winners([playerHand, oppHand]);
        const playerWins = winners.includes(playerHand);
        const opponentWins = winners.includes(oppHand);

        if (!playerWins && opponentWins) {
          playerBeaten = true;
          break;
        }

        if (playerWins && opponentWins) {
          tie = true;
        }
      }

      if (!playerBeaten && !tie) {
        wins++;
      } else if (!playerBeaten && tie) {
        ties++;
      }
    }

    const winRate = wins / this.simulations;
    const tieRate = ties / this.simulations;
    const loseRate = 1 - winRate - tieRate;
    const equity = winRate + tieRate * 0.5;

    return {
      winRate,
      tieRate,
      loseRate,
      equity,
      simulations: this.simulations
    };
  }

  // =========================
  // 构建牌堆（移除已知牌）
  // =========================
  private buildDeckExcluding(excluded: AICard[]): AICard[] {
    const deck: AICard[] = [];

    for (const suit of this.suits) {
      for (const rank of this.ranks) {
        const card = { suit, rank };

        if (!this.containsCard(excluded, card)) {
          deck.push(card);
        }
      }
    }

    return deck;
  }

  // =========================
  // 抽随机牌（不会重复）
  // =========================
  private drawRandomCards(deck: AICard[], count: number, random: () => number): AICard[] {
    const drawn: AICard[] = [];

    for (let i = 0; i < count; i++) {
      const index = Math.floor(random() * deck.length);
      drawn.push(deck[index]);
      deck.splice(index, 1);
    }

    return drawn;
  }

  // =========================
  // 工具函数
  // =========================
  private containsCard(cards: AICard[], target: AICard): boolean {
    return cards.some(
      c => c.suit === target.suit && c.rank === target.rank
    );
  }

  private solveWithPokerSolver(holeCards: AICard[], communityCards: AICard[]): any {
    const solverCards = [...holeCards, ...communityCards].map(card => {
      const suit = card.suit.charAt(0);
      const rank = card.rank === '10' ? 'T' : card.rank;
      return `${rank}${suit}`;
    });
    // @ts-ignore pokersolver typing is loose
    return SolverHand.solve(solverCards);
  }

  // 可选保留：标准 pot odds
  calculatePotOdds(pot: number, callAmount: number): number {
    if (callAmount === 0) return 0;
    return callAmount / (pot + callAmount);
  }
}

const { Hand: SolverHand } = pokersolver;
