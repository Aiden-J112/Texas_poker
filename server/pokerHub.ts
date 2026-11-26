import { GameStateManager } from '../src/app/services/GameStateManager';
import { AIDecisionService, type AIAction, type TalibusFallbackReason } from '../src/app/ai/engine/AIDecisionService';
import { applyTalibusAction, safeBotAction, tryBotDecision } from '../src/app/ai/engine/botAction';
import { BotProfileId, getRuleProfileId, normalizeBotProfiles } from '../src/app/ai/config/aiProfiles';
import { OpponentMemory, usableMemoryPhases } from '../src/app/ai/learning/opponentMemory';
import { recordPublicAction } from '../src/app/ai/learning/publicActionMemory';
import { hasUsableOpponentMemoryEvidence } from '../src/app/ai/talibus/memoryAdjustment';
import {
  isMemoryEnabledForSlot,
  memorySearchContext,
  normalizeMemorySeatsForProfiles
} from '../src/app/ai/talibus/memorySeatPolicy';
import { createSeededRandom, drawSeed } from '../src/app/ai/talibus/seededRandom';
import type { GameStateSnapshot, PlayerState } from '../src/app/types/gameTypes';
import { allocateShowdownPots, solveShowdownHand } from '../src/app/services/potPayouts';
import type { LocalGameOptions } from '../src/app/types/localGameOptions';
import type { TalibusInference } from '../src/app/ai/talibus/policy';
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
  botProfiles?: BotProfileId[];
  /** 逐座位「对手记忆」开关，与 `botProfiles` 同序；服务端归一化后只保留 Talibus+ 座位。 */
  memorySeats?: boolean[];
  action?: 'fold' | 'check' | 'call' | 'raise';
  amount?: number;
  handNumber?: number;
  playerId?: number;
  membershipId?: number;
  /** 重连凭据；由 `room_joined` / `session_resumed` 下发。 */
  sessionId?: string;
  /** 行为请求 ID；同一房间内重复到达只生效一次。 */
  requestId?: string;
}

interface RoomPlayerInfo {
  id: number;
  name: string;
  isAI: boolean;
  seatIndex: number;
  botProfile?: BotProfileId;
  /** AI 座位是否开启对手记忆；只有 Talibus+ 座位可能为 true。 */
  memoryEnabled?: boolean;
  /** 保座未重连：座位与筹码仍在，但本手不参与。 */
  isDisconnected?: boolean;
}

interface RoomStatePayload {
  type: 'room_state';
  code: string;
  hostId: number;
  seatCount: number;
  botCount: number;
  botProfiles: BotProfileId[];
  memorySeats: boolean[];
  players: RoomPlayerInfo[];
  /** 房主在宽限内不在前台：牌桌暂停，客人等待房主恢复。 */
  awaitingHost: boolean;
  /** 宽限截止时刻（毫秒时间戳）；未暂停时为 null。 */
  awaitingHostDeadline: number | null;
}

interface RoomJoinedPayload {
  type: 'room_joined';
  code: string;
  playerId: number;
  membershipId: number;
  /** 重连凭据；客户端保存后可在新连接上恢复原座位。 */
  sessionId: string;
  hostId: number;
  seatCount: number;
  botCount: number;
  botProfiles: BotProfileId[];
  memorySeats: boolean[];
}

/** 重连成功；字段与 `room_joined` 一致，客户端据此知道自己回到了原座位。 */
interface SessionResumedPayload extends Omit<RoomJoinedPayload, 'type'> {
  type: 'session_resumed';
}

/**
 * 会话无法恢复的原因。
 *
 * `room_ended` 表示原桌已确认不存在（关闭、超时或进程重启），
 * 客户端据此提示「已结束」而不是「凭据错误」。
 */
type SessionExpiredReason = 'room_ended' | 'invalid_session';

/** 会话无法恢复（房间已结束、会话已销毁或凭据不匹配）。 */
interface SessionExpiredPayload {
  type: 'session_expired';
  code: string;
  message: string;
  reason: SessionExpiredReason;
}

interface ErrorPayload {
  type: 'error';
  message: string;
}

interface KickPayload {
  type: 'kick';
  message: string;
}

/** 原桌结束的原因：房主主动结束，或超过宽限仍未回到前台。 */
type RoomEndReason = 'host_left' | 'host_timeout';

interface RoomClosedPayload {
  type: 'room_closed';
  message: string;
  reason: RoomEndReason;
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
    botProfile?: BotProfileId;
    memoryEnabled?: boolean;
  }>;
  communityCards: Array<{ suit: string; rank: string; id?: string }>;
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
  actionIndex: number;
  lastContribution?: { playerId: number; amount: number };
  amountToCall: number;
  blinds: { small: number; big: number };
  potBreakdown: Array<{ amount: number; eligiblePlayerIds: number[]; isUncalled?: boolean }>;
  showdownSummary: ShowdownSummary | null;
  canHumanAct: boolean;
  humanValidActions: string[];
  botProfiles: BotProfileId[];
  /** 逐座位记忆开关，与 `botProfiles` 同序；只有 Talibus+ 座位可能为 true。 */
  memorySeats: boolean[];
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
  /** 房主在宽限内不在前台：牌桌暂停，客人等待房主恢复。 */
  awaitingHost: boolean;
  /** 宽限截止时刻（毫秒时间戳）；未暂停时为 null。 */
  awaitingHostDeadline: number | null;
}

interface GameStatePayload {
  type: 'game_state';
  code: string;
  seatCount: number;
  botCount: number;
  botProfiles: BotProfileId[];
  memorySeats: boolean[];
  serverTime: number;
  state: AdapterState;
}

interface ConnectionInfo {
  id: number;
  name: string;
  /** 传输句柄：由具体适配层提供，Hub 只调用 `send` / `close` / `isOpen`。 */
  transport: HubTransport;
  awaitingPong: boolean;
  roomCode?: string;
  membershipId?: number;
  /** 入座时下发的重连凭据；与座位同生命周期，主动离桌时销毁。 */
  sessionId?: string;
}

/**
 * Hub 与传输的边界。
 *
 * Node 适配层用 `ws` 实现，APK 用 `LanHost` 原生插件实现；
 * Hub 不感知具体传输，也不解析传输帧格式。
 */
export interface HubTransport {
  /** 是否仍可写。 */
  isOpen(): boolean;
  /** 写入一条已序列化的文本帧。 */
  send(data: string): void;
  /** 主动关闭连接。 */
  close(reason?: string): void;
}

