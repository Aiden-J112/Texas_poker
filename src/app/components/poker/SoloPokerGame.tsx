import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { TablePot } from './TablePot';
import { RotateHint } from './RotateHint';
import { Card as CardType, HandResult } from './utils';
import { SimpleGameAdapter, type BotDecisionRecord, type BotDecisionSource, type HumanSuggestion, type TalibusStats } from '@/app/adapters/SimpleGameAdapter';
import { SOLO_BOT_PROFILE_LABELS, getBotProfileLabel, type BotProfileId, normalizeBotProfileId, resizeBotProfiles } from '@/app/ai/config/aiProfiles';
import type { TalibusFallbackReason } from '@/app/ai/engine/AIDecisionService';
import type { PublicHandAction } from '@/app/types/gameTypes';
import { createTalibusBrowserRuntime } from '@/app/ai/talibus/browserRuntime';
import { getShowdownDisplayPots, getShowdownDisplayWinnerIds, isShowdownSplitPot } from '@/app/utils/showdownUtils';
import { ACTION_LABELS, formatActionAmount, getTalibusMemoryBadge, getTalibusMemoryFacts, getTalibusMemoryPairFact, getTalibusSearchBadge, getTalibusSearchFacts, type TalibusPlayerNameResolver } from './talibusSearchDisplay';
import pokersolver from 'pokersolver';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Coins } from 'lucide-react';

const { Hand } = pokersolver;

const TALIBUS_FALLBACK_LABELS: Record<TalibusFallbackReason, string> = {
  'unsupported-state': '当前局面无法编码',
  'model-unavailable': '模型不可用',
  timeout: '推理超时',
  'invalid-output': '模型输出无效',
  'engine-rejected': '引擎拒绝动作',
  'decision-error': '策略计算失败'
};

const BOT_DECISION_SOURCE_LABELS: Record<BotDecisionSource, string> = {
  simple: '简单策略',
  jax: 'Jax 策略',
  talibus: 'Talibus 模型',
  'jax-fallback': 'Jax 回退',
  'safe-fallback': '安全回退'
};

const DECISION_STAGE_LABELS: Record<BotDecisionRecord['stage'], string> = {
  betting: '翻前',
  flop: '翻牌',
  turn: '转牌',
  river: '河牌'
};

const HAND_STAGE_ORDER: Array<BotDecisionRecord['stage']> = ['betting', 'flop', 'turn', 'river'];

type GameStage = 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';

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
}

interface FlyingChip {
  id: string;
  fromX: number;
  fromY: number;
}

interface GameStateData {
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
    chipsInPot: number;
    isDealer: boolean;
    isAI: boolean;
    position: string;
    botProfile?: BotProfileId;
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
  humanSuggestion: HumanSuggestion | null;
  botProfiles: BotProfileId[];
  /** 逐座位「对手记忆」开关，按 Bot 槽位排列；默认全部关闭。 */
  memorySeats: boolean[];
  talibusStats: TalibusStats | null;
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
  publicHandPlayerIds: number[];
  godViewEnabled: boolean;
  botDecisions: BotDecisionRecord[];
  handActions: PublicHandAction[];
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
  humanSuggestion: null,
  botProfiles: resizeBotProfiles(undefined, 2),
  memorySeats: [],
  talibusStats: null,
  showdownWinnerId: null,
  showdownReason: null,
  publicHandPlayerIds: [],
  godViewEnabled: false,
  botDecisions: [],
  handActions: []
};

const clampBots = (bots: number, seats: number) => {
  const maxBots = Math.max(0, seats - 1);
  return Math.max(0, Math.min(bots, maxBots));
};

const HAND_CATEGORY_LABELS: Record<string, string> = {
  nuts: '坚果牌',
  strongMade: '强成牌',
  mediumMade: '中等成牌',
  draw: '听牌',
  weak: '弱牌',
  air: '空气牌'
};

const BOARD_TEXTURE_LABELS: Record<string, string> = {
  dry: '干燥',
  semiWet: '半湿',
  wet: '湿润'
};

const STRATEGY_RULE_LABELS: Record<string, string> = {
  usePreflopRangeFilter: '翻前范围过滤',
  useThreeBbResponse: '3BB 响应',
  useOutsGate: 'Outs 门控',
  useMediumDrawMix: '中等牌听牌混合'
};

const formatPercent = (value: number) => `${Math.round((Number.isFinite(value) ? value : 0) * 100)}%`;
const formatSignedPercent = (value: number) => {
  const safe = Number.isFinite(value) ? value : 0;
  const sign = safe >= 0 ? '+' : '';
  return `${sign}${Math.round(safe * 100)}%`;
};

/** Talibus keeps action+size entries; the badge and headline distribution aggregate them by action. */
const aggregateDistributionByAction = (record: BotDecisionRecord) => {
  const totals = new Map<BotDecisionRecord['action'], number>();
  for (const entry of record.distribution ?? []) {
    totals.set(entry.action, (totals.get(entry.action) ?? 0) + entry.probability);
  }
  return Array.from(totals.entries());
};

const actionProbability = (record: BotDecisionRecord) => {
  const total = (record.distribution ?? [])
    .filter(entry => entry.action === record.action)
    .reduce((sum, entry) => sum + entry.probability, 0);
  return total > 0 ? total : null;
};

/** Profile and real source, shared by the timeline cards and the seat detail panel. */
const DecisionOriginRows: React.FC<{ record: BotDecisionRecord }> = ({ record }) => (
  <>
    <div className="poker-decision-row">
      <span>配置档位</span>
      <span className="poker-decision-value">{getBotProfileLabel(record.botProfile)}</span>
    </div>
    <div className="poker-decision-row">
      <span>实际来源</span>
      <span className="poker-decision-value">
        {record.fallbackReason
          ? `${BOT_DECISION_SOURCE_LABELS[record.source]}（${TALIBUS_FALLBACK_LABELS[record.fallbackReason]}）`
          : BOT_DECISION_SOURCE_LABELS[record.source]}
      </span>
    </div>
  </>
);

