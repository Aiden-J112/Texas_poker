
import React, { useState, useEffect } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { createDeck, Card as CardType, evaluateWinner, HandResult } from './utils';
import { motion, AnimatePresence } from 'motion/react';
import { Trophy, Coins } from 'lucide-react';
import { clsx } from 'clsx';

type GameStage = 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';

interface PlayerState {
  id: number;
  name: string;
  chips: number;
  cards: CardType[];
  isActive: boolean;
  position: 'bottom' | 'top' | 'left' | 'right' | 'top-left' | 'top-right';
  isDealer: boolean; // 新增
}

interface FlyingChip {
  id: string;
  fromX: number;
  fromY: number;
}

const POSITION_COORDS = {
  'bottom': { x: 0, y: 300 },
  'top-left': { x: -350, y: -200 },
  'top-right': { x: 350, y: -200 },
  'top': { x: 0, y: -250 },
  'left': { x: -400, y: 0 },
  'right': { x: 400, y: 0 },
};

export const PokerGame: React.FC = () => {
  const [deck, setDeck] = useState<CardType[]>([]);
  const [communityCards, setCommunityCards] = useState<CardType[]>([]);
  const [players, setPlayers] = useState<PlayerState[]>([
    { id: 0, name: 'You', chips: 1000, cards: [], isActive: true, position: 'bottom', isDealer: false },
    { id: 1, name: 'Bot 1', chips: 1000, cards: [], isActive: true, position: 'top-left', isDealer: true },
    { id: 2, name: 'Bot 2', chips: 1000, cards: [], isActive: true, position: 'top-right', isDealer: false },
  ]);
  const [pot, setPot] = useState(0);
  const [gameStage, setGameStage] = useState<GameStage>('idle');
  const [winnerId, setWinnerId] = useState<number | null>(null);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);

  const animateBet = (position: PlayerState['position']) => {
    const id = Math.random().toString(36).substr(2, 9);
    const coords = POSITION_COORDS[position];
    setFlyingChips(prev => [...prev, { id, fromX: coords.x, fromY: coords.y }]);
    
    // Remove chip after animation
    setTimeout(() => {
      setFlyingChips(prev => prev.filter(c => c.id !== id));
    }, 1000);
  };

  const addToPot = (amount: number, sourcePosition?: PlayerState['position']) => {
    if (sourcePosition) {
        animateBet(sourcePosition);
    } else {
        // If no source specified, maybe animate from random active players (simulating bots)
        // For simplicity in this demo, we'll just animate bots if it's the start of a stage
        players.forEach(p => {
             if (p.isActive && p.id !== 0) { // Bots
                 setTimeout(() => animateBet(p.position), Math.random() * 500);
             }
        });
    }
    
    // Delay pot update slightly to sync with animation hit
    setTimeout(() => {
        setPot(prev => prev + amount);
    }, 500);
  };

  const startNewHand = () => {
    const newDeck = createDeck();
    const updatedPlayers: PlayerState[] = players.map(p => ({ ...p, cards: [], isActive: true }));
    
    // Deal 2 cards to each player
    for (let i = 0; i < updatedPlayers.length; i++) {
      const p = updatedPlayers[i];
      if (newDeck.length >= 2) {
        const cardData1 = newDeck.pop()!;
        const cardData2 = newDeck.pop()!;
        const cards: CardType[] = [
          { ...cardData1, id: `${Date.now()}-${Math.random()}` },
          { ...cardData2, id: `${Date.now()}-${Math.random()}` }
        ];
        p.cards = cards;
      }
    }

    setDeck(newDeck);
    setPlayers(updatedPlayers);
    setCommunityCards([]);
    setPot(0);
    setGameStage('pre-flop');
    setWinnerId(null);
    setHandResults([]);
  };

  const rotateDealer = () => {
    setPlayers(prevPlayers => {
      const dealerIndex = prevPlayers.findIndex(p => p.isDealer);
      const nextDealerIndex = (dealerIndex + 1) % prevPlayers.length;
      
      return prevPlayers.map((player, index) => ({
        ...player,
        isDealer: index === nextDealerIndex
      }));
    });
  };

  const nextStage = () => {
    const currentDeck = [...deck];
    if (gameStage === 'pre-flop') {
      currentDeck.pop(); // Burn
      const flop = [currentDeck.pop()!, currentDeck.pop()!, currentDeck.pop()!];
      setCommunityCards(flop);
      setDeck(currentDeck);
      setGameStage('flop');
      addToPot(50); // Bots betting
    } else if (gameStage === 'flop') {
      currentDeck.pop(); 
      const turn = currentDeck.pop()!;
      setCommunityCards([...communityCards, turn]);
      setDeck(currentDeck);
      setGameStage('turn');
      addToPot(100);
    } else if (gameStage === 'turn') {
      currentDeck.pop();
      const river = currentDeck.pop()!;
      setCommunityCards([...communityCards, river]);
      setDeck(currentDeck);
      setGameStage('river');
      addToPot(200);
    } else if (gameStage === 'river') {
      setGameStage('showdown');
      
      const activePlayers = players.filter(p => p.isActive);
      // We pass the deck + community cards to the evaluator
      const results = evaluateWinner(activePlayers, communityCards);
      setHandResults(results);

      const winners = results.filter(r => r.isWinner);
      if (winners.length > 0) {
          setWinnerId(winners[0].playerId);
      }
      
      addToPot(300);
    } else if (gameStage === 'showdown') {
      rotateDealer(); // 轮转庄家
      startNewHand();
    }
  };

  const handleFold = () => {
    setPlayers(prev => prev.map(p => p.id === 0 ? { ...p, isActive: false } : p));
    nextStage(); 
  };

  const handleCall = () => {
    addToPot(20, 'bottom');
    if (gameStage !== 'showdown') {
        setTimeout(nextStage, 1000); 
    }
  };

  const handleCheck = () => {
    if (gameStage !== 'showdown') {
      setTimeout(nextStage, 1000);
    }
  };

  const handleRaise = (amount: number) => {
    addToPot(amount, 'bottom');
    if (gameStage !== 'showdown') {
        setTimeout(nextStage, 1000);
    }
  };

  return (
    <div className="w-full h-screen bg-slate-900 flex items-center justify-center overflow-hidden p-2 md:p-8">
      
      {/* Game Wrapper (Scales to fit) */}
      <div className="relative w-full max-w-6xl aspect-[16/9] flex items-center justify-center">
        
        {/* Table Felt Background */}
        <div className="absolute inset-4 md:inset-12 bg-[#35654d] rounded-[60px] md:rounded-[150px] border-[12px] md:border-[20px] border-[#4a3c31] shadow-[inset_0_0_50px_rgba(0,0,0,0.6),0_20px_50px_rgba(0,0,0,0.5)]">
            {/* Fabric Texture */}
            <div className="absolute inset-0 opacity-20 pointer-events-none rounded-[40px] md:rounded-[130px]" 
                style={{ backgroundImage: 'radial-gradient(white 1px, transparent 1px)', backgroundSize: '20px 20px' }} 
            />
            
            {/* Logo */}
            <div className="absolute top-1/4 left-1/2 -translate-x-1/2 opacity-10 text-white font-serif text-4xl md:text-6xl font-bold select-none pointer-events-none whitespace-nowrap">
                TEXAS HOLD'EM
            </div>

            {/* Central Area: Pot & Community Cards */}
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full flex flex-col items-center gap-6 md:gap-8 z-10">
                
                {/* Pot Counter (Now on Top) */}
                <div className="bg-black/40 px-6 py-2 rounded-full border border-yellow-500/30 backdrop-blur-md z-20">
                    <div className="text-yellow-400 font-bold text-lg md:text-xl flex items-center gap-2">
                        <span>Pot:</span>
                        <span>${pot}</span>
                    </div>
                </div>

                {/* Community Cards */}
                <div className="flex gap-2 md:gap-4 h-24 md:h-32 items-center justify-center">
                    <AnimatePresence>
                    {communityCards.map((card, i) => (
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
                    
                    {/* Placeholders */}
                    {Array.from({ length: 5 - communityCards.length }).map((_, i) => (
                        <div key={`placeholder-${i}`} className="w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-white/10 bg-black/10" />
                    ))}
                </div>
            </div>

            {/* Flying Chips Animation Layer */}
            <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-[60px] md:rounded-[150px]">
                <AnimatePresence>
                {flyingChips.map((chip) => (
                    <motion.div
                        key={chip.id}
                        initial={{ x: chip.fromX, y: chip.fromY, opacity: 0, scale: 0.5 }}
                        animate={{ x: 0, y: 0, opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.5 }}
                        transition={{ duration: 0.6, ease: "backOut" }}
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

        {/* Players - Positioned relative to the Game Wrapper */}
        {players.map(player => (
            <div key={player.id} className={clsx(
                "absolute z-20 transition-all duration-500",
                // Manually positioning players around the table wrapper
                player.position === 'bottom' && "bottom-0 left-1/2 -translate-x-1/2 translate-y-4 md:translate-y-0",
                player.position === 'top' && "top-0 left-1/2 -translate-x-1/2 -translate-y-4 md:translate-y-0",
                player.position === 'left' && "left-0 top-1/2 -translate-y-1/2 -translate-x-4 md:translate-x-0",
                player.position === 'right' && "right-0 top-1/2 -translate-y-1/2 translate-x-4 md:translate-x-0",
                player.position === 'top-left' && "top-0 left-0 translate-x-4 translate-y-4 md:translate-x-12 md:translate-y-0",
                player.position === 'top-right' && "top-0 right-0 -translate-x-4 translate-y-4 md:-translate-x-12 md:translate-y-0"
            )}>
                <Player 
                    name={player.name}
                    chips={player.chips}
                    cards={player.cards}
                    chipsInPot={0}
                    isActive={player.isActive}
                    isCurrentTurn={player.id === 0 && gameStage !== 'showdown' && gameStage !== 'idle'}
                    isWinner={handResults.find(r => r.playerId === player.id)?.isWinner}
                    handDescription={handResults.find(r => r.playerId === player.id)?.handName}
                    isMe={player.position === 'bottom'}
                    isDealer={player.isDealer} // 新增
                    gameStage={gameStage}
                />
            </div>
        ))}

        {/* Game Info / Winner Overlay */}
        {winnerId !== null && (
            <motion.div 
                initial={{ scale: 0.9, opacity: 0, y: -20 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                className="absolute top-[28%] left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 bg-black/90 backdrop-blur-md text-white px-8 py-3 rounded-full border border-yellow-500/50 flex flex-row items-center gap-6 shadow-2xl"
            >
                <div className="flex items-center gap-3">
                    <Trophy className="w-8 h-8 text-yellow-400" />
                    <div className="flex flex-col">
                        <div className="text-lg font-bold text-yellow-400 leading-none whitespace-nowrap">
                            {players.find(p => p.id === winnerId)?.name} Wins!
                        </div>
                        <div className="text-xs text-yellow-200/80 font-semibold whitespace-nowrap">
                            {handResults.find(r => r.playerId === winnerId)?.description}
                        </div>
                    </div>
                </div>

                <div className="h-8 w-px bg-white/20" />

                <div className="text-sm text-gray-400 whitespace-nowrap">
                    Pot: <span className="text-white font-bold">${pot}</span>
                </div>

                <button 
                    onClick={startNewHand}
                    className="ml-2 px-5 py-2 bg-yellow-500 text-black text-sm font-bold rounded-full hover:bg-yellow-400 transition-colors whitespace-nowrap"
                >
                    Play Again
                </button>
            </motion.div>
        )}

        {/* Start Button Overlay */}
        {gameStage === 'idle' && (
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

      {/* Controls Fixed at bottom of screen or relative to player */}
      {gameStage !== 'idle' && gameStage !== 'showdown' && (
          <div className="fixed bottom-4 md:bottom-8 left-1/2 -translate-x-[55%] z-40">
              <Controls 
                onFold={handleFold}
                onCheck={handleCheck}
                onCall={handleCall}
                onRaise={handleRaise}
                callAmount={20}
                currentBet={20}
                minRaiseSize={20}
                bigBlind={10}
                gameStage={gameStage}
                playerChips={players[0].chips}
                potSize={pot}
              />
          </div>
      )}
    </div>
  );
};