interface Room {
  code: string;
  hostId: number;
  seatCount: number;
  botCount: number;
  botProfiles: BotProfileId[];
  /** 逐座位记忆开关，与 `botProfiles` 同序；归一化后只保留 Talibus+ 座位。 */
  memorySeats: boolean[];
  /**
   * 房间级对手记忆：一桌共享一份观察，按参与者记录成功写入公开行动日志的真实行动。
   * 房间对象存活期间持续积累（跨手、跨开局），关闭或重新建房时随房间一起丢弃。
   */
  opponentMemory: OpponentMemory;
  /** 本房间已发过的手数计数，供记忆的新旧加权使用；与 `handNumber` 的全局序号区分。 */
  memoryHandNumber: number;
  connections: Map<number, ConnectionInfo>;
  joinOrder: number[];
  game: GameStateManager | null;
  aiDecisionService: AIDecisionService | null;
  pendingBotTurn: AbortController | null;
  pendingStageTransition: ReturnType<typeof setTimeout> | null;
  /** 阶段推进定时器的预定触发时刻；暂停时据此折算剩余时间。 */
  pendingStageTransitionAt: number | null;
  pendingNextHand: { deadline: number; timer: ReturnType<typeof setTimeout> } | null;
  handNumber: number;
  resolvedShowdownHandNumber: number;
  showdownSummary: ShowdownSummary | null;
  publicHandPlayerIds: Set<number>;
  seatIndexByPlayerId: Map<number, number>;
  /** 已主动离桌、下一手要移除的座位。 */
  departedPlayerIds: Set<number>;
  /**
   * 确认失联但保座的玩家：座位与筹码保留，本手跳过发牌、盲注与庄家轮转。
   * 重连成功后从这个集合移除；主动离桌时转入 `departedPlayerIds`。
   */
  sittingOutPlayerIds: Set<number>;
  botPlayerIds: number[];
  lastDealerId: number | null;
  nextBotId: number;
  /** 房间内已处理过的 `requestId`，用于请求去重；容量上限见 `REQUEST_ID_MEMORY`。 */
  handledRequestIds: Set<string>;
  /**
   * 座位到重连凭据的映射，按玩家 ID 索引。
   *
   * 保座期间座位没有活连接，凭据必须留在房间级，否则掉线就再也回不来。
   * 主动离桌时随座位一起删除。
   */
  sessions: Map<number, string>;
  /**
   * 座位到昵称的映射，按玩家 ID 索引。
   *
   * 昵称原本挂在连接对象上；保座期间连接已断开，因此必须独立保存，
   * 否则掉线玩家在大厅里连名字都不显示。
   */
  seatNames: Map<number, string>;
  /**
   * 房主宽限状态；适配层未声明 `hostGraceMs` 时恒为 null。
   *
   * 暂停期间所有牌局定时器都被撤销，并记录剩余时间；
   * 恢复时按剩余时间重新排期，保证暂停与恢复各只生效一次。
   */
  hostGrace: HostGraceState | null;
  /**
   * 暂停期间主动返回大厅的座位。
   *
   * 暂停中只解除入座并记在这里，恢复时才补上当手处理，
   * 否则「暂停牌局推进」就会被一次离桌请求打破。
   */
  deferredLeavePlayerIds: number[];
}

/**
 * 房主宽限状态机。
 *
 * 只有适配层显式声明支持宽限（`hostGraceMs > 0`）时才创建；
 * 电脑版联机服务不声明，因此「房主断线即关桌」保持不变。
 */
interface HostGraceState {
  /** 宽限总时长。 */
  graceMs: number;
  /** 是否处于「房主不在前台，牌桌暂停」。 */
  isPaused: boolean;
  /** 暂停开始时刻；未暂停时为 null。 */
  pausedAt: number | null;
  /** 宽限截止时刻；未暂停时为 null。 */
  deadline: number | null;
  /** 宽限到期定时器。 */
  timer: ReturnType<typeof setTimeout> | null;
  /** 恢复时要重新排期的阶段推进剩余时间；null 表示没有待办。 */
  pendingStageTransitionMs: number | null;
  /** 恢复时要重新排期的下一手倒计时剩余时间；null 表示没有待办。 */
  pendingNextHandMs: number | null;
}

export type TalibusDecisionEvent = {
  roomCode: string;
  handNumber: number;
  playerId: number;
  action: AIAction;
  amount: number;
  durationMs: number;
} & ({ source: 'talibus' } | { source: 'jax-fallback' | 'safe-fallback'; reason: TalibusFallbackReason });

interface PokerServerOptions extends LocalGameOptions {
  heartbeatIntervalMs?: number;
  onTalibusDecision?: (event: TalibusDecisionEvent) => void;
  /** 供 Hub 使用的 Talibus 推理入口；Node 适配层传入 worker 运行时，APK 传入浏览器运行时。 */
  infer?: TalibusInference;
  /**
   * 房主短暂离开前台时的宽限时长（毫秒）。
   *
   * 只有提供正数才启用宽限：APK 房主传 120_000；
   * 电脑版联机服务没有「切到后台」概念，保持 undefined，房主断线仍立即关桌。
   */
  hostGraceMs?: number;
  /** 供测试注入的时钟；缺省用 `Date.now`。 */
  now?: () => number;
}

/**
 * 创建与传输无关的牌局 Hub。
 *
 * 适配层（Node `ws` 或 APK 原生插件）负责建立/关闭连接与心跳，
 * 并用 `attachConnection` / `handleMessage` / `detachConnection` 驱动 Hub。
 * Hub 只保留裁决状态，不创建任何传输或 HTTP 资源。
 */
