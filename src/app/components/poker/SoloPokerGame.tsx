import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { Card as CardType, HandResult } from './utils';
import { SimpleGameAdapter } from '@/app/adapters/SimpleGameAdapter';
import { AIProfileId } from '@/app/ai/config/aiProfiles';
import type { AIActionDecision } from '@/app/ai/engine/AIDecisionService';
import { getShowdownDisplayWinnerIds, isShowdownSplitPot } from '@/app/utils/showdownUtils';
import pokersolver from 'pokersolver';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Coins } from 'lucide-react';
import { clsx } from 'clsx';

const { Hand } = pokersolver;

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
  }>;
  communityCards: CardType[];
  pot: number;
  currentBet: number;
  lastRaiseSize: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
  amountToCall: number;
  blinds: { small: number; big: number };
  potBreakdown: Array<{ amount: number; eligiblePlayerIds: number[] }>;
  showdownSummary: {
    reason: 'fold' | 'cards';
    totalPot: number;
    allInPlayerIds: number[];
    payouts: Array<{ playerId: number; amount: number }>;
    pots: Array<{ amount: number; eligiblePlayerIds: number[]; winnerIds: number[] }>;
    handResults: HandResult[];
  } | null;
  canHumanAct: boolean;
  humanValidActions: string[];
  humanSuggestion: AIActionDecision | null;
  botProfileId: AIProfileId;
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
  botProfileId: 'simple',
  showdownWinnerId: null,
  showdownReason: null
};

const clampBots = (bots: number, seats: number) => {
  const maxBots = Math.max(1, seats - 1);
  return Math.max(1, Math.min(bots, maxBots));
};

