import type { OnlineIntent } from '@/app/mode/modeSession';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { TablePot } from './TablePot';
import { PokerViewport } from './PokerViewport';
import { ChipFlights, useChipFlights } from './ChipFlights';
import { Card as CardType, HandResult } from './utils';
import pokersolver from 'pokersolver';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy } from 'lucide-react';
import {
  BOT_TIER_LABELS,
  type BotTier,
  applySeatCountChange,
  clampBotCountForHumans,
  normalizeBotTier,
  resizeBotTiers
} from '@/app/ai/config/aiProfiles';
import { getShowdownDisplayPots, getShowdownDisplayWinnerIds, isShowdownSplitPot } from '@/app/utils/showdownUtils';
import { createWebSocketTransport } from '@/app/online/transport';
import {
  classifySessionExpiry,
  clearSavedSessionForRoom,
  clearSavedSessionIfMatches,
  describeStaleSession,
  describeSupersededSession,
  loadNickname,
  loadSavedSession,
  saveNickname,
  saveSession,
  type SavedSession
} from '@/app/online/session';
import { copyText, renderShareQrCode } from '@/app/online/share';
import {
  buildInviteUrl,
  describeInviteJoinError,
  type InviteJoinFailure
} from '@/app/online/invite';
import { clearInviteParam, readInviteRoomCode } from '@/app/online/inviteLocation';
import { describeLanHostError, isAndroidHostAvailable, type LanHostHandle, type LanHostService } from '@/app/online/lanHost';
import { HOST_GRACE_MS, describeHostWait, describeRoomEnd, hostWaitRemainingMs, toLocalDeadline } from '@/app/online/hostWait';
import {
  getLanHostController,
  type LanHostStatus
} from '@/app/online/lanHostRuntime';

const { Hand } = pokersolver;

type GameStage = 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';

type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

type ServerMessage =
  | { type: 'room_joined'; code: string; playerId: number; membershipId: number; sessionId: string; hostId: number; seatCount: number; botCount: number; botProfiles: BotTier[] }
  | { type: 'session_resumed'; requiresCredentialAck?: true; code: string; playerId: number; membershipId: number; sessionId: string; hostId: number; seatCount: number; botCount: number; botProfiles: BotTier[] }
  | { type: 'session_expired'; code: string; message: string; reason?: 'room_ended' | 'invalid_session' }
  | { type: 'pong' }
  | { type: 'room_state'; code: string; hostId: number; seatCount: number; botCount: number; botProfiles: BotTier[]; players: RoomPlayer[]; awaitingHost?: boolean; awaitingHostDeadline?: number | null }
  | { type: 'game_state'; code: string; seatCount: number; botCount: number; botProfiles: BotTier[]; serverTime: number; state: Omit<GameStateData, 'serverTime'> }
  | { type: 'error'; message: string }
  | { type: 'room_closed'; message: string; reason?: 'host_left' | 'host_timeout' }
  | { type: 'room_left' }
  | { type: 'kick'; message: string };

type ClientMessage =
  | { type: 'set_name'; name: string }
  | { type: 'create_room'; seatCount?: number; botCount?: number; botProfiles?: BotTier[] }
  | { type: 'join_room'; code: string }
  | { type: 'leave_room'; membershipId: number }
  | { type: 'configure_room'; seatCount: number; botCount: number; botProfiles?: BotTier[] }
  | { type: 'start_game'; handNumber?: number }
  | { type: 'show_hand'; code: string; handNumber: number }
  | { type: 'player_action'; action: 'fold' | 'check' | 'call' | 'raise'; amount?: number; requestId?: string }
  | { type: 'resume_session'; code: string; sessionId: string }
  | { type: 'ack_session'; sessionId: string }
  | { type: 'ping' };

interface RoomPlayer {
  id: number;
  name: string;
  isAI: boolean;
  seatIndex: number;
  botProfile?: BotTier;
  /** 保座未重连：座位与筹码仍在，但本手不参与。 */
  isDisconnected?: boolean;
}

interface PlayerState {
  id: number;
  name: string;
  chips: number;
  cards: CardType[];
  isActive: boolean;
  isSittingOut: boolean;
  position: 'bottom' | 'top' | 'left' | 'right' | 'top-left' | 'top-right';
  chipsInPot?: number;
  isDealer?: boolean;
  seatIndex: number;
  botProfile?: BotTier;
}

interface NextHandTiming {
  deadline: number;
  serverTime: number;
}

interface GameStateData {
  handNumber: number;
  nextHandDeadline: number | null;
  serverTime: number;
  canShowHand: boolean;
  canStartHand: boolean;
  startHandBlockedReason: string | null;
  stage: GameStage;
  players: Array<{
    id: number;
    name: string;
    chips: number;
    cards: CardType[];
    isActive: boolean;
    isSittingOut: boolean;
    isDeparted: boolean;
    isDisconnected?: boolean;
    chipsInPot: number;
    isDealer: boolean;
    isAI: boolean;
    position: string;
    seatIndex: number;
    botProfile?: BotTier;
  }>;
  communityCards: CardType[];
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
  showdownSummary: {
    reason: 'fold' | 'cards';
    totalPot: number;
    allInPlayerIds: number[];
    payouts: Array<{ playerId: number; amount: number }>;
    pots: Array<{ amount: number; eligiblePlayerIds: number[]; winnerIds: number[]; isUncalled?: boolean }>;
    handResults: HandResult[];
  } | null;
  canHumanAct: boolean;
  humanValidActions: string[];
  botProfiles: BotTier[];
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
  /** 房主在宽限内不在前台：牌桌暂停，客人等待房主恢复。 */
  awaitingHost?: boolean;
  /** 宽限截止时刻；未暂停时为 null。 */
  awaitingHostDeadline?: number | null;
}

type SeatPosition = PlayerState['position'];

const SEAT_LAYOUTS: Record<number, SeatPosition[]> = {
  2: ['bottom', 'top'],
  // Seat index grows clockwise from current player at bottom.
  3: ['bottom', 'top-right', 'top-left'],
  4: ['bottom', 'right', 'top', 'left'],
  5: ['bottom', 'right', 'top-right', 'top-left', 'left'],
  6: ['bottom', 'right', 'top-right', 'top', 'top-left', 'left']
};

const getSeatPositions = (seatCount: number): SeatPosition[] => {
  return SEAT_LAYOUTS[seatCount] ?? SEAT_LAYOUTS[6];
};

const getPositionByIndex = (index: number, seatCount: number): SeatPosition => {
  const positions = getSeatPositions(seatCount);
  return positions[index] || 'bottom';
};

const toSolverCard = (card: CardType) => {
  const suit = card.suit.charAt(0);
  const rank = card.rank === '10' ? 'T' : card.rank;
  return `${rank}${suit}`;
};

const getStreetLabel = (communityCount: number) => {
  if (communityCount === 0) return '翻前';
  if (communityCount === 3) return '翻牌';
  if (communityCount === 4) return '转牌';
  if (communityCount >= 5) return '河牌';
  return '回合中...';
};

const buildHandPreview = (holeCards: CardType[], communityCards: CardType[]) => {
  const hole = holeCards || [];
  const board = communityCards || [];

  if (hole.length < 2) {
    return {
      title: '等待发牌',
      description: '尚未拿到手牌。'
    };
  }

  if (hole.length + board.length < 5) {
    return {
      title: `当前手牌（${getStreetLabel(board.length)}）`,
      description: '未成牌，等待公共牌。'
    };
  }

  try {
    const solverCards = [...hole, ...board].map(toSolverCard);
    // @ts-ignore pokersolver typing is loose
    const solved = Hand.solve(solverCards);
    return {
      title: solved?.name || '手牌',
      description: solved?.descr || '牌型识别中。'
    };
  } catch (error) {
    return {
      title: '手牌',
      description: '牌型识别中。'
    };
  }
};

const initialGameState: GameStateData = {
  handNumber: 0,
  nextHandDeadline: null,
  serverTime: 0,
  canShowHand: false,
  canStartHand: false,
  startHandBlockedReason: null,
  stage: 'idle',
  players: [],
  communityCards: [],
  pot: 0,
  currentBet: 0,
  lastRaiseSize: 0,
  currentPlayerIndex: 0,
  currentPlayerId: null,
  actionIndex: 0,
  amountToCall: 0,
  blinds: { small: 0, big: 0 },
  potBreakdown: [],
  showdownSummary: null,
  canHumanAct: false,
  humanValidActions: [],
  botProfiles: resizeBotTiers(undefined, 1),
  showdownWinnerId: null,
  showdownReason: null,
  awaitingHost: false,
  awaitingHostDeadline: null
};
/** 与服务端一致的大厅默认值：3 座 1 个电脑，档位为 Xhigh。 */
const DEFAULT_SEAT_COUNT = 3;
const DEFAULT_BOT_COUNT = 1;

