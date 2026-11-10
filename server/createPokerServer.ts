import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { GameStateManager } from '../src/app/services/GameStateManager';
import { AIDecisionService, type AIAction, type TalibusFallbackReason } from '../src/app/ai/engine/AIDecisionService';
import { BotProfileId, normalizeBotProfileId } from '../src/app/ai/config/aiProfiles';
import pokersolver from 'pokersolver';
import type { GameStateSnapshot, PlayerState } from '../src/app/types/gameTypes';
import type { LocalGameOptions } from '../src/app/types/localGameOptions';
import { createTalibusServerRuntime } from './talibusRuntime';
import {
  getPrimaryShowdownWinnerId,
  getWinnerIdSetForHandResults
} from '../src/app/utils/showdownUtils';

interface ClientMessageBase {
  type: string;
}

interface ClientMessage extends ClientMessageBase {
  code?: string;
  name?: string;
  seatCount?: number;
  botCount?: number;
  botProfile?: BotProfileId;
  action?: 'fold' | 'check' | 'call' | 'raise';
  amount?: number;
  handNumber?: number;
  playerId?: number;
  membershipId?: number;
}

interface RoomPlayerInfo {
  id: number;
  name: string;
  isAI: boolean;
  seatIndex: number;
}

interface RoomStatePayload {
  type: 'room_state';
  code: string;
  hostId: number;
  seatCount: number;
  botCount: number;
  botProfile: BotProfileId;
  players: RoomPlayerInfo[];
}

interface RoomJoinedPayload {
  type: 'room_joined';
  code: string;
  playerId: number;
  membershipId: number;
  hostId: number;
  seatCount: number;
  botCount: number;
  botProfile: BotProfileId;
}

interface ErrorPayload {
  type: 'error';
  message: string;
}

interface KickPayload {
  type: 'kick';
  message: string;
}

interface RoomClosedPayload {
  type: 'room_closed';
  message: string;
}

interface ShowdownPotResult {
  amount: number;
  isUncalled?: boolean;
  eligiblePlayerIds: number[];
  winnerIds: number[];
}

interface HandResult {
  playerId: number;
  handName: string;
  rank: number;
  isWinner: boolean;
  description: string;
}

interface ShowdownSummary {
  reason: 'fold' | 'cards';
  totalPot: number;
  allInPlayerIds: number[];
  payouts: Array<{ playerId: number; amount: number }>;
  pots: ShowdownPotResult[];
  handResults: HandResult[];
}

interface AdapterState {
  handNumber: number;
  nextHandDeadline: number | null;
  canShowHand: boolean;
  canStartHand: boolean;
  startHandBlockedReason: string | null;
  stage: string;
  players: Array<{
    id: number;
    name: string;
    chips: number;
    cards: Array<{ suit: string; rank: string; id?: string }>;
    isActive: boolean;
    isSittingOut: boolean;
    isDeparted: boolean;
    chipsInPot: number;
    isDealer: boolean;
    isAI: boolean;
    position: string;
    seatIndex: number;
  }>;
  communityCards: Array<{ suit: string; rank: string; id?: string }>;
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
  amountToCall: number;
  blinds: { small: number; big: number };
  potBreakdown: Array<{ amount: number; eligiblePlayerIds: number[]; isUncalled?: boolean }>;
  showdownSummary: ShowdownSummary | null;
  canHumanAct: boolean;
  humanValidActions: string[];
  botProfile: BotProfileId;
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
}

interface GameStatePayload {
  type: 'game_state';
  code: string;
  seatCount: number;
  botCount: number;
  botProfile: BotProfileId;
  serverTime: number;
  state: AdapterState;
}

interface ConnectionInfo {
  id: number;
  name: string;
  ws: WebSocket;
  awaitingPong: boolean;
  roomCode?: string;
  membershipId?: number;
}

interface Room {
  code: string;
  hostId: number;
  seatCount: number;
  botCount: number;
  botProfile: BotProfileId;
  connections: Map<number, ConnectionInfo>;
  joinOrder: number[];
  game: GameStateManager | null;
  aiDecisionService: AIDecisionService | null;
  activeBotProfile: BotProfileId;
  pendingBotTurn: AbortController | null;
  pendingStageTransition: NodeJS.Timeout | null;
  pendingNextHand: { deadline: number; timer: NodeJS.Timeout } | null;
  handNumber: number;
  resolvedShowdownHandNumber: number;
  showdownSummary: ShowdownSummary | null;
  publicHandPlayerIds: Set<number>;
  seatIndexByPlayerId: Map<number, number>;
  departedPlayerIds: Set<number>;
  botPlayerIds: number[];
  lastDealerId: number | null;
  nextBotId: number;
}

export type TalibusDecisionEvent = {
  roomCode: string;
  handNumber: number;
  playerId: number;
  action: AIAction;
  amount: number;
  durationMs: number;
} & ({ source: 'talibus' } | { source: 'jax-fallback'; reason: TalibusFallbackReason });

interface PokerServerOptions extends LocalGameOptions {
  heartbeatIntervalMs?: number;
  onTalibusDecision?: (event: TalibusDecisionEvent) => void;
}

