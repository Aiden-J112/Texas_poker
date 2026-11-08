export interface PotOutcomeLike {
  eligiblePlayerIds: number[];
  winnerIds: number[];
  isUncalled?: boolean;
}

export interface PayoutLike {
  playerId: number;
  amount: number;
}

type ShowdownPot = PotOutcomeLike & { amount: number };

const samePlayerIds = (left: number[], right: number[]) =>
  left.length === right.length && left.every((id, index) => id === right[index]);

export function getShowdownDisplayPots(pots: ShowdownPot[] = []): ShowdownPot[] {
  const displayPots: ShowdownPot[] = [];
  for (const pot of pots) {
    const previous = displayPots[displayPots.length - 1];
    // Folded contributions can create several layers of the same pot.
    // Combine the display rows without changing the settled payouts.
    if (previous && !previous.isUncalled && !pot.isUncalled &&
      samePlayerIds(previous.eligiblePlayerIds, pot.eligiblePlayerIds) &&
      samePlayerIds(previous.winnerIds, pot.winnerIds)) {
      previous.amount += pot.amount;
    } else {
      displayPots.push({ ...pot });
    }
  }
  return displayPots;
}

const uniqueNumbers = (values: number[]): number[] => Array.from(new Set(values));

const getContestedPots = (pots: PotOutcomeLike[]): PotOutcomeLike[] => {
  return pots.filter(pot => !pot.isUncalled && (pot.eligiblePlayerIds?.length || 0) > 1);
};

export const getShowdownDisplayWinnerIds = (
  pots: PotOutcomeLike[] = [],
  payouts: PayoutLike[] = []
): number[] => {
  const contestedPots = getContestedPots(pots);
  const sourcePots = contestedPots.length > 0 ? contestedPots : pots.filter(pot => !pot.isUncalled);
  const winnerIds = uniqueNumbers(sourcePots.flatMap(pot => pot.winnerIds || []));

  if (winnerIds.length > 0 || pots.length > 0) {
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
  const sourcePots = contestedPots.length > 0 ? contestedPots : pots.filter(pot => !pot.isUncalled);
  return sourcePots.some(pot => (pot.winnerIds?.length || 0) > 1);
};

export const getWinnerIdSetForHandResults = (
  pots: PotOutcomeLike[] = [],
  fallbackWinnerIds: number[] = []
): Set<number> => {
  const winnerIds = pots.length > 0
    ? getShowdownDisplayWinnerIds(pots)
    : uniqueNumbers(fallbackWinnerIds);
  return new Set(winnerIds);
};
