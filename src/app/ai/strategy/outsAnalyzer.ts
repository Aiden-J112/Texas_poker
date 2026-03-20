import { AICard } from '../engine/aiTypes';

export interface OutsAnalyzerInput {
  holeCards: AICard[];
  communityCards: AICard[];
  stage: 'preflop' | 'flop' | 'turn' | 'river';
  activePlayers: number;
  potOdds: number;
  equity: number;
}

export interface OutsAnalysis {
  outs: number;
  hitRate: number;
  correctedHitRate: number;
  potOdds: number;
  meetsThreshold: boolean;
  isComplex: boolean;
}

const KNOWN_OUTS_BUCKETS = new Set([4, 6, 8, 9, 11, 12, 15]);

export class OutsAnalyzer {
  analyze(input: OutsAnalyzerInput): OutsAnalysis {
    const potOdds = clamp(input.potOdds, 0, 1);
    const equity = clamp(input.equity, 0, 1);

    if (input.stage !== 'flop' && input.stage !== 'turn') {
      const fallbackRate = equity;
      return {
        outs: 0,
        hitRate: fallbackRate,
        correctedHitRate: fallbackRate,
        potOdds,
        meetsThreshold: fallbackRate > potOdds,
        isComplex: false
      };
    }

    const cards = [...input.holeCards, ...input.communityCards];
    if (cards.length < 5) {
      return {
        outs: 0,
        hitRate: 0,
        correctedHitRate: 0,
        potOdds,
        meetsThreshold: false,
        isComplex: false
      };
    }

    const drawFeatures = this.detectDrawFeatures(input.holeCards, input.communityCards);
    const outs = this.estimateOuts(drawFeatures);
    const unseenCards = Math.max(1, 52 - input.holeCards.length - input.communityCards.length);
    const hitRate = this.calculateHitRate(outs, unseenCards, input.stage);
    const isComplex = this.isComplexBoard(drawFeatures, input.activePlayers, outs);
    const correctedHitRate = isComplex
      ? clamp(hitRate + clamp(equity - hitRate, -0.12, 0.12), 0, 1)
      : hitRate;

    return {
      outs,
      hitRate,
      correctedHitRate,
      potOdds,
      meetsThreshold: correctedHitRate > potOdds,
      isComplex
    };
  }

  private detectDrawFeatures(holeCards: AICard[], communityCards: AICard[]) {
    const allCards = [...holeCards, ...communityCards];
    const suitCounts = countValues(allCards.map(card => card.suit));
    const rankCounts = countValues(allCards.map(card => rankToNumber(card.rank)));
    const boardRankCounts = countValues(communityCards.map(card => rankToNumber(card.rank)));
    const boardRanks = communityCards.map(card => rankToNumber(card.rank));
    const holeRanks = holeCards.map(card => rankToNumber(card.rank));
    const rankSet = buildRankSet(allCards);

    const maxSuitCount = Math.max(0, ...Object.values(suitCounts));
    const hasFlushDraw = maxSuitCount === 4;
    const { hasOpenEnded, hasGutshot, hasMadeStraight } = detectStraightFeatures(rankSet);
    const boardMaxRank = boardRanks.length > 0 ? Math.max(...boardRanks) : 0;
    const hasTwoOvercards =
      holeRanks.length === 2 &&
      holeRanks[0] !== holeRanks[1] &&
      holeRanks.every(rank => rank > boardMaxRank) &&
      holeRanks.every(rank => !boardRanks.includes(rank));

    const holeImprovesPair = holeRanks.some(rank => (rankCounts[rank] || 0) >= 2);
    const pairCount = Object.values(rankCounts).filter(count => count >= 2).length;
    const hasTripsOrBetter = Object.values(rankCounts).some(count => count >= 3);
    const hasTwoPairOrTrips = pairCount >= 2 || hasTripsOrBetter;
    const boardPairedOrTrips = Object.values(boardRankCounts).some(count => count >= 2);
    const drawKinds = [hasFlushDraw, hasOpenEnded, hasGutshot, hasTwoOvercards].filter(Boolean).length;

    return {
      hasFlushDraw,
      hasOpenEnded: hasMadeStraight ? false : hasOpenEnded,
      hasGutshot: hasMadeStraight ? false : hasGutshot,
      hasTwoOvercards,
      holeImprovesPair,
      hasTwoPairOrTrips,
      boardPairedOrTrips,
      drawKinds
    };
  }

