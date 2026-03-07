class PokerEngine {
  constructor() {
    this.deck = [];
    this.players = [];
    this.communityCards = [];
    this.pot = 0;
    this.currentBet = 0;
    this.initializeDeck();
  }

  initializeDeck() {
    const suits = ['hearts', 'diamonds', 'clubs', 'spades'];
    const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    
    this.deck = [];
    for (const suit of suits) {
      for (const rank of ranks) {
        this.deck.push({ suit, rank });
      }
    }
  }

  shuffleDeck() {
    for (let i = this.deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]];
    }
  }

  addPlayer(player) {
    this.players.push(player);
  }

  removePlayer(playerId) {
    this.players = this.players.filter(player => player.id !== playerId);
  }

  dealCards() {
    this.shuffleDeck();
    this.communityCards = [];
    this.pot = 0;
    this.currentBet = 0;

    for (const player of this.players) {
      player.cards = [this.deck.pop(), this.deck.pop()];
      player.inGame = true;
      player.chipsInPot = 0;
    }
  }

  flop() {
    this.deck.pop(); // 烧牌
    this.communityCards.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
  }

  turn() {
    this.deck.pop(); // 烧牌
    this.communityCards.push(this.deck.pop());
  }

  river() {
    this.deck.pop(); // 烧牌
    this.communityCards.push(this.deck.pop());
  }

  evaluateHand(cards) {
    const allCards = [...cards, ...this.communityCards];
    allCards.sort((a, b) => this.getCardValue(b.rank) - this.getCardValue(a.rank));

    if (this.isRoyalFlush(allCards)) return { rank: 9, name: '皇家同花顺' };
    if (this.isStraightFlush(allCards)) return { rank: 8, name: '同花顺' };
    if (this.isFourOfAKind(allCards)) return { rank: 7, name: '四条' };
    if (this.isFullHouse(allCards)) return { rank: 6, name: '葫芦' };
    if (this.isFlush(allCards)) return { rank: 5, name: '同花' };
    if (this.isStraight(allCards)) return { rank: 4, name: '顺子' };
    if (this.isThreeOfAKind(allCards)) return { rank: 3, name: '三条' };
    if (this.isTwoPair(allCards)) return { rank: 2, name: '两对' };
    if (this.isOnePair(allCards)) return { rank: 1, name: '一对' };
    return { rank: 0, name: '高牌' };
  }

  getCardValue(rank) {
    const values = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };
    return values[rank];
  }

  isRoyalFlush(cards) {
    return this.isStraightFlush(cards) && cards[0].rank === 'A' && cards[4].rank === '10';
  }

  isStraightFlush(cards) {
    return this.isFlush(cards) && this.isStraight(cards);
  }

  isFourOfAKind(cards) {
    const counts = this.getRankCounts(cards);
    return Object.values(counts).includes(4);
  }

  isFullHouse(cards) {
    const counts = this.getRankCounts(cards);
    const values = Object.values(counts);
    return values.includes(3) && values.includes(2);
  }

  isFlush(cards) {
    const suits = cards.map(card => card.suit);
    return suits.every(suit => suit === suits[0]);
  }

  isStraight(cards) {
    for (let i = 0; i < cards.length - 4; i++) {
      let straight = true;
      for (let j = 0; j < 4; j++) {
        if (this.getCardValue(cards[i + j].rank) !== this.getCardValue(cards[i + j + 1].rank) + 1) {
          straight = false;
          break;
        }
      }
      if (straight) return true;
    }
    
    // 特殊情况：A-2-3-4-5
    const lowAceStraight = ['A', '2', '3', '4', '5'];
    const ranks = cards.map(card => card.rank);
    return lowAceStraight.every(rank => ranks.includes(rank));
  }

  isThreeOfAKind(cards) {
    const counts = this.getRankCounts(cards);
    return Object.values(counts).includes(3);
  }

  isTwoPair(cards) {
    const counts = this.getRankCounts(cards);
    const pairs = Object.values(counts).filter(count => count === 2);
    return pairs.length === 2;
  }

  isOnePair(cards) {
    const counts = this.getRankCounts(cards);
    const pairs = Object.values(counts).filter(count => count === 2);
    return pairs.length === 1;
  }

  getRankCounts(cards) {
    const counts = {};
    for (const card of cards) {
      counts[card.rank] = (counts[card.rank] || 0) + 1;
    }
    return counts;
  }

  determineWinner() {
    let winner = null;
    let highestHand = { rank: -1 };

    for (const player of this.players) {
      if (player.inGame) {
        const hand = this.evaluateHand(player.cards);
        if (hand.rank > highestHand.rank) {
          highestHand = hand;
          winner = player;
        }
      }
    }

    return winner;
  }
}

export default PokerEngine;