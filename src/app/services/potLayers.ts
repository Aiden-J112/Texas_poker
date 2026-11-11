export interface PotContribution {
  playerId: number;
  committed: number;
  eligible: boolean;
  eligibleThrough?: number;
}

export interface PotLayer {
  amount: number;
  eligiblePlayerIds: number[];
  isUncalled?: boolean;
}

export function buildPotLayers(contributions: readonly PotContribution[]): PotLayer[] {
  const committed = contributions.filter(entry => entry.committed > 0);
  const amounts = committed.map(entry => entry.committed);
  const maxCommitment = Math.max(0, ...amounts);
  for (const { eligibleThrough } of contributions) {
    if (eligibleThrough !== undefined && eligibleThrough > 0 && eligibleThrough < maxCommitment) {
      amounts.push(eligibleThrough);
    }
  }
  const levels = [...new Set(amounts)].sort((a, b) => a - b);
  const pots: PotLayer[] = [];
  let previousLevel = 0;
  for (const level of levels) {
    const participants = committed.filter(entry => entry.committed >= level);
    const isUncalled = participants.length === 1;
    pots.push({
      amount: (level - previousLevel) * participants.length,
      ...(isUncalled ? { isUncalled } : {}),
      // A single contributor owns an uncalled return even after leaving or folding.
      eligiblePlayerIds: (isUncalled ? participants : contributions.filter(entry =>
        entry.eligible && (entry.eligibleThrough ?? entry.committed) >= level
      )).map(entry => entry.playerId)
    });
    previousLevel = level;
  }
  return pots;
}

export function inheritMatchedPotEligibility(layers: readonly PotLayer[], livePlayerIds: Iterable<number>): PotLayer[] {
  const live = new Set(livePlayerIds);
  let lastEligible = [...live];
  return layers.map(layer => {
    // Uncalled chips always go back to their contributor, including after a departure.
    if (layer.isUncalled) return layer;
    const eligible = layer.eligiblePlayerIds.filter(id => live.has(id));
    if (eligible.length > 0) lastEligible = eligible;
    return { ...layer, eligiblePlayerIds: lastEligible };
  });
}
