import React, { useState, useEffect, useCallback } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { Card as CardType, HandResult } from './utils';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Coins } from 'lucide-react';
import { clsx } from 'clsx';
import { SimpleGameAdapter } from '../../adapters/SimpleGameAdapter';

type GameStage = 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';

interface PlayerState {
  id: number;
  name: string;
  chips: number;
  cards: CardType[];
  isActive: boolean;
  position: 'bottom' | 'top' | 'left' | 'right' | 'top-left' | 'top-right';
  chipsInPot?: number;
  isDealer?: boolean;
}

interface FlyingChip {
  id: string;
  fromX: number;
  fromY: number;
}

interface GameStateData {
  stage: GameStage;
  players: any[];
  communityCards: CardType[];
  pot: number;
  currentBet: number;
  currentPlayerIndex: number;
  currentPlayerId: number | null;
  amountToCall: number;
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
  showdownWinnerId: number | null;
  showdownReason: 'fold' | 'cards' | null;
}

const POSITION_COORDS = {
  bottom: { x: 0, y: 300 },
  'top-left': { x: -350, y: -200 },
  'top-right': { x: 350, y: -200 },
  top: { x: 0, y: -250 },
  left: { x: -400, y: 0 },
  right: { x: 400, y: 0 }
};

export const IntegratedPokerGame: React.FC = () => {
  const [gameAdapter] = useState(() => new SimpleGameAdapter());

  const [gameState, setGameState] = useState<GameStateData>({
    stage: 'idle',
    players: [],
    communityCards: [],
    pot: 0,
    currentBet: 0,
    currentPlayerIndex: 0,
    currentPlayerId: null,
    amountToCall: 0,
    potBreakdown: [],
    showdownSummary: null,
    canHumanAct: false,
    humanValidActions: [],
    showdownWinnerId: null,
    showdownReason: null
  });

  const [legacyPlayers, setLegacyPlayers] = useState<PlayerState[]>([
    { id: 0, name: 'You', chips: 1000, cards: [], isActive: true, position: 'bottom' },
    { id: 1, name: 'Bot 1', chips: 1000, cards: [], isActive: true, position: 'top-left' },
    { id: 2, name: 'Bot 2', chips: 1000, cards: [], isActive: true, position: 'top-right' }
  ]);
  const [winnerIds, setWinnerIds] = useState<number[]>([]);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);

  useEffect(() => {
    gameAdapter.setOnUpdate((newState: any) => {
      setGameState(newState);

      const updatedPlayers = newState.players.map((p: any) => ({
        id: p.id,
        name: p.name,
        chips: p.chips,
        cards: p.cards,
        isActive: p.isActive,
        position: getPositionByIndex(p.id),
        chipsInPot: p.chipsInPot || 0,
        isDealer: p.isDealer || false
      }));
      setLegacyPlayers(updatedPlayers);
    });
  }, [gameAdapter]);

  const getPositionByIndex = (index: number): PlayerState['position'] => {
    const positions: PlayerState['position'][] = ['bottom', 'top-left', 'top-right', 'top', 'left', 'right'];
    return positions[index % positions.length] || 'bottom';
  };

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

  const startNewHand = useCallback(() => {
    setWinnerIds([]);
    setHandResults([]);
    gameAdapter.startGame();
  }, [gameAdapter]);

  const handleFold = useCallback(() => {
    if (!gameState.canHumanAct) return;
    gameAdapter.playerAction('fold');
  }, [gameAdapter, gameState.canHumanAct]);

  const handleCheck = useCallback(() => {
    if (!gameState.canHumanAct) return;
    gameAdapter.playerAction('check');
  }, [gameAdapter, gameState.canHumanAct]);

  const handleCall = useCallback(() => {
    if (!gameState.canHumanAct) return;
    const success = gameAdapter.playerAction('call');
    if (success) {
      addToPotAnimation('bottom');
    }
  }, [addToPotAnimation, gameAdapter, gameState.canHumanAct]);

  const handleRaise = useCallback((amount: number) => {
    if (!gameState.canHumanAct) return;
    const success = gameAdapter.playerAction('raise', amount);
    if (success) {
      addToPotAnimation('bottom');
    }
  }, [addToPotAnimation, gameAdapter, gameState.canHumanAct]);

  useEffect(() => {
    if (gameState.stage === 'showdown') {
      const summary = gameState.showdownSummary;
      if (summary) {
        setHandResults(summary.handResults || []);
        const winners = summary.payouts
          .filter(payout => payout.amount > 0)
          .map(payout => payout.playerId);
        setWinnerIds(Array.from(new Set(winners)));
      } else {
        setWinnerIds([]);
        setHandResults([]);
      }
    } else if (gameState.stage === 'idle') {
      setWinnerIds([]);
      setHandResults([]);
    }
  }, [gameState.stage, gameState.showdownSummary]);

  const displayPot = gameState.stage === 'showdown'
    ? gameState.showdownSummary?.totalPot ?? gameState.pot ?? 0
    : gameState.pot ?? 0;
  const shouldShowSplitDetails =
    (gameState.showdownSummary?.allInPlayerIds?.length || 0) > 1 &&
    (gameState.showdownSummary?.pots?.length || 0) > 1;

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

        {legacyPlayers.map(player => (
          <div
            key={player.id}
            className={clsx(
              'absolute z-20 transition-all duration-500',
              player.position === 'bottom' && 'bottom-0 left-1/2 -translate-x-1/2 translate-y-4 md:translate-y-0',
              player.position === 'top' && 'top-0 left-1/2 -translate-x-1/2 -translate-y-4 md:translate-y-0',
              player.position === 'left' && 'left-0 top-1/2 -translate-y-1/2 -translate-x-4 md:translate-x-0',
              player.position === 'right' && 'right-0 top-1/2 -translate-y-1/2 translate-x-4 md:translate-x-0',
              player.position === 'top-left' && 'top-0 left-0 translate-x-4 translate-y-4 md:translate-x-12 md:translate-y-0',
              player.position === 'top-right' && 'top-0 right-0 -translate-x-4 translate-y-4 md:-translate-x-12 md:translate-y-0'
            )}
          >
            <Player
              name={player.name}
              chips={player.chips}
              cards={player.cards}
              chipsInPot={player.chipsInPot || 0}
              isActive={player.isActive}
              isCurrentTurn={gameState.currentPlayerId === player.id && gameState.stage !== 'showdown' && gameState.stage !== 'idle'}
              isWinner={handResults.find(r => r.playerId === player.id)?.isWinner}
              handDescription={handResults.find(r => r.playerId === player.id)?.handName}
              isMe={player.position === 'bottom'}
              isDealer={player.isDealer || false}
            />
          </div>
        ))}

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
                    ? `${winnerIds.map(id => legacyPlayers.find(p => p.id === id)?.name).filter(Boolean).join(' / ')} Split Pot`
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

            <button
              onClick={startNewHand}
              className="ml-2 px-5 py-2 bg-yellow-500 text-black text-sm font-bold rounded-full hover:bg-yellow-400 transition-colors whitespace-nowrap"
            >
              Play Again
            </button>
          </motion.div>
        )}

        {gameState.stage === 'idle' && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/40 backdrop-blur-sm rounded-[60px]">
            <motion.button
              initial={{ scale: 0.9 }}
              animate={{ scale: 1 }}
              whileHover={{ scale: 1.05 }}
              onClick={startNewHand}
              className="px-10 py-5 bg-gradient-to-r from-yellow-600 to-yellow-400 text-black text-2xl font-bold rounded-full shadow-[0_0_30px_rgba(234,179,8,0.6)] border-4 border-yellow-200"
            >
              Sit Down & Play
            </motion.button>
          </div>
        )}
      </div>

      {gameState.stage !== 'idle' && gameState.stage !== 'showdown' && (
        <div className="fixed bottom-4 md:bottom-8 z-40">
          <Controls
            onFold={handleFold}
            onCheck={handleCheck}
            onCall={handleCall}
            onRaise={handleRaise}
            callAmount={gameState.amountToCall || 0}
            currentBet={gameState.currentBet || 20}
            playerChips={legacyPlayers[0]?.chips || 1000}
            potSize={gameState.pot || 0}
            disabled={!gameState.canHumanAct}
          />
        </div>
      )}
    </div>
  );
};
