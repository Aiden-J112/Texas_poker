import type { GameStateManager } from './GameStateManager';
import { allocateShowdownPots, solveShowdownHand } from './potPayouts';

/**
 * 按真实单机牌桌的口径结算摊牌：弃牌获胜、未跟注返还、主池/边池与平分。
 * 调用方负责在 state 为 showdown 时调用；重复调用不会重复发放筹码。
 */
export function settleShowdownHand(game: GameStateManager): void {
  if (game.getState() !== 'showdown' || game.getPot() <= 0) return;

  const snapshot = game.getSnapshot();
  const activePlayers = game.getActiveInGamePlayers();
  const layers = game.getPotBreakdown();
  if (activePlayers.length === 0) return;

  const payouts = activePlayers.length === 1
    ? layers.map(layer => ({
        playerId: layer.isUncalled ? layer.eligiblePlayerIds[0] : activePlayers[0].id,
        amount: layer.amount
      }))
    : (() => {
        const solvedHands = new Map(activePlayers.map(player => [
          player.id,
          solveShowdownHand(player, snapshot.communityCards)
        ]));
        return [...allocateShowdownPots(
          layers,
          solvedHands,
          snapshot.players.map(player => player.id)
        ).payouts].map(([playerId, amount]) => ({ playerId, amount }));
      })();

  game.settlePayouts(payouts);
}
