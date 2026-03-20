export interface PotOutcomeLike {
  eligiblePlayerIds: number[];
  winnerIds: number[];
}

export interface PayoutLike {
  playerId: number;
  amount: number;
}

const uniqueNumbers = (values: number[]): number[] => Array.from(new Set(values));

const getContestedPots = (pots: PotOutcomeLike[]): PotOutcomeLike[] => {
  return pots.filter(pot => (pot.eligiblePlayerIds?.length || 0) > 1);
};

export const getShowdownDisplayWinnerIds = (
  pots: PotOutcomeLike[] = [],
  payouts: PayoutLike[] = []
): number[] => {
  const contestedPots = getContestedPots(pots);
  const sourcePots = contestedPots.length > 0 ? contestedPots : pots;
  const winnerIds = uniqueNumbers(sourcePots.flatMap(pot => pot.winnerIds || []));

  if (winnerIds.length > 0) {
    return winnerIds;
  }

  return uniqueNumbers(
    payouts
      .filter(payout => payout.amount > 0)
      .map(payout => payout.playerId)
  );
};

export const getPrimaryShowdownWinnerId = (
  pots: PotOutcomeLike[] = [],
  payouts: PayoutLike[] = []
): number | null => {
  const winnerIds = getShowdownDisplayWinnerIds(pots, payouts);
  return winnerIds.length === 1 ? winnerIds[0] : null;
};

export const isShowdownSplitPot = (pots: PotOutcomeLike[] = []): boolean => {
  const contestedPots = getContestedPots(pots);
  const sourcePots = contestedPots.length > 0 ? contestedPots : pots;
  return sourcePots.some(pot => (pot.winnerIds?.length || 0) > 1);
};

export const getWinnerIdSetForHandResults = (
  pots: PotOutcomeLike[] = [],
  fallbackWinnerIds: number[] = []
): Set<number> => {
  const contestedWinnerIds = uniqueNumbers(
    getContestedPots(pots).flatMap(pot => pot.winnerIds || [])
  );
  const winnerIds = contestedWinnerIds.length > 0
    ? contestedWinnerIds
    : uniqueNumbers(fallbackWinnerIds);
  return new Set(winnerIds);
};