const { Hand } = pokersolver;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const createPokerServer = (options: PokerServerOptions = {}) => {
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const rooms = new Map<string, Room>();
const connections = new Map<number, ConnectionInfo>();
const talibusRuntime = createTalibusServerRuntime();
const reportTalibusDecision = options.onTalibusDecision ?? (event => console.info('[Talibus]', JSON.stringify(event)));
let nextConnectionId = 1;
let nextHandNumber = 1;
let nextMembershipId = 1;

const DEFAULT_SEAT_COUNT = 3;
const DEFAULT_BOT_COUNT = 1;
const DEFAULT_BOT_PROFILE: BotProfileId = 'simple';
const MAX_SEAT_COUNT = 6;
const HEARTBEAT_INTERVAL_MS = 15_000;
const NEXT_HAND_DELAY_MS = 10_000;

// A lost network may leave the transport open without emitting a close event.
const heartbeat = setInterval(() => {
  for (const connection of connections.values()) {
    const { ws } = connection;
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (connection.awaitingPong) {
      ws.terminate();
      continue;
    }
    connection.awaitingPong = true;
    ws.ping();
  }
}, options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS);
heartbeat.unref();
wss.once('close', () => clearInterval(heartbeat));

const distDir = path.resolve(__dirname, '../dist');
app.use(express.static(distDir));
app.get('*', (req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

const send = (ws: WebSocket, payload: object) => {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
};

const sendError = (ws: WebSocket, message: string) => {
  send(ws, { type: 'error', message } satisfies ErrorPayload);
};

const broadcastRoom = (room: Room, payload: object) => {
  for (const connection of room.connections.values()) {
    send(connection.ws, payload);
  }
};

const generateRoomCode = () => {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
};

const normalizeSeatCount = (value?: number) => {
  const raw = Number.isFinite(value) ? Math.floor(value as number) : DEFAULT_SEAT_COUNT;
  return Math.min(MAX_SEAT_COUNT, Math.max(2, raw));
};

const normalizeBotCount = (seatCount: number, value?: number) => {
  const raw = Number.isFinite(value) ? Math.floor(value as number) : DEFAULT_BOT_COUNT;
  return Math.min(seatCount - 1, Math.max(0, raw));
};

const getRoomSeatAssignments = (room: Room): RoomPlayerInfo[] => {
  const humanIds = room.joinOrder.filter(id => room.connections.has(id));
  const players: RoomPlayerInfo[] = [];
  let seatIndex = 0;

  for (const id of humanIds) {
    const connection = room.connections.get(id);
    if (!connection) continue;
    players.push({
      id,
      name: connection.name,
      isAI: false,
      seatIndex
    });
    seatIndex += 1;
  }

  for (let i = 0; i < room.botCount && seatIndex < room.seatCount; i += 1) {
    players.push({
      id: -1000 - i,
      name: `Bot ${i + 1}`,
      isAI: true,
      seatIndex
    });
    seatIndex += 1;
  }

  return players;
};

const buildRoomState = (room: Room): RoomStatePayload => {
  const players = room.game
    ? Array.from(room.seatIndexByPlayerId.entries()).filter(([id]) => !room.departedPlayerIds.has(id)).map(([playerId, seatIndex]) => {
        const isAI = room.botPlayerIds.includes(playerId);
        const connection = room.connections.get(playerId);
        const name = connection?.name ?? (isAI ? `Bot ${room.botPlayerIds.indexOf(playerId) + 1}` : `Player ${playerId}`);
        return { id: playerId, name, isAI, seatIndex };
      })
    : getRoomSeatAssignments(room);

  return {
    type: 'room_state',
    code: room.code,
    hostId: room.hostId,
    seatCount: room.seatCount,
    botCount: room.botCount,
    botProfile: room.botProfile,
    players
  };
};

const hasExpectedRoster = (room: Room): boolean => {
  if (!room.game) return false;
  const humanIds = room.joinOrder.filter(id => room.connections.has(id));
  const existingIds = new Set(room.game.getPlayers()
    .filter(player => !room.departedPlayerIds.has(player.id))
    .map(player => player.id));
  return existingIds.size === humanIds.length + room.botCount
    && humanIds.every(id => existingIds.has(id))
    && room.botPlayerIds.length === room.botCount
    && room.botPlayerIds.every(id => existingIds.has(id));
};

const getHandStartAvailability = (room: Room) => {
  if (!room.game || !hasExpectedRoster(room)) {
    return { canStartHand: false, startHandBlockedReason: '本桌参与名单已变化，请返回大厅重新建房；已有结算与筹码保持不变。' };
  }
  return room.game.getHandStartAvailability(room.departedPlayerIds);
};

const mapStage = (stage: GameStateSnapshot['state']): string => {
  const mapping: Record<string, string> = {
    waiting: 'idle',
    betting: 'pre-flop',
    flop: 'flop',
    turn: 'turn',
    river: 'river',
    showdown: 'showdown'
  };
  return mapping[stage] || 'idle';
};

const toSolverCard = (card: { rank: string; suit: string }) => {
  const suit = card.suit.charAt(0);
  const rank = card.rank === '10' ? 'T' : card.rank;
  return `${rank}${suit}`;
};

const splitPot = (
  amount: number,
  winnerIds: number[],
  snapshot: GameStateSnapshot,
  payouts: Map<number, number>
) => {
  if (amount <= 0 || winnerIds.length === 0) {
    return;
  }

  const seatOrder = snapshot.players.map(player => player.id);
  const orderedWinnerIds = [...winnerIds].sort((a, b) => seatOrder.indexOf(a) - seatOrder.indexOf(b));
  const share = Math.floor(amount / orderedWinnerIds.length);
  let remainder = amount - share * orderedWinnerIds.length;

  for (const winnerId of orderedWinnerIds) {
    let payout = share;
    if (remainder > 0) {
      payout += 1;
      remainder -= 1;
    }
    payouts.set(winnerId, (payouts.get(winnerId) || 0) + payout);
  }
};

const resolveShowdownIfNeeded = (room: Room, snapshot: GameStateSnapshot) => {
  if (snapshot.state !== 'showdown' || !room.game) {
    return;
  }

  if (room.resolvedShowdownHandNumber === room.handNumber && room.showdownSummary) {
    return;
  }

  const potBreakdown = room.game.getPotBreakdown();
  const totalPot = potBreakdown.reduce((sum, pot) => sum + pot.amount, 0);
  const activePlayers = snapshot.players.filter(player => player.inGame && player.isActive);
  const allInPlayerIds = activePlayers.filter(player => player.chips === 0).map(player => player.id);
  const payouts = new Map<number, number>();
  const potResults: ShowdownPotResult[] = [];
  let handResults: HandResult[] = [];

  if (activePlayers.length <= 1) {
    const winnerId = activePlayers[0]?.id ?? null;
    for (const pot of potBreakdown) {
      const recipientId = pot.isUncalled ? pot.eligiblePlayerIds[0] : winnerId;
      if (recipientId !== null) {
        potResults.push({ ...pot, winnerIds: [recipientId] });
        payouts.set(recipientId, (payouts.get(recipientId) || 0) + pot.amount);
      } else {
        potResults.push({ ...pot, winnerIds: [] });
      }
    }

    if (winnerId !== null) {
      handResults = [{
        playerId: winnerId,
        handName: 'Fold Win',
        rank: 0,
        isWinner: true,
        description: 'All opponents folded'
      }];
    }

    const summary = commitShowdown(room, 'fold', totalPot, allInPlayerIds, payouts, potResults, handResults);
    room.showdownSummary = summary;
    return;
  }

  const solvedHands = new Map<number, any>();
  for (const player of activePlayers) {
    try {
      const cards = [...player.cards, ...snapshot.communityCards].map(toSolverCard);
      // @ts-ignore
      solvedHands.set(player.id, Hand.solve(cards));
    } catch (error) {
      console.error('Failed to solve hand for player:', player.id, error);
    }
  }

  let lastEligibleIds = Array.from(solvedHands.keys());
  for (const pot of potBreakdown) {
    if (pot.isUncalled) {
      const recipientId = pot.eligiblePlayerIds[0];
      potResults.push({ ...pot, winnerIds: [recipientId] });
      payouts.set(recipientId, (payouts.get(recipientId) || 0) + pot.amount);
      continue;
    }
    const contributorsStillIn = pot.eligiblePlayerIds.filter(id => solvedHands.has(id));
    // Multiple departures can leave a matched layer with no live contributor.
    if (contributorsStillIn.length > 0) lastEligibleIds = contributorsStillIn;
    const eligibleIds = lastEligibleIds;
    if (eligibleIds.length === 0) {
      potResults.push({ ...pot, winnerIds: [] });
      continue;
    }

    const eligibleHands = eligibleIds.map(id => solvedHands.get(id));
    // @ts-ignore
    const winners = Hand.winners(eligibleHands);
    const winnerIds = eligibleIds.filter(id => winners.includes(solvedHands.get(id)));

    potResults.push({ ...pot, eligiblePlayerIds: eligibleIds, winnerIds });
    splitPot(pot.amount, winnerIds, snapshot, payouts);
  }

  const fallbackWinnerIds = Array.from(payouts.entries())
    .filter(([, amount]) => amount > 0)
    .map(([playerId]) => playerId);
  const winnerIdSet = getWinnerIdSetForHandResults(potResults, fallbackWinnerIds);
  for (const id of winnerIdSet) room.publicHandPlayerIds.add(id);

  handResults = activePlayers.map(player => {
    const solved = solvedHands.get(player.id);
    return {
      playerId: player.id,
      handName: solved?.name || 'Unknown',
      rank: solved?.rank || 0,
      description: solved?.descr || 'Hand unavailable',
      isWinner: winnerIdSet.has(player.id)
    };
  });

  const summary = commitShowdown(room, 'cards', totalPot, allInPlayerIds, payouts, potResults, handResults);
  room.showdownSummary = summary;
};

const commitShowdown = (
  room: Room,
  reason: 'fold' | 'cards',
  totalPot: number,
  allInPlayerIds: number[],
  payoutsMap: Map<number, number>,
  pots: ShowdownPotResult[],
  handResults: HandResult[]
): ShowdownSummary => {
  const payouts = Array.from(payoutsMap.entries())
    .map(([playerId, amount]) => ({ playerId, amount }))
    .filter(payout => payout.amount > 0);

  room.game?.settlePayouts(payouts);
  room.resolvedShowdownHandNumber = room.handNumber;

  return {
    reason,
    totalPot,
    allInPlayerIds,
    payouts,
    pots,
    handResults
  };
};

const canTableOwnHand = (room: Room, player: PlayerState | undefined) =>
  room.showdownSummary !== null && !!player && !player.isAI && player.cards.length === 2;

const buildGameStateForPlayer = (room: Room, viewerId: number): AdapterState | null => {
  if (!room.game) {
    return null;
  }

  const snapshot = room.game.getSnapshot();
  const canSeeHand = (id: number) => id === viewerId || room.publicHandPlayerIds.has(id);
  const viewer = snapshot.players.find(player => player.id === viewerId);
  const amountToCall = Math.max(0, (snapshot.currentBet || 0) - (viewer?.chipsInPot || 0));
  const activePlayers = snapshot.players.filter(player => player.inGame && player.isActive);
  const showdownWinnerId = snapshot.state === 'showdown'
    ? getPrimaryShowdownWinnerId(room.showdownSummary?.pots || [], room.showdownSummary?.payouts || [])
      ?? (activePlayers.length === 1 ? activePlayers[0].id : null)
    : null;
  const showdownReason = snapshot.state !== 'showdown'
    ? null
    : room.showdownSummary?.reason ?? (showdownWinnerId !== null ? 'fold' : 'cards');

  const canHumanAct = (() => {
    if (room.pendingStageTransition || room.game?.isBettingRoundComplete()) {
      return false;
    }
    if (!viewer || snapshot.state === 'waiting' || snapshot.state === 'showdown') {
      return false;
    }
    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
    if (!currentPlayer || currentPlayer.id !== viewerId || !currentPlayer.inGame || !currentPlayer.isActive) {
      return false;
    }
    return room.game?.getValidActions(viewerId).length > 0;
  })();

  const humanValidActions = canHumanAct
    ? (() => {
        const actions = room.game?.getValidActions(viewerId) ?? [];
        return actions.includes('fold') ? actions : [...actions, 'fold'];
      })()
    : [];

  const players = snapshot.players.map(player => {
    const seatIndex = room.seatIndexByPlayerId.get(player.id) ?? 0;
    const isDeparted = room.departedPlayerIds.has(player.id);
    return {
      id: player.id,
      name: player.name,
      chips: player.chips,
      cards: canSeeHand(player.id) ? player.cards : [],
      isActive: player.inGame && player.isActive,
      isSittingOut: !isDeparted && player.chips <= 0 && (!player.inGame || snapshot.state === 'waiting' || snapshot.state === 'showdown'),
      isDeparted,
      chipsInPot: player.chipsInPot,
      isDealer: player.isDealer || false,
      isAI: player.isAI ?? false,
      position: player.position || `Seat ${seatIndex + 1}`,
      seatIndex
    };
  });

  const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
  const summary = room.showdownSummary;
  const showdownSummary = summary?.reason === 'cards' ? {
    ...summary,
    handResults: summary.handResults.filter(hand => canSeeHand(hand.playerId))
  } : summary;

  return {
    ...getHandStartAvailability(room),
    handNumber: room.handNumber,
    nextHandDeadline: room.pendingNextHand?.deadline ?? null,
    canShowHand: canTableOwnHand(room, viewer) && !room.publicHandPlayerIds.has(viewerId),
    stage: mapStage(snapshot.state),
    players,
    communityCards: snapshot.communityCards,
    pot: snapshot.pot,
    currentBet: snapshot.currentBet,
    lastRaiseSize: snapshot.lastRaiseSize,
    currentPlayerIndex: snapshot.currentPlayerIndex,
    currentPlayerId: currentPlayer?.id ?? null,
    amountToCall,
    blinds: snapshot.blinds,
    potBreakdown: room.game.getPotBreakdown(),
    showdownSummary,
    canHumanAct,
    humanValidActions,
    botProfile: room.activeBotProfile,
    showdownWinnerId,
    showdownReason
  };
};

const isHandBettingComplete = (game: GameStateManager, livePlayers = game.getActiveInGamePlayers()) =>
  (game.getState() === 'river' || livePlayers.filter(player => player.chips > 0).length <= 1)
  && game.isBettingRoundComplete();

const revealAllInHandsIfBettingFinished = (room: Room, game: GameStateManager) => {
  const livePlayers = game.getActiveInGamePlayers();
  if (livePlayers.length < 2 || !livePlayers.some(player => player.chips === 0)) return;
  // A closed street can still lead to more side-pot betting on the next street.
  if (!isHandBettingComplete(game, livePlayers)) return;

  for (const player of livePlayers) room.publicHandPlayerIds.add(player.id);
};

const broadcastGameState = (room: Room) => {
  const serverTime = Date.now();
  for (const connection of room.connections.values()) {
    const state = buildGameStateForPlayer(room, connection.id);
    if (!state) continue;
    const payload: GameStatePayload = {
      type: 'game_state',
      code: room.code,
      seatCount: room.seatCount,
      botCount: room.botCount,
      botProfile: room.activeBotProfile,
      serverTime,
      state
    };
    send(connection.ws, payload);
  }
};

const clearNextHandCountdown = (room: Room) => {
  if (room.pendingNextHand) {
    clearTimeout(room.pendingNextHand.timer);
    room.pendingNextHand = null;
  }
};

const syncNextHandCountdown = (room: Room) => {
  if (!getHandStartAvailability(room).canStartHand) {
    clearNextHandCountdown(room);
    return;
  }
  if (room.pendingNextHand) return;

  const handNumber = room.handNumber;
  const deadline = Date.now() + NEXT_HAND_DELAY_MS;
  const timer = setTimeout(() => {
    if (room.pendingNextHand?.timer !== timer || room.handNumber !== handNumber) return;
    room.pendingNextHand = null;
    if (!getHandStartAvailability(room).canStartHand) {
      broadcastGameState(room);
      return;
    }
    handleStartGame(room);
  }, NEXT_HAND_DELAY_MS);
  room.pendingNextHand = { deadline, timer };
};

const publishHandProgress = (room: Room) => {
  const game = room.game;
  if (!game) return;
  const stage = game.getState();
  if (stage === 'showdown') {
    resolveShowdownIfNeeded(room, game.getSnapshot());
    syncNextHandCountdown(room);
  } else if (stage !== 'waiting') {
    revealAllInHandsIfBettingFinished(room, game);
  }
  broadcastGameState(room);
};

const clearPendingStageTransition = (room: Room) => {
  if (room.pendingStageTransition) {
    clearTimeout(room.pendingStageTransition);
    room.pendingStageTransition = null;
  }
};

const clearPendingBotTurn = (room: Room) => {
  room.pendingBotTurn?.abort();
  room.pendingBotTurn = null;
};

const finalizeHandIfSinglePlayerRemaining = (room: Room): boolean => {
  if (!room.game) return false;
  const state = room.game.getState();
  if (state === 'waiting' || state === 'showdown') {
    return false;
  }

  if (room.game.getActiveInGamePlayers().length > 1) {
    return false;
  }

  clearPendingStageTransition(room);
  clearPendingBotTurn(room);
  room.game.forceShowdown();
  return true;
};

const runBotAction = (room: Room, playerId: number): boolean => {
  if (!room.game || !room.aiDecisionService) return false;
  const player = room.game.getPlayers().find(p => p.id === playerId);
  if (!player || !player.inGame || !player.isActive) {
    return true;
  }

  const snapshot = room.game.getSnapshot();
  const validActions = room.game.getValidActions(playerId);
  if (validActions.length === 0) {
    return true;
  }

  const botDecision = options.decideBotAction?.(snapshot, playerId, validActions)
    ?? room.aiDecisionService.decideAction(snapshot, playerId, validActions);
  const success = executeAction(room, playerId, botDecision.action, botDecision.amount ?? 0);
  if (success) {
    return true;
  }

  return executeAction(room, playerId, safeBotAction(validActions), 0);
};

const safeBotAction = (validActions: string[]): AIAction => {
  if (validActions.includes('check')) return 'check';
  return validActions.includes('call') ? 'call' : 'fold';
};

const executeAction = (
  room: Room,
  playerId: number,
  action: 'fold' | 'check' | 'call' | 'raise',
  amount: number
): boolean => {
  if (!room.game) return false;
  let result;
  const snapshot = room.game.getSnapshot();

  switch (action) {
    case 'fold':
      result = room.game.fold(playerId);
      break;
    case 'check':
      result = room.game.check(playerId);
      break;
    case 'call':
      result = room.game.call(playerId);
      break;
    case 'raise':
      result = room.game.raise(playerId, amount);
      break;
    default:
      return false;
  }

  if (result?.success) {
    room.aiDecisionService?.recordAction(snapshot, playerId, action);
  }

  return !!result?.success;
};

const scheduleNextState = (room: Room) => {
  if (!room.game) return;
  if (finalizeHandIfSinglePlayerRemaining(room)) {
    publishHandProgress(room);
    return;
  }

  const state = room.game.getState();
  if (state === 'waiting' || state === 'showdown') {
    return;
  }

  if (room.pendingStageTransition) {
    return;
  }

  room.pendingStageTransition = setTimeout(() => {
    room.pendingStageTransition = null;
    if (!room.game) return;
    if (finalizeHandIfSinglePlayerRemaining(room)) {
      publishHandProgress(room);
      return;
    }
    room.game.nextState();
    publishHandProgress(room);
    autoPlayFromCurrentTurn(room);
  }, options.stageTransitionDelayMs ?? 600);
};

const advanceAfterBotAction = (room: Room, game: GameStateManager) => {
  publishHandProgress(room);
  if (game.isBettingRoundComplete()) {
    scheduleNextState(room);
    return false;
  }
  game.nextPlayer();
  broadcastGameState(room);
  return true;
};

const runTalibusTurn = async (room: Room, game: GameStateManager, playerId: number, validActions: string[]) => {
  const service = room.aiDecisionService;
  if (!service || room.pendingBotTurn) return;

  const turn = new AbortController();
  room.pendingBotTurn = turn;
  const { handNumber } = room;
  const state = game.getSnapshot();
  const snapshot = {
    ...state,
    players: state.players.map(player => player.id === playerId ? player : { ...player, cards: [] })
  };
  const startedAt = performance.now();
  const decision = await service.decideBotAction(snapshot, playerId, validActions, {
    infer: talibusRuntime.infer,
    ...options.talibus,
    signal: turn.signal
  }).catch(() => null);

  // A guest leaving can change the legal situation while the same bot remains the actor.
  if (room.pendingBotTurn !== turn || rooms.get(room.code) !== room || room.game !== game ||
      room.handNumber !== handNumber || game.getState() !== snapshot.state ||
      game.getCurrentPlayer()?.id !== playerId || game.isBettingRoundComplete()) return;
  room.pendingBotTurn = null;

  let applied: TalibusDecisionEvent;
  const context = { roomCode: room.code, handNumber, playerId };
  if (decision && executeAction(room, playerId, decision.action, decision.amount)) {
    const { action, amount, durationMs } = decision;
    applied = decision.source === 'talibus'
      ? { ...context, action, amount, durationMs, source: 'talibus' }
      : { ...context, action, amount, durationMs, source: 'jax-fallback', reason: decision.reason };
  } else {
    let fallback: { action: AIAction; amount: number } | undefined;
    if (decision?.source === 'talibus') {
      let jax;
      try {
        jax = service.decideAction(snapshot, playerId, validActions);
      } catch {
        // Preserve play if the fallback strategy itself cannot decide.
      }
      if (jax && executeAction(room, playerId, jax.action, jax.amount)) fallback = jax;
    }
    if (!fallback) {
      fallback = { action: safeBotAction(validActions), amount: 0 };
      if (!executeAction(room, playerId, fallback.action, fallback.amount)) return;
    }
    applied = {
      ...context, action: fallback.action, amount: fallback.amount,
      durationMs: performance.now() - startedAt, source: 'jax-fallback',
      reason: decision ? 'engine-rejected' : 'model-unavailable'
    };
  }

  try {
    reportTalibusDecision(applied);
  } catch {
    console.warn('[Talibus] Could not report an applied decision');
  }
  if (advanceAfterBotAction(room, game)) autoPlayFromCurrentTurn(room);
};

const autoPlayFromCurrentTurn = (room: Room) => {
  if (!room.game) return;
  const state = room.game.getState();
  if (state === 'waiting' || state === 'showdown') {
    return;
  }

  if (finalizeHandIfSinglePlayerRemaining(room)) {
    publishHandProgress(room);
    return;
  }

  let autoActionCount = 0;
  const maxAutoActionsPerTurn = 24;

  while (autoActionCount < maxAutoActionsPerTurn) {
    if (!room.game) return;
    if (finalizeHandIfSinglePlayerRemaining(room)) {
      publishHandProgress(room);
      return;
    }

    if (room.game.isBettingRoundComplete()) {
      scheduleNextState(room);
      return;
    }

    const currentPlayer = room.game.getCurrentPlayer();
    if (!currentPlayer) {
      return;
    }

    if (!currentPlayer.isAI) {
      return;
    }

    if (room.activeBotProfile === 'talibus' && !options.decideBotAction) {
      const validActions = room.game.getValidActions(currentPlayer.id);
      if (validActions.length > 0) {
        void runTalibusTurn(room, room.game, currentPlayer.id, validActions).catch(() => {
          console.error('[Talibus] Could not advance the bot turn');
        });
        return;
      }
    }

    if (!runBotAction(room, currentPlayer.id)) {
      return;
    }

    if (!advanceAfterBotAction(room, room.game)) return;
    autoActionCount += 1;
  }
};

const handleStartGame = (room: Room) => {
  const humanIds = room.joinOrder.filter(id => room.connections.has(id));
  const maxHumans = room.seatCount - room.botCount;
  if (humanIds.length > maxHumans) {
    throw new Error('Room is full for current seat/bot settings.');
  }

  const totalPlayers = humanIds.length + room.botCount;
  if (!room.game && totalPlayers < 2) {
    throw new Error('Need at least 2 players (including bots) to start.');
  }

  if (room.game && room.game.getState() !== 'waiting' && room.game.getState() !== 'showdown') {
    throw new Error('当前手牌尚未结束，请等待结算。');
  }

  clearPendingStageTransition(room);

  if (room.game) {
    const snapshot = room.game.getSnapshot();
    if (snapshot.state === 'showdown') {
      resolveShowdownIfNeeded(room, snapshot);
    }
    const availability = getHandStartAvailability(room);
    if (!availability.canStartHand) throw new Error(availability.startHandBlockedReason!);
  }

  clearNextHandCountdown(room);
  clearPendingBotTurn(room);
  room.handNumber = nextHandNumber++;
  room.activeBotProfile = room.botProfile;
  const decisionProfile = room.activeBotProfile === 'talibus' ? 'jax' : room.activeBotProfile;
  const decisionOptions = { onJaxRangeDecision: options.onJaxRangeDecision };
  room.resolvedShowdownHandNumber = -1;
  room.showdownSummary = null;
  room.publicHandPlayerIds.clear();

  if (room.game) {
    for (const id of humanIds) {
      const connection = room.connections.get(id);
      if (!connection) continue;
      const player = room.game.getPlayers().find(item => item.id === id);
      if (player) {
        player.name = connection.name;
      }
    }

    room.aiDecisionService = AIDecisionService.fromProfile(decisionProfile, -1, decisionOptions);
    room.aiDecisionService.resetLearning();

    const started = room.game.startGame(room.departedPlayerIds);
    if (!started) {
      throw new Error('Failed to start game.');
    }
    for (const id of room.departedPlayerIds) room.seatIndexByPlayerId.delete(id);
    room.departedPlayerIds.clear();

    room.aiDecisionService.beginHand(room.game.getSnapshot());
    const dealer = room.game.getPlayers().find(player => player.isDealer);
    room.lastDealerId = dealer?.id ?? null;

    broadcastRoom(room, buildRoomState(room));
    publishHandProgress(room);
    autoPlayFromCurrentTurn(room);
    return;
  }

  room.game = new GameStateManager({
    minBet: 10,
    blinds: { small: 5, big: 10 },
    maxPlayers: room.seatCount,
    startingChips: 1000
  });
  room.aiDecisionService = AIDecisionService.fromProfile(decisionProfile, -1, decisionOptions);
  room.aiDecisionService.resetLearning();
  room.seatIndexByPlayerId.clear();
  room.botPlayerIds = [];

  let seatIndex = 0;
  for (const id of humanIds) {
    const connection = room.connections.get(id);
    if (!connection) continue;
    room.game.addPlayer({
      id,
      name: connection.name,
      chips: options.initialChips?.[seatIndex] ?? 1000,
      isDealer: id === room.lastDealerId,
      isAI: false,
      position: `Seat ${seatIndex + 1}`
    });
    room.seatIndexByPlayerId.set(id, seatIndex);
    seatIndex += 1;
  }

  for (let i = 0; i < room.botCount && seatIndex < room.seatCount; i += 1) {
    const botId = room.nextBotId--;
    room.game.addPlayer({
      id: botId,
      name: `Bot ${i + 1}`,
      chips: options.initialChips?.[seatIndex] ?? 1000,
      isDealer: botId === room.lastDealerId,
      isAI: true,
      position: `Seat ${seatIndex + 1}`
    });
    room.seatIndexByPlayerId.set(botId, seatIndex);
    room.botPlayerIds.push(botId);
    seatIndex += 1;
  }

  const started = room.game.startGame();
  if (!started) {
    throw new Error(room.game.getHandStartAvailability().startHandBlockedReason || 'Failed to start game.');
  }

  room.aiDecisionService.beginHand(room.game.getSnapshot());
  const dealer = room.game.getPlayers().find(player => player.isDealer);
  room.lastDealerId = dealer?.id ?? null;

  broadcastRoom(room, buildRoomState(room));
  publishHandProgress(room);
  autoPlayFromCurrentTurn(room);
};

const handlePlayerAction = (room: Room, playerId: number, action: AIAction, amount: number) => {
  if (!room.game) {
    throw new Error('Game has not started.');
  }
  if (room.pendingStageTransition || room.game.isBettingRoundComplete()) {
    throw new Error('Betting round is complete; waiting for the next stage.');
  }
  const currentPlayer = room.game.getCurrentPlayer();
  if (!currentPlayer || currentPlayer.id !== playerId) {
    throw new Error('Not your turn.');
  }

  const validActions = room.game.getValidActions(playerId);
  // Human players should always be able to fold on their turn, even when check is available.
  if (action !== 'fold' && !validActions.includes(action)) {
    throw new Error('Action not allowed.');
  }

  const success = executeAction(room, playerId, action, amount);
  if (!success) {
    throw new Error('Action failed.');
  }

  clearPendingStageTransition(room);
  publishHandProgress(room);

  if (finalizeHandIfSinglePlayerRemaining(room)) {
    publishHandProgress(room);
    return;
  }

  if (room.game.isBettingRoundComplete()) {
    scheduleNextState(room);
    return;
  }

  room.game.nextPlayer();
  broadcastGameState(room);
  autoPlayFromCurrentTurn(room);
};

const closeRoom = (room: Room, reason: string) => {
  clearPendingStageTransition(room);
  clearNextHandCountdown(room);
  clearPendingBotTurn(room);
  const payload: RoomClosedPayload = { type: 'room_closed', message: reason };
  broadcastRoom(room, payload);
  for (const connection of room.connections.values()) {
    connection.roomCode = undefined;
    connection.membershipId = undefined;
  }
  rooms.delete(room.code);
};

const leaveRoom = (connection: ConnectionInfo) => {
  if (!connection.roomCode) return;
  const room = rooms.get(connection.roomCode);
  if (!room) return;

  room.connections.delete(connection.id);
  room.joinOrder = room.joinOrder.filter(id => id !== connection.id);
  connection.roomCode = undefined;
  connection.membershipId = undefined;

  if (room.hostId === connection.id) {
    closeRoom(room, 'Room closed because host left.');
    return;
  }

  const game = room.game;
  const player = game?.getPlayers().find(player => player.id === connection.id);
  const interruptedBot = room.pendingBotTurn !== null;
  clearPendingBotTurn(room);
  if (game) room.departedPlayerIds.add(connection.id);
  broadcastRoom(room, buildRoomState(room));
  if (!game) return;

  const wasCurrentPlayer = game.getCurrentPlayer()?.id === connection.id;
  if (player && player.chips > 0 && !isHandBettingComplete(game) && executeAction(room, connection.id, 'fold', 0)) {
    clearPendingStageTransition(room);
    if (wasCurrentPlayer && !game.isBettingRoundComplete()) game.nextPlayer();
    publishHandProgress(room);
    autoPlayFromCurrentTurn(room);
    return;
  }
  publishHandProgress(room);
  if (interruptedBot) autoPlayFromCurrentTurn(room);
};

wss.on('connection', ws => {
  const connectionId = nextConnectionId++;
  const connection: ConnectionInfo = {
    id: connectionId,
    name: `Player ${connectionId}`,
    ws,
    awaitingPong: false
  };
  connections.set(connectionId, connection);

  ws.on('pong', () => {
    connection.awaitingPong = false;
  });

  ws.on('message', message => {
    let payload: ClientMessage;
    try {
      payload = JSON.parse(message.toString());
    } catch (error) {
      sendError(ws, 'Invalid message format.');
      return;
    }

    switch (payload.type) {
      case 'set_name': {
        if (payload.name) {
          connection.name = payload.name.slice(0, 20);
        }
        if (connection.roomCode) {
          const room = rooms.get(connection.roomCode);
          if (room) {
            broadcastRoom(room, buildRoomState(room));
            if (room.game) {
              broadcastGameState(room);
            }
          }
        }
        return;
      }
      case 'create_room': {
        if (connection.roomCode) {
          sendError(ws, 'Already in a room.');
          return;
        }
        let code = generateRoomCode();
        while (rooms.has(code)) {
          code = generateRoomCode();
        }

        const seatCount = normalizeSeatCount(payload.seatCount);
        const botCount = normalizeBotCount(seatCount, payload.botCount);
        const botProfile = normalizeBotProfileId(payload.botProfile || DEFAULT_BOT_PROFILE);

        const room: Room = {
          code,
          hostId: connection.id,
          seatCount,
          botCount,
          botProfile,
          connections: new Map([[connection.id, connection]]),
          joinOrder: [connection.id],
          game: null,
          aiDecisionService: null,
          activeBotProfile: botProfile,
          pendingBotTurn: null,
          pendingStageTransition: null,
          pendingNextHand: null,
          handNumber: 0,
          resolvedShowdownHandNumber: -1,
          showdownSummary: null,
          publicHandPlayerIds: new Set(),
          seatIndexByPlayerId: new Map(),
          departedPlayerIds: new Set(),
          botPlayerIds: [],
          lastDealerId: null,
          nextBotId: -1
        };

        rooms.set(code, room);
        connection.roomCode = code;
        connection.membershipId = nextMembershipId++;

        const joinedPayload: RoomJoinedPayload = {
          type: 'room_joined',
          code,
          playerId: connection.id,
          membershipId: connection.membershipId,
          hostId: room.hostId,
          seatCount: room.seatCount,
          botCount: room.botCount,
          botProfile: room.botProfile
        };
        send(ws, joinedPayload);
        broadcastRoom(room, buildRoomState(room));
        return;
      }
      case 'join_room': {
        if (!payload.code) {
          sendError(ws, 'Room code required.');
          return;
        }
        if (connection.roomCode) {
          sendError(ws, 'Already in a room.');
          return;
        }
        const code = payload.code.toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendError(ws, 'Room not found.');
          return;
        }
        if (room.game) {
          sendError(ws, '本桌已开始，参与名单保持不变；请返回大厅重新建房。');
          return;
        }

        const humanIds = room.joinOrder.filter(id => room.connections.has(id));
        const maxHumans = room.seatCount - room.botCount;
        if (humanIds.length >= maxHumans) {
          sendError(ws, 'Room is full.');
          return;
        }

        room.connections.set(connection.id, connection);
        room.joinOrder.push(connection.id);
        connection.roomCode = room.code;
        connection.membershipId = nextMembershipId++;

        const joinedPayload: RoomJoinedPayload = {
          type: 'room_joined',
          code: room.code,
          playerId: connection.id,
          membershipId: connection.membershipId,
          hostId: room.hostId,
          seatCount: room.seatCount,
          botCount: room.botCount,
          botProfile: room.botProfile
        };
        send(ws, joinedPayload);
        broadcastRoom(room, buildRoomState(room));
        if (room.game) {
          broadcastGameState(room);
        }
        return;
      }
      case 'leave_room': {
        if (connection.roomCode && payload.membershipId === undefined) {
          sendError(ws, '请刷新联机页面后再返回大厅。');
          return;
        }
        if (connection.membershipId === undefined || payload.membershipId !== connection.membershipId) return;
        leaveRoom(connection);
        send(ws, { type: 'room_left' });
        return;
      }
      case 'configure_room': {
        if (!connection.roomCode) {
          sendError(ws, 'Not in a room.');
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (room.hostId !== connection.id) {
          sendError(ws, 'Only host can configure room.');
          return;
        }
        const seatCount = normalizeSeatCount(payload.seatCount);
        let botCount = normalizeBotCount(seatCount, payload.botCount);
        const humanCount = room.joinOrder.filter(id => room.connections.has(id)).length;
        if (humanCount > seatCount - botCount) {
          botCount = Math.max(0, seatCount - humanCount);
        }
        if (room.game && (seatCount !== room.seatCount || botCount !== room.botCount)) {
          sendError(ws, '本桌已开始，座位与参与名单保持不变；请返回大厅重新建房。');
          return;
        }
        const botProfile = normalizeBotProfileId(payload.botProfile || room.botProfile);
        room.seatCount = seatCount;
        room.botCount = botCount;
        room.botProfile = botProfile;
        broadcastRoom(room, buildRoomState(room));
        return;
      }
      case 'start_game': {
        if (!connection.roomCode) {
          sendError(ws, 'Not in a room.');
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (room.hostId !== connection.id) {
          sendError(ws, 'Only host can start the game.');
          return;
        }
        if (payload.handNumber !== undefined && payload.handNumber !== room.handNumber) return;
        if (room.game?.getState() === 'showdown' && payload.handNumber === undefined) {
          sendError(ws, '请刷新联机页面后再提前发牌。');
          return;
        }
        try {
          handleStartGame(room);
        } catch (error: any) {
          sendError(ws, error?.message || 'Failed to start game.');
        }
        return;
      }
      case 'player_action': {
        if (!connection.roomCode) {
          sendError(ws, 'Not in a room.');
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (!payload.action) {
          sendError(ws, 'Missing action.');
          return;
        }
        try {
          handlePlayerAction(room, connection.id, payload.action, payload.amount || 0);
        } catch (error: any) {
          sendError(ws, error?.message || 'Action failed.');
        }
        return;
      }
      case 'show_hand': {
        const room = connection.roomCode ? rooms.get(connection.roomCode) : undefined;
        if (!room || payload.code !== room.code || payload.handNumber !== room.handNumber ||
            (payload.playerId !== undefined && payload.playerId !== connection.id)) {
          sendError(ws, 'Show Hand request does not match your current hand.');
          return;
        }
        const player = room.game?.getPlayers().find(player => player.id === connection.id);
        if (!canTableOwnHand(room, player)) {
          sendError(ws, 'You can only show your own hand after settlement.');
          return;
        }
        if (!room.publicHandPlayerIds.has(connection.id)) {
          room.publicHandPlayerIds.add(connection.id);
          broadcastGameState(room);
        }
        return;
      }
      default:
        sendError(ws, 'Unknown message type.');
    }
  });

  ws.on('close', () => {
    connections.delete(connectionId);
    leaveRoom(connection);
  });
});

return {
  server,
  close: async () => {
    for (const room of rooms.values()) {
      clearPendingStageTransition(room);
      clearNextHandCountdown(room);
      clearPendingBotTurn(room);
    }
    rooms.clear();
    for (const connection of connections.values()) connection.ws.terminate();
    await Promise.all([
      new Promise<void>((resolve, reject) => wss.close(error => error ? reject(error) : resolve())),
      new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
      talibusRuntime.close()
    ]);
  }
};
};
