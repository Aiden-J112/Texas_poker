import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { TablePot } from './TablePot';
import { Card as CardType, HandResult } from './utils';
import pokersolver from 'pokersolver';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Coins } from 'lucide-react';
import {
  BOT_PROFILE_LABELS,
  type BotProfileId,
  applySeatCountChange,
  clampBotCount,
  normalizeBotProfileId,
  resizeBotProfiles
} from '@/app/ai/config/aiProfiles';
import { normalizeMemorySeatsForProfiles } from '@/app/ai/talibus/memorySeatPolicy';
import { getShowdownDisplayPots, getShowdownDisplayWinnerIds, isShowdownSplitPot } from '@/app/utils/showdownUtils';

const { Hand } = pokersolver;

type GameStage = 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';

type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

type ServerMessage =
  | { type: 'room_joined'; code: string; playerId: number; membershipId: number; hostId: number; seatCount: number; botCount: number; botProfiles: BotProfileId[]; memorySeats: boolean[] }
  | { type: 'room_state'; code: string; hostId: number; seatCount: number; botCount: number; botProfiles: BotProfileId[]; memorySeats: boolean[]; players: RoomPlayer[] }
  | { type: 'game_state'; code: string; seatCount: number; botCount: number; botProfiles: BotProfileId[]; memorySeats: boolean[]; serverTime: number; state: Omit<GameStateData, 'serverTime'> }
  | { type: 'error'; message: string }
  | { type: 'room_closed'; message: string }
  | { type: 'room_left' }
  | { type: 'kick'; message: string };

type ClientMessage =
  | { type: 'set_name'; name: string }
  | { type: 'create_room'; seatCount?: number; botCount?: number; botProfiles?: BotProfileId[]; memorySeats?: boolean[] }
  | { type: 'join_room'; code: string }
  | { type: 'leave_room'; membershipId: number }
  | { type: 'configure_room'; seatCount: number; botCount: number; botProfiles?: BotProfileId[]; memorySeats?: boolean[] }
  | { type: 'start_game'; handNumber?: number }
  | { type: 'show_hand'; code: string; handNumber: number }
  | { type: 'player_action'; action: 'fold' | 'check' | 'call' | 'raise'; amount?: number };

interface RoomPlayer {
  id: number;
  name: string;
  isAI: boolean;
  seatIndex: number;
  botProfile?: BotProfileId;
  memoryEnabled?: boolean;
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
  botProfile?: BotProfileId;
  memoryEnabled?: boolean;
}

interface FlyingChip {
  id: string;
  fromX: number;
  fromY: number;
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
    chipsInPot: number;
    isDealer: boolean;
    isAI: boolean;
    position: string;
    seatIndex: number;
    botProfile?: BotProfileId;
    memoryEnabled?: boolean;
  }>;
  communityCards: CardType[];
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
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
  botProfiles: BotProfileId[];
  /** 逐座位记忆开关，与 `botProfiles` 同序；只有 Talibus+ 座位可能为 true。 */
  memorySeats: boolean[];
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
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

const POSITION_COORDS = {
  bottom: { x: 0, y: 300 },
  'top-left': { x: -350, y: -200 },
  'top-right': { x: 350, y: -200 },
  top: { x: 0, y: -250 },
  left: { x: -400, y: 0 },
  right: { x: 400, y: 0 }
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
  amountToCall: 0,
  blinds: { small: 0, big: 0 },
  potBreakdown: [],
  showdownSummary: null,
  canHumanAct: false,
  humanValidActions: [],
  botProfiles: resizeBotProfiles(undefined, 1),
  memorySeats: [],
  showdownWinnerId: null,
  showdownReason: null
};

/** 与服务端一致的大厅默认值：3 座 1 个电脑，档位为普通 Talibus，记忆全部关闭。 */
const DEFAULT_SEAT_COUNT = 3;
const DEFAULT_BOT_COUNT = 1;

interface BotSetupFieldsProps {
  seatCount: number;
  botCount: number;
  botProfiles: BotProfileId[];
  memorySeats: boolean[];
  /** 房间已建立后只有房主可改；建房前表单所有人都可改。 */
  editable: boolean;
  onSeatCountChange: (value: number) => void;
  onBotCountChange: (value: number) => void;
  onBotProfileChange: (index: number, value: string) => void;
  onAllBotProfilesChange: (value: string) => void;
  onMemorySeatChange: (index: number, enabled: boolean) => void;
}

