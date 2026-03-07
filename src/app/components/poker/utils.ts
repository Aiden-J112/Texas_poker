
import { Hand } from 'pokersolver';

export type Suit = 'hearts' | 'diamonds' | 'clubs' | 'spades';
export type Rank = '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '10' | 'J' | 'Q' | 'K' | 'A';

export interface Card {
  suit: Suit;
  rank: Rank;
  id: string; // unique ID for React keys
}

export const SUITS: Suit[] = ['hearts', 'diamonds', 'clubs', 'spades'];
export const RANKS: Rank[] = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

export const createDeck = (): Card[] => {
  const deck: Card[] = [];
  SUITS.forEach((suit) => {
    RANKS.forEach((rank) => {
      deck.push({ suit, rank, id: `${Date.now()}-${Math.random().toString(36).substr(2, 9)}-${rank}-${suit}` });
    });
  });
  return shuffle(deck);
};

export const shuffle = (deck: Card[]): Card[] => {
  const newDeck = [...deck];
  for (let i = newDeck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [newDeck[i], newDeck[j]] = [newDeck[j], newDeck[i]];
  }
  return newDeck;
};

// Convert our Card to pokersolver string format (e.g. "Ah", "Td")
const toSolverFormat = (card: Card): string => {
  const s = card.suit.charAt(0); // 'h', 'd', 'c', 's'
  let r = card.rank as string;
  if (r === '10') r = 'T';
  return r + s;
};

export interface HandResult {
    playerId: number;
    handName: string; // e.g. "Two Pair", "Full House"
    rank: number; // Numeric score for comparison if needed
    isWinner: boolean;
    description: string; // Full description e.g. "Two Pair, Kings and 3s"
}

export const evaluateWinner = (players: { id: number, cards: Card[] }[], communityCards: Card[]): HandResult[] => {
    if (!players || players.length === 0 || !communityCards || communityCards.length < 3) {
      return [];
    }

    if (players.length === 1) {
      return [
        {
          playerId: players[0].id,
          handName: 'Fold Win',
          rank: 0,
          description: 'All opponents folded',
          isWinner: true
        }
      ];
    }

    try {
      const solverHands = players.map(p => {
          const allCards = [...p.cards, ...communityCards];
          const solverCards = allCards.map(toSolverFormat);
          // @ts-ignore - pokersolver types might be missing
          const solved = Hand.solve(solverCards);
          return {
              playerId: p.id,
              solvedHand: solved
          };
      });

      // @ts-ignore
      const winners = Hand.winners(solverHands.map(h => h.solvedHand)) || [];
      
      return solverHands.map(sh => {
          const isWinner = winners.includes(sh.solvedHand);
          return {
              playerId: sh.playerId,
              handName: sh.solvedHand.name,
              rank: sh.solvedHand.rank,
              description: sh.solvedHand.descr,
              isWinner
          };
      });
    } catch (error) {
      console.error('evaluateWinner failed:', error);
      return [];
    }
};