const ACTION_LABELS: Record<'fold' | 'check' | 'call' | 'raise', string> = {
  fold: '弃牌',
  check: '过牌',
  call: '跟注',
  raise: '加注'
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

const normalizeAdapterState = (state: any): GameStateData => ({
  ...state,
  stage: state.stage as GameStage
});

export const SoloPokerGame: React.FC = () => {
  const adapterRef = useRef<SimpleGameAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new SimpleGameAdapter();
  }

  const [gameState, setGameState] = useState<GameStateData>(initialGameState);
  const [seatCount, setSeatCount] = useState(3);
  const [botCount, setBotCount] = useState(2);
  const [botProfileId, setBotProfileId] = useState<AIProfileId>('simple');
  const [winnerIds, setWinnerIds] = useState<number[]>([]);
  const [isSplitPot, setIsSplitPot] = useState(false);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);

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
      setBotProfileId(next.botProfileId || 'simple');
    });
    const nextState = normalizeAdapterState(adapter.getCurrentState());
    setGameState(nextState);
    setBotProfileId(nextState.botProfileId || 'simple');
  }, []);

  const applySetup = useCallback((nextSeatCount: number, nextBotCount: number, nextProfileId: AIProfileId) => {
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.configurePlayers({ seatCount: nextSeatCount, botCount: nextBotCount, botProfileId: nextProfileId });
  }, []);

  const handleSeatCountChange = useCallback((value: number) => {
    const nextSeatCount = Math.min(6, Math.max(2, Math.floor(value)));
    const nextBotCount = clampBots(botCount, nextSeatCount);
    setSeatCount(nextSeatCount);
    setBotCount(nextBotCount);
    applySetup(nextSeatCount, nextBotCount, botProfileId);
  }, [botCount, botProfileId, applySetup]);

  const handleBotCountChange = useCallback((value: number) => {
    const nextBotCount = clampBots(value, seatCount);
    setBotCount(nextBotCount);
    applySetup(seatCount, nextBotCount, botProfileId);
  }, [seatCount, botProfileId, applySetup]);

  const handleBotProfileChange = useCallback((value: string) => {
    const nextProfileId: AIProfileId = value === 'jax' ? 'jax' : 'simple';
    setBotProfileId(nextProfileId);
    applySetup(seatCount, botCount, nextProfileId);
  }, [seatCount, botCount, applySetup]);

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
        position: getPositionByIndex(relativeSeat, seatCount)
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
  const shouldShowSplitDetails =
    (gameState.showdownSummary?.allInPlayerIds?.length || 0) > 1 &&
    (gameState.showdownSummary?.pots?.length || 0) > 1;
  const seatPositions = getSeatPositions(seatCount);
  const playersBySeat = new Map(legacyPlayers.map(player => [player.seatIndex, player]));
  const humanPlayer = legacyPlayers.find(player => player.id === 0);
  const handPreview = buildHandPreview(humanPlayer?.cards || [], gameState.communityCards || []);
  const canStartGame = gameState.canStartHand;
  const suggestion = gameState.humanSuggestion;
  const suggestionActionLabel = suggestion ? ACTION_LABELS[suggestion.action] : '';
  const suggestionRaiseAmount = suggestion?.action === 'raise' ? suggestion.amount : 0;
  const suggestionInsights = suggestion?.insights;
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

  return (
    <div className="w-full h-screen bg-slate-900 flex items-center justify-center overflow-hidden p-2 md:p-8">
      <div className="relative w-full max-w-6xl aspect-[16/9] flex items-center justify-center">
        <div className="absolute inset-4 md:inset-12 bg-[#35654d] rounded-[60px] md:rounded-[150px] border-[12px] md:border-[20px] border-[#4a3c31] shadow-[inset_0_0_50px_rgba(0,0,0,0.6),0_20px_50px_rgba(0,0,0,0.5)]">
          <div
            className="absolute inset-0 opacity-20 pointer-events-none rounded-[40px] md:rounded-[130px]"
            style={{ backgroundImage: 'radial-gradient(white 1px, transparent 1px)', backgroundSize: '20px 20px' }}
          />

          <div className="absolute top-1/4 left-1/2 -translate-x-1/2 opacity-10 text-white font-serif text-4xl md:text-6xl font-bold select-none pointer-events-none whitespace-nowrap">
            TEXAS HOLD'EM
          </div>

          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full flex flex-col items-center gap-6 md:gap-8 z-10">
            <div className="bg-black/40 px-6 py-2 rounded-full border border-yellow-500/30 backdrop-blur-md z-20">
              <div className="text-yellow-400 font-bold text-lg md:text-xl flex items-center gap-2">
                <span>Pot:</span>
                <span>${displayPot}</span>
              </div>
            </div>

            <div className="flex gap-2 md:gap-4 h-24 md:h-32 items-center justify-center">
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
                <div key={`placeholder-${i}`} className="w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-white/10 bg-black/10" />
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
              className={clsx(
                'absolute z-20 transition-all duration-500',
                position === 'bottom' && 'bottom-0 left-1/2 -translate-x-1/2 translate-y-4 md:translate-y-0',
                position === 'top' && 'top-0 left-1/2 -translate-x-1/2 -translate-y-4 md:translate-y-0',
                position === 'left' && 'left-0 top-1/2 -translate-y-1/2 -translate-x-4 md:translate-x-0',
                position === 'right' && 'right-0 top-1/2 -translate-y-1/2 translate-x-4 md:translate-x-0',
                position === 'top-left' && 'top-0 left-0 translate-x-4 translate-y-4 md:translate-x-12 md:translate-y-0',
                position === 'top-right' && 'top-0 right-0 -translate-x-4 translate-y-4 md:-translate-x-12 md:translate-y-0'
              )}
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
                  handDescription={handResults.find(r => r.playerId === player.id)?.handName}
                  isMe={player.id === 0}
                  isDealer={player.isDealer || false}
                  gameStage={gameState.stage}
                />
              ) : (
                <div className="flex flex-col items-center gap-2 opacity-60">
                  <div className="flex -space-x-4 mb-2">
                    <div className="w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-dashed border-white/20 bg-black/10" />
                    <div className="w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-dashed border-white/20 bg-black/10 -ml-4" />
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
            className="absolute top-[28%] left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 bg-black/90 backdrop-blur-md text-white px-8 py-4 rounded-2xl border border-yellow-500/50 flex flex-col items-center gap-3 shadow-2xl min-w-[420px]"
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
                {gameState.showdownSummary?.pots.map((pot, index) => (
                  <div key={`pot-${index}`} className="text-[11px] text-blue-200 bg-blue-500/10 border border-blue-400/20 rounded-md px-3 py-1">
                    {index === 0 ? 'Main Pot' : `Side Pot ${index}`}: ${pot.amount}{' -> '}{pot.winnerIds.map(id => legacyPlayers.find(p => p.id === id)?.name).filter(Boolean).join(' / ') || 'No winner'}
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
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 backdrop-blur-sm rounded-[60px]">
            <div className="w-full max-w-xl mx-4 bg-black/70 border border-white/10 rounded-2xl p-6 md:p-8 shadow-2xl">
              <div className="text-center text-white text-xl md:text-2xl font-bold mb-6">单机模式</div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="flex flex-col gap-2">
                  <label className="text-xs uppercase tracking-widest text-slate-300">Seats</label>
                  <select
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
                  <label className="text-xs uppercase tracking-widest text-slate-300">Bots</label>
                  <select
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

                <div className="flex flex-col gap-2">
                  <label className="text-xs uppercase tracking-widest text-slate-300">Bot 策略</label>
                  <select
                    value={botProfileId}
                    onChange={event => handleBotProfileChange(event.target.value)}
                    className="bg-slate-900/80 border border-slate-700 text-white rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-yellow-400"
                  >
                    <option value="simple">简单</option>
                    <option value="jax">Jax</option>
                  </select>
                </div>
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

      {gameState.stage !== 'idle' && (
        <div className="fixed bottom-4 md:bottom-8 left-1/2 -translate-x-[55%] z-40 flex items-end gap-3">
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
            <div className="bg-black/90 backdrop-blur-md text-white px-4 py-3 rounded-xl border border-yellow-500/40 shadow-2xl max-w-[260px]">
              <div className="text-xs text-slate-400 tracking-widest uppercase">My Hand</div>
              <div className="text-base font-bold text-yellow-400 leading-none mt-1">{handPreview.title}</div>
              <div className="text-xs text-slate-200 mt-1">{handPreview.description}</div>
            </div>
          )}
        </div>
      )}

      {gameState.canHumanAct && suggestion && (
        <div className="fixed right-4 bottom-24 top-auto translate-y-0 md:bottom-auto md:top-1/2 md:-translate-y-1/2 z-40 w-72 md:w-80 bg-black/90 backdrop-blur-md text-white px-4 py-4 rounded-xl border border-blue-400/40 shadow-2xl">
          <div className="text-xs text-slate-400 tracking-widest uppercase">AI 建议</div>
          <div className="text-lg font-bold text-blue-200 mt-1">{suggestionActionLabel}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">策略档位：{profileLabel}</div>

          <div className="mt-3 space-y-1 text-xs text-slate-200">
            {suggestion.action === 'raise' && (
              <div className="flex items-center justify-between">
                <span>建议加注额</span>
                <span className="text-white font-semibold">${suggestionRaiseAmount}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span>置信度</span>
              <span className="text-blue-300 font-semibold">{Math.round(suggestion.confidence * 100)}%</span>
            </div>
          </div>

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
        </div>
      )}
    </div>
  );
};