export const createPokerHub = (options: PokerServerOptions = {}) => {
const rooms = new Map<string, Room>();
const connections = new Map<number, ConnectionInfo>();
const reportTalibusDecision = options.onTalibusDecision ?? (event => console.info('[Talibus]', JSON.stringify(event)));
let nextConnectionId = 1;
let nextHandNumber = 1;
let nextMembershipId = 1;

const DEFAULT_SEAT_COUNT = 3;
const DEFAULT_BOT_COUNT = 1;
const MAX_SEAT_COUNT = 6;
const NEXT_HAND_DELAY_MS = 10_000;
/** Hub 的时钟；测试可注入固定时钟来精确验证暂停/恢复。 */
const now = options.now ?? (() => Date.now());
/** 房主宽限时长；未声明或非正数表示不启用宽限（电脑版联机服务）。 */
const hostGraceMs = Number.isFinite(options.hostGraceMs) && (options.hostGraceMs as number) > 0
  ? (options.hostGraceMs as number)
  : 0;
const isHostGraceEnabled = hostGraceMs > 0;

/**
 * 新建房间的宽限状态。
 *
 * 未启用宽限的适配层（电脑版联机服务）返回 null，此后所有宽限路径都会跳过，
 * 「房主断线即关桌」的旧行为原样保留。
 */
const createHostGraceState = (): HostGraceState | null => (isHostGraceEnabled
  ? {
      graceMs: hostGraceMs,
      isPaused: false,
      pausedAt: null,
      deadline: null,
      timer: null,
      pendingStageTransitionMs: null,
      pendingNextHandMs: null
    }
  : null);

/**
 * 把一次 Bot 决策推迟到当前事件循环之后。
 *
 * 浏览器与 Node 都有 `setTimeout`；`setImmediate` 只有 Node 有，
 * 而 Hub 也要跑在 APK 的 WebView 里，因此统一用 0 延时定时器。
 */
const deferToEventLoop = (task: () => void) => {
  setTimeout(task, 0);
};

/** `requestId` 去重窗口：只保留最近若干条，避免长时间运行后无限增长。 */
const REQUEST_ID_MEMORY = 512;

const send = (connection: ConnectionInfo, payload: object) => {
  if (!connection.transport.isOpen()) return;
  connection.transport.send(JSON.stringify(payload));
};

const sendError = (connection: ConnectionInfo, message: string) => {
  send(connection, { type: 'error', message } satisfies ErrorPayload);
};

const broadcastRoom = (room: Room, payload: object) => {
  for (const connection of room.connections.values()) {
    send(connection, payload);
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

/**
 * 生成不可猜测的重连凭据。
 *
 * 房间号只用于找桌，不是重连凭据；凭据泄漏等同于座位被接管，
 * 因此用 128 位随机数，并在每次成功重连后轮换。
 */
const generateSessionId = () => {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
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
  // 按 joinOrder 遍历而不是按在线连接：保座的掉线玩家仍占一个座位。
  const humanIds = room.joinOrder;
  const players: RoomPlayerInfo[] = [];
  let seatIndex = 0;

  for (const id of humanIds) {
    const connection = room.connections.get(id);
    players.push({
      id,
      name: connection?.name ?? room.seatNames.get(id) ?? `Player ${id}`,
      isAI: false,
      seatIndex,
      isDisconnected: connection === undefined
    });
    seatIndex += 1;
  }

  for (let i = 0; i < room.botCount && seatIndex < room.seatCount; i += 1) {
    players.push({
      id: -1000 - i,
      name: `Bot ${i + 1}`,
      isAI: true,
      seatIndex,
      botProfile: room.botProfiles[i],
      memoryEnabled: room.memorySeats[i] === true
    });
    seatIndex += 1;
  }

  return players;
};

/** Bot 的槽位序号（0 起），档位与记忆开关数组都按这个序号对齐；非 Bot 返回 -1。 */
const getBotSlotForPlayer = (room: Room, playerId: number): number => room.botPlayerIds.indexOf(playerId);

const getBotProfileForPlayer = (room: Room, playerId: number): BotProfileId => {
  const slotIndex = getBotSlotForPlayer(room, playerId);
  return slotIndex >= 0 ? room.botProfiles[slotIndex] ?? 'simple' : 'simple';
};

const isMemoryEnabledForPlayer = (room: Room, playerId: number): boolean => {
  const slot = getBotSlotForPlayer(room, playerId);
  return slot >= 0 && isMemoryEnabledForSlot(room.memorySeats, room.botProfiles[slot] ?? 'simple', slot);
};

const buildRoomState = (room: Room): RoomStatePayload => {
  const players = room.game
    ? Array.from(room.seatIndexByPlayerId.entries()).filter(([id]) => !room.departedPlayerIds.has(id)).map(([playerId, seatIndex]) => {
        const isAI = room.botPlayerIds.includes(playerId);
        const connection = room.connections.get(playerId);
        const name = connection?.name ?? room.seatNames.get(playerId)
          ?? (isAI ? `Bot ${room.botPlayerIds.indexOf(playerId) + 1}` : `Player ${playerId}`);
        return {
          id: playerId,
          name,
          isAI,
          seatIndex,
          botProfile: isAI ? getBotProfileForPlayer(room, playerId) : undefined,
          memoryEnabled: isAI ? isMemoryEnabledForPlayer(room, playerId) : undefined,
          isDisconnected: isAI ? undefined : room.sittingOutPlayerIds.has(playerId)
        };
      })
    : getRoomSeatAssignments(room);

  return {
    type: 'room_state',
    code: room.code,
    hostId: room.hostId,
    seatCount: room.seatCount,
    botCount: room.botCount,
    botProfiles: [...room.botProfiles],
    memorySeats: [...room.memorySeats],
    players,
    awaitingHost: room.hostGrace?.isPaused === true,
    awaitingHostDeadline: room.hostGrace?.deadline ?? null
  };
};

const hasExpectedRoster = (room: Room): boolean => {
  if (!room.game) return false;
  // 在座名单包含保座未重连的玩家；只有主动离桌的座位才会从 `joinOrder` 移除。
  const seatedIds = room.joinOrder;
  const existingIds = new Set(room.game.getPlayers()
    .filter(player => !room.departedPlayerIds.has(player.id))
    .map(player => player.id));
  return existingIds.size === seatedIds.length + room.botCount
    && seatedIds.every(id => existingIds.has(id))
    && room.botPlayerIds.length === room.botCount
    && room.botPlayerIds.every(id => existingIds.has(id));
};

const getHandStartAvailability = (room: Room) => {
  if (!room.game || !hasExpectedRoster(room)) {
    return { canStartHand: false, startHandBlockedReason: '本桌参与名单已变化，请返回大厅重新建房；已有结算与筹码保持不变。' };
  }
  return room.game.getHandStartAvailability(room.departedPlayerIds, room.sittingOutPlayerIds);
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
  if (activePlayers.length <= 1) {
    const payouts = new Map<number, number>();
    const potResults: ShowdownPotResult[] = [];
    let handResults: HandResult[] = [];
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

  const solvedHands = new Map<number, ReturnType<typeof solveShowdownHand>>();
  for (const player of activePlayers) {
    try {
      solvedHands.set(player.id, solveShowdownHand(player, snapshot.communityCards));
    } catch (error) {
      console.error('Failed to solve hand for player:', player.id, error);
    }
  }

  const seatOrder = snapshot.players.map(player => player.id);
  const { pots: potResults, payouts } = allocateShowdownPots(potBreakdown, solvedHands, seatOrder);
  const fallbackWinnerIds = Array.from(payouts.entries())
    .filter(([, amount]) => amount > 0)
    .map(([playerId]) => playerId);
  const winnerIdSet = getWinnerIdSetForHandResults(potResults, fallbackWinnerIds);
  for (const id of winnerIdSet) room.publicHandPlayerIds.add(id);

  const handResults = activePlayers.map(player => {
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
  const actions = snapshot.publicHand?.actions;
  const lastAction = actions?.[actions.length - 1];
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
    // 房主宽限暂停期间整桌冻结：任何座位都不接受行动。
    if (room.hostGrace?.isPaused) return false;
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
    // 保座掉线不是离桌：座位与筹码保留，只是本手不参与。
    const isDisconnected = room.sittingOutPlayerIds.has(player.id);
    return {
      id: player.id,
      name: player.name,
      chips: player.chips,
      cards: canSeeHand(player.id) ? player.cards : [],
      isActive: player.inGame && player.isActive,
      isSittingOut: !isDeparted && !isDisconnected && player.chips <= 0 &&
        (!player.inGame || snapshot.state === 'waiting' || snapshot.state === 'showdown'),
      isDeparted,
      isDisconnected,
      chipsInPot: player.chipsInPot,
      isDealer: player.isDealer || false,
      isAI: player.isAI ?? false,
      position: player.position || `Seat ${seatIndex + 1}`,
      seatIndex,
      botProfile: player.isAI ? getBotProfileForPlayer(room, player.id) : undefined,
      memoryEnabled: player.isAI ? isMemoryEnabledForPlayer(room, player.id) : undefined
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
    // 暂停期间下一手倒计时冻结，不向客户端公布任何截止时刻。
    nextHandDeadline: room.hostGrace?.isPaused ? null : room.pendingNextHand?.deadline ?? null,
    canShowHand: canTableOwnHand(room, viewer) && !room.publicHandPlayerIds.has(viewerId),
    stage: mapStage(snapshot.state),
    players,
    communityCards: snapshot.communityCards,
    pot: snapshot.pot,
    currentBet: snapshot.currentBet,
    lastRaiseSize: snapshot.lastRaiseSize,
    currentPlayerIndex: snapshot.currentPlayerIndex,
    currentPlayerId: currentPlayer?.id ?? null,
    actionIndex: actions?.length ?? 0,
    lastContribution: lastAction && lastAction.amount > 0
      ? { playerId: lastAction.playerId, amount: lastAction.amount }
      : undefined,
    amountToCall,
    blinds: snapshot.blinds,
    potBreakdown: room.game.getPotBreakdown(),
    showdownSummary,
    canHumanAct,
    humanValidActions,
    botProfiles: [...room.botProfiles],
    memorySeats: [...room.memorySeats],
    showdownWinnerId,
    showdownReason,
    awaitingHost: room.hostGrace?.isPaused === true,
    awaitingHostDeadline: room.hostGrace?.deadline ?? null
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
  const serverTime = now();
  for (const connection of room.connections.values()) {
    const state = buildGameStateForPlayer(room, connection.id);
    if (!state) continue;
    const payload: GameStatePayload = {
      type: 'game_state',
      code: room.code,
      seatCount: room.seatCount,
      botCount: room.botCount,
      botProfiles: [...room.botProfiles],
      memorySeats: [...room.memorySeats],
      serverTime,
      state
    };
    send(connection, payload);
  }
};

const clearNextHandCountdown = (room: Room) => {
  if (room.pendingNextHand) {
    clearTimeout(room.pendingNextHand.timer);
    room.pendingNextHand = null;
  }
};

/**
 * 下一手倒计时：按 `delayMs` 排期，暂停时撤销并记下剩余时间。
 *
 * `deadline` 始终由「本次排期开始时刻 + 剩余时长」推出，因此暂停与恢复
 * 只会把截止时刻向后顺延暂停时长，不会重新开一个完整的 10 秒。
 */
const scheduleNextHandCountdown = (room: Room, delayMs: number) => {
  const handNumber = room.handNumber;
  const deadline = now() + delayMs;
  const timer = setTimeout(() => {
    if (room.pendingNextHand?.timer !== timer || room.handNumber !== handNumber) return;
    room.pendingNextHand = null;
    if (!getHandStartAvailability(room).canStartHand) {
      broadcastGameState(room);
      return;
    }
    handleStartGame(room);
  }, delayMs);
  room.pendingNextHand = { deadline, timer };
};

const syncNextHandCountdown = (room: Room) => {
  if (!getHandStartAvailability(room).canStartHand) {
    clearNextHandCountdown(room);
    return;
  }
  if (room.pendingNextHand) return;
  // 房主不在前台：不排期，等恢复时按剩余时间补上。
  if (room.hostGrace?.isPaused) return;
  scheduleNextHandCountdown(room, NEXT_HAND_DELAY_MS);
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
  room.pendingStageTransitionAt = null;
};

const clearPendingBotTurn = (room: Room) => {
  room.pendingBotTurn?.abort();
  room.pendingBotTurn = null;
};

/**
 * 暂停牌局：撤销全部推进定时器并记下剩余时间。
 *
 * 不重放动作、不重复扣款；`pendingBotTurn` 直接中止（Bot 轮次还没执行过动作），
 * 恢复时由 `autoPlayFromCurrentTurn` 从同一行动点重新开始。
 */
const pauseRoomForHostGrace = (room: Room) => {
  const grace = room.hostGrace;
  if (!grace || grace.isPaused) return;

  grace.isPaused = true;
  grace.pausedAt = now();
  grace.deadline = grace.pausedAt + grace.graceMs;

  if (room.pendingStageTransition) {
    const remaining = Math.max(0, (room.pendingStageTransitionAt ?? grace.pausedAt) - grace.pausedAt);
    grace.pendingStageTransitionMs = remaining;
    clearTimeout(room.pendingStageTransition);
    room.pendingStageTransition = null;
    room.pendingStageTransitionAt = null;
  }
  if (room.pendingNextHand) {
    grace.pendingNextHandMs = Math.max(0, room.pendingNextHand.deadline - grace.pausedAt);
    clearTimeout(room.pendingNextHand.timer);
    room.pendingNextHand = null;
  }
  // Bot 尚未执行动作就被中止：恢复后从同一行动点重来，不会重复扣款。
  clearPendingBotTurn(room);
};

/**
 * 恢复牌局：按暂停时记录的剩余时间重新排期。
 *
 * 不重放已执行的动作；阶段推进与下一手倒计时各只生效一次。
 */
const resumeRoomFromHostGrace = (room: Room) => {
  const grace = room.hostGrace;
  if (!grace || !grace.isPaused) return;

  const pendingStage = grace.pendingStageTransitionMs;
  const pendingNextHand = grace.pendingNextHandMs;
  grace.isPaused = false;
  grace.pausedAt = null;
  grace.deadline = null;
  grace.pendingStageTransitionMs = null;
  grace.pendingNextHandMs = null;

  // 先补上暂停期间累计的离桌，再按剩余时间恢复计时。
  applyDeferredLeaves(room);

  if (pendingNextHand !== null) {
    scheduleNextHandCountdown(room, pendingNextHand);
    return;
  }
  if (pendingStage !== null) {
    scheduleStageTransition(room, pendingStage);
    return;
  }
  // 没有待办定时器：可能本来就在等某个真人。让自动推进重新判断当前行动点。
  autoPlayFromCurrentTurn(room);
};

/**
 * 暂停期间累计的离桌请求：恢复时统一补上当手处理。
 *
 * 暂停中解除入座只影响座位，不推进牌局；这里按申请顺序补上弃牌/换行动者，
 * 与暂停前一次正常离桌的结果一致。
 */
const applyDeferredLeaves = (room: Room) => {
  const pending = room.deferredLeavePlayerIds;
  room.deferredLeavePlayerIds = [];
  for (const playerId of pending) {
    if (!room.game) return;
    if (room.game.getState() === 'waiting' || room.game.getState() === 'showdown') {
      publishHandProgress(room);
      continue;
    }
    applyLeaveToCurrentHand(room, playerId);
  }
};

/** 清理宽限状态与它的到期定时器（不触碰其它牌局定时器）。 */
const clearHostGrace = (room: Room) => {
  const grace = room.hostGrace;
  if (!grace) return;
  if (grace.timer) {
    clearTimeout(grace.timer);
    grace.timer = null;
  }
  grace.isPaused = false;
  grace.pausedAt = null;
  grace.deadline = null;
  grace.pendingStageTransitionMs = null;
  grace.pendingNextHandMs = null;
  room.deferredLeavePlayerIds = [];
};

/** 宽度到期：结束原桌并通知客人。 */
const expireHostGrace = (room: Room) => {
  const grace = room.hostGrace;
  if (!grace) return;
  grace.timer = null;
  closeRoom(room, '房主超过 120 秒没有回到牌桌，本桌已结束。请用房主的新房间号或新链接加入新桌。', 'host_timeout');
};

/** 结束原桌：清理宽限状态并广播带原因的 `room_closed`。 */
const endRoomWithReason = (room: Room, reason: RoomEndReason, message: string) => {
  clearHostGrace(room);
  closeRoom(room, message, reason);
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
  const service = room.aiDecisionService;
  if (!room.game || !service) return false;
  const player = room.game.getPlayers().find(p => p.id === playerId);
  if (!player || !player.inGame || !player.isActive) {
    return true;
  }

  const snapshot = room.game.getSnapshot();
  const validActions = room.game.getValidActions(playerId);
  if (validActions.length === 0) {
    return true;
  }

  const botProfile = getBotProfileForPlayer(room, playerId);
  service.setProfile(getRuleProfileId(botProfile));
  const botDecision = options.decideBotAction?.(snapshot, playerId, validActions)
    ?? tryBotDecision(() => service.decideAction(snapshot, playerId, validActions));
  if (botDecision && executeAction(room, playerId, botDecision.action, botDecision.amount ?? 0)) return true;

  return executeAction(room, playerId, safeBotAction(validActions), 0);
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
  const validActions = room.game.getValidActions(playerId);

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
    recordOpponentMemory(room, snapshot, validActions, playerId);
  }

  return !!result?.success;
};

/**
 * 只把本次成功执行且真正写入公开行动日志的一手行动记入本房间的对手记忆。
 *
 * 重复提交、被引擎拒绝的行动与搜索模拟都不会经过这里；
 * 记忆属于房间，跨手累积，不随换手或重新开局清空。
 */
const recordOpponentMemory = (
  room: Room,
  snapshot: GameStateSnapshot,
  validActions: readonly string[],
  playerId: number
): void => {
  recordPublicAction(room.opponentMemory, {
    snapshot,
    publicActions: room.game?.getSnapshot().publicHand?.actions,
    validActions,
    playerId,
    hand: room.memoryHandNumber
  });
};

/**
 * 阶段推进定时器：排期 `delayMs` 后切下一街。
 *
 * 与下一手倒计时一样，暂停时撤销并把剩余时间记在房间上，
 * 恢复后按剩余时间重新排期，保证一次推进只生效一次。
 */
const scheduleStageTransition = (room: Room, delayMs: number) => {
  room.pendingStageTransitionAt = now() + delayMs;
  room.pendingStageTransition = setTimeout(() => {
    room.pendingStageTransition = null;
    room.pendingStageTransitionAt = null;
    if (!room.game) return;
    if (finalizeHandIfSinglePlayerRemaining(room)) {
      publishHandProgress(room);
      return;
    }
    room.game.nextState();
    publishHandProgress(room);
    autoPlayFromCurrentTurn(room);
  }, delayMs);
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

  // 房主不在前台：不排期，等恢复时按剩余时间补上。
  if (room.hostGrace?.isPaused) return;

  scheduleStageTransition(room, options.stageTransitionDelayMs ?? 600);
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

const scheduleJaxTurn = (room: Room, game: GameStateManager, playerId: number) => {
  if (room.pendingBotTurn) return;
  const turn = new AbortController();
  room.pendingBotTurn = turn;
  const { handNumber } = room;
  // Return to the event loop so another room or a departing client can be serviced.
  deferToEventLoop(() => {
    if (room.pendingBotTurn !== turn) return;
    room.pendingBotTurn = null;
    if (rooms.get(room.code) !== room || room.game !== game || room.handNumber !== handNumber ||
        game.getCurrentPlayer()?.id !== playerId || game.isBettingRoundComplete()) return;
    if (runBotAction(room, playerId) && advanceAfterBotAction(room, game)) autoPlayFromCurrentTurn(room);
  });
};

const runTalibusTurn = async (room: Room, game: GameStateManager, playerId: number, validActions: string[]) => {
  const service = room.aiDecisionService;
  if (!service || room.pendingBotTurn) return;

  const turn = new AbortController();
  room.pendingBotTurn = turn;
  const { handNumber } = room;
  const memoryHand = room.memoryHandNumber;
  service.setProfile('jax');
  const state = game.getSnapshot();
  const snapshot = {
    ...state,
    players: state.players.map(player => player.id === playerId ? player : { ...player, cards: [] })
  };
  const startedAt = performance.now();

  const botProfile = getBotProfileForPlayer(room, playerId);
  const isTalibusPlus = botProfile === 'talibus-plus';
  const memoryEnabled = isMemoryEnabledForPlayer(room, playerId);
  const memorySnapshot = memoryEnabled ? room.opponentMemory.getSnapshot() : null;
  // 与单机同口径：只有本次搜索真的可能用到记忆时才把快照交给搜索。
  // all-in 后没有筹码的对手不会再行动，与 `canPlayerActInCurrentRound` 保持一致。
  const memoryEvidence = memorySnapshot !== null && hasUsableOpponentMemoryEvidence(memorySnapshot, {
    searcherId: playerId,
    phases: usableMemoryPhases(state.state),
    currentHand: memoryHand,
    opponentIds: state.players
      .filter(player => player.id !== playerId && player.inGame && player.isActive && player.chips > 0)
      .map(player => player.id)
  });

  // Talibus+ 每个决策点先从注入的随机流抽一个 32 位种子，搜索侧派生全部抽样。
  // 取种失败时不再调用决策服务（`decideBotAction` 会拿同一条坏 `random` 在模型 roll 上再抛一次），
  // 让 decision 保持 null 落到 `applyTalibusAction` 既有的安全出牌路径：提交 check/call/fold 并推进回合。
  let turnSeed: number | undefined;
  const decide = async (): Promise<Awaited<ReturnType<typeof service.decideBotAction>> | null> => {
    if (!isTalibusPlus) {
      return service.decideBotAction(snapshot, playerId, validActions, {
        infer: options.infer,
        ...options.talibus,
        signal: turn.signal
      });
    }
    try {
      turnSeed = drawSeed(options.talibus?.random ?? Math.random);
    } catch (error) {
      if (!turn.signal.aborted) console.error('Talibus turn seed failed:', error);
      turnSeed = undefined;
    }
    if (turnSeed === undefined) return null;
    return service.decideTalibusPlusAction(snapshot, playerId, validActions, {
      infer: options.infer,
      ...options.talibus,
      search: options.talibusSearch,
      signal: turn.signal,
      worldSeed: turnSeed,
      searchRandom: createSeededRandom(turnSeed),
      ...(memorySnapshot && memoryEvidence
        ? memorySearchContext(memorySnapshot, memoryHand)
        : {})
    });
  };

  const decision = await decide().catch(() => null);

  // A guest leaving can change the legal situation while the same bot remains the actor.
  if (room.pendingBotTurn !== turn || rooms.get(room.code) !== room || room.game !== game ||
      room.handNumber !== handNumber || game.getState() !== snapshot.state ||
      game.getCurrentPlayer()?.id !== playerId || game.isBettingRoundComplete()) return;
  room.pendingBotTurn = null;

  const applied = applyTalibusAction(
    decision, validActions,
    (action, amount) => executeAction(room, playerId, action, amount),
    () => service.decideAction(snapshot, playerId, validActions),
    startedAt
  );
  if (!applied) return;
  const { action, amount, durationMs } = applied;
  const context = { roomCode: room.code, handNumber, playerId, action, amount, durationMs };

  try {
    reportTalibusDecision(applied.source === 'talibus'
      ? { ...context, source: applied.source }
      : { ...context, source: applied.source, reason: applied.reason });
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

    const botProfile = getBotProfileForPlayer(room, currentPlayer.id);
    if ((botProfile === 'talibus' || botProfile === 'talibus-plus') && !options.decideBotAction) {
      const validActions = room.game.getValidActions(currentPlayer.id);
      if (validActions.length > 0) {
        void runTalibusTurn(room, room.game, currentPlayer.id, validActions).catch(() => {
          console.error('[Talibus] Could not advance the bot turn');
        });
        return;
      }
    }

    if (botProfile === 'jax' && !options.decideBotAction) {
      scheduleJaxTurn(room, room.game, currentPlayer.id);
      return;
    }

    if (!runBotAction(room, currentPlayer.id)) {
      return;
    }

    if (!advanceAfterBotAction(room, room.game)) return;
    autoActionCount += 1;
  }
};

const handleStartGame = (room: Room) => {
  // 房主宽限暂停期间不得发新牌：倒计时到点也不开手。
  if (room.hostGrace?.isPaused) {
    throw new Error('房主暂时不在前台，牌桌已暂停；请等待房主恢复。');
  }
  // 保座未重连的玩家仍在名单里，只是本手会被跳过。
  const humanIds = room.joinOrder;
  const maxHumans = room.seatCount - room.botCount;
  if (humanIds.length > maxHumans) {
    throw new Error('Room is full for current seat/bot settings.');
  }

  if (!room.game) {
    if (humanIds.length + room.botCount < 2) {
      throw new Error('Need at least 2 players (including bots) to start.');
    }
    const eligibleHumans = humanIds.filter((id, index) =>
      !room.sittingOutPlayerIds.has(id) && (options.initialChips?.[index] ?? 1000) > 0
    ).length;
    const eligibleBots = room.botProfiles.filter((_, index) =>
      (options.initialChips?.[humanIds.length + index] ?? 1000) > 0
    ).length;
    if (eligibleHumans + eligibleBots < 2) {
      throw new Error('至少两名有筹码的在线玩家或电脑玩家才能开始。');
    }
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
  // 房间级记忆按「本房间发过的第几手」计数，跨开局连续累加。
  room.memoryHandNumber += 1;
  // Bots keep their slot profiles for the whole room; the shared service switches per turn.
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

    room.aiDecisionService = AIDecisionService.fromProfile('jax', -1, decisionOptions);
    room.aiDecisionService.resetLearning();

    const started = room.game.startGame(room.departedPlayerIds, room.sittingOutPlayerIds);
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
  room.aiDecisionService = AIDecisionService.fromProfile('jax', -1, decisionOptions);
  room.aiDecisionService.resetLearning();
  room.seatIndexByPlayerId.clear();
  room.botPlayerIds = [];

  let seatIndex = 0;
  for (const id of humanIds) {
    room.game.addPlayer({
      id,
      name: room.seatNames.get(id) ?? `Player ${id}`,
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

  const started = room.game.startGame(room.departedPlayerIds, room.sittingOutPlayerIds);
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
  // 房主宽限暂停期间整桌冻结：不接受任何行动。
  if (room.hostGrace?.isPaused) {
    throw new Error('房主暂时不在前台，牌桌已暂停；请等待房主恢复。');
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

const closeRoom = (room: Room, reason: string, endReason: RoomEndReason = 'host_left') => {
  clearHostGrace(room);
  clearPendingStageTransition(room);
  clearNextHandCountdown(room);
  clearPendingBotTurn(room);
  const payload: RoomClosedPayload = { type: 'room_closed', message: reason, reason: endReason };
  broadcastRoom(room, payload);
  for (const connection of room.connections.values()) {
    connection.roomCode = undefined;
    connection.membershipId = undefined;
    connection.sessionId = undefined;
  }
  rooms.delete(room.code);
};

/** 解除一个座位的入座状态（座位不再保留）。 */
const dropSeat = (room: Room, playerId: number) => {
  room.connections.delete(playerId);
  room.joinOrder = room.joinOrder.filter(id => id !== playerId);
  room.sittingOutPlayerIds.delete(playerId);
  // 主动离桌即失效：重连凭据与座位名随座位销毁。
  room.sessions.delete(playerId);
  room.seatNames.delete(playerId);
};

/**
 * 处理本手内的离开：仍可行动者按弃牌处理，已无后续下注的保留结算资格。
 *
 * 主动离桌与确认失联共用这段当手处理，区别只在「座位是否保留」。
 */
const applyLeaveToCurrentHand = (room: Room, playerId: number) => {
  const game = room.game;
  const player = game?.getPlayers().find(player => player.id === playerId);
  const interruptedBot = room.pendingBotTurn !== null;
  clearPendingBotTurn(room);
  if (!game) return;

  const wasCurrentPlayer = game.getCurrentPlayer()?.id === playerId;
  if (player && player.chips > 0 && !isHandBettingComplete(game) && executeAction(room, playerId, 'fold', 0)) {
    clearPendingStageTransition(room);
    if (wasCurrentPlayer && !game.isBettingRoundComplete()) game.nextPlayer();
    publishHandProgress(room);
    autoPlayFromCurrentTurn(room);
    return;
  }
  publishHandProgress(room);
  if (interruptedBot) autoPlayFromCurrentTurn(room);
};

/** 主动离桌：座位与会话一起销毁。 */
const leaveRoom = (connection: ConnectionInfo) => {
  if (!connection.roomCode) return;
  const room = rooms.get(connection.roomCode);
  if (!room) return;

  dropSeat(room, connection.id);
  connection.roomCode = undefined;
  connection.membershipId = undefined;
  connection.sessionId = undefined;

  if (room.hostId === connection.id) {
    // 保留原消息文本：客户端按 `reason` 给出中文提示，老客户端也能继续匹配。
    endRoomWithReason(room, 'host_left', 'Room closed because host left.');
    return;
  }

  if (room.game) room.departedPlayerIds.add(connection.id);
  broadcastRoom(room, buildRoomState(room));
  // 暂停期间只解除入座、不推进牌局：把当手处理留到恢复时统一补上。
  if (room.hostGrace?.isPaused) {
    room.deferredLeavePlayerIds.push(connection.id);
    return;
  }
  applyLeaveToCurrentHand(room, connection.id);
};

/**
 * 确认失联：保留座位与筹码，当手按离桌规则处理。
 *
 * 房主失联时：启用宽限的适配层（APK）进入暂停等待房主回到前台；
 * 未启用的（电脑版联机服务）保持「房主断线即关桌」。
 * 不做自动房主迁移。
 */
const handleDisconnect = (connection: ConnectionInfo) => {
  if (!connection.roomCode) return;
  const room = rooms.get(connection.roomCode);
  if (!room) return;

  room.connections.delete(connection.id);
  connection.roomCode = undefined;
  connection.membershipId = undefined;

  if (room.hostId === connection.id) {
    // APK 房主切后台会先走前台信号进入宽限；这里只兜底没有信号就直接断开的场景。
    if (room.hostGrace) {
      pauseRoomForHostGrace(room);
      broadcastRoom(room, buildRoomState(room));
      broadcastGameState(room);
      return;
    }
    endRoomWithReason(room, 'host_left', 'Room closed because host left.');
    return;
  }

  // 座位不删除：保座等原玩家用同一房间号 + 会话凭据重连。
  room.sittingOutPlayerIds.add(connection.id);
  broadcastRoom(room, buildRoomState(room));
  applyLeaveToCurrentHand(room, connection.id);
};

/**
 * 房主前后台信号：进入或离开 120 秒宽限。
 *
 * 由 APK 适配层（`lanHostRuntime`）从原生 `LanHost` 的生命周期事件转发；
 * 电脑版联机服务没有这个概念，因此不会调用，也不会创建宽限状态。
 *
 * @returns 本次调用是否真的改变了状态（重复信号不重复生效）。
 */
const handleHostAppState = (state: 'background' | 'foreground'): boolean => {
  if (state === 'foreground') {
    let resumed = false;
    for (const room of rooms.values()) {
      const grace = room.hostGrace;
      if (!grace?.isPaused) continue;
      resumed = true;
      // 后台可能冻结了 WebView 的 JS 定时器，导致到期回调没跑。
      // 回到前台先按真实时间核对：已超时的一律结束，不能悄悄恢复。
      if (grace.deadline !== null && now() >= grace.deadline) {
        expireHostGrace(room);
        continue;
      }
      resumeRoomFromHostGrace(room);
      broadcastRoom(room, buildRoomState(room));
      broadcastGameState(room);
    }
    return resumed;
  }

  let paused = false;
  for (const room of rooms.values()) {
    const grace = room.hostGrace;
    if (!grace || grace.isPaused) continue;
    pauseRoomForHostGrace(room);
    paused = true;
    // 宽限到期仍没回到前台：结束原桌并给出明确结束提示。
    scheduleGraceExpiry(room);
    broadcastRoom(room, buildRoomState(room));
    broadcastGameState(room);
  }
  return paused;
};

/** 宽限到期定时器；到期时再核对一次时钟，避免定时器漂移导致提前结束。 */
const scheduleGraceExpiry = (room: Room) => {
  const grace = room.hostGrace;
  if (!grace || grace.deadline === null) return;
  if (grace.timer) clearTimeout(grace.timer);
  grace.timer = setTimeout(() => {
    const current = room.hostGrace;
    if (!current) return;
    current.timer = null;
    if (!current.isPaused) return;
    if (current.deadline !== null && now() < current.deadline) {
      scheduleGraceExpiry(room);
      return;
    }
    expireHostGrace(room);
  }, Math.max(0, grace.deadline - now()));
};

/**
 * 建立一条 Hub 连接。
 *
 * 传输层负责自身的握手与心跳；Hub 只在 `detachConnection` 时处理掉线保座，
 * 因此适配层可以先让传输层断开，再走统一的掉线路径。
 */
const attachConnection = (transport: HubTransport, name?: string): ConnectionInfo => {
  const connectionId = nextConnectionId++;
  const connection: ConnectionInfo = {
    id: connectionId,
    name: name?.slice(0, 20) || `Player ${connectionId}`,
    transport,
    awaitingPong: false
  };
  connections.set(connectionId, connection);
  return connection;
};

/** 适配层收到文本帧时调用；`raw` 是原始文本或已解析对象。 */
const handleMessage = (connection: ConnectionInfo, raw: string | object) => {
    if (connections.get(connection.id) !== connection) return;
    let payload: ClientMessage;
    try {
      payload = typeof raw === 'string' ? JSON.parse(raw) : raw as ClientMessage;
    } catch (error) {
      sendError(connection, 'Invalid message format.');
      return;
    }

    if (!payload || typeof payload.type !== 'string' ||
        (payload.code !== undefined && typeof payload.code !== 'string') ||
        (payload.name !== undefined && typeof payload.name !== 'string') ||
        (payload.requestId !== undefined && (typeof payload.requestId !== 'string' || payload.requestId.length > 128))) {
      sendError(connection, 'Invalid message format.');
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
            // 名字要写进房间记录，掉线保座后大厅仍能显示。
            if (room.joinOrder.includes(connection.id)) {
              room.seatNames.set(connection.id, connection.name);
            }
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
          sendError(connection, 'Already in a room.');
          return;
        }
        let code = generateRoomCode();
        while (rooms.has(code)) {
          code = generateRoomCode();
        }

        const seatCount = normalizeSeatCount(payload.seatCount);
        const botCount = normalizeBotCount(seatCount, payload.botCount);
        // 建房缺省沿用大厅语义（普通 Talibus），不沿用「协议缺失按 simple 补齐」。
        const botProfiles = normalizeBotProfiles(payload.botProfiles, botCount);
        // 缺省、非法与非 Talibus+ 座位的记忆设置一律归一化为关闭。
        const memorySeats = normalizeMemorySeatsForProfiles(payload.memorySeats, botProfiles);

        const room: Room = {
          code,
          hostId: connection.id,
          seatCount,
          botCount,
          botProfiles,
          memorySeats,
          // 新房间从空记忆开始；房间关闭后随对象一起丢弃。
          opponentMemory: new OpponentMemory(),
          memoryHandNumber: 0,
          connections: new Map([[connection.id, connection]]),
          joinOrder: [connection.id],
          game: null,
          aiDecisionService: null,
          pendingBotTurn: null,
          pendingStageTransition: null,
          pendingStageTransitionAt: null,
          pendingNextHand: null,
          handNumber: 0,
          resolvedShowdownHandNumber: -1,
          showdownSummary: null,
          publicHandPlayerIds: new Set(),
          seatIndexByPlayerId: new Map(),
          departedPlayerIds: new Set(),
          sittingOutPlayerIds: new Set(),
          handledRequestIds: new Set(),
          sessions: new Map(),
          seatNames: new Map(),
          botPlayerIds: [],
          lastDealerId: null,
          nextBotId: -1,
          hostGrace: createHostGraceState(),
          deferredLeavePlayerIds: []
        };

        rooms.set(code, room);
        connection.roomCode = code;
        connection.membershipId = nextMembershipId++;
        connection.sessionId = generateSessionId();
        room.sessions.set(connection.id, connection.sessionId);
        room.seatNames.set(connection.id, connection.name);

        const joinedPayload: RoomJoinedPayload = {
          type: 'room_joined',
          code,
          playerId: connection.id,
          membershipId: connection.membershipId,
          sessionId: connection.sessionId,
          hostId: room.hostId,
          seatCount: room.seatCount,
          botCount: room.botCount,
          botProfiles: [...room.botProfiles],
          memorySeats: [...room.memorySeats]
        };
        send(connection, joinedPayload);
        broadcastRoom(room, buildRoomState(room));
        return;
      }
      case 'join_room': {
        if (!payload.code) {
          sendError(connection, 'Room code required.');
          return;
        }
        if (connection.roomCode) {
          sendError(connection, 'Already in a room.');
          return;
        }
        const code = payload.code.toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendError(connection, 'Room not found.');
          return;
        }
        if (room.game) {
          sendError(connection, '本桌已开始，参与名单保持不变；请返回大厅重新建房。');
          return;
        }

        // 保座未重连的玩家仍占座位，因此按 joinOrder 而不是在线连接数判定满座。
        const maxHumans = room.seatCount - room.botCount;
        if (room.joinOrder.length >= maxHumans) {
          sendError(connection, 'Room is full.');
          return;
        }

        room.connections.set(connection.id, connection);
        room.joinOrder.push(connection.id);
        connection.roomCode = room.code;
        connection.membershipId = nextMembershipId++;
        connection.sessionId = generateSessionId();
        room.sessions.set(connection.id, connection.sessionId);
        room.seatNames.set(connection.id, connection.name);

        const joinedPayload: RoomJoinedPayload = {
          type: 'room_joined',
          code: room.code,
          playerId: connection.id,
          membershipId: connection.membershipId,
          sessionId: connection.sessionId,
          hostId: room.hostId,
          seatCount: room.seatCount,
          botCount: room.botCount,
          botProfiles: [...room.botProfiles],
          memorySeats: [...room.memorySeats]
        };
        send(connection, joinedPayload);
        broadcastRoom(room, buildRoomState(room));
        if (room.game) {
          broadcastGameState(room);
        }
        return;
      }
      case 'leave_room': {
        if (connection.roomCode && payload.membershipId === undefined) {
          sendError(connection, '请刷新联机页面后再返回大厅。');
          return;
        }
        if (connection.membershipId === undefined || payload.membershipId !== connection.membershipId) return;
        leaveRoom(connection);
        send(connection, { type: 'room_left' });
        return;
      }
      case 'configure_room': {
        if (!connection.roomCode) {
          sendError(connection, 'Not in a room.');
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (room.hostId !== connection.id) {
          sendError(connection, 'Only host can configure room.');
          return;
        }
        const seatCount = normalizeSeatCount(payload.seatCount);
        let botCount = normalizeBotCount(seatCount, payload.botCount);
        // 保座未重连的真人同样占座，因此按 `joinOrder` 而不是在线连接数判断。
        const humanCount = room.joinOrder.length;
        // 缩到比在座真人还少会让房间永远无法开局（大厅显示的人比座位多），直接拒绝并保留原配置。
        if (humanCount > seatCount) {
          sendError(connection, `座位数不能小于已在桌的真人数量（当前 ${humanCount} 人）。`);
          return;
        }
        if (humanCount > seatCount - botCount) {
          botCount = Math.max(0, seatCount - humanCount);
        }
        if (room.game && (seatCount !== room.seatCount || botCount !== room.botCount)) {
          sendError(connection, '本桌已开始，座位与参与名单保持不变；请返回大厅重新建房。');
          return;
        }
        const botProfiles = normalizeBotProfiles(
          payload.botProfiles !== undefined ? payload.botProfiles : room.botProfiles,
          botCount
        );
        if (room.game && botProfiles.some((profile, index) => profile !== room.botProfiles[index])) {
          sendError(connection, '本桌已开始，电脑玩家档位保持不变；请返回大厅重新建房。');
          return;
        }
        // 记忆开关按新档位归一化：改档后不再支持记忆的座位自动关闭。
        // 省略该字段等价于「全部关闭」，与规则第 8 节第 12 条的「缺省关闭」一致；
        // 不像 `botProfiles` 那样回退旧值，避免客户端漏传时静默保留上一次的开关。
        const memorySeats = normalizeMemorySeatsForProfiles(
          payload.memorySeats !== undefined ? payload.memorySeats : [],
          botProfiles
        );
        // 开局后记忆开关同样锁定；重复送同一状态不算修改。
        if (room.game && memorySeats.some((enabled, index) => enabled !== room.memorySeats[index])) {
          sendError(connection, '本桌已开始，电脑玩家对手记忆保持不变；请返回大厅重新建房。');
          return;
        }
        room.seatCount = seatCount;
        room.botCount = botCount;
        room.botProfiles = botProfiles;
        room.memorySeats = memorySeats;
        broadcastRoom(room, buildRoomState(room));
        return;
      }
      case 'start_game': {
        if (!connection.roomCode) {
          sendError(connection, 'Not in a room.');
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (room.hostId !== connection.id) {
          sendError(connection, 'Only host can start the game.');
          return;
        }
        // 宽限暂停期间不推进牌局：连房主的「下一手」也要等恢复。
        if (room.hostGrace?.isPaused) {
          sendError(connection, '房主暂时不在前台，牌桌已暂停；请等待房主恢复。');
          return;
        }
        if (payload.handNumber !== undefined && payload.handNumber !== room.handNumber) return;
        if (room.game?.getState() === 'showdown' && payload.handNumber === undefined) {
          sendError(connection, '请刷新联机页面后再提前发牌。');
          return;
        }
        try {
          handleStartGame(room);
        } catch (error: any) {
          sendError(connection, error?.message || 'Failed to start game.');
        }
        return;
      }
      case 'player_action': {
        if (!connection.roomCode) {
          sendError(connection, 'Not in a room.');
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (!payload.action) {
          sendError(connection, 'Missing action.');
          return;
        }
        const requestKey = payload.requestId ? `${connection.id}:${payload.requestId}` : null;
        if (requestKey && room.handledRequestIds.has(requestKey)) return;
        try {
          handlePlayerAction(room, connection.id, payload.action, payload.amount || 0);
        } catch (error: any) {
          sendError(connection, error?.message || 'Action failed.');
          return;
        }
        if (requestKey) {
          room.handledRequestIds.add(requestKey);
          if (room.handledRequestIds.size > REQUEST_ID_MEMORY) {
            const oldest = room.handledRequestIds.values().next().value;
            if (oldest !== undefined) room.handledRequestIds.delete(oldest);
          }
        }
        return;
      }
      case 'resume_session': {
        handleResumeSession(connection, payload);
        return;
      }
      case 'ping': {
        send(connection, { type: 'pong' });
        return;
      }
      case 'show_hand': {
        const room = connection.roomCode ? rooms.get(connection.roomCode) : undefined;
        if (!room || payload.code !== room.code || payload.handNumber !== room.handNumber ||
            (payload.playerId !== undefined && payload.playerId !== connection.id)) {
          sendError(connection, 'Show Hand request does not match your current hand.');
          return;
        }
        const player = room.game?.getPlayers().find(player => player.id === connection.id);
        if (!canTableOwnHand(room, player)) {
          sendError(connection, 'You can only show your own hand after settlement.');
          return;
        }
        if (!room.publicHandPlayerIds.has(connection.id)) {
          room.publicHandPlayerIds.add(connection.id);
          broadcastGameState(room);
        }
        return;
      }
      default:
        sendError(connection, 'Unknown message type.');
    }
};

/**
 * 凭会话凭据恢复原座位。
 *
 * 成功时旧连接（如果还在）会被关闭，保证同一座位只有一条活跃连接，
 * 重复重连不会产生第二个座位或第二次扣款。
 */
const handleResumeSession = (connection: ConnectionInfo, payload: ClientMessage): boolean => {
  if (connection.roomCode) {
    sendError(connection, 'Already in a room.');
    return false;
  }
  const code = payload.code?.toUpperCase();
  const expired = (message: string, reason: SessionExpiredReason = 'invalid_session') => {
    const body: SessionExpiredPayload = { type: 'session_expired', code: code ?? '', message, reason };
    send(connection, body);
    return false;
  };

  if (!code) return expired('缺少房间号，无法重连。');
  if (!payload.sessionId) return expired('本机没有保存的重连凭据，请让房主重新邀请。');

  const room = rooms.get(code);
  if (!room) return expired('房间已结束，请让房主重新建房。', 'room_ended');

  // 凭据按座位保存在房间级；保座期间该座位没有活连接，因此只查 sessions 即可。
  const seatedId = room.joinOrder.find(id => room.sessions.get(id) === payload.sessionId);
  if (seatedId === undefined) return expired('重连凭据已失效，请重新加入。');
  // 房主座位默认不重连（电脑版联机服务里房主断线就关桌）。
  // 启用宽限的 APK 房主是个例外：切后台可能让本地 WebSocket 被读超时踢掉，
  // 回到前台必须能凭原凭据接回自己的座位，否则会退回大厅。
  if (seatedId === room.hostId && !room.hostGrace) {
    return expired('房主会话无法重连，请重新建房。');
  }

  // 同一座位的新连接接管：先关旧连接，保证一个座位只有一条活跃连接。
  const previous = room.connections.get(seatedId);
  if (previous) {
    connections.delete(previous.id);
    previous.transport.close('Replaced by a newer connection.');
  }

  // 连接 ID 就是玩家 ID，重连时必须沿用原座位 ID，否则筹码与座位对不上。
  if (connection.id !== seatedId) {
    connections.delete(connection.id);
    connection.id = seatedId;
    connections.set(seatedId, connection);
  }

  const sessionId = generateSessionId();
  connection.name = room.seatNames.get(seatedId) ?? connection.name;
  connection.roomCode = room.code;
  connection.membershipId = nextMembershipId++;
  connection.sessionId = sessionId;
  room.connections.set(seatedId, connection);
  room.sessions.set(seatedId, sessionId);
  room.sittingOutPlayerIds.delete(seatedId);
  room.departedPlayerIds.delete(seatedId);

  const payloadOut: SessionResumedPayload = {
    type: 'session_resumed',
    code: room.code,
    playerId: seatedId,
    membershipId: connection.membershipId,
    sessionId,
    hostId: room.hostId,
    seatCount: room.seatCount,
    botCount: room.botCount,
    botProfiles: [...room.botProfiles],
    memorySeats: [...room.memorySeats]
  };
  send(connection, payloadOut);
  broadcastRoom(room, buildRoomState(room));
  publishHandProgress(room);
  return true;
};

/**
 * 连接断开：先按「确认失联」保座，再由适配层调用。
 *
 * 主动离桌走 `leaveRoom`（`leave_room` 消息），两者不共用。
 */
const detachConnection = (connection: ConnectionInfo) => {
  if (connections.get(connection.id) !== connection) return;
  connections.delete(connection.id);
  handleDisconnect(connection);
};

return {
  attachConnection,
  handleMessage,
  detachConnection,
  /**
   * 房主切到后台 / 回到前台。只有声明了 `hostGraceMs` 的适配层（APK）会调用。
   *
   * 重复的同向信号不重复生效：已在暂停中收到 background 或未暂停收到
   * foreground 时都不会重新计时或重复恢复。
   */
  handleHostAppState,
  /** 当前是否有房间处于房主宽限暂停中；供适配层决定是否需要等待提示。 */
  isHostPaused: () => Array.from(rooms.values()).some(room => room.hostGrace?.isPaused === true),
  close: () => {
    for (const room of rooms.values()) {
      clearHostGrace(room);
      clearPendingStageTransition(room);
      clearNextHandCountdown(room);
      clearPendingBotTurn(room);
    }
    rooms.clear();
    for (const connection of connections.values()) connection.transport.close('Server shutting down.');
    connections.clear();
  }
};
};