/** Talibus+ 搜索状态徽标；普通 Talibus 记录没有搜索信息，不渲染。 */
const TalibusSearchBadgeView: React.FC<{ record: BotDecisionRecord }> = ({ record }) => {
  const badge = getTalibusSearchBadge(record);
  if (!badge) return null;
  return (
    <span
      className={`poker-timeline-search-badge poker-timeline-search-${badge.tone}`}
      data-testid="hand-decision-search-badge"
      data-search-tone={badge.tone}
    >
      {badge.label}
    </span>
  );
};

/** 搜索明细只存在于 Talibus+ 记录；普通 Talibus 不显示这些行。 */
const TalibusSearchFactsView: React.FC<{ record: BotDecisionRecord }> = ({ record }) => {
  if (!record.search) return null;
  return (
    <div className="poker-decision-section" data-testid="hand-decision-search-facts">
      <div className="poker-decision-section-title">Talibus+ 搜索</div>
      {getTalibusSearchFacts(record.search).map(fact => (
        <div className="poker-decision-row" key={fact.label} data-search-fact={fact.label}>
          <span>{fact.label}</span>
          <span className="poker-decision-value">{fact.value}</span>
        </div>
      ))}
    </div>
  );
};

/** 记忆归因徽标：已参考记忆 / 配对确认改选 / 归因未确认。 */
const TalibusMemoryBadgeView: React.FC<{ record: BotDecisionRecord }> = ({ record }) => {
  const badge = getTalibusMemoryBadge(record);
  if (!badge) return null;
  return (
    <span
      className={`poker-timeline-search-badge poker-timeline-search-${badge.tone}`}
      data-testid="hand-decision-memory-badge"
      data-memory-tone={badge.tone}
    >
      {badge.label}
    </span>
  );
};

/** 记忆参考明细：参考对手、倾向与观察数；没有参考到记忆时整块不渲染。 */
const TalibusMemoryFactsView: React.FC<{
  record: BotDecisionRecord;
  resolveName: TalibusPlayerNameResolver;
}> = ({ record, resolveName }) => {
  const facts = record.search ? getTalibusMemoryFacts(record.search, resolveName) : [];
  const pairFact = getTalibusMemoryPairFact(record.memoryPair);
  if (facts.length === 0 && !pairFact) return null;
  return (
    <div className="poker-decision-section" data-testid="hand-decision-memory-facts">
      <div className="poker-decision-section-title">对手记忆</div>
      {facts.map(fact => (
        <div className="poker-decision-row" key={fact.label} data-memory-fact={fact.label}>
          <span>{fact.label}</span>
          <span className="poker-decision-value">{fact.value}</span>
        </div>
      ))}
      {pairFact && (
        <div className="poker-decision-row" data-memory-fact={pairFact.label}>
          <span>{pairFact.label}</span>
          <span className="poker-decision-value">{pairFact.value}</span>
        </div>
      )}
    </div>
  );
};

/** Situation signals, missing values read as 无 in both places that show them. */
const DecisionSignalRows: React.FC<{ record: BotDecisionRecord }> = ({ record }) => (
  <>
    <div className="poker-decision-row">
      <span>权益</span>
      <span className="poker-decision-value">{record.equity === undefined ? '无' : formatPercent(record.equity)}</span>
    </div>
    <div className="poker-decision-row">
      <span>底池赔率</span>
      <span className="poker-decision-value">{record.potOdds === undefined ? '无' : formatPercent(record.potOdds)}</span>
    </div>
    <div className="poker-decision-row">
      <span>牌面纹理</span>
      <span className="poker-decision-value">
        {record.boardTexture
          ? BOARD_TEXTURE_LABELS[record.boardTexture] || record.boardTexture
          : '无'}
      </span>
    </div>
    <div className="poker-decision-row">
      <span>手牌分类</span>
      <span className="poker-decision-value">
        {record.handCategory
          ? HAND_CATEGORY_LABELS[record.handCategory] || record.handCategory
          : '无'}
      </span>
    </div>
  </>
);

/** Compact version of the seat detail, used inside the showdown timeline cards. */
const BotDecisionFacts: React.FC<{ record: BotDecisionRecord }> = ({ record }) => {
  const distribution = aggregateDistributionByAction(record);
  const raiseSizes = record.source === 'talibus'
    ? (record.distribution ?? []).filter(entry => entry.action === 'raise' && entry.amount !== undefined)
    : [];
  return (
    <>
      <DecisionOriginRows record={record} />
      <div className="poker-decision-row">
        <span>动作分布</span>
        <span className="poker-decision-value">
          {distribution.length > 0
            ? distribution.map(([action, probability]) => `${ACTION_LABELS[action]} ${formatPercent(probability)}`).join(' / ')
            : '无'}
        </span>
      </div>
      {raiseSizes.length > 0 && (
        <div className="poker-decision-row">
          <span>加注尺度</span>
          <span className="poker-decision-value">
            {raiseSizes.map(entry => `$${entry.amount} ${formatPercent(entry.probability)}`).join(' / ')}
          </span>
        </div>
      )}
      <DecisionSignalRows record={record} />
      <div className="poker-decision-row">
        <span>理由</span>
        <span className="poker-decision-value">{record.reasoning || '无'}</span>
      </div>
    </>
  );
};

const normalizeAdapterState = (state: any): GameStateData => ({
  ...state,
  stage: state.stage as GameStage
});