  private estimateOuts(features: ReturnType<OutsAnalyzer['detectDrawFeatures']>): number {
    if (features.hasFlushDraw && features.hasOpenEnded) {
      return 15;
    }
    if (features.hasFlushDraw && features.hasGutshot) {
      return 12;
    }
    if (features.hasFlushDraw && features.holeImprovesPair) {
      return 11;
    }
    if (features.hasFlushDraw) {
      return 9;
    }
    if (features.hasOpenEnded) {
      return 8;
    }
    if (features.hasTwoOvercards) {
      return 6;
    }
    if (features.hasGutshot || features.hasTwoPairOrTrips) {
      return 4;
    }
    return 0;
  }

  private isComplexBoard(
    features: ReturnType<OutsAnalyzer['detectDrawFeatures']>,
    activePlayers: number,
    outs: number
  ): boolean {
    if (activePlayers >= 3) {
      return true;
    }
    if (features.boardPairedOrTrips) {
      return true;
    }
    if (features.drawKinds >= 2 && !KNOWN_OUTS_BUCKETS.has(outs)) {
      return true;
    }
    return false;
  }

  private calculateHitRate(outs: number, unseen: number, stage: 'flop' | 'turn'): number {
    const safeOuts = Math.max(0, Math.min(outs, unseen));
    if (safeOuts <= 0) {
      return 0;
    }

    if (stage === 'turn') {
      return clamp(safeOuts / unseen, 0, 1);
    }

    if (unseen <= 1) {
      return clamp(safeOuts / unseen, 0, 1);
    }

    const missAll = combination(unseen - safeOuts, 2) / combination(unseen, 2);
    return clamp(1 - missAll, 0, 1);
  }
}

const countValues = <T extends string | number>(values: T[]): Record<T, number> => {
  const result = {} as Record<T, number>;
  for (const value of values) {
    result[value] = (result[value] || 0) + 1;
  }
  return result;
};

const rankToNumber = (rank: string): number => {
  const mapping: Record<string, number> = {
    '2': 2,
    '3': 3,
    '4': 4,
    '5': 5,
    '6': 6,
    '7': 7,
    '8': 8,
    '9': 9,
    '10': 10,
    J: 11,
    Q: 12,
    K: 13,
    A: 14
  };
  return mapping[rank] || 0;
};

const buildRankSet = (cards: AICard[]): Set<number> => {
  const set = new Set<number>();
  for (const card of cards) {
    const rank = rankToNumber(card.rank);
    if (rank <= 0) {
      continue;
    }
    set.add(rank);
    if (rank === 14) {
      set.add(1);
    }
  }
  return set;
};

const detectStraightFeatures = (rankSet: Set<number>) => {
  let hasOpenEnded = false;
  let hasGutshot = false;
  let hasMadeStraight = false;

  for (let start = 1; start <= 10; start += 1) {
    const sequence = [start, start + 1, start + 2, start + 3, start + 4];
    const hits = sequence.filter(rank => rankSet.has(rank)).length;
    if (hits === 5) {
      hasMadeStraight = true;
      continue;
    }
    if (hits !== 4) {
      continue;
    }
    const missing = sequence.find(rank => !rankSet.has(rank));
    if (missing === undefined) {
      continue;
    }
    if (missing === start || missing === start + 4) {
      hasOpenEnded = true;
    } else {
      hasGutshot = true;
    }
  }

  return { hasOpenEnded, hasGutshot, hasMadeStraight };
};

const combination = (n: number, k: number): number => {
  if (k < 0 || n < k) {
    return 0;
  }
  if (k === 0 || n === k) {
    return 1;
  }
  if (k === 1) {
    return n;
  }
  return (n * (n - 1)) / 2;
};

const clamp = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
};
