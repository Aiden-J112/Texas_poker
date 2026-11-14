import type { GameStateManager } from './GameStateManager';
import type { HandResult } from '../components/poker/utils';
import { getWinnerIdSetForHandResults } from '../utils/showdownUtils';
import { allocateShowdownPots, solveShowdownHand } from './potPayouts';
import type { PotLayer } from './potLayers';

export interface ShowdownPotResult extends PotLayer {
  winnerIds: number[];
}

/** 摊牌结算的纯计算结果；单机 adapter、搜索和联机共用同一口径。 */
export interface ShowdownSettlement {
  reason: 'fold' | 'cards';
  totalPot: number;
  allInPlayerIds: number[];
  payouts: Array<{ playerId: number; amount: number }>;
  pots: ShowdownPotResult[];
  handResults: HandResult[];
}

/**
 * 按真实单机牌桌的口径计算摊牌：弃牌获胜、未跟注返还、主池/边池与平分。
 * 只读牌桌，不发放筹码；调用方负责把 payouts 交给 `settlePayouts`。
 */
export function computeShowdownSettlement(game: GameStateManager): ShowdownSettlement | null {
  if (game.getState() !== 'showdown') return null;

  const snapshot = game.getSnapshot();
  const layers = game.getPotBreakdown();
  const totalPot = layers.reduce((sum, layer) => sum + layer.amount, 0);
  const activePlayers = game.getActiveInGamePlayers();
  const allInPlayerIds = activePlayers.filter(player => player.chips === 0).map(player => player.id);

  if (activePlayers.length <= 1) {
    const winnerId = activePlayers[0]?.id ?? null;
    const payouts = new Map<number, number>();
    const pots = layers.map(layer => {
      const recipientId = layer.isUncalled ? layer.eligiblePlayerIds[0] : winnerId;
      if (recipientId === null || recipientId === undefined) return { ...layer, winnerIds: [] };
      payouts.set(recipientId, (payouts.get(recipientId) || 0) + layer.amount);
      return { ...layer, winnerIds: [recipientId] };
    });
    const handResults: HandResult[] = winnerId === null
      ? []
      : [{
          playerId: winnerId,
          handName: 'Fold Win',
          rank: 0,
          isWinner: true,
          description: 'All opponents folded'
        }];
    return {
      reason: 'fold',
      totalPot,
      allInPlayerIds,
      payouts: toPayoutList(payouts),
      pots,
      handResults
    };
  }

  const solvedHands = new Map<number, ReturnType<typeof solveShowdownHand>>();
  for (const player of activePlayers) {
    try {
      solvedHands.set(player.id, solveShowdownHand(player, snapshot.communityCards));
    } catch (error) {
      console.error('Failed to solve hand for player:', player.id, error);
    }
  }

  const { pots, payouts } = allocateShowdownPots(
    layers,
    solvedHands,
    snapshot.players.map(player => player.id)
  );
  const fallbackWinnerIds = Array.from(payouts.entries())
    .filter(([, amount]) => amount > 0)
    .map(([playerId]) => playerId);
  const winnerIdSet = getWinnerIdSetForHandResults(pots, fallbackWinnerIds);
  const handResults: HandResult[] = activePlayers.map(player => {
    const solved = solvedHands.get(player.id);
    return {
      playerId: player.id,
      handName: solved?.name || 'Unknown',
      rank: solved?.rank || 0,
      description: solved?.descr || 'Hand unavailable',
      isWinner: winnerIdSet.has(player.id)
    };
  });

  return {
    reason: 'cards',
    totalPot,
    allInPlayerIds,
    payouts: toPayoutList(payouts),
    pots,
    handResults
  };
}

function toPayoutList(payouts: ReadonlyMap<number, number>): Array<{ playerId: number; amount: number }> {
  return Array.from(payouts.entries())
    .map(([playerId, amount]) => ({ playerId, amount }))
    .filter(payout => payout.amount > 0);
}

/**
 * 按真实单机牌桌的口径结算摊牌：弃牌获胜、未跟注返还、主池/边池与平分。
 * 调用方负责在 state 为 showdown 时调用；重复调用不会重复发放筹码。
 */
export function settleShowdownHand(game: GameStateManager): void {
  if (game.getState() !== 'showdown' || game.getPot() <= 0) return;
  const settlement = computeShowdownSettlement(game);
  if (!settlement) return;
  game.settlePayouts(settlement.payouts);
}
