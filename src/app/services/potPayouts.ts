import pokersolver from 'pokersolver';
import type { PlayerState } from '../types/gameTypes';
import { inheritMatchedPotEligibility, type PotLayer } from './potLayers';

export function solveShowdownHand(player: PlayerState, communityCards: PlayerState['cards']) {
  const cards = [...player.cards, ...communityCards].map(({ rank, suit }) => `${rank === '10' ? 'T' : rank}${suit[0]}`);
  return pokersolver.Hand.solve(cards);
}

export function allocateShowdownPots(
  layers: readonly PotLayer[],
  solvedHands: ReadonlyMap<number, ReturnType<typeof solveShowdownHand>>,
  seatOrder: readonly number[]
) {
  const payouts = new Map<number, number>();
  const credit = (playerId: number, amount: number) => payouts.set(playerId, (payouts.get(playerId) || 0) + amount);
  const pots = inheritMatchedPotEligibility(layers, solvedHands.keys()).map((pot, index) => {
    if (pot.isUncalled) {
      credit(pot.eligiblePlayerIds[0], pot.amount);
      return { ...pot, winnerIds: [pot.eligiblePlayerIds[0]] };
    }
    if (pot.eligiblePlayerIds.length === 0) return { ...layers[index], winnerIds: [] };
    const hands = pot.eligiblePlayerIds.map(id => solvedHands.get(id));
    const winners = pokersolver.Hand.winners(hands);
    const winnerIds = pot.eligiblePlayerIds.filter(id => winners.includes(solvedHands.get(id)));
    if (pot.amount > 0 && winnerIds.length > 0) {
      const ordered = [...winnerIds].sort((a, b) => seatOrder.indexOf(a) - seatOrder.indexOf(b));
      const share = Math.floor(pot.amount / ordered.length);
      const remainder = pot.amount - share * ordered.length;
      ordered.forEach((id, index) => credit(id, share + Number(index < remainder)));
    }
    return { ...pot, winnerIds };
  });
  return { pots, payouts };
}
