// abstractions.ts

import { AIPlayerState, AIGameState, AICard } from '../engine/aiTypes';
import { EquityCalculator } from '../evaluation/equityCalculator';

export type BoardTexture = 'dry' | 'semiWet' | 'wet';

export interface AbstractState {
  equity: number;
  potOdds: number;
  spr: number;
  stage: 'preflop' | 'flop' | 'turn' | 'river';
  position: 'IP' | 'OOP';
  boardTexture: BoardTexture;
  hasFlushDraw: boolean;
  hasStraightDraw: boolean;
}

export function buildAbstractState(
  player: AIPlayerState,
  gameState: AIGameState,
  callAmount: number,
  equityCalculator: EquityCalculator,
  estimate?: Pick<AbstractState, 'equity' | 'potOdds'>,
  /** 权益抽样随机流；AI 建议传入自己的一条，避免规则估值消耗全局随机数。 */
  random: () => number = Math.random
): AbstractState {

  const equity = estimate?.equity ?? equityCalculator.calculateEquity(
    player.cards,
    gameState.communityCards,
    gameState.activePlayers - 1,
    random
  ).equity;

  const potOdds = estimate?.potOdds ?? (callAmount === 0 ? 0 : callAmount / (gameState.pot + callAmount));

  const spr =
    gameState.pot > 0
      ? player.chips / gameState.pot
      : 0;

  const { texture, hasFlushDraw, hasStraightDraw } =
    analyzeBoard(gameState.communityCards);

  return {
    equity,
    potOdds,
    spr,
    stage: (gameState.gameStage === 'showdown' || gameState.gameStage === 'idle' ? 'river' : gameState.gameStage),
    position: player.position === 'BTN' ? 'IP' : 'OOP',
    boardTexture: texture,
    hasFlushDraw,
    hasStraightDraw
  };
}

// =====================================
// Board 分析逻辑
// =====================================

function analyzeBoard(cards: AICard[]) {

  if (cards.length < 3) {
    return {
      texture: 'dry' as BoardTexture,
      hasFlushDraw: false,
      hasStraightDraw: false
    };
  }

  const suitsCount: Record<string, number> = {};
  const ranks = cards.map(c => rankToNumber(c.rank)).sort((a, b) => a - b);

  for (const c of cards) {
    suitsCount[c.suit] = (suitsCount[c.suit] || 0) + 1;
  }

  const maxSuit = Math.max(...Object.values(suitsCount));

  const hasFlushDraw = maxSuit >= 3;

  const hasStraightDraw = detectStraightPotential(ranks);

  let texture: BoardTexture = 'dry';

  if (hasFlushDraw && hasStraightDraw) {
    texture = 'wet';
  } else if (hasFlushDraw || hasStraightDraw) {
    texture = 'semiWet';
  }

  return {
    texture,
    hasFlushDraw,
    hasStraightDraw
  };
}

function rankToNumber(rank: string): number {
  const map: Record<string, number> = {
    '2': 2, '3': 3, '4': 4, '5': 5,
    '6': 6, '7': 7, '8': 8, '9': 9,
    '10': 10, 'J': 11, 'Q': 12,
    'K': 13, 'A': 14
  };
  return map[rank];
}

function detectStraightPotential(ranks: number[]): boolean {
  if (ranks.length < 3) return false;

  for (let i = 0; i < ranks.length - 2; i++) {
    if (
      ranks[i + 1] - ranks[i] <= 2 &&
      ranks[i + 2] - ranks[i + 1] <= 2
    ) {
      return true;
    }
  }

  return false;
}