/**
 * 座位数、电脑数量、逐座位档位与「对手记忆」开关。
 *
 * 建房前表单与房间大厅共用同一份控件，避免「必须先建房才能调整档位与记忆」，
 * 也保证两处的语义（哪些座位能开记忆、默认关闭）只有一处实现。
 */
const BotSetupFields: React.FC<BotSetupFieldsProps> = ({
  seatCount,
  botCount,
  botProfiles,
  memorySeats,
  editable,
  onSeatCountChange,
  onBotCountChange,
  onBotProfileChange,
  onAllBotProfilesChange,
  onMemorySeatChange
}) => (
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
          {[2, 3, 4, 5, 6].map(count => (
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
          value={botCount}
          onChange={event => onBotCountChange(Number(event.target.value))}
          disabled={!editable}
          className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
        >
          {Array.from({ length: seatCount }, (_, index) => index).map(count => (
            <option key={count} value={count}>
              {count}
            </option>
          ))}
        </select>
      </div>
    </div>

    <div className="mt-4 flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs uppercase tracking-widest text-slate-300">Bot 档位</span>
        <label className="flex items-center gap-2 text-xs text-slate-300">
          全部设为
          <select
            aria-label="全部设为"
            value=""
            disabled={!editable || botCount === 0}
            onChange={event => {
              if (event.target.value) onAllBotProfilesChange(event.target.value);
            }}
            className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-2 py-1 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
          >
            <option value="">选择档位</option>
            {Object.entries(BOT_PROFILE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
      </div>

      {botCount === 0 ? (
        <div className="text-xs text-slate-400">当前没有电脑玩家，增加后第一个默认为 Talibus。</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {Array.from({ length: botCount }, (_, index) => {
            const profileId = botProfiles[index] ?? 'simple';
            const memorySupported = profileId === 'talibus-plus';
            return (
              <div key={`bot-profile-${index}`} className="flex flex-col gap-1">
                <label htmlFor={`bot-profile-${index}`} className="text-xs text-slate-300">Bot {index + 1}</label>
                <select
                  id={`bot-profile-${index}`}
                  aria-label={`Bot ${index + 1} 策略`}
                  value={profileId}
                  onChange={event => onBotProfileChange(index, event.target.value)}
                  disabled={!editable}
                  className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-50"
                >
                  {Object.entries(BOT_PROFILE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
                <label
                  className={`flex items-center gap-2 text-xs ${memorySupported ? 'text-slate-300' : 'text-slate-500'}`}
                  title={memorySupported ? '按座位启用对手记忆，默认关闭' : '只有 Talibus+ 座位支持对手记忆'}
                >
                  <input
                    type="checkbox"
                    id={`bot-memory-${index}`}
                    aria-label={`Bot ${index + 1} 对手记忆`}
                    checked={memorySeats[index] === true && memorySupported}
                    disabled={!editable || !memorySupported}
                    onChange={event => onMemorySeatChange(index, event.target.checked)}
                    className="h-3.5 w-3.5 accent-yellow-400 disabled:opacity-40"
                  />
                  对手记忆
                </label>
              </div>
            );
          })}
        </div>
      )}
    </div>
  </>
);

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

const getWebSocketUrl = () => {
  const overrideUrl = import.meta.env.VITE_WS_URL;
  if (overrideUrl) {
    return overrideUrl as string;
  }
  if (typeof window === 'undefined') {
    return 'ws://localhost:3000/ws';
  }
  if (import.meta.env.DEV) {
    return `ws://${window.location.hostname}:3000/ws`;
  }
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/ws`;
};

export const IntegratedPokerGame: React.FC = () => {
  const socketRef = useRef<WebSocket | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('connecting');
  const [playerId, setPlayerId] = useState<number | null>(null);
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [membershipId, setMembershipId] = useState<number | null>(null);
  const [hostId, setHostId] = useState<number | null>(null);
  const [roomPlayers, setRoomPlayers] = useState<RoomPlayer[]>([]);
  const [gameState, setGameState] = useState<GameStateData>(initialGameState);
  const [seatCount, setSeatCount] = useState(DEFAULT_SEAT_COUNT);
  const [botCount, setBotCount] = useState(DEFAULT_BOT_COUNT);
  const [botProfiles, setBotProfiles] = useState<BotProfileId[]>(() => resizeBotProfiles(undefined, DEFAULT_BOT_COUNT));
  const [memorySeats, setMemorySeats] = useState<boolean[]>(() => []);
  const [nickname, setNickname] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [winnerIds, setWinnerIds] = useState<number[]>([]);
  const [isSplitPot, setIsSplitPot] = useState(false);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);

  const isHost = playerId !== null && hostId === playerId;

  /**
   * 回到大厅：房间相关的一切都复位，包括座位数、电脑数量、档位与逐座位记忆开关。
   * 否则退出上一桌后再建房会带入上一桌的设置（包括别人桌上的记忆开关）。
   */
  const resetRoom = useCallback((message: string | null = null) => {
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
    setBotProfiles(resizeBotProfiles(undefined, DEFAULT_BOT_COUNT));
    setMemorySeats([]);
  }, []);

  const sendMessage = useCallback((message: ClientMessage) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    socket.send(JSON.stringify(message));
  }, []);

  useEffect(() => {
    let isDisposed = false;
    const ws = new WebSocket(getWebSocketUrl());
    socketRef.current = ws;
    setConnectionStatus('connecting');
    setErrorMessage(null);

    ws.onopen = () => {
      if (isDisposed) return;
      setConnectionStatus('connected');
      setErrorMessage(null);
    };

    ws.onerror = () => {
      if (isDisposed) return;
      setConnectionStatus('disconnected');
      setErrorMessage('连接服务器失败，请确认联机服务已启动。');
    };

    ws.onclose = () => {
      if (isDisposed) return;
      setConnectionStatus('disconnected');
    };

    ws.onmessage = event => {
      if (isDisposed) return;
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }

      switch (message.type) {
        case 'room_joined':
          setRoomCode(message.code);
          setPlayerId(message.playerId);
          setMembershipId(message.membershipId);
          setHostId(message.hostId);
          setSeatCount(message.seatCount);
          setBotCount(message.botCount);
          setBotProfiles(message.botProfiles ?? []);
          setMemorySeats(message.memorySeats ?? []);
          setErrorMessage(null);
          setCopyStatus(null);
          return;
        case 'room_state':
          setRoomPlayers(message.players || []);
          setHostId(message.hostId);
          setSeatCount(message.seatCount);
          setBotCount(message.botCount);
          setBotProfiles(message.botProfiles ?? []);
          setMemorySeats(message.memorySeats ?? []);
          setGameState(prev => {
            if (prev.stage !== 'idle') {
              return prev;
            }
            return {
              ...prev,
              botProfiles: message.botProfiles ?? [],
              memorySeats: message.memorySeats ?? [],
              players: (message.players || []).map(player => ({
                id: player.id,
                name: player.name,
                chips: 1000,
                cards: [],
                isActive: true,
                isSittingOut: false,
                isDeparted: false,
                chipsInPot: 0,
                isDealer: false,
                isAI: player.isAI,
                position: `Seat ${player.seatIndex + 1}`,
                seatIndex: player.seatIndex,
                botProfile: player.botProfile,
                memoryEnabled: player.memoryEnabled
              }))
            };
          });
          return;
        case 'game_state':
          setSeatCount(message.seatCount);
          setBotCount(message.botCount);
          setBotProfiles(message.botProfiles ?? []);
          setMemorySeats(message.memorySeats ?? []);
          setGameState({ ...message.state, serverTime: message.serverTime });
          return;
        case 'error':
          setErrorMessage(message.message);
          return;
        case 'room_left':
          resetRoom();
          return;
        case 'room_closed':
        case 'kick':
          resetRoom(message.message);
          return;
        default:
          return;
      }
    };

    return () => {
      isDisposed = true;
      if (socketRef.current === ws) {
        socketRef.current = null;
      }
      ws.close();
    };
  }, [resetRoom]);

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
      chipsInPot: 0,
      isDealer: false,
      isAI: player.isAI,
      position: `Seat ${player.seatIndex + 1}`,
      seatIndex: player.seatIndex,
      botProfile: player.botProfile,
      memoryEnabled: player.memoryEnabled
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
        chipsInPot: player.chipsInPot || 0,
        isDealer: player.isDealer || false,
        seatIndex: relativeSeat,
        position: getPositionByIndex(relativeSeat, seatCount),
        botProfile: player.botProfile,
        memoryEnabled: player.memoryEnabled
      };
    });
  }, [displayPlayers, playerId, seatCount]);

  const animateBet = useCallback((position: PlayerState['position']) => {
    const id = Math.random().toString(36).slice(2, 11);
    const coords = POSITION_COORDS[position];
    setFlyingChips(prev => [...prev, { id, fromX: coords.x, fromY: coords.y }]);

    setTimeout(() => {
      setFlyingChips(prev => prev.filter(chip => chip.id !== id));
    }, 1000);
  }, []);

  const addToPotAnimation = useCallback((sourcePosition?: PlayerState['position']) => {
    if (sourcePosition) {
      animateBet(sourcePosition);
      return;
    }

    legacyPlayers.forEach(player => {
      if (player.isActive && player.id !== playerId) {
        setTimeout(() => animateBet(player.position), Math.random() * 500);
      }
    });
  }, [animateBet, legacyPlayers, playerId]);

  const startGame = useCallback(() => {
    if (!isHost) return;
    if (gameState.stage !== 'idle' && !gameState.canStartHand) return;
    sendMessage({
      type: 'start_game',
      handNumber: gameState.stage === 'idle' ? undefined : gameState.handNumber
    });
  }, [gameState.stage, gameState.canStartHand, gameState.handNumber, isHost, sendMessage]);

  const returnToLobby = useCallback(() => {
    if (membershipId !== null && socketRef.current?.readyState === WebSocket.OPEN) {
      sendMessage({ type: 'leave_room', membershipId });
    } else {
      resetRoom();
    }
  }, [membershipId, resetRoom, sendMessage]);

  const handleFold = useCallback(() => {
    if (!gameState.canHumanAct) return;
    sendMessage({ type: 'player_action', action: 'fold' });
  }, [gameState.canHumanAct, sendMessage]);

  const handleCheck = useCallback(() => {
    if (!gameState.canHumanAct) return;
    sendMessage({ type: 'player_action', action: 'check' });
  }, [gameState.canHumanAct, sendMessage]);

  const handleCall = useCallback(() => {
    if (!gameState.canHumanAct) return;
    sendMessage({ type: 'player_action', action: 'call' });
    addToPotAnimation('bottom');
  }, [addToPotAnimation, gameState.canHumanAct, sendMessage]);

  const handleRaise = useCallback((amount: number) => {
    if (!gameState.canHumanAct) return;
    sendMessage({ type: 'player_action', action: 'raise', amount });
    addToPotAnimation('bottom');
  }, [addToPotAnimation, gameState.canHumanAct, sendMessage]);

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
  const canStartGame = isHost && displayPlayers.length >= 2;

  const handleCreateRoom = () => {
    if (connectionStatus !== 'connected') {
      setErrorMessage('尚未连接到服务器，请稍候。');
      return;
    }
    if (nickname.trim()) {
      sendMessage({ type: 'set_name', name: nickname.trim() });
    }
    sendMessage({ type: 'create_room', seatCount, botCount, botProfiles, memorySeats });
  };

  const handleJoinRoom = () => {
    if (connectionStatus !== 'connected') {
      setErrorMessage('尚未连接到服务器，请稍候。');
      return;
    }
    if (!joinCode.trim()) {
      setErrorMessage('请输入房间号');
      return;
    }
    if (nickname.trim()) {
      sendMessage({ type: 'set_name', name: nickname.trim() });
    }
    sendMessage({ type: 'join_room', code: joinCode.trim().toUpperCase() });
  };

  const handleCopyRoomCode = useCallback(async () => {
    if (!roomCode || typeof document === 'undefined') return;

    const fallbackCopy = (text: string) => {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.top = '-1000px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    };

    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(roomCode);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      copied = fallbackCopy(roomCode);
    }

    if (copied) {
      setCopyStatus('房间号已复制');
      setTimeout(() => setCopyStatus(null), 2000);
      return;
    }

    setCopyStatus('复制失败，请手动记录房间号');
  }, [roomCode]);

  /**
   * 房间配置的唯一出口：座位数、电脑数量、档位与逐座位记忆开关总是一起送，
   * 避免四个 handler 各写一遍消息体而漏掉某个字段。
   */
  const sendConfigure = useCallback((overrides: {
    seatCount?: number;
    botCount?: number;
    botProfiles?: BotProfileId[];
    memorySeats?: boolean[];
  } = {}) => {
    if (!isHost) return;
    sendMessage({
      type: 'configure_room',
      seatCount: overrides.seatCount ?? seatCount,
      botCount: overrides.botCount ?? botCount,
      botProfiles: overrides.botProfiles ?? botProfiles,
      memorySeats: overrides.memorySeats ?? memorySeats
    });
  }, [botCount, botProfiles, isHost, memorySeats, seatCount, sendMessage]);

  /**
   * 缩座时同步收敛电脑数量、档位与记忆开关。
   * 只改 seatCount 会留下「界面显示 0 个电脑、实际带着旧配置开局」的错位。
   */
  const handleSeatCountChange = (value: number) => {
    const nextSeatCount = Math.min(6, Math.max(2, Math.floor(value)));
    const next = applySeatCountChange(nextSeatCount, botCount, botProfiles);
    const nextMemorySeats = normalizeMemorySeatsForProfiles(memorySeats, next.botProfiles);
    setSeatCount(nextSeatCount);
    setBotCount(next.botCount);
    setBotProfiles(next.botProfiles);
    setMemorySeats(nextMemorySeats);
    sendConfigure({
      seatCount: nextSeatCount,
      botCount: next.botCount,
      botProfiles: next.botProfiles,
      memorySeats: nextMemorySeats
    });
  };

  const handleBotCountChange = (value: number) => {
    const nextBotCount = clampBotCount(value, seatCount);
    const nextProfiles = resizeBotProfiles(botProfiles, nextBotCount);
    const nextMemorySeats = normalizeMemorySeatsForProfiles(memorySeats, nextProfiles);
    setBotCount(nextBotCount);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    sendConfigure({
      botCount: nextBotCount,
      botProfiles: nextProfiles,
      memorySeats: nextMemorySeats
    });
  };

  const handleBotProfileChange = (index: number, value: string) => {
    const nextProfiles = resizeBotProfiles(botProfiles, botCount).map((profile, slot) =>
      slot === index ? normalizeBotProfileId(value) : profile);
    const nextMemorySeats = normalizeMemorySeatsForProfiles(memorySeats, nextProfiles);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    sendConfigure({ botProfiles: nextProfiles, memorySeats: nextMemorySeats });
  };

  const handleAllBotProfilesChange = (value: string) => {
    const nextProfileId = normalizeBotProfileId(value);
    const nextProfiles = botProfiles.slice(0, botCount).map(() => nextProfileId);
    const nextMemorySeats = normalizeMemorySeatsForProfiles(memorySeats, nextProfiles);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    sendConfigure({ botProfiles: nextProfiles, memorySeats: nextMemorySeats });
  };

  const handleMemorySeatChange = (index: number, enabled: boolean) => {
    const nextMemorySeats = normalizeMemorySeatsForProfiles(
      botProfiles.map((profile, slot) => slot === index ? enabled : memorySeats[slot] === true),
      botProfiles
    );
    setMemorySeats(nextMemorySeats);
    sendConfigure({ memorySeats: nextMemorySeats });
  };

  const lobbyStatus = connectionStatus === 'connected'
    ? '在线'
    : connectionStatus === 'connecting'
      ? '连接中...'
      : '已断开';

  return (
    <div className="poker-game" data-stage={gameState.stage}>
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

          <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-[60px] md:rounded-[150px]">
            <AnimatePresence>
              {flyingChips.map(chip => (
                <motion.div
                  key={chip.id}
                  initial={{ x: chip.fromX, y: chip.fromY, opacity: 0, scale: 0.5 }}
                  animate={{ x: 0, y: 0, opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.5 }}
                  transition={{ duration: 0.6, ease: 'backOut' }}
                  className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
                >
                  <div className="w-8 h-8 rounded-full border-4 border-dashed border-white/50 bg-blue-600 shadow-lg flex items-center justify-center text-[10px] font-bold text-white">
                    <Coins className="w-4 h-4" />
                  </div>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>

        {seatPositions.map((position, seatId) => {
          const player = playersBySeat.get(seatId);
          return (
            <div
              key={`seat-${seatId}`}
              data-position={position}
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
                  isCurrentTurn={gameState.currentPlayerId === player.id && gameState.stage !== 'showdown' && gameState.stage !== 'idle'}
                  isWinner={handResults.find(r => r.playerId === player.id)?.isWinner}
                  handDescription={handResults.find(r => r.playerId === player.id)?.handName}
                  isMe={player.id === playerId}
                  showCards={player.cards.length > 0}
                  isDealer={player.isDealer || false}
                  gameStage={gameState.stage}
                  botProfile={player.botProfile}
                  memoryEnabled={player.memoryEnabled}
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
              <div className="text-center text-white text-xl md:text-2xl font-bold mb-6">联机对战</div>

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

                <div className="flex flex-col gap-2">
                  <label className="text-xs uppercase tracking-widest text-slate-300">加入房间号</label>
                  <input
                    value={joinCode}
                    onChange={event => setJoinCode(event.target.value)}
                    placeholder="例如 ABC12"
                    className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                  />
                </div>
              </div>

              <div className="mt-6 border-t border-white/10 pt-4">
                <div className="text-xs uppercase tracking-widest text-slate-300 mb-1">建房设置</div>
                <p className="mb-3 text-xs text-slate-400">创建房间时按这里的设置开局，默认 3 座 1 个普通 Talibus、记忆全部关闭。</p>
                <BotSetupFields
                  seatCount={seatCount}
                  botCount={botCount}
                  botProfiles={botProfiles}
                  memorySeats={memorySeats}
                  editable
                  onSeatCountChange={handleSeatCountChange}
                  onBotCountChange={handleBotCountChange}
                  onBotProfileChange={handleBotProfileChange}
                  onAllBotProfilesChange={handleAllBotProfilesChange}
                  onMemorySeatChange={handleMemorySeatChange}
                />
              </div>

              <div className="mt-6 flex items-center gap-3">
                <button
                  onClick={handleCreateRoom}
                  className="flex-1 px-6 py-3 bg-gradient-to-r from-yellow-600 to-yellow-400 text-black font-bold rounded-full"
                >
                  创建房间
                </button>
                <button
                  onClick={handleJoinRoom}
                  className="flex-1 px-6 py-3 bg-slate-800 border border-slate-600 text-white font-bold rounded-full"
                >
                  加入房间
                </button>
              </div>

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
              <div className="flex items-center justify-between mb-4">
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

              <BotSetupFields
                seatCount={seatCount}
                botCount={botCount}
                botProfiles={botProfiles}
                memorySeats={memorySeats}
                editable={isHost}
                onSeatCountChange={handleSeatCountChange}
                onBotCountChange={handleBotCountChange}
                onBotProfileChange={handleBotProfileChange}
                onAllBotProfilesChange={handleAllBotProfilesChange}
                onMemorySeatChange={handleMemorySeatChange}
              />

              <div className="mt-4 text-sm text-slate-200">
                当前玩家：{displayPlayers.map(player => player.name).join(' / ') || '等待加入'}
              </div>
              <p className="mt-2 text-xs text-slate-300">开始后锁定座位、电脑玩家数量、档位和对手记忆开关。非房主可以离桌，空位不补人，不自动补码。</p>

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
      {gameState.stage !== 'idle' && roomCode && (
        <div className="poker-turn-status flex items-center justify-between gap-2">
          <div>
            <div role="status" aria-label="当前行动者">
              当前行动者：{gameState.stage === 'showdown' ? '本手已结束' : legacyPlayers.find(player => player.id === gameState.currentPlayerId)?.name || '等待行动'}
            </div>
          </div>
          {!isHost && gameState.stage !== 'showdown' && (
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
              disabled={!gameState.canHumanAct}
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
    </div>
  );
};








