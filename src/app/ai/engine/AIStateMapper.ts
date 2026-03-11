import { GameStateSnapshot, PlayerState } from '../../types/gameTypes';
import { AIGameState, AIPlayerState } from './aiTypes';

export class AIStateMapper {
  mapSnapshot(
    snapshot: GameStateSnapshot,
    humanPlayerId: number = 0,
    viewerPlayerId?: number
  ): AIGameState {
    const players = snapshot.players.map(player => this.mapPlayer(player, humanPlayerId, viewerPlayerId));
    const dealer = snapshot.players.find(player => player.isDealer);
    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];

    return {
      players,
      communityCards: snapshot.communityCards.map(card => ({ suit: card.suit, rank: card.rank })),
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      minBet: snapshot.blinds.big,
      gameStage: this.mapStage(snapshot.state),
      currentPlayerId: currentPlayer?.id ?? humanPlayerId,
      dealerId: dealer?.id ?? humanPlayerId,
      activePlayers: players.filter(player => player.inGame && player.isActive).length
    };
  }

  private mapPlayer(
    player: PlayerState,
    humanPlayerId: number,
    viewerPlayerId?: number
  ): AIPlayerState {
    const isAI = player.isAI ?? player.id !== humanPlayerId;
    const canSeeCards = viewerPlayerId === undefined || player.id === viewerPlayerId;
    return {
      id: player.id,
      name: player.name,
      chips: player.chips,
      cards: canSeeCards ? player.cards.map(card => ({ suit: card.suit, rank: card.rank })) : [],
      isActive: player.isActive,
      inGame: player.inGame,
      chipsInPot: player.chipsInPot,
      hasActed: player.hasActed,
      isAI,
      position: player.position ?? 'Unknown'
    };
  }

  private mapStage(state: GameStateSnapshot['state']): AIGameState['gameStage'] {
    if (state === 'waiting') return 'idle';
    if (state === 'betting') return 'preflop';
    return state;
  }
}