export const SoloPokerGame: React.FC = () => {
  const adapterRef = useRef<SimpleGameAdapter | null>(null);
  const talibusRuntimeRef = useRef<ReturnType<typeof createTalibusBrowserRuntime> | null>(null);
  if (!adapterRef.current) {
    const runtime = createTalibusBrowserRuntime();
    talibusRuntimeRef.current = runtime;
    adapterRef.current = new SimpleGameAdapter({ talibus: { infer: runtime.infer } });
  }

  const [gameState, setGameState] = useState<GameStateData>(initialGameState);
  const [seatCount, setSeatCount] = useState(3);
  const [botCount, setBotCount] = useState(2);
  const [botProfiles, setBotProfiles] = useState<BotProfileId[]>(() => resizeBotProfiles(undefined, 2));
  const [memorySeats, setMemorySeats] = useState<boolean[]>(() => new Array(2).fill(false));
  const [winnerIds, setWinnerIds] = useState<number[]>([]);
  const [isSplitPot, setIsSplitPot] = useState(false);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);
  const [decisionPlayerId, setDecisionPlayerId] = useState<number | null>(null);
  const [handDecisionsOpen, setHandDecisionsOpen] = useState(false);

  useEffect(() => {
    if (!gameState.godViewEnabled || gameState.stage !== 'showdown') setHandDecisionsOpen(false);
  }, [gameState.godViewEnabled, gameState.stage]);

  useEffect(() => {
    if (!gameState.godViewEnabled) setDecisionPlayerId(null);
  }, [gameState.godViewEnabled]);

  useEffect(() => {
    if (decisionPlayerId === null) return;
    if (!gameState.botDecisions.some(record => record.playerId === decisionPlayerId)) {
      setDecisionPlayerId(null);
    }
  }, [gameState.botDecisions, decisionPlayerId]);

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

  useEffect(() => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.setOnUpdate(next => {
      setGameState(normalizeAdapterState(next));
      setBotProfiles(next.botProfiles ?? []);
      setMemorySeats(next.memorySeats ?? []);
    });
    const nextState = normalizeAdapterState(adapter.getCurrentState());
    setGameState(nextState);
    setBotProfiles(nextState.botProfiles ?? []);
    setMemorySeats(nextState.memorySeats ?? []);
    return () => {
      adapter.dispose();
      talibusRuntimeRef.current?.dispose();
    };
  }, []);

  const applySetup = useCallback((
    nextSeatCount: number,
    nextBotCount: number,
    nextProfiles: BotProfileId[],
    nextMemorySeats: boolean[]
  ) => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.configurePlayers({
      seatCount: nextSeatCount,
      botCount: nextBotCount,
      botProfiles: nextProfiles,
      memorySeats: nextMemorySeats
    });
  }, []);

  /** 档位变化时同步裁掉多余的记忆开关，避免开关与 Bot 槽位错位。 */
  const resizeMemorySeats = useCallback((seats: boolean[], nextBotCount: number) => {
    return new Array(Math.max(0, nextBotCount)).fill(false).map((_, index) => seats[index] === true);
  }, []);

  const handleSeatCountChange = useCallback((value: number) => {
    const nextSeatCount = Math.min(6, Math.max(2, Math.floor(value)));
    const nextBotCount = clampBots(botCount, nextSeatCount);
    const nextProfiles = resizeBotProfiles(botProfiles, nextBotCount);
    const nextMemorySeats = resizeMemorySeats(memorySeats, nextBotCount);
    setSeatCount(nextSeatCount);
    setBotCount(nextBotCount);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    applySetup(nextSeatCount, nextBotCount, nextProfiles, nextMemorySeats);
  }, [botCount, botProfiles, memorySeats, applySetup, resizeMemorySeats]);

  const handleBotCountChange = useCallback((value: number) => {
    const nextBotCount = clampBots(value, seatCount);
    const nextProfiles = resizeBotProfiles(botProfiles, nextBotCount);
    const nextMemorySeats = resizeMemorySeats(memorySeats, nextBotCount);
    setBotCount(nextBotCount);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    applySetup(seatCount, nextBotCount, nextProfiles, nextMemorySeats);
  }, [seatCount, botProfiles, memorySeats, applySetup, resizeMemorySeats]);

  /** 只有 Talibus+ 座位能保留记忆开关；改回其他档位时一并取消，避免留下无效勾选。 */
  const clearUnsupportedMemorySeats = useCallback((profiles: BotProfileId[], seats: boolean[]) => {
    return resizeMemorySeats(seats, profiles.length).map(
      (seat, index) => seat && profiles[index] === 'talibus-plus'
    );
  }, [resizeMemorySeats]);

  const handleBotProfileChange = useCallback((index: number, value: string) => {
    const nextProfiles = botProfiles.map((profile, slot) => slot === index ? normalizeBotProfileId(value) : profile);
    const nextMemorySeats = clearUnsupportedMemorySeats(nextProfiles, memorySeats);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    applySetup(seatCount, botCount, nextProfiles, nextMemorySeats);
  }, [seatCount, botCount, botProfiles, memorySeats, applySetup, clearUnsupportedMemorySeats]);

  const handleAllBotProfilesChange = useCallback((value: string) => {
    const nextProfileId = normalizeBotProfileId(value);
    const nextProfiles = botProfiles.slice(0, botCount).map(() => nextProfileId);
    const nextMemorySeats = clearUnsupportedMemorySeats(nextProfiles, memorySeats);
    setBotProfiles(nextProfiles);
    setMemorySeats(nextMemorySeats);
    applySetup(seatCount, botCount, nextProfiles, nextMemorySeats);
  }, [seatCount, botCount, botProfiles, memorySeats, applySetup, clearUnsupportedMemorySeats]);

  const handleMemorySeatChange = useCallback((index: number, enabled: boolean) => {
    const nextMemorySeats = resizeMemorySeats(memorySeats, botCount).map((seat, slot) => slot === index ? enabled : seat);
    setMemorySeats(nextMemorySeats);
    applySetup(seatCount, botCount, botProfiles, nextMemorySeats);
  }, [seatCount, botCount, botProfiles, memorySeats, applySetup, resizeMemorySeats]);

  const startGame = useCallback(() => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.startGame();
    setGameState(normalizeAdapterState(adapter.getCurrentState()));
  }, []);

  const resetGame = useCallback(() => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.resetGame();
    // 重新开桌会把对手记忆与开关一起复位，界面同步回到默认关闭。
    setMemorySeats([]);
    setGameState(normalizeAdapterState(adapter.getCurrentState()));
  }, []);

  const handleFold = useCallback(() => {
    adapterRef.current?.playerAction('fold');
  }, []);

  const handleCheck = useCallback(() => {
    adapterRef.current?.playerAction('check');
  }, []);

  const handleCall = useCallback(() => {
    adapterRef.current?.playerAction('call');
  }, []);

  const handleRaise = useCallback((amount: number) => {
    adapterRef.current?.playerAction('raise', amount);
  }, []);

  const handleGodViewToggle = useCallback(() => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.setGodView(!gameState.godViewEnabled);
  }, [gameState.godViewEnabled]);

  const displayPlayers = useMemo(() => {
    return gameState.players || [];
  }, [gameState.players]);

  const playersWithSeat = useMemo(() => {
    return displayPlayers.map((player, index) => ({
      ...player,
      seatIndex: index
    }));
  }, [displayPlayers]);

  const legacyPlayers = useMemo(() => {
    const selfSeat = playersWithSeat.find(player => player.id === 0)?.seatIndex ?? 0;
    return playersWithSeat.map(player => {
      const relativeSeat = ((player.seatIndex - selfSeat) % seatCount + seatCount) % seatCount;
      return {
        id: player.id,
        name: player.name,
        chips: player.chips,
        cards: player.cards,
        isActive: player.isActive,
        isSittingOut: player.isSittingOut,
        chipsInPot: player.chipsInPot || 0,
        isDealer: player.isDealer || false,
        seatIndex: relativeSeat,
        position: getPositionByIndex(relativeSeat, seatCount),
        botProfile: player.botProfile
      };
    });
  }, [playersWithSeat, seatCount]);

  const animateBet = (position: PlayerState['position']) => {
    const id = Math.random().toString(36).slice(2, 11);
    const coords = POSITION_COORDS[position];
    setFlyingChips(prev => [...prev, { id, fromX: coords.x, fromY: coords.y }]);

    setTimeout(() => {
      setFlyingChips(prev => prev.filter(c => c.id !== id));
    }, 1000);
  };

  const addToPotAnimation = (sourcePosition?: PlayerState['position']) => {
    if (sourcePosition) {
      animateBet(sourcePosition);
      return;
    }

    legacyPlayers.forEach(p => {
      if (p.isActive && p.id !== 0) {
        setTimeout(() => animateBet(p.position), Math.random() * 500);
      }
    });
  };

  const displayPot = gameState.stage === 'showdown'
    ? gameState.showdownSummary?.totalPot ?? gameState.pot ?? 0
    : gameState.pot ?? 0;
  const showdownDisplayPots = getShowdownDisplayPots(gameState.showdownSummary?.pots);
  const isFoldWin = gameState.showdownSummary?.reason === 'fold';
  const publicHandPlayerIds = new Set(gameState.publicHandPlayerIds);
  const latestBotDecisions = useMemo(() => {
    const latest = new Map<number, BotDecisionRecord>();
    for (const record of gameState.botDecisions) {
      const current = latest.get(record.playerId);
      if (!current || record.actionIndex >= current.actionIndex) {
        latest.set(record.playerId, record);
      }
    }
    return latest;
  }, [gameState.botDecisions]);
  const selectedDecision = gameState.godViewEnabled && decisionPlayerId !== null
    ? latestBotDecisions.get(decisionPlayerId) ?? null
    : null;
  const selectedDistribution = selectedDecision ? aggregateDistributionByAction(selectedDecision) : [];
  // The timeline merges the public action log with the records by actionIndex, so an
  // action can never appear twice and every row keeps its own street.
  const handTimeline = useMemo(() => {
    const recordsByIndex = new Map<number, BotDecisionRecord>();
    for (const record of gameState.botDecisions) recordsByIndex.set(record.actionIndex, record);
    return HAND_STAGE_ORDER
      .map(stage => ({
        stage,
        entries: gameState.handActions
          .map((action, index) => ({ action, index, record: recordsByIndex.get(index) }))
          .filter(entry => entry.action.stage === stage)
      }))
      .filter(group => group.entries.length > 0);
  }, [gameState.handActions, gameState.botDecisions]);
  // God view reveals every bot, including folded ones; the human and the #24 reveal rules are unchanged.
  const getShowCards = (playerId: number) => {
    if (gameState.godViewEnabled && playerId !== 0) return true;
    if (isFoldWin) return false;
    return publicHandPlayerIds.has(playerId) ? true : undefined;
  };
  const shouldShowSplitDetails = showdownDisplayPots.length > 1 || showdownDisplayPots.some(pot => pot.isUncalled);
  const seatPositions = getSeatPositions(seatCount);
  const playersBySeat = new Map(legacyPlayers.map(player => [player.seatIndex, player]));
  const humanPlayer = legacyPlayers.find(player => player.id === 0);
  // 复盘里的记忆归因要写牌桌玩家名称，真人座位也显示名字而不是 Bot 0。
  const resolvePlayerName: TalibusPlayerNameResolver = playerId =>
    legacyPlayers.find(player => player.id === playerId)?.name;
  const handPreview = buildHandPreview(humanPlayer?.cards || [], gameState.communityCards || []);
  const canStartGame = gameState.canStartHand;
  const suggestion = gameState.humanSuggestion;
  const hasTalibusPlus = (gameState.botProfiles ?? []).includes('talibus-plus');
  const isTalibusSuggestion = suggestion?.source === 'talibus';
  const suggestionActionLabel = suggestion?.action ? ACTION_LABELS[suggestion.action] : '';
  const suggestionRaiseAmount = suggestion?.action === 'raise' ? suggestion.amount : 0;
  const suggestionInsights = isTalibusSuggestion ? undefined : suggestion?.insights;
  const styleMetrics = suggestionInsights
    ? [
      { label: '攻击性', value: suggestionInsights.adaptiveStyle.aggression, delta: suggestionInsights.styleDelta.aggression },
      { label: '诈唬率', value: suggestionInsights.adaptiveStyle.bluffRate, delta: suggestionInsights.styleDelta.bluffRate },
      { label: '半诈唬率', value: suggestionInsights.adaptiveStyle.semiBluffRate, delta: suggestionInsights.styleDelta.semiBluffRate },
      { label: '松动度', value: suggestionInsights.adaptiveStyle.looseFactor, delta: suggestionInsights.styleDelta.looseFactor },
      { label: '下注尺度', value: suggestionInsights.adaptiveStyle.betSizing, delta: suggestionInsights.styleDelta.betSizing }
    ]
    : [];
  const distributionEntries = suggestionInsights
    ? suggestionInsights.strategy.validActions.map(action => ({
      action,
      probability: suggestionInsights.strategy.distribution[action] ?? 0
    }))
    : [];
  const enabledRules = suggestionInsights
    ? Object.entries(suggestionInsights.strategy.rules)
      .filter(([key, enabled]) => key !== 'minPostflopRaisePotRatio' && !!enabled)
      .map(([key]) => STRATEGY_RULE_LABELS[key] || key)
    : [];
  const profileLabel = suggestionInsights?.profileId === 'jax' ? 'Jax' : '简单';
  const talibusDistribution = isTalibusSuggestion ? suggestion?.distribution ?? [] : [];
  const talibusActionTotals = (['fold', 'check', 'call', 'raise'] as const)
    .map(action => ({
      action,
      probability: talibusDistribution
        .filter(entry => entry.action === action)
        .reduce((sum, entry) => sum + entry.probability, 0)
    }))
    .filter(entry => entry.probability > 0);
  const talibusRaiseSizes = talibusDistribution.filter(entry => entry.action === 'raise');
  const lastTalibusDecision = gameState.talibusStats?.last;
  const fallbackReason = lastTalibusDecision && lastTalibusDecision.source !== 'talibus' ? lastTalibusDecision.reason : undefined;

  return (
    <div className="poker-game" data-stage={gameState.stage}>
      <div className="poker-stage" aria-label="牌桌区域">
      {gameState.stage !== 'idle' && (
        <div className="poker-god-view">
          <button
            type="button"
            data-testid="god-view-toggle"
            aria-pressed={gameState.godViewEnabled}
            className="poker-god-view-toggle"
            onClick={handleGodViewToggle}
          >
            {gameState.godViewEnabled ? '关闭上帝视角' : '上帝视角'}
          </button>
          {gameState.godViewEnabled && (
            <span className="poker-god-view-badge" data-testid="god-view-badge" role="status">
              上帝视角中
            </span>
          )}
          {gameState.stage === 'showdown' && gameState.godViewEnabled && (
            <button
              type="button"
              data-testid="hand-decisions-open"
              className="poker-god-view-toggle poker-hand-decisions-open"
              onClick={() => setHandDecisionsOpen(true)}
            >
              本手决策记录
            </button>
          )}
        </div>
      )}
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
          const decision = player && gameState.godViewEnabled && player.id !== 0
            ? latestBotDecisions.get(player.id)
            : undefined;
          const decisionProbability = decision ? actionProbability(decision) : null;
          return (
            <div
              key={`seat-${seatId}`}
              data-position={position}
              className={decision ? 'poker-seat poker-seat-clickable' : 'poker-seat'}
              onClick={decision ? () => setDecisionPlayerId(decision.playerId) : undefined}
            >
              {player ? (
                <Player
                  name={player.name}
                  chips={player.chips}
                  cards={player.cards}
                  chipsInPot={player.chipsInPot || 0}
                  isActive={player.isActive}
                  isSittingOut={player.isSittingOut}
                  isCurrentTurn={gameState.currentPlayerId === player.id && gameState.stage !== 'showdown' && gameState.stage !== 'idle'}
                  isWinner={handResults.find(r => r.playerId === player.id)?.isWinner}
                  showCards={getShowCards(player.id)}
                  handDescription={handResults.find(r => r.playerId === player.id)?.handName}
                  isMe={player.id === 0}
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
              {decision && (
                <button
                  type="button"
                  data-testid={`bot-decision-badge-${player?.id}`}
                  className="poker-decision-badge"
                  onClick={event => {
                    event.stopPropagation();
                    setDecisionPlayerId(decision.playerId);
                  }}
                >
                  {ACTION_LABELS[decision.action]}
                  {decisionProbability !== null ? ` ${formatPercent(decisionProbability)}` : ''}
                </button>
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
                {gameState.startHandBlockedReason} 点击“重新配置”重置筹码并重新开桌。
              </p>
            )}
            <div className="flex items-center gap-2">
              <button
                onClick={startGame}
                disabled={!gameState.canStartHand}
                className="ml-2 px-5 py-2 bg-yellow-500 text-black text-sm font-bold rounded-full hover:bg-yellow-400 transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
              >
                下一手
              </button>
              <button
                onClick={resetGame}
                className="px-5 py-2 bg-slate-700 text-white text-sm font-bold rounded-full hover:bg-slate-600 transition-colors whitespace-nowrap"
              >
                重新配置
              </button>
            </div>
          </motion.div>
        )}

        {gameState.stage === 'idle' && (
          <div className="poker-lobby">
            <div className="poker-lobby-panel bg-black/70 border border-white/10 rounded-2xl shadow-2xl">
              <div className="text-center text-white text-xl md:text-2xl font-bold mb-6">单机模式</div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="flex flex-col gap-2">
                  <label htmlFor="seat-count" className="text-xs uppercase tracking-widest text-slate-300">Seats</label>
                  <select
                    id="seat-count"
                    value={seatCount}
                    onChange={event => handleSeatCountChange(Number(event.target.value))}
                    className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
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
                    onChange={event => handleBotCountChange(Number(event.target.value))}
                    className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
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
                      disabled={botCount === 0}
                      onChange={event => {
                        if (event.target.value) handleAllBotProfilesChange(event.target.value);
                      }}
                      className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-2 py-1 focus:outline-none focus:ring-2 focus:ring-yellow-400 disabled:opacity-40"
                    >
                      <option value="">选择档位</option>
                      {Object.entries(SOLO_BOT_PROFILE_LABELS).map(([value, label]) => (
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
                            onChange={event => handleBotProfileChange(index, event.target.value)}
                            className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                          >
                            {Object.entries(SOLO_BOT_PROFILE_LABELS).map(([value, label]) => (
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
                              checked={memorySeats[index] === true}
                              disabled={!memorySupported}
                              onChange={event => handleMemorySeatChange(index, event.target.checked)}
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

              <div className="mt-4 text-sm text-slate-200">
                当前玩家：{displayPlayers.map(player => player.name).join(' / ') || '准备中'}
              </div>

              <div className="mt-6 flex flex-col items-center gap-2">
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
                {!canStartGame && (
                  <div className="text-xs text-red-300">
                    至少需要 2 名玩家（含机器人）才能开始。
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      </div>
      <div className="poker-sidebar">
      {gameState.stage !== 'idle' && (
        <div className="poker-turn-status">
          <div role="status" aria-label="当前行动者">
            当前行动者：{gameState.stage === 'showdown' ? '本手已结束' : legacyPlayers.find(player => player.id === gameState.currentPlayerId)?.name || '等待行动'}
          </div>
          {gameState.talibusStats && (
            <span
              className="block text-xs text-slate-300"
              data-testid="talibus-stats"
              data-model-count={gameState.talibusStats.model}
              data-fallback-count={gameState.talibusStats.fallback}
              data-decision-source={lastTalibusDecision?.source}
              data-decision-ms={lastTalibusDecision?.durationMs}
              data-fallback-reason={fallbackReason}
            >
              Talibus 模型 {gameState.talibusStats.model} 次 · 回退 {gameState.talibusStats.fallback} 次
              {lastTalibusDecision?.source === 'safe-fallback' && ' · 最近为安全动作'}
              {fallbackReason && `（${TALIBUS_FALLBACK_LABELS[fallbackReason]}）`}
            </span>
          )}
          {gameState.talibusStats && hasTalibusPlus && (
            <span
              className="mt-1 block text-xs text-slate-300"
              data-testid="talibus-search-stats"
              data-search-attempts={gameState.talibusStats.searchAttempts}
              data-search-changed={gameState.talibusStats.searchChanged}
              data-search-kept={gameState.talibusStats.searchKept}
              data-search-incomplete={gameState.talibusStats.searchIncomplete}
              data-model-fallback={gameState.talibusStats.modelFallback}
            >
              搜索 {gameState.talibusStats.searchAttempts} · 改选 {gameState.talibusStats.searchChanged} · 沿用 {gameState.talibusStats.searchKept} · 未完成 {gameState.talibusStats.searchIncomplete} · 回退 {gameState.talibusStats.modelFallback}
            </span>
          )}
          {gameState.talibusStats && hasTalibusPlus && (
            <span
              className="mt-1 block text-xs text-slate-300"
              data-testid="talibus-memory-stats"
              data-memory-referenced={gameState.talibusStats.memoryReferenced}
              data-memory-confirmed={gameState.talibusStats.memoryPairConfirmed}
              data-memory-unconfirmed={gameState.talibusStats.memoryPairUnconfirmed}
              data-memory-skipped={gameState.talibusStats.memoryPairSkipped}
            >
              记忆参考 {gameState.talibusStats.memoryReferenced} · 配对确认改选 {gameState.talibusStats.memoryPairConfirmed} · 记忆未改选 {gameState.talibusStats.memoryPairUnconfirmed} · 归因未确认 {gameState.talibusStats.memoryPairSkipped}
            </span>
          )}
        </div>
      )}
      {gameState.stage !== 'idle' && (
        <div className="poker-action-zone" aria-label="玩家操作区">
          <RotateHint />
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

      {gameState.canHumanAct && suggestion && (
        <details
          className="poker-suggestion"
          data-testid="suggestion-panel"
          data-source={suggestion.source}
          data-status={suggestion.status}
        >
          <summary>AI 建议</summary>
          <div className="poker-suggestion-body">
          <div className="text-lg font-bold text-blue-200 mt-1">
            {suggestionActionLabel || (isTalibusSuggestion ? 'Talibus 计算中' : '暂无建议')}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5" data-testid="suggestion-source">
            {isTalibusSuggestion
              ? suggestion.status === 'fallback' ? '来源：Jax 回退（Talibus 档位）' : '来源：Talibus'
              : `策略档位：${profileLabel}`}
          </div>
          <div
            className="mt-1 text-[11px] text-slate-300"
            data-testid="suggestion-status"
            data-status={suggestion.status}
          >
            {suggestion.status === 'loading' && '模型计算中，可先按自己的节奏出牌…'}
            {suggestion.status === 'fallback' && `Jax 回退：${suggestion.reason ? TALIBUS_FALLBACK_LABELS[suggestion.reason] : '原因未知'}`}
            {suggestion.status === 'unavailable' && '建议暂不可用，牌桌继续运行。'}
          </div>
          {hasTalibusPlus && (
            <div className="mt-1 text-[11px] text-amber-200" data-testid="suggestion-plus-notice">
              建议使用普通 Talibus（不启用 Talibus+ 搜索）
            </div>
          )}

          {suggestion.action && (
            <div className="mt-3 space-y-1 text-xs text-slate-200">
              {suggestion.action === 'raise' && (
                <div className="flex items-center justify-between">
                  <span>建议加注额</span>
                  <span className="text-white font-semibold">${suggestionRaiseAmount}</span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span>置信度</span>
                <span className="text-blue-300 font-semibold">
                  {suggestion.confidence === null ? '—' : formatPercent(suggestion.confidence)}
                </span>
              </div>
            </div>
          )}

          {isTalibusSuggestion && talibusDistribution.length > 0 && (
            <div className="mt-3 pt-2 border-t border-white/10" data-testid="suggestion-distribution">
              <div className="text-[11px] text-slate-400 tracking-widest uppercase">动作分布</div>
              <div className="mt-1 space-y-1 text-[11px] text-slate-200">
                {talibusActionTotals.map(item => (
                  <div key={item.action} className="flex items-center justify-between" data-action={item.action}>
                    <span>{ACTION_LABELS[item.action]}</span>
                    <span className="font-semibold">{formatPercent(item.probability)}</span>
                  </div>
                ))}
              </div>
              {talibusRaiseSizes.length > 0 && (
                <>
                  <div className="mt-2 text-[11px] text-slate-400">加注尺度明细</div>
                  <div className="mt-1 space-y-1 text-[11px] text-slate-200">
                    {talibusRaiseSizes.map(entry => (
                      <div key={`raise-${entry.amount}`} className="flex items-center justify-between">
                        <span>加注 ${entry.amount}</span>
                        <span className="font-semibold">{formatPercent(entry.probability)}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {suggestionInsights && (
            <>
              <div className="mt-3 pt-2 border-t border-white/10">
                <div className="text-[11px] text-slate-400 tracking-widest uppercase">风格参数</div>
                <div className="mt-1 space-y-1 text-[11px] text-slate-200">
                  {styleMetrics.map(metric => (
                    <div key={metric.label} className="flex items-center justify-between">
                      <span>{metric.label}</span>
                      <span className="font-semibold">
                        {formatPercent(metric.value)}
                        <span className={metric.delta >= 0 ? 'text-green-300 ml-1' : 'text-red-300 ml-1'}>
                          ({formatSignedPercent(metric.delta)})
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-3 pt-2 border-t border-white/10">
                <div className="text-[11px] text-slate-400 tracking-widest uppercase">局面信号</div>
                <div className="mt-1 space-y-1 text-[11px] text-slate-200">
                  <div className="flex items-center justify-between">
                    <span>权益</span>
                    <span className="font-semibold">{formatPercent(suggestionInsights.context.equity)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>底池赔率</span>
                    <span className="font-semibold">{formatPercent(suggestionInsights.context.potOdds)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>SPR</span>
                    <span className="font-semibold">{suggestionInsights.context.spr.toFixed(1)}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>牌面湿度</span>
                    <span className="font-semibold">{BOARD_TEXTURE_LABELS[suggestionInsights.context.boardTexture] || suggestionInsights.context.boardTexture}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>手牌分类</span>
                    <span className="font-semibold">{HAND_CATEGORY_LABELS[suggestionInsights.context.handCategory] || suggestionInsights.context.handCategory}</span>
                  </div>
                </div>
              </div>

              <div className="mt-3 pt-2 border-t border-white/10">
                <div className="text-[11px] text-slate-400 tracking-widest uppercase">策略输出</div>
                <div className="mt-1 space-y-1 text-[11px] text-slate-200">
                  {distributionEntries.map(item => (
                    <div key={item.action} className="flex items-center justify-between">
                      <span>{ACTION_LABELS[item.action as keyof typeof ACTION_LABELS] || item.action}</span>
                      <span className="font-semibold">{formatPercent(item.probability)}</span>
                    </div>
                  ))}
                </div>
                <div className="mt-2 text-[11px] text-slate-400">启用规则</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {enabledRules.length > 0 ? (
                    enabledRules.map(rule => (
                      <span key={rule} className="px-1.5 py-0.5 text-[10px] rounded bg-blue-500/20 text-blue-200 border border-blue-400/30">
                        {rule}
                      </span>
                    ))
                  ) : (
                    <span className="text-[10px] text-slate-500">无</span>
                  )}
                </div>
                <div className="mt-2 flex items-center justify-between text-[11px] text-slate-200">
                  <span>翻后最小加注底池比</span>
                  <span className="font-semibold">{formatPercent(suggestionInsights.strategy.rules.minPostflopRaisePotRatio)}</span>
                </div>
              </div>
            </>
          )}
          <button className="poker-suggestion-close" onClick={event => event.currentTarget.closest('details')?.removeAttribute('open')}>
            关闭建议
          </button>
          </div>
        </details>
      )}
      </div>

      {selectedDecision && (
        <div className="poker-decision-overlay" onClick={() => setDecisionPlayerId(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${selectedDecision.playerName} 决策详情`}
            data-testid="bot-decision-detail"
            className="poker-decision-panel"
            onClick={event => event.stopPropagation()}
          >
            <div className="poker-decision-header">
              <div>
                <div className="poker-decision-title">{selectedDecision.playerName} 决策详情</div>
                <div className="poker-decision-subtitle">
                  {DECISION_STAGE_LABELS[selectedDecision.stage]} · 第 {selectedDecision.actionIndex + 1} 个行动
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  <TalibusMemoryBadgeView record={selectedDecision} />
                </div>
              </div>
              <button
                type="button"
                className="poker-decision-close"
                onClick={() => setDecisionPlayerId(null)}
              >
                关闭
              </button>
            </div>

            <div className="poker-decision-section">
              <DecisionOriginRows record={selectedDecision} />
              <div className="poker-decision-row">
                <span>所选动作</span>
                <span className="poker-decision-value">{ACTION_LABELS[selectedDecision.action]}</span>
              </div>
              <div className="poker-decision-row">
                <span>金额</span>
                <span className="poker-decision-value">
                  {selectedDecision.action === 'raise' ? `$${selectedDecision.amount}` : '无'}
                </span>
              </div>
            </div>

            <div className="poker-decision-section">
              <div className="poker-decision-section-title">动作分布</div>
              {selectedDistribution.length > 0 ? (
                <div className="mt-1">
                  {selectedDistribution.map(([action, probability]) => (
                    <div key={action} className="poker-decision-row">
                      <span>{ACTION_LABELS[action]}</span>
                      <span className="poker-decision-value">{formatPercent(probability)}</span>
                    </div>
                  ))}
                  {selectedDecision.source === 'talibus' && selectedDecision.distribution
                    ?.filter(entry => entry.action === 'raise' && entry.amount !== undefined)
                    .map(entry => (
                      <div key={`raise-${entry.amount}`} className="poker-decision-row">
                        <span className="poker-decision-muted">加注尺度 ${entry.amount}</span>
                        <span className="poker-decision-value">{formatPercent(entry.probability)}</span>
                      </div>
                    ))}
                </div>
              ) : (
                <div className="poker-decision-row"><span>分布</span><span className="poker-decision-value poker-decision-empty">无</span></div>
              )}
            </div>

            <div className="poker-decision-section">
              <div className="poker-decision-section-title">局面信号</div>
              <DecisionSignalRows record={selectedDecision} />
            </div>

            <TalibusMemoryFactsView record={selectedDecision} resolveName={resolvePlayerName} />

            <div className="poker-decision-section">
              <div className="poker-decision-section-title">理由</div>
              <div className="poker-decision-reason">{selectedDecision.reasoning || '无'}</div>
            </div>

            <button
              type="button"
              className="poker-decision-close poker-decision-close-block"
              onClick={() => setDecisionPlayerId(null)}
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {gameState.stage === 'showdown' && gameState.godViewEnabled && handDecisionsOpen && (
        <div className="poker-decision-overlay poker-timeline-overlay" onClick={() => setHandDecisionsOpen(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="本手决策记录"
            data-testid="hand-decisions-drawer"
            className="poker-decision-panel poker-timeline-panel"
            onClick={event => event.stopPropagation()}
          >
            <div className="poker-decision-header">
              <div>
                <div className="poker-decision-title">本手决策记录</div>
                <div className="poker-decision-subtitle">按街回看本手全部电脑玩家决策</div>
              </div>
              <button
                type="button"
                className="poker-decision-close"
                onClick={() => setHandDecisionsOpen(false)}
              >
                关闭
              </button>
            </div>

            <div className="poker-timeline">
              {handTimeline.length === 0 ? (
                <p className="poker-timeline-empty" data-testid="hand-decisions-empty">
                  本手暂无决策记录。
                </p>
              ) : handTimeline.map(group => (
                <section
                  key={group.stage}
                  className="poker-timeline-group"
                  data-testid={`hand-decisions-stage-${group.stage}`}
                >
                  <div className="poker-timeline-stage">{DECISION_STAGE_LABELS[group.stage]}</div>
                  {group.entries.map(entry => entry.record ? (
                    <details
                      key={`action-${entry.index}`}
                      className="poker-timeline-card"
                      data-testid="hand-decision-card"
                    >
                      <summary>
                        <span className="poker-timeline-actor">{entry.record.playerName}</span>
                        <TalibusSearchBadgeView record={entry.record} />
                        <TalibusMemoryBadgeView record={entry.record} />
                        <span className="poker-timeline-action">
                          {ACTION_LABELS[entry.action.action]}{formatActionAmount(entry.action.action, entry.action.amount)}
                        </span>
                      </summary>
                      <div className="poker-timeline-facts">
                        <BotDecisionFacts record={entry.record} />
                        <TalibusSearchFactsView record={entry.record} />
                        <TalibusMemoryFactsView record={entry.record} resolveName={resolvePlayerName} />
                      </div>
                    </details>
                  ) : (
                    <div
                      key={`action-${entry.index}`}
                      className="poker-timeline-context"
                      data-testid="hand-decision-context"
                    >
                      <span className="poker-timeline-actor">
                        {legacyPlayers.find(player => player.id === entry.action.playerId)?.name ?? `玩家 ${entry.action.playerId}`}
                      </span>
                      <span className="poker-timeline-action">
                        {ACTION_LABELS[entry.action.action]}{formatActionAmount(entry.action.action, entry.action.amount)}
                      </span>
                      {entry.action.playerId === 0 && <span className="poker-timeline-tag">真人</span>}
                    </div>
                  ))}
                </section>
              ))}
            </div>

            <button
              type="button"
              className="poker-decision-close poker-decision-close-block"
              onClick={() => setHandDecisionsOpen(false)}
            >
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
};