interface BotSetupFieldsProps {
  seatCount: number;
  botCount: number;
  botProfiles: BotTier[];
  /** 房间已建立后只有房主可改；建房前表单所有人都可改。 */
  editable: boolean;
  /** 已在桌的真人数量：座位数不能低于它，电脑数量也要给它留位。 */
  humanCount: number;
  onSeatCountChange: (value: number) => void;
  onBotCountChange: (value: number) => void;
  onBotProfileChange: (index: number, value: string) => void;
  onAllBotProfilesChange: (value: string) => void;
}

/**
 * 座位数、电脑数量与逐座位档位。
 *
 * 建房前表单与房间大厅共用同一份控件，避免「必须先建房才能调整档位」，
 * 也保证两处的语义（默认档位、缩座收敛）只有一处实现。
 */
const BotSetupFields: React.FC<BotSetupFieldsProps> = ({
  seatCount,
  botCount,
  botProfiles,
  editable,
  humanCount,
  onSeatCountChange,
  onBotCountChange,
  onBotProfileChange,
  onAllBotProfilesChange
}) => {
  // 座位数必须容得下已在桌的真人；电脑最多占 seatCount - 真人 个座位，
  // 与服务端 `normalizeBotCount` / `maxHumans` 的收敛方向一致。
  const minSeatCount = Math.max(2, humanCount);
  const effectiveBotCount = Math.max(0, Math.min(botCount, seatCount - humanCount, Math.max(0, seatCount - 1)));
  return (
  <>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="flex flex-col gap-2">
        <label htmlFor="seat-count" className="text-xs uppercase tracking-widest text-slate-300">Seats</label>
        <select
          id="seat-count"
          value={seatCount}
          onChange={event => onSeatCountChange(Number(event.target.value))}
          disabled={!editable}
          className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
        >
          {[2, 3, 4, 5, 6].filter(count => count >= minSeatCount).map(count => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor="bot-count" className="text-xs uppercase tracking-widest text-slate-300">Bots</label>
        <select
          id="bot-count"
          value={effectiveBotCount}
          onChange={event => onBotCountChange(Number(event.target.value))}
          disabled={!editable}
          className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
        >
          {Array.from({ length: Math.max(0, seatCount - humanCount) + 1 }, (_, index) => index).map(count => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </select>
      </div>
    </div>
    <p className="mt-2 text-xs text-slate-400">
      真人与电脑合计最多 6 座；当前 {humanCount} 名真人、{effectiveBotCount} 个电脑，共 {humanCount + effectiveBotCount} 座。
    </p>

    <div className="mt-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs uppercase tracking-widest text-slate-300">Bot 档位</span>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          全部设为
          <select
            aria-label="全部设为"
            value=""
            disabled={!editable || effectiveBotCount === 0}
            onChange={event => {
              if (event.target.value) onAllBotProfilesChange(event.target.value);
            }}
            className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-2 py-1 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
          >
            <option value="">选择档位</option>
            {Object.entries(BOT_TIER_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
      </div>

      {effectiveBotCount === 0 ? (
        <div className="text-xs text-slate-400">当前没有电脑玩家，增加后第一个默认为 Xhigh。</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {Array.from({ length: effectiveBotCount }, (_, index) => {
            const tier = botProfiles[index] ?? 'xhigh';
            return (
              <div key={`bot-profile-${index}`} className="flex flex-col gap-1">
                <label htmlFor={`bot-profile-${index}`} className="text-xs text-slate-300">Bot {index + 1}</label>
                <select
                  id={`bot-profile-${index}`}
                  aria-label={`Bot ${index + 1} 策略`}
                  value={tier}
                  onChange={event => onBotProfileChange(index, event.target.value)}
                  disabled={!editable}
                  className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
                >
                  {Object.entries(BOT_TIER_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      )}
    </div>
  </>
  );
};

const NEXT_HAND_DURATION_MS = 10_000;
// The 100 × 52 frame leaves four pixels around the 92 × 44 pill.
// Start at top center and trace clockwise so the shrinking endpoint retreats counterclockwise.
const NEXT_HAND_RING_PATH = 'M 50 2 H 74 A 24 24 0 0 1 74 50 H 26 A 24 24 0 0 1 26 2 Z';

function NextHandCountdown({ deadline, serverTime }: NextHandTiming) {
  // Anchor this hand once, so clock skew and later reveal/leave broadcasts do not restart it.
  const [{ remainingMs, localDeadline }] = useState(() => {
    const remainingMs = Math.min(NEXT_HAND_DURATION_MS, Math.max(0, deadline - serverTime));
    return { remainingMs, localDeadline: performance.now() + remainingMs };
  });
  const [seconds, setSeconds] = useState(() => Math.ceil(remainingMs / 1000));

  useEffect(() => {
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((localDeadline - performance.now()) / 1000));
      setSeconds(remaining);
      if (remaining === 0) window.clearInterval(timer);
    }, 200);
    return () => window.clearInterval(timer);
  }, [localDeadline]);

  return (
    <div role="timer" aria-label="自动发牌倒计时" className="pointer-events-none absolute inset-0">
      <span className="sr-only">{seconds > 0 ? `${seconds} 秒后自动发牌` : '正在发牌…'}</span>
      {seconds > 0 && (
        <svg aria-hidden="true" viewBox="0 0 100 52" className="block size-full text-yellow-300">
          <path d={NEXT_HAND_RING_PATH} fill="none" stroke="currentColor" strokeWidth={2.5} className="opacity-25" />
          <path
            d={NEXT_HAND_RING_PATH}
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray="100 100"
            strokeDashoffset={100 - seconds * 10}
            className="poker-next-hand-progress"
            style={{
              animationDuration: `${NEXT_HAND_DURATION_MS}ms`,
              animationDelay: `${remainingMs - NEXT_HAND_DURATION_MS}ms`
            }}
          />
        </svg>
      )}
    </div>
  );
}

/**
 * 房主宽限的倒计时。
 *
 * 只负责把截止时刻换算成秒数显示；真正的超时判断在 Hub（房主在线时）
 * 或本地截止判断（房主进程被杀、收不到通知时）。
 */
function HostWaitCountdown({ deadline }: { deadline: number }) {
  const [remainingMs, setRemainingMs] = useState(() => hostWaitRemainingMs(deadline));

  useEffect(() => {
    setRemainingMs(hostWaitRemainingMs(deadline));
    const timer = window.setInterval(() => {
      const remaining = hostWaitRemainingMs(deadline);
      setRemainingMs(remaining);
      if (remaining === 0) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const seconds = Math.ceil(remainingMs / 1000);
  return (
    <span data-testid="host-wait-seconds" className="tabular-nums">
      {seconds > 0 ? `${seconds} 秒` : '正在结束本桌…'}
    </span>
  );
}

/**
 * 初始连接目标；返回 null 表示「还没有可连的房主」。
 *
 * - 浏览器玩家：房主提供的网页把界面与 /ws 放在同一端口，因此同源即可。
 * - 电脑联机服务：开发模式仍连 3000。
 * - 安卓 APK：Capacitor 用 http://localhost 加载界面，同源地址必然连不上，
 *   必须等本机宿主启动或搜到别人的房主后再连，因此这里返回 null。
 */
const getWebSocketUrl = (): string | null => {
  const overrideUrl = import.meta.env.VITE_WS_URL;
  if (overrideUrl) {
    return overrideUrl as string;
  }
  if (typeof window === 'undefined') {
    return 'ws://localhost:3000/ws';
  }
  const Capacitor = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (Capacitor?.isNativePlatform?.()) {
    return null;
  }
  if (import.meta.env.DEV && window.location.port !== '') {
    return `ws://${window.location.hostname}:3000/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/ws`;
};

/** 由房主地址推出 WebSocket 地址；APK 客人用它连到搜到的房主。 */
const toWebSocketUrl = (host: string, port: number) => `ws://${host}:${port}/ws`;

export const IntegratedPokerGame: React.FC<{
  entryIntent?: OnlineIntent | null;
  initialConnectionTarget?: string | null;
}> = ({
  entryIntent,
  initialConnectionTarget
}) => {
  const showCreate = !entryIntent || entryIntent === 'create-room';
  const showJoin = entryIntent !== 'create-room';
  const joinByDiscovery = entryIntent === 'join-room' || entryIntent === 'resume-session';
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [playerId, setPlayerId] = useState<number | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [membershipId, setMembershipId] = useState<number | null>(null);
  const [hostId, setHostId] = useState<number | null>(null);
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayer[]>([]);
  const [gameState, setGameState] = useState<GameStateData>(initialGameState);
  const [seatCount, setSeatCount] = useState(DEFAULT_SEAT_COUNT);
  const [botCount, setBotCount] = useState(DEFAULT_BOT_COUNT);
  const [botProfiles, setBotProfiles] = useState<BotTier[]>(() => resizeBotTiers(undefined, DEFAULT_BOT_COUNT));
  // 昵称跟随本机保存，重连时不需要重新输入。
  const [nickname, setNickname] = useState(() => loadNickname());
  /**
   * 邀请直入（#56）：地址栏带 `?room=CODE` 时，页面加载即预置房间号并自动入座。
   *
   * 邀请只携带房间号，入座仍走现有 `join_room` / `resume_session` 校验；
   * 失败时清掉邀请参数但保留房间号，玩家可以手动再试或改用新邀请。
   * 用 ref 保存「还没消费的邀请」，让传输回调读到最新值而不用重挂载传输。
   */
  const pendingInviteRef = useRef<string | null>(readInviteRoomCode());
  const [joinCode, setJoinCode] = useState(() => pendingInviteRef.current ?? '');

  /**
   * 消费掉尚未使用的邀请，返回它的房间号（没有则 null）。
   *
   * 入座成功与入座失败都要消费：成功后再刷新不该重复入座，
   * 失败后也不能让地址栏一直挂着同一个失效邀请。房间号会留在输入框里供手动重试。
   */
  const consumeInvite = useCallback((): string | null => {
    const code = pendingInviteRef.current;
    if (!code) return null;
    pendingInviteRef.current = null;
    clearInviteParam();
    return code;
  }, []);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [winnerIds, setWinnerIds] = useState<number[]>([]);
  const [isSplitPot, setIsSplitPot] = useState(false);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const { flights, observe: observeChips, reset: resetChips, remove: removeChip } = useChipFlights();
  /**
   * 房主宽限的客户端状态。
   *
   * 真正的计时与暂停都在 Hub；这里只保存「是否等待」和「截止时刻」，
   * 用来渲染剩余秒数并判断本地是否该结束等待（房主进程被杀时收不到关闭通知）。
   */
  const [hostWait, setHostWait] = useState<{ awaiting: boolean; deadline: number | null }>({
    awaiting: false,
    deadline: null
  });

  const isHost = playerId !== null && hostId === playerId;

  /**
   * 回到大厅：房间相关的一切都复位，包括座位数、电脑数量、档位与逐座位记忆开关。
   * 否则退出上一桌后再建房会带入上一桌的设置（包括别人桌上的记忆开关）。
   */
  const resetRoom = useCallback((message: string | null = null, options: { keepJoinCode?: boolean } = {}) => {
    resetChips();
    setRoomCode(null);
    setRoomPlayers([]);
    setGameState(initialGameState);
    setHostId(null);
    setPlayerId(null);
    setMembershipId(null);
    setErrorMessage(message);
    setCopyStatus(null);
    setSeatCount(DEFAULT_SEAT_COUNT);
    setBotCount(DEFAULT_BOT_COUNT);
    setBotProfiles(resizeBotTiers(undefined, DEFAULT_BOT_COUNT));
    setHostWait({ awaiting: false, deadline: null });
    // 回大厅等于这次邀请用完了：清掉地址栏参数，避免重新连接时又自动入座旧桌。
    // 房间号留在输入框里，玩家可以手动重试或换成房主给的新邀请。
    const spentInvite = consumeInvite();
    if (entryIntent) {
      pendingJoinRef.current = null;
      setConnectionTarget(null);
      // 提示语让玩家「点加入房间」时，房间号必须还在输入框里，否则会先被拦一次（#56 复审 P3）。
      if (!spentInvite && !options.keepJoinCode) setJoinCode('');
      setDiscoveredRooms([]);
      setDiscoveryStatus(null);
      discoveryRequestRef.current++;
    }
  }, [consumeInvite, entryIntent, resetChips]);

  const sendMessage = useCallback((message: ClientMessage) => {
    transportRef.current?.send(message);
  }, []);

  /**
   * 连接目标：默认连当前页面同源的房主。
   *
   * APK 客人搜到房间后把目标换成房主的 `host:port`；
   * 房主则先启动本机宿主，再连自己的地址。
   */
  const [connectionTarget, setConnectionTarget] = useState<string | null>(
    () => initialConnectionTarget ?? (entryIntent ? null : getWebSocketUrl())
  );
  const [lanHostStatus, setLanHostStatus] = useState<LanHostStatus>({
    port: null, urls: [], roomCode: null, error: null
  });
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareQr, setShareQr] = useState<string | null>(null);
  const [discoveredRooms, setDiscoveredRooms] = useState<LanHostService[]>([]);
  const [discoveryStatus, setDiscoveryStatus] = useState<string | null>(null);
  /** 重连提示：告诉玩家已回到原座位，不需要再操作。 */
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);
  const sessionRef = useRef<SavedSession | null>(null);
  const transportRef = useRef<ReturnType<typeof createWebSocketTransport> | null>(null);
  const lastRequestRef = useRef<{ turn: string; id: string } | null>(null);
  const lanHostInfoRef = useRef<LanHostHandle | null>(null);
  const [startingHost, setStartingHost] = useState(false);
  const hostStartupRef = useRef<object | null>(null);
  const pendingJoinRef = useRef<{ code: string; name: string; sent: boolean } | null>(
    // 邀请直入：连上房主就立刻入座，玩家不用再点一次「加入房间」。
    pendingInviteRef.current ? { code: pendingInviteRef.current, name: loadNickname(), sent: false } : null
  );
  const discoveryRequestRef = useRef(0);
  const pendingCreateRef = useRef<{
    seatCount: number;
    botCount: number;
    botProfiles: BotTier[];
    name: string;
  } | null>(null);
  const closingRoomRef = useRef(false);

  /**
   * 本页最近一次从服务端拿到的凭据。
   *
   * 座位凭据每次重连都会轮换，同一设备的多个标签页共享 localStorage。清理本机凭据时
   * 必须知道自己手里的是哪一份，否则会把另一个页面刚换到的有效凭据一并删掉（#56 复审 P2）。
   */
  const sessionSentRef = useRef<SavedSession | null>(null);
  /**
   * 本页的座位是否已被同一设备的另一个标签页接管。
   *
   * 接管发生后，本机存储里那份凭据属于另一个页面。若本页断线重连时又拿它去
   * `resume_session`，就会把对方踢掉、对方再踢回来，两个标签页互相抢座位。
   * 因此这里落一个标记：自动重连不再使用共享凭据，只有玩家明确点「加入房间」才回到这一桌。
   */
  const seatSupersededRef = useRef(false);

  /**
   * 只清本页的内存状态，**不动**本机存储。
   *
   * 用于「凭据被拒，但无法证明座位已消失」：同一座位的另一条连接刚接手时，
   * 新凭据可能还没写回存储，此时删掉存储就等于把对方那份一起清掉（#56 复审 P2）。
   */
  const forgetLocalOnly = useCallback(() => {
    sessionRef.current = null;
    sessionSentRef.current = null;
    lastRequestRef.current = null;
    closingRoomRef.current = false;
    setConnectionNotice(null);
  }, []);

  /**
   * 忘掉本页的座位，并清掉**这一桌**的凭据。
   *
   * 只清这一桌：同一设备的另一个标签页可能正在别的房间，把整份存储删掉等于顺手
   * 毁掉对方的座位（#56 复审 P2）。房间号会被不同房主重复使用，所以连房主地址一起核对（P3）。
   * `roomToClear` 用于本页还没拿到会话、但服务端已明确告知是哪一桌结束的情况。
   */
  const forgetSession = useCallback((roomToClear?: Pick<SavedSession, 'code' | 'wsUrl'> | null) => {
    const held = sessionRef.current;
    forgetLocalOnly();
    const room = roomToClear ?? held;
    if (room) clearSavedSessionForRoom(room);
  }, [forgetLocalOnly]);

  const stopLanHost = useCallback((message?: string) => {
    if (!lanHostInfoRef.current) return;
    lanHostInfoRef.current = null;
    pendingCreateRef.current = null;
    transportRef.current?.dispose();
    setConnectionTarget(entryIntent ? null : getWebSocketUrl());
    setShareUrl(null);
    setShareQr(null);
    forgetSession();
    resetRoom(message);
    setStartingHost(true);
    const controller = getLanHostController();
    void controller.stop().finally(() => {
      setLanHostStatus(controller.status());
      setStartingHost(false);
    });
  }, [entryIntent, forgetSession, resetRoom]);

  const publishRoomSharing = useCallback(async (code: string) => {
    const handle = lanHostInfoRef.current;
    if (!handle) return;
    const controller = getLanHostController();
    // 邀请链接带房间号：朋友扫码或粘贴链接打开后直接入座，不必再手输。
    const url = buildInviteUrl(handle.urls[0] ?? '', code);
    setShareUrl(url || null);
    void controller.publishRoom(code, loadNickname() || '房间 ' + code).then(() => {
      if (lanHostInfoRef.current === handle) setLanHostStatus(controller.status());
    });
    const qr = await renderShareQrCode(url);
    if (lanHostInfoRef.current === handle) setShareQr(qr);
  }, []);
  useEffect(() => {
    let isDisposed = false;

    // APK 在宿主启动或搜到房主之前没有可连地址：保持「未连接」，不要反复重试。
    if (!connectionTarget) {
      setConnectionStatus('disconnected');
      return () => { isDisposed = true; };
    }

    setConnectionStatus('connecting');
    setErrorMessage(null);

    const transport = createWebSocketTransport({
      url: connectionTarget,
      onOpen: () => {
        resetChips();
        const pending = pendingCreateRef.current;
        if (pending) {
          pendingCreateRef.current = null;
          const { name, ...config } = pending;
          if (name) transport.send({ type: 'set_name', name });
          transport.send({ type: 'create_room', ...config });
          return;
        }
        // 只向下发凭据的房主恢复会话。
        const joining = pendingJoinRef.current;
        if (joining) joining.sent = true;
        // 座位已被另一页接管时，共享凭据不属于本页：自动重连不再抢回来。
        const saved = seatSupersededRef.current ? null : sessionRef.current ?? loadSavedSession();
        if (joining?.name) transport.send({ type: 'set_name', name: joining.name });
        if (saved?.wsUrl === connectionTarget && (!joining || saved.code === joining.code)) {
          // 记下本页正在用哪一份凭据：被拒时只清这一份，不碰另一个页面换到的新凭据。
          sessionSentRef.current = saved;
          transport.send({ type: 'resume_session', code: saved.code, sessionId: saved.sessionId });
        } else if (joining) {
          sessionSentRef.current = null;
          transport.send({ type: 'join_room', code: joining.code });
        }
      }
    });
    transportRef.current = transport;

    const offStatus = transport.onStatusChange(status => {
      if (isDisposed) return;
      setConnectionStatus(status);
      if (status === 'connected') setErrorMessage(null);
      if (status === 'disconnected' && pendingJoinRef.current) {
        if (pendingInviteRef.current) {
          // 邀请直入：传输层会按退避自动重连，重连后 onOpen 会再次入座。
          // 这里只提示，不清 pending，也不清房间号——玩家仍可手动重试或换新邀请。
          setErrorMessage(describeInviteJoinError({ kind: 'network' }, pendingInviteRef.current));
          return;
        }
        setDiscoveryStatus(pendingJoinRef.current.sent
          ? '连接在确认入座前断开，请重新选择牌桌。'
          : '无法连接房主，请重新选择牌桌。');
        pendingJoinRef.current = null;
      }
      if (status === 'disconnected' && lanHostInfoRef.current) {
        stopLanHost('本机房主服务已停止，请重新建房。');
      }
    });

    const offMessage = transport.onMessage(raw => {
      if (isDisposed) return;
      const message = raw as ServerMessage;

      switch (message.type) {
        case 'room_joined':
        case 'session_resumed': {
          pendingJoinRef.current = null;
          resetChips();
          if (message.type === 'room_joined') observeChips(0, 0);
          setRoomCode(message.code);
          setPlayerId(message.playerId);
          setMembershipId(message.membershipId);
          setHostId(message.hostId);
          setSeatCount(message.seatCount);
          setBotCount(message.botCount);
          setBotProfiles(message.botProfiles ?? []);
          setErrorMessage(null);
          setCopyStatus(null);
          // 会话与座位同寿命：主动离桌才清除，断线重连继续沿用。
          const session = {
            code: message.code,
            playerId: message.playerId,
            sessionId: message.sessionId,
            wsUrl: connectionTarget
          };
          sessionRef.current = session;
          if (closingRoomRef.current) {
            transport.send({ type: 'leave_room', membershipId: message.membershipId });
            return;
          }
          if (saveSession(session) && message.type === 'session_resumed' && message.requiresCredentialAck) {
            transport.send({ type: 'ack_session', sessionId: session.sessionId });
          }
          // 本页现在持有这一份凭据：之后被拒时据此判断「失效的是我的，还是已被另一页换走」。
          sessionSentRef.current = session;
          // 邀请已经用掉：清掉地址栏参数，否则玩家在牌桌上刷新会再走一次「按邀请加入」。
          consumeInvite();
          if (message.type === 'session_resumed') {
            setConnectionNotice('已回到原座位，从下一手可参加的牌开始。');
          } else if (message.hostId === message.playerId) {
            // 只有房主需要对外公布房间号。
            void publishRoomSharing(message.code);
          }
          return;
        }
        case 'session_expired': {
          // 凭据失效（房间结束或主动离桌）：回到大厅并清掉本机会话。
          // 房间已结束与凭据无效要分开说，避免客人对着「凭据已失效」猜怎么继续。
          //
          // 例外：同一设备的另一个标签页刚用这个座位重连过，凭据已经轮换。
          // 这时失效的是本页手里的旧凭据，座位还在，存储里那份仍然有效——
          // 只清本页，不动共享存储，否则下次打开邀请会重新占一个座位（#56 复审 P2）。
          const sent = sessionSentRef.current;
          const stored = loadSavedSession();
          const roomEnded = message.reason === 'room_ended';
          const outcome = classifySessionExpiry({ stored, sent, roomEnded });
          if (outcome.kind === 'room-ended') {
            // 整张桌都没了：本机属于这一桌的凭据无论归谁都该清，但只清这一桌（连房主地址一起核对）。
            forgetSession({ code: message.code, wsUrl: connectionTarget ?? undefined });
          } else {
            // 座位可能还在：同一座位的另一条连接刚接手时凭据会轮换，新凭据也许还没写回存储。
            // 这时一律不动本机存储，只清本页内存——删了就可能把对方那份一起清掉，
            // 下一次打开邀请会新占一个座位（#56 复审 P2，回执延迟顺序）。
            forgetLocalOnly();
            seatSupersededRef.current = true;
          }
          pendingJoinRef.current = null;
          const invitedCode = consumeInvite();
          const roomForHint = invitedCode ?? message.code ?? joinCode.trim().toUpperCase();
          // 房间号要留在输入框里：提示语让玩家点「加入房间」，输入框空着会先被拦一次（#56 复审 P3）。
          if (roomForHint) setJoinCode(roomForHint);
          if (outcome.kind === 'superseded') {
            // 座位被另一页接管：说明情况并保留房间号，玩家可在此页点「加入房间」回来。
            resetRoom(describeSupersededSession(roomForHint), { keepJoinCode: true });
            return;
          }
          if (outcome.kind === 'stale') {
            // 无法证明座位已消失：提示可能已在别处继续，并保留凭据等它收敛。
            resetRoom(describeStaleSession(roomForHint), { keepJoinCode: true });
            return;
          }
          resetRoom(invitedCode
            ? describeInviteJoinError({ kind: 'server', message: message.message }, invitedCode)
            : roomEnded ? describeRoomEnd('room_ended') : message.message);
          return;
        }
        case 'pong':
          return;
        case 'room_state':
          setRoomPlayers(message.players || []);
          setHostId(message.hostId);
          setSeatCount(message.seatCount);
          setBotCount(message.botCount);
          setBotProfiles(message.botProfiles ?? []);
          // 大厅与牌桌共用同一份「等待房主恢复」状态；截止时刻以随后的 game_state 为准。
          setHostWait(prev => ({
            awaiting: message.awaitingHost === true,
            deadline: message.awaitingHost === true ? prev.deadline ?? message.awaitingHostDeadline ?? null : null
          }));
          setGameState(prev => {
            if (prev.stage !== 'idle') {
              return prev;
            }
            return {
              ...prev,
              botProfiles: message.botProfiles ?? [],
              players: (message.players || []).map(player => ({
                id: player.id,
                name: player.name,
                chips: 1000,
                cards: [],
                isActive: true,
                isSittingOut: false,
                isDeparted: false,
                isDisconnected: player.isDisconnected === true,
                chipsInPot: 0,
                isDealer: false,
                isAI: player.isAI,
                position: `Seat ${player.seatIndex + 1}`,
                seatIndex: player.seatIndex,
                botProfile: player.botProfile,
              }))
            };
          });
          return;
        case 'game_state':
          observeChips(message.state.handNumber, message.state.actionIndex, message.state.lastContribution, message.state.blinds?.big ?? 0);
          setSeatCount(message.seatCount);
          setBotCount(message.botCount);
          setBotProfiles(message.botProfiles ?? []);
          setHostWait({
            awaiting: message.state.awaitingHost === true,
            // 截止时刻是服务端时钟，换算成本机时钟，避免两台设备的时钟偏差。
            deadline: toLocalDeadline(message.state.awaitingHostDeadline, message.serverTime)
          });
          setGameState({ ...message.state, serverTime: message.serverTime });
          return;
        case 'error': {
          if (pendingJoinRef.current) setDiscoveryStatus(null);
          pendingJoinRef.current = null;
          // 邀请直入失败：说明原因并保留房间号，玩家可以手动重试或改用新邀请。
          const invitedCode = consumeInvite();
          setErrorMessage(invitedCode
            ? describeInviteJoinError({ kind: 'server', message: message.message }, invitedCode)
            : message.message);
          return;
        }
        case 'room_left':
          if (lanHostInfoRef.current) {
            stopLanHost();
            return;
          }
          forgetSession();
          resetRoom();
          return;
        case 'room_closed':
        case 'kick': {
          // 旧桌结束：客人退回加入页并拿到结束原因，随后可用新房号/新链接入新桌。
          const endReason = message.type === 'room_closed' ? message.reason : undefined;
          forgetSession();
          resetRoom(endReason ? describeRoomEnd(endReason) : message.message);
          return;
        }
        default:
          return;
      }
    });

    return () => {
      isDisposed = true;
      offStatus();
      offMessage();
      if (transportRef.current === transport) {
        transportRef.current = null;
      }
      transport.dispose();
    };
  }, [connectionTarget, forgetSession, observeChips, publishRoomSharing, resetChips, resetRoom, stopLanHost]);

  useEffect(() => {
    if (gameState.stage === 'showdown') {
      const summary = gameState.showdownSummary;
      if (summary) {
        setHandResults(summary.handResults || []);
        setWinnerIds(getShowdownDisplayWinnerIds(summary.pots || [], summary.payouts || []));
        setIsSplitPot(isShowdownSplitPot(summary.pots || []));
      } else {
        setWinnerIds([]);
        setIsSplitPot(false);
        setHandResults([]);
      }
      return;
    }

    setWinnerIds([]);
    setIsSplitPot(false);
    setHandResults([]);
  }, [gameState.stage, gameState.showdownSummary]);

  /**
   * 卸载时停掉本机局域网宿主（#43 的「返回入口」会卸载联机界面）。
   *
   * 不这样做的话，APK 从联机退回入口再进单人时，原生宿主仍在监听端口、Hub 仍在内存里，
   * 等于单机界面背后跑着联机服务。这里只停宿主，不动房间状态：房间已在传输断开时关闭。
   */
  useEffect(() => () => {
    if (!lanHostInfoRef.current && !hostStartupRef.current) return;
    hostStartupRef.current = null;
    lanHostInfoRef.current = null;
    pendingCreateRef.current = null;
    void getLanHostController().stop();
  }, []);

  const displayPlayers = useMemo(() => {
    if (gameState.players.length > 0) {
      return gameState.players;
    }
    return roomPlayers.map(player => ({
      id: player.id,
      name: player.name,
      chips: 1000,
      cards: [],
      isActive: true,
      isSittingOut: false,
      isDeparted: false,
      isDisconnected: player.isDisconnected,
      chipsInPot: 0,
      isDealer: false,
      isAI: player.isAI,
      position: `Seat ${player.seatIndex + 1}`,
      seatIndex: player.seatIndex,
      botProfile: player.botProfile,
    }));
  }, [gameState.players, roomPlayers]);

  const legacyPlayers = useMemo(() => {
    const basePlayers = displayPlayers;
    const selfSeat = basePlayers.find(player => player.id === playerId)?.seatIndex ?? 0;
    return basePlayers.map(player => {
      const relativeSeat = ((player.seatIndex - selfSeat) % seatCount + seatCount) % seatCount;
      return {
        id: player.id,
        name: player.name,
        chips: player.chips,
        cards: player.cards,
        isActive: player.isActive,
        isSittingOut: player.isSittingOut,
        isDeparted: player.isDeparted,
        isDisconnected: player.isDisconnected,
        chipsInPot: player.chipsInPot || 0,
        isDealer: player.isDealer || false,
        seatIndex: relativeSeat,
        position: getPositionByIndex(relativeSeat, seatCount),
        botProfile: player.botProfile,
        };
    });
  }, [displayPlayers, playerId, seatCount]);

  const startGame = useCallback(() => {
    if (!isHost) return;
    if (gameState.stage !== 'idle' && !gameState.canStartHand) return;
    sendMessage({
      type: 'start_game',
      handNumber: gameState.stage === 'idle' ? undefined : gameState.handNumber
    });
  }, [gameState.stage, gameState.canStartHand, gameState.handNumber, isHost, sendMessage]);

  const returnToLobby = useCallback(() => {
    if (lanHostInfoRef.current && connectionStatus !== 'connected') {
      stopLanHost();
      return;
    }
    closingRoomRef.current = true;
    if (membershipId === null || connectionStatus !== 'connected') {
      setConnectionNotice('连接恢复后会离桌并返回大厅。');
      return;
    }
    sendMessage({ type: 'leave_room', membershipId });
  }, [connectionStatus, membershipId, sendMessage, stopLanHost]);

  const canHumanAct = connectionStatus === 'connected' && gameState.canHumanAct;

  /**
   * 房主进程被杀时收不到 `room_closed`，数据连接也会断。
   * 等待期间本地按最后收到的截止时刻收尾：结束等待并回到加入页，避免停在重连提示。
   */
  useEffect(() => {
    if (!hostWait.awaiting || hostWait.deadline === null) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const remaining = hostWaitRemainingMs(hostWait.deadline);
    const expire = () => {
      setHostWait({ awaiting: false, deadline: null });
      forgetSession();
      resetRoom(describeRoomEnd('host_timeout'));
    };
    if (remaining === 0) {
      expire();
      return;
    }
    timer = setTimeout(expire, remaining);
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [forgetSession, hostWait.awaiting, hostWait.deadline, resetRoom]);

  const sendAction = useCallback((action: 'fold' | 'check' | 'call' | 'raise', amount = 0) => {
    if (!canHumanAct || closingRoomRef.current) return;
    const turn = `${gameState.handNumber}:${gameState.stage}:${gameState.actionIndex}:${gameState.currentBet}`;
    if (lastRequestRef.current?.turn !== turn) {
      lastRequestRef.current = { turn, id: `${turn}:${Date.now().toString(36)}` };
    }
    const requestId = lastRequestRef.current.id;
    if (action === 'raise') {
      sendMessage({ type: 'player_action', action, amount, requestId });
      return;
    }
    sendMessage({ type: 'player_action', action, requestId });
  }, [canHumanAct, gameState.actionIndex, gameState.currentBet, gameState.handNumber, gameState.stage, sendMessage]);

  const handleFold = useCallback(() => {
    sendAction('fold');
  }, [sendAction]);

  const handleCheck = useCallback(() => {
    sendAction('check');
  }, [sendAction]);

  const handleCall = useCallback(() => {
    if (!canHumanAct) return;
    sendAction('call');
  }, [canHumanAct, sendAction]);

  const handleRaise = useCallback((amount: number) => {
    if (!canHumanAct) return;
    sendAction('raise', amount);
  }, [canHumanAct, sendAction]);

  const displayPot = gameState.stage === 'showdown'
    ? gameState.showdownSummary?.totalPot ?? gameState.pot ?? 0
    : gameState.pot ?? 0;
  const showdownDisplayPots = getShowdownDisplayPots(gameState.showdownSummary?.pots);
  const shouldShowSplitDetails = showdownDisplayPots.length > 1 || showdownDisplayPots.some(pot => pot.isUncalled);
  const nextHandDeadline = connectionStatus === 'connected' ? gameState.nextHandDeadline : null;
  const seatPositions = getSeatPositions(seatCount);
  const playersBySeat = new Map(legacyPlayers.map(player => [player.seatIndex, player]));
  const humanPlayer = legacyPlayers.find(player => player.id === playerId);
  const handPreview = buildHandPreview(humanPlayer?.cards || [], gameState.communityCards || []);
  const canStartGame = isHost && displayPlayers.filter(player => !player.isDisconnected).length >= 2;
  const isAndroid = isAndroidHostAvailable();
  /**
   * 大厅里已在桌的真人数量（含保座未重连者）。
   *
   * 座位数不能低于它，电脑数量也要给它留位，否则大厅显示的配置会与实际开局不一致。
   * 建房前表单还没房间，按「自己一个人」算。
   */
  const lobbyHumanCount = useMemo(() => {
    const seated = roomPlayers.filter(player => !player.isAI).length;
    return Math.max(1, seated);
  }, [roomPlayers]);

  /** APK 客人：按房间号在局域网里搜索房主。 */
  const handleDiscoverRoom = async () => {
    const controller = getLanHostController();
    const code = joinCode.trim().toUpperCase();
    if (joinByDiscovery && !code) {
      setDiscoveryStatus('请输入房间号');
      return;
    }
    const request = ++discoveryRequestRef.current;
    setDiscoveryStatus('正在搜索局域网牌桌…');
    setDiscoveredRooms([]);
    try {
      const services = (await controller.discoverRooms()).filter(service => !code || service.roomCode === code);
      if (request !== discoveryRequestRef.current) return;
      setDiscoveredRooms(services);
      setDiscoveryStatus(services.length > 0
        ? `找到 ${services.length} 桌，选择要加入的牌桌。`
        : '没有找到牌桌。请确认两台设备在同一网络，且房主已创建房间。');
    } catch (error) {
      if (request === discoveryRequestRef.current) setDiscoveryStatus(describeLanHostError(error));
    }
  };

  const handleCreateRoom = async () => {
    if (startingHost || pendingCreateRef.current || hostStartupRef.current) return;
    const payload = {
      seatCount,
      botCount,
      botProfiles,
      name: nickname.trim()
    };

    // APK 房主：先起本机宿主，之后通过它建房，房主与客人走同一条协议路径。
    if (isAndroid && !lanHostInfoRef.current) {
      setStartingHost(true);
      setErrorMessage('正在启动局域网服务…');
      const controller = getLanHostController();
      const startup = {};
      hostStartupRef.current = startup;
      const handle = await controller.start();
      if (hostStartupRef.current !== startup) return;
      hostStartupRef.current = null;
      setLanHostStatus(controller.status());
      setStartingHost(false);
      if (!handle) {
        setErrorMessage(controller.status().error ?? '局域网服务启动失败。');
        return;
      }
      lanHostInfoRef.current = handle;
      saveNickname(payload.name);
      pendingCreateRef.current = payload;
      setConnectionTarget(toWebSocketUrl('127.0.0.1', handle.port));
      return;
    }

    if (connectionStatus !== 'connected') {
      setErrorMessage('尚未连接到房主服务，请稍候。');
      return;
    }
    if (payload.name) {
      sendMessage({ type: 'set_name', name: payload.name });
      saveNickname(payload.name);
    }
    sendMessage({
      type: 'create_room',
      seatCount: payload.seatCount,
      botCount: payload.botCount,
      botProfiles: payload.botProfiles
    });
  };

  const handleJoinRoom = (code = joinCode.trim().toUpperCase()) => {
    if (!code) {
      setErrorMessage('请输入房间号');
      return;
    }
    if (connectionStatus !== 'connected') {
      if (isAndroid && !connectionTarget) {
        void handleDiscoverRoom();
        return;
      }
      setErrorMessage('尚未连接到房主服务，请稍候。');
      return;
    }
    if (nickname.trim()) {
      sendMessage({ type: 'set_name', name: nickname.trim() });
      saveNickname(nickname);
    }
    // 玩家明确点「加入房间」：这是本页重新要回座位的意图，解除「座位已被接管」的封锁。
    seatSupersededRef.current = false;
    const saved = sessionRef.current ?? loadSavedSession();
    if (saved?.code === code && saved.wsUrl === connectionTarget) {
      sessionSentRef.current = saved;
      sendMessage({ type: 'resume_session', code, sessionId: saved.sessionId });
    } else {
      sessionSentRef.current = null;
      sendMessage({ type: 'join_room', code });
    }
  };

  /**
   * 选中搜到的房主：把连接目标切到那台设备。
   *
   * 切换会重建传输（effect 依赖 connectionTarget），连上后自动尝试用本机保存的
   * 会话回原座位——这正是「断线后重新输入同一房间号」的完整路径。
   */
  const handleSelectDiscoveredRoom = (service: LanHostService) => {
    setJoinCode(service.roomCode);
    const target = toWebSocketUrl(service.host, service.port);
    if (joinByDiscovery) {
      const name = nickname.trim();
      const connectedToTarget = target === connectionTarget && connectionStatus === 'connected';
      if (connectedToTarget && pendingJoinRef.current?.sent) return;
      // Selecting a discovery result is explicit re-entry, just like clicking Join.
      seatSupersededRef.current = false;
      pendingJoinRef.current = { code: service.roomCode, name, sent: connectedToTarget };
      setDiscoveryStatus('正在加入牌桌…');
      if (connectedToTarget) {
        handleJoinRoom(service.roomCode);
        return;
      }
      if (name) saveNickname(name);
    }
    setConnectionTarget(target);
  };

  const handleCopyRoomCode = useCallback(async () => {
    if (!roomCode) return;
    const copied = await copyText(roomCode);
    setCopyStatus(copied ? '房间号已复制' : '复制失败，请手动记录房间号');
    if (copied) setTimeout(() => setCopyStatus(null), 2000);
  }, [roomCode]);

  const handleCopyShareUrl = useCallback(async () => {
    if (!shareUrl) return;
    const copied = await copyText(shareUrl);
    setCopyStatus(copied ? '邀请链接已复制，朋友在浏览器打开即入座' : '复制失败，请手动记录地址');
    if (copied) setTimeout(() => setCopyStatus(null), 2500);
  }, [shareUrl]);

  /**
   * 房间配置的唯一出口：座位数、电脑数量、档位与逐座位记忆开关总是一起送，
   * 避免四个 handler 各写一遍消息体而漏掉某个字段。
   */
  const sendConfigure = useCallback((overrides: {
    seatCount?: number;
    botCount?: number;
    botProfiles?: BotTier[];
  } = {}) => {
    if (!isHost) return;
    sendMessage({
      type: 'configure_room',
      seatCount: overrides.seatCount ?? seatCount,
      botCount: overrides.botCount ?? botCount,
      botProfiles: overrides.botProfiles ?? botProfiles
    });
  }, [botCount, botProfiles, isHost, seatCount, sendMessage]);

  /**
   * 缩座或减电脑时同步收敛电脑数量与档位。
   * 只改 seatCount 会留下「界面显示 0 个电脑、实际带着旧配置开局」的错位。
   */
  const handleSeatCountChange = (value: number) => {
    const nextSeatCount = Math.min(6, Math.max(2, Math.floor(value)));
    const next = applySeatCountChange(nextSeatCount, botCount, botProfiles, lobbyHumanCount);
    setSeatCount(nextSeatCount);
    setBotCount(next.botCount);
    setBotProfiles(next.botTiers);
    sendConfigure({
      seatCount: nextSeatCount,
      botCount: next.botCount,
      botProfiles: next.botTiers
    });
  };

  const handleBotCountChange = (value: number) => {
    const nextBotCount = clampBotCountForHumans(value, seatCount, lobbyHumanCount);
    const nextProfiles = resizeBotTiers(botProfiles, nextBotCount);
    setBotCount(nextBotCount);
    setBotProfiles(nextProfiles);
    sendConfigure({
      botCount: nextBotCount,
      botProfiles: nextProfiles
    });
  };

  const handleBotProfileChange = (index: number, value: string) => {
    const nextProfiles = resizeBotTiers(botProfiles, botCount).map((tier, slot) =>
      slot === index ? normalizeBotTier(value) : tier);
    setBotProfiles(nextProfiles);
    sendConfigure({ botProfiles: nextProfiles });
  };

  const handleAllBotProfilesChange = (value: string) => {
    const nextTier = normalizeBotTier(value);
    const nextProfiles = botProfiles.slice(0, botCount).map(() => nextTier);
    setBotProfiles(nextProfiles);
    sendConfigure({ botProfiles: nextProfiles });
  };

  const lobbyStatus = connectionStatus === 'connected'
    ? '在线'
    : connectionStatus === 'connecting'
      ? '连接中...'
      // APK 在开桌或选桌之前本来就没有连接，别让它显示成故障。
      : connectionTarget === null
        ? '选择「作为房主创建牌桌」或搜索/输入房间号后连接'
        : '已断开，正在自动重连';

  return (
    <PokerViewport stage={gameState.stage}>
      <div className="poker-stage" aria-label="牌桌区域">
      <div className="poker-table" data-seat-count={seatCount}>
        <div className="poker-felt">
          <div className="poker-table-logo absolute top-1/4 left-1/2 -translate-x-1/2 opacity-10 text-white font-serif text-4xl md:text-6xl font-bold select-none pointer-events-none whitespace-nowrap">
            TEXAS HOLD'EM
          </div>

          <div className="poker-community flex flex-col items-center">
            <TablePot
              total={displayPot}
              layers={gameState.stage === 'showdown' ? undefined : gameState.potBreakdown}
              players={gameState.players}
            />

            <div className="poker-community-cards flex items-center justify-center">
              <AnimatePresence>
                {(gameState.communityCards || []).map((card, i) => (
                  <motion.div
                    key={card.id}
                    initial={{ y: -50, opacity: 0, rotateY: 90 }}
                    animate={{ y: 0, opacity: 1, rotateY: 0 }}
                    transition={{ delay: i * 0.2 }}
                  >
                    <Card card={card} />
                  </motion.div>
                ))}
              </AnimatePresence>

              {Array.from({ length: 5 - (gameState.communityCards?.length || 0) }).map((_, i) => (
                <div key={`placeholder-${i}`} className="poker-card-placeholder w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-white/10 bg-black/10" />
              ))}
            </div>
          </div>

        </div>
        <ChipFlights flights={flights} remove={removeChip} />

        {seatPositions.map((position, seatId) => {
          const player = playersBySeat.get(seatId);
          return (
            <div
              key={`seat-${seatId}`}
              data-position={position}
              data-chip-seat={player?.id}
              className="poker-seat"
            >
              {player ? (
                <Player
                  name={player.name}
                  chips={player.chips}
                  cards={player.cards}
                  chipsInPot={player.chipsInPot || 0}
                  isActive={player.isActive}
                  isSittingOut={player.isSittingOut}
                  isDeparted={player.isDeparted}
                  isDisconnected={player.isDisconnected}
                  isCurrentTurn={gameState.currentPlayerId === player.id && gameState.stage !== 'showdown' && gameState.stage !== 'idle'}
                  isWinner={handResults.find(r => r.playerId === player.id)?.isWinner}
                  handDescription={handResults.find(r => r.playerId === player.id)?.handName}
                  isMe={player.id === playerId}
                  showCards={player.cards.length > 0}
                  isDealer={player.isDealer || false}
                  gameStage={gameState.stage}
                  botProfile={player.botProfile}
                />
              ) : (
                <div className="flex flex-col items-center gap-2 opacity-60">
                  <div className="flex -space-x-4 mb-2">
                    <div className="poker-card-placeholder w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-dashed border-white/20 bg-black/10" />
                    <div className="poker-card-placeholder w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-dashed border-white/20 bg-black/10 -ml-4" />
                  </div>
                  <div className="px-4 py-2 rounded-full border-2 border-dashed border-slate-600 bg-slate-900/60 text-xs text-slate-300 min-w-[140px] text-center">
                    Empty Seat
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {winnerIds.length > 0 && (
          <motion.div
            initial={{ scale: 0.9, opacity: 0, y: -20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            role="region" aria-label="本手结算"
            className="poker-settlement z-20 bg-black/90 backdrop-blur-md text-white rounded-2xl border border-yellow-500/50 flex flex-col items-center gap-3 shadow-2xl"
          >
            <div className="flex items-center gap-3">
              <Trophy className="w-8 h-8 text-yellow-400" />
              <div className="flex flex-col">
                <div className="text-lg font-bold text-yellow-400 leading-none whitespace-nowrap">
                  {winnerIds.length > 1
                    ? isSplitPot
                      ? `${winnerIds.map(id => legacyPlayers.find(p => p.id === id)?.name).filter(Boolean).join(' / ')} Split Pot`
                      : `${winnerIds.map(id => legacyPlayers.find(p => p.id === id)?.name).filter(Boolean).join(' / ')} Win Different Pots`
                    : `${legacyPlayers.find(p => p.id === winnerIds[0])?.name} Wins!`}
                </div>
                <div className="text-xs text-yellow-200/80 font-semibold whitespace-nowrap">
                  {gameState.showdownSummary?.reason === 'fold' ? 'All opponents folded' : 'Showdown complete'}
                </div>
              </div>
            </div>

            <div className="text-sm text-gray-300 whitespace-nowrap">
              Pot: <span className="text-white font-bold">${displayPot}</span>
            </div>

            <div className="w-full max-w-[360px] space-y-1">
              {(gameState.showdownSummary?.payouts || []).map(payout => (
                <div key={payout.playerId} className="flex items-center justify-between text-xs bg-white/5 rounded-md px-3 py-1 border border-white/10">
                  <span className="text-gray-200">{legacyPlayers.find(p => p.id === payout.playerId)?.name}</span>
                  <span className="text-green-300 font-bold">+${payout.amount}</span>
                </div>
              ))}
            </div>

            {shouldShowSplitDetails && (
              <div className="w-full max-w-[360px] space-y-1">
                {showdownDisplayPots.map((pot, index) => (
                  <div key={`pot-${index}`} className="text-[11px] text-blue-200 bg-blue-500/10 border border-blue-400/20 rounded-md px-3 py-1">
                    {pot.isUncalled ? '未跟注返还' : index === 0 ? 'Main Pot' : `Side Pot ${index}`}: ${pot.amount}{' -> '}{pot.winnerIds.map(id => legacyPlayers.find(p => p.id === id)?.name).filter(Boolean).join(' / ') || 'No winner'}
                  </div>
                ))}
              </div>
            )}

            {!gameState.canStartHand && (
              <p role="status" className="max-w-sm text-center text-sm text-amber-200">
                {gameState.startHandBlockedReason} 返回大厅重新建房可重新开桌。
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {gameState.canShowHand && roomCode && connectionStatus === 'connected' && (
                <button
                  onClick={() => sendMessage({ type: 'show_hand', code: roomCode, handNumber: gameState.handNumber })}
                  className="px-3 sm:px-5 py-2 bg-slate-700 text-white text-sm font-bold rounded-full hover:bg-slate-600 transition-colors"
                >
                  Show Hand
                </button>
              )}
              {(isHost || nextHandDeadline != null) && (
                <div className="relative grid h-[52px] w-[100px] shrink-0 p-[4px]">
                  {isHost ? (
                    <button
                      type="button"
                      onClick={startGame}
                      disabled={!gameState.canStartHand}
                      className="rounded-full bg-yellow-500 text-sm font-bold text-black transition-colors hover:bg-yellow-400 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      下一手
                    </button>
                  ) : (
                    <span className="grid place-items-center rounded-full bg-slate-800 text-sm font-semibold text-yellow-200">
                      自动发牌
                    </span>
                  )}
                  {nextHandDeadline != null && (
                    <NextHandCountdown key={gameState.handNumber} deadline={nextHandDeadline} serverTime={gameState.serverTime} />
                  )}
                </div>
              )}
              <button onClick={returnToLobby} className="px-3 sm:px-5 py-2 bg-slate-700 text-white text-sm font-bold rounded-full hover:bg-slate-600 transition-colors">
                返回大厅
              </button>
            </div>
          </motion.div>
        )}

        {!roomCode && (
          <div className="poker-lobby">
            <div className="poker-lobby-panel bg-black/70 border border-white/10 rounded-2xl shadow-2xl">
              <div className="text-center text-white text-xl md:text-2xl font-bold mb-6">
                {entryIntent === 'create-room' ? '创建牌桌' : joinByDiscovery ? '加入牌桌' : '联机对战'}
              </div>

              <div className="grid grid-cols-1 gap-4">
                <div className="flex flex-col gap-2">
                  <label className="text-xs uppercase tracking-widest text-slate-300">昵称</label>
                  <input
                    value={nickname}
                    onChange={event => setNickname(event.target.value)}
                    placeholder="输入昵称"
                    className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                  />
                </div>

                {showJoin && <div className="flex flex-col gap-2">
                  <label htmlFor="join-room-code" className="text-xs uppercase tracking-widest text-slate-300">加入房间号</label>
                  <input
                    id="join-room-code"
                    value={joinCode}
                    onChange={event => {
                      setJoinCode(event.target.value);
                      discoveryRequestRef.current++;
                      setDiscoveredRooms([]);
                      setDiscoveryStatus(null);
                      if (joinByDiscovery) {
                        pendingJoinRef.current = null;
                        setConnectionTarget(null);
                      }
                    }}
                    placeholder="例如 ABC12"
                    className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                  />
                </div>}

                {showJoin && isAndroid && <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={handleDiscoverRoom}
                    className="px-4 py-2 bg-slate-800 border border-slate-600 text-white text-sm font-semibold rounded-lg hover:bg-slate-700 transition-colors"
                  >
                    搜索局域网牌桌
                  </button>
                  {discoveryStatus && (
                    <p role="status" className="text-xs text-slate-300">{discoveryStatus}</p>
                  )}
                  {discoveredRooms.length > 0 && (
                    <ul className="flex flex-col gap-1">
                      {discoveredRooms.map(service => (
                        <li key={`${service.host}:${service.port}:${service.roomCode}`}>
                          <button
                            type="button"
                            onClick={() => handleSelectDiscoveredRoom(service)}
                            className={`w-full text-left px-3 py-2 rounded-lg border text-sm transition-colors ${
                              joinCode === service.roomCode
                                ? 'border-yellow-400 bg-yellow-400/10 text-yellow-200'
                                : 'border-slate-700 bg-slate-900/60 text-slate-200 hover:bg-slate-800'
                            }`}
                          >
                            <span className="font-bold">{service.roomCode}</span>
                            <span className="ml-2 text-xs text-slate-400">{service.host}:{service.port}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>}
              </div>

              {showCreate && <div className="mt-6 border-t border-white/10 pt-4">
                <div className="text-xs uppercase tracking-widest text-slate-300 mb-1">建房设置</div>
                <p className="mb-3 text-xs text-slate-400">创建房间时按这里的设置开局，默认 3 座 1 个 Xhigh；真人与电脑合计最多 6 座。</p>
                <BotSetupFields
                  seatCount={seatCount}
                  botCount={botCount}
                  botProfiles={botProfiles}
                  editable
                  humanCount={1}
                  onSeatCountChange={handleSeatCountChange}
                  onBotCountChange={handleBotCountChange}
                  onBotProfileChange={handleBotProfileChange}
                  onAllBotProfilesChange={handleAllBotProfilesChange}
                />
              </div>}

              {(showCreate || !joinByDiscovery) && <div className="mt-6 flex items-center gap-3">
                {showCreate && <button
                  onClick={handleCreateRoom}
                  disabled={startingHost}
                  className="flex-1 px-6 py-3 bg-gradient-to-r from-yellow-600 to-yellow-400 text-black font-bold rounded-full"
                >
                  创建房间
                </button>}
                {!joinByDiscovery && showJoin && <button
                  onClick={() => handleJoinRoom()}
                  className="flex-1 px-6 py-3 bg-slate-800 border border-slate-600 text-white font-bold rounded-full"
                >
                  加入房间
                </button>}
              </div>}

              <div className="mt-4 text-xs text-slate-400 text-center">
                状态：{lobbyStatus}
              </div>
              {errorMessage && (
                <div className="mt-2 text-xs text-red-300 text-center">{errorMessage}</div>
              )}
            </div>
          </div>
        )}

        {roomCode && gameState.stage === 'idle' && (
          <div className="poker-lobby">
            <div className="poker-lobby-panel bg-black/70 border border-white/10 rounded-2xl shadow-2xl">
              <div className="poker-lobby-header flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="text-white text-xl font-bold">房间 {roomCode}</div>
                  <button
                    onClick={handleCopyRoomCode}
                    className="px-3 py-1 text-xs font-semibold rounded-md bg-slate-800 border border-slate-500 text-slate-100 hover:bg-slate-700 transition-colors"
                  >
                    复制房间号
                  </button>
                </div>
                <div className="text-xs text-slate-300">{isHost ? '房主' : '玩家'}</div>
              </div>
              {copyStatus && (
                <div className={`mb-3 text-xs ${copyStatus.includes('失败') ? 'text-red-300' : 'text-emerald-300'}`}>
                  {copyStatus}
                </div>
              )}

              {/* 分享区紧跟房间号：横屏矮视口下面板要滚，房主最先要用的东西
                  必须和房间号一起出现在第一屏里，而不是压在档位设置之后。 */}
              {isHost && (
                <div className="poker-share-block mb-4 border-t border-white/10 pt-4">
                  <div className="text-xs uppercase tracking-widest text-slate-300 mb-2">让朋友加入</div>
                  {lanHostStatus.error && (
                    <p className="mb-2 text-xs text-amber-300">{lanHostStatus.error}</p>
                  )}
                  {shareUrl ? (
                    <div className="poker-share-row flex flex-col gap-2 sm:flex-row sm:items-center">
                      {shareQr && (
                        <img
                          src={shareQr}
                          alt="用系统相机扫描即可打开牌桌网页"
                          className="w-32 h-32 rounded-lg bg-white p-1 self-center"
                        />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-slate-300">
                          让朋友连同一个 Wi-Fi 或热点，用系统相机扫码，或复制下面的邀请链接到浏览器打开，直接入座房间 {roomCode}。
                        </p>
                        <div className="mt-2 flex items-center gap-2">
                          <code className="flex-1 truncate rounded-md bg-slate-900/80 border border-slate-700 px-2 py-1 text-xs text-slate-100">
                            {shareUrl}
                          </code>
                          <button
                            onClick={handleCopyShareUrl}
                            className="shrink-0 px-3 py-1 text-xs font-semibold rounded-md bg-slate-800 border border-slate-500 text-slate-100 hover:bg-slate-700 transition-colors"
                          >
                            复制链接
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      {/* 两种情况要分开说：不是 APK 房主，或本机没有可用局域网地址。 */}
                      {lanHostInfoRef.current
                        ? '本机没有可用的局域网地址（请先连接 Wi-Fi 或开启热点），暂时无法生成邀请链接；朋友也可以连接同一联机服务后手动输入房间号。'
                        : '当前不是安卓 APK 房主，朋友请直接连接同一个联机服务地址后输入房间号。'}
                    </p>
                  )}
                </div>
              )}

              <BotSetupFields
                seatCount={seatCount}
                botCount={botCount}
                botProfiles={botProfiles}
                editable={isHost}
                humanCount={lobbyHumanCount}
                onSeatCountChange={handleSeatCountChange}
                onBotCountChange={handleBotCountChange}
                onBotProfileChange={handleBotProfileChange}
                onAllBotProfilesChange={handleAllBotProfilesChange}
              />

              <div className="mt-4 text-sm text-slate-200">
                当前玩家：{displayPlayers.map(player => player.isDisconnected ? `${player.name}（掉线）` : player.name).join(' / ') || '等待加入'}
              </div>
              <p className="mt-2 text-xs text-slate-300">开始后锁定座位、电脑玩家数量、档位和对手记忆开关。真人与电脑合计最多 6 座，座位数不会小于已在桌的真人数量。非房主可以离桌，空位不补人，不自动补码。</p>

              <div className="mt-6 flex flex-col items-center gap-2">
                {isHost ? (
                  <motion.button
                    initial={{ scale: 0.95 }}
                    animate={{ scale: 1 }}
                    whileHover={canStartGame ? { scale: 1.03 } : undefined}
                    onClick={startGame}
                    disabled={!canStartGame}
                    className="px-8 py-4 bg-gradient-to-r from-yellow-600 to-yellow-400 text-black text-lg font-bold rounded-full shadow-[0_0_30px_rgba(234,179,8,0.4)] border-4 border-yellow-200 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Start Game
                  </motion.button>
                ) : (
                  <>
                    <div className="text-sm text-slate-300">等待房主开始游戏...</div>
                    <button onClick={returnToLobby} className="px-5 py-2 bg-slate-700 text-white text-sm font-bold rounded-full hover:bg-slate-600 transition-colors">
                      返回大厅
                    </button>
                  </>
                )}
                {!canStartGame && isHost && (
                  <div className="text-xs text-red-300">
                    至少需要 2 名玩家（含机器人）才能开始。
                  </div>
                )}
              </div>

              {errorMessage && (
                <div className="mt-2 text-xs text-red-300 text-center">{errorMessage}</div>
              )}
            </div>
          </div>
        )}
      </div>

      </div>
      <div className="poker-sidebar">
      {hostWait.awaiting && (
        <div role="status" data-testid="host-wait" className="mb-2 rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
          <div className="flex flex-wrap items-center gap-2">
            <span>等待房主恢复：牌桌已暂停，房主回到前台后自动续打。</span>
            {hostWait.deadline !== null && <HostWaitCountdown deadline={hostWait.deadline} />}
          </div>
          <div className="mt-1 text-sky-200/80">
            也可以先返回加入页；本桌结束后用新房间号或新链接加入新桌。
          </div>
          <button onClick={returnToLobby} className="mt-2 px-3 py-1 bg-slate-700 text-white text-xs font-bold rounded-full hover:bg-slate-600 transition-colors">
            返回加入页
          </button>
        </div>
      )}
      {connectionNotice && (
        <div role="status" className="mb-2 rounded-lg border border-emerald-400/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {connectionNotice}
        </div>
      )}
      {connectionStatus === 'disconnected' && roomCode && (
        <div role="status" className="mb-2 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {hostWait.awaiting
            ? '等待房主恢复中；连接会一直重试，房主回来后自动回到原座位。'
            : '连接断开，正在自动重连；牌桌会继续，重连后你回到原座位。'}
        </div>
      )}
      {gameState.stage !== 'idle' && roomCode && (
        <div className="poker-turn-status flex items-center justify-between gap-2">
          <div>
            <div role="status" aria-label="当前行动者">
              当前行动者：{gameState.stage === 'showdown' ? '本手已结束' : legacyPlayers.find(player => player.id === gameState.currentPlayerId)?.name || '等待行动'}
            </div>
          </div>
          {gameState.stage !== 'showdown' && (
            <button onClick={returnToLobby} className="shrink-0 px-4 py-2 bg-slate-700 text-white text-sm font-bold rounded-full hover:bg-slate-600 transition-colors">
              返回大厅
            </button>
          )}
        </div>
      )}
      {gameState.stage !== 'idle' && roomCode && (
        <div className="poker-action-zone" aria-label="玩家操作区">
          {gameState.stage !== 'showdown' && (
            <Controls
              onFold={handleFold}
              onCheck={handleCheck}
              onCall={handleCall}
              onRaise={handleRaise}
              callAmount={gameState.amountToCall || 0}
              currentBet={gameState.currentBet ?? 0}
              minRaiseSize={gameState.lastRaiseSize || gameState.blinds?.big || 10}
              bigBlind={gameState.blinds?.big || 0}
              gameStage={gameState.stage}
              playerChips={humanPlayer?.chips || 0}
              potSize={gameState.pot || 0}
              disabled={!canHumanAct}
              validActions={gameState.humanValidActions}
            />
          )}

          {humanPlayer && (
            <div role="region" aria-label="手牌说明" className="poker-hand-preview bg-black/90 backdrop-blur-md text-white px-4 py-3 rounded-xl border border-yellow-500/40 shadow-2xl max-w-[260px]">
              <div className="poker-hand-cards" aria-label="我的手牌">
                {humanPlayer.cards.map(card => <Card key={card.id} card={card} />)}
              </div>
              <div>
              <div className="text-xs text-slate-400 tracking-widest uppercase">My Hand</div>
              <div className="text-base font-bold text-yellow-400 leading-none mt-1">{handPreview.title}</div>
              <div className="text-xs text-slate-200 mt-1">{handPreview.description}</div>
              </div>
            </div>
          )}
        </div>
      )}
      </div>
    </PokerViewport>
  );
};








