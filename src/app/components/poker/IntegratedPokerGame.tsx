import React, { useState, useEffect, useCallback } from 'react';
import { Player } from './Player';
import { Controls } from './Controls';
import { Card } from './Card';
import { createDeck, Card as CardType, evaluateWinner, HandResult } from './utils';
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
  stage: string;
  players: any[];
  pot: number;
  currentBet: number;
  currentPlayerIndex: number;
}

const POSITION_COORDS = {
  'bottom': { x: 0, y: 300 },
  'top-left': { x: -350, y: -200 },
  'top-right': { x: 350, y: -200 },
  'top': { x: 0, y: -250 },
  'left': { x: -400, y: 0 },
  'right': { x: 400, y: 0 },
};

export const IntegratedPokerGame: React.FC = () => {
  // 新的游戏适配器
  const [gameAdapter] = useState(() => new SimpleGameAdapter());
  
  // 游戏状态
  const [gameState, setGameState] = useState<GameStateData>({
    stage: 'idle',
    players: [],
    pot: 0,
    currentBet: 0,
    currentPlayerIndex: 0
  });
  
  // 传统状态（用于UI动画等）
  const [deck, setDeck] = useState<CardType[]>([]);
  const [communityCards, setCommunityCards] = useState<CardType[]>([]);
  const [legacyPlayers, setLegacyPlayers] = useState<PlayerState[]>([
    { id: 0, name: 'You', chips: 1000, cards: [], isActive: true, position: 'bottom' },
    { id: 1, name: 'Bot 1', chips: 1000, cards: [], isActive: true, position: 'top-left' },
    { id: 2, name: 'Bot 2', chips: 1000, cards: [], isActive: true, position: 'top-right' },
  ]);
  const [winnerId, setWinnerId] = useState<number | null>(null);
  const [handResults, setHandResults] = useState<HandResult[]>([]);
  const [flyingChips, setFlyingChips] = useState<FlyingChip[]>([]);
  const [pot, setPot] = useState<number>(0);
  const isMyTurn =
    gameState.stage !== 'idle' &&
    gameState.stage !== 'showdown' &&
    gameState.players[gameState.currentPlayerIndex]?.id === 0;

  // 设置适配器更新回调
  useEffect(() => {
    gameAdapter.setOnUpdate((newState: any) => {
      console.log('Game state updated:', newState);
      setGameState(newState);
      
      // 更新传统玩家状态以保持UI一致性
      const updatedPlayers = newState.players.map((p: any) => ({
        id: p.id,
        name: p.name,
        chips: p.chips,
        cards: p.cards, // 移除 || [] 避免覆盖真实手牌
        isActive: p.isActive,
        position: getPositionByIndex(p.id),
        chipsInPot: p.chipsInPot || 0,
        isDealer: p.isDealer || false
      }));
      setLegacyPlayers(updatedPlayers);
      
      // 同步底池状态
      setPot(newState.pot || 0);
    });
  }, [gameAdapter]);

  // 根据索引获取位置
  const getPositionByIndex = (index: number): PlayerState['position'] => {
    const positions: PlayerState['position'][] = [
      'bottom', 'top-left', 'top-right', 'top', 'left', 'right'
    ];
    return positions[index % positions.length] || 'bottom';
  };

  // 芯片飞行动画
  const animateBet = (position: PlayerState['position']) => {
    const id = Math.random().toString(36).substr(2, 9);
    const coords = POSITION_COORDS[position];
    setFlyingChips(prev => [...prev, { id, fromX: coords.x, fromY: coords.y }]);
    
    setTimeout(() => {
      setFlyingChips(prev => prev.filter(c => c.id !== id));
    }, 1000);
  };

  // 添加到底池（带动画）
  const addToPot = (amount: number, sourcePosition?: PlayerState['position']) => {
    if (sourcePosition) {
      animateBet(sourcePosition);
    } else {
      // 模拟机器人下注动画
      legacyPlayers.forEach(p => {
        if (p.isActive && p.id !== 0) {
          setTimeout(() => animateBet(p.position), Math.random() * 500);
        }
      });
    }
    
    // 更新实际底池
    setTimeout(() => {
      setPot(prev => prev + amount);
    }, 500);
  };

  // 游戏控制函数
  const startNewHand = useCallback(() => {
    console.log('Starting new hand...');
    
    // 重置本地展示状态，手牌以适配器状态为准
    const newDeck = createDeck();
    setDeck(newDeck);
    setCommunityCards([]);
    setWinnerId(null);
    setHandResults([]);
    
    // 启动新游戏逻辑
    const success = gameAdapter.startGame();
    console.log('Game start result:', success);
    
    if (success) {
      // 添加盲注动画
      setTimeout(() => addToPot(15), 500);
      // 更新底池显示
      setPot(15);
    }
  }, [gameAdapter]);

  const handleFold = useCallback(() => {
    if (!isMyTurn) return;
    console.log('Player folding...');
    const success = gameAdapter.playerAction('fold');
    console.log('Fold result:', success);
  }, [gameAdapter, isMyTurn]);

  const handleCheck = useCallback(() => {
    if (!isMyTurn) return;
    console.log('Player checking...');
    const success = gameAdapter.playerAction('check');
    console.log('Check result:', success);
  }, [gameAdapter, isMyTurn]);

  const handleCall = useCallback(() => {
    if (!isMyTurn) return;
    console.log('Player calling...');
    const success = gameAdapter.playerAction('call');
    console.log('Call result:', success);
    
    if (success) {
      addToPot(gameState.currentBet, 'bottom');
    }
  }, [addToPot, gameAdapter, gameState.currentBet, isMyTurn]);

  const handleRaise = useCallback((amount: number) => {
    if (!isMyTurn) return;
    console.log('Player raising:', amount);
    const success = gameAdapter.playerAction('raise', amount);
    console.log('Raise result:', success);
    
    if (success) {
      addToPot(amount, 'bottom');
    }
  }, [addToPot, gameAdapter, isMyTurn]);

  // 阶段转换处理
  useEffect(() => {
    const stage = gameState.stage;
    
    if (stage === 'flop' && communityCards.length === 0) {
      const currentDeck = [...deck];
      currentDeck.pop(); // 烧牌
      const flop = [currentDeck.pop()!, currentDeck.pop()!, currentDeck.pop()!];
      setCommunityCards(flop);
      setDeck(currentDeck);
      addToPot(50);
    } else if (stage === 'turn' && communityCards.length === 3) {
      const currentDeck = [...deck];
      currentDeck.pop();
      const turn = currentDeck.pop()!;
      setCommunityCards([...communityCards, turn]);
      setDeck(currentDeck);
      addToPot(100);
    } else if (stage === 'river' && communityCards.length === 4) {
      const currentDeck = [...deck];
      currentDeck.pop();
      const river = currentDeck.pop()!;
      setCommunityCards([...communityCards, river]);
      setDeck(currentDeck);
      addToPot(200);
    } else if (stage === 'showdown') {
      // 摊牌逻辑
      const activePlayers = legacyPlayers.filter(p => p.isActive);
      const results = evaluateWinner(activePlayers, communityCards);
      setHandResults(results);
      
      const winners = results.filter(r => r.isWinner);
      if (winners.length > 0) {
        setWinnerId(winners[0].playerId);
      }
      
      addToPot(300);
    }
  }, [gameState.stage, communityCards, deck, legacyPlayers]);

  // 渲染逻辑保持不变，只是数据源改为混合模式
  return (
    <div className="w-full h-screen bg-slate-900 flex items-center justify-center overflow-hidden p-2 md:p-8">
      {/* 游戏包装器 */}
      <div className="relative w-full max-w-6xl aspect-[16/9] flex items-center justify-center">
        {/* 桌子背景 */}
        <div className="absolute inset-4 md:inset-12 bg-[#35654d] rounded-[60px] md:rounded-[150px] border-[12px] md:border-[20px] border-[#4a3c31] shadow-[inset_0_0_50px_rgba(0,0,0,0.6),0_20px_50px_rgba(0,0,0,0.5)]">
          {/* 纹理效果 */}
          <div className="absolute inset-0 opacity-20 pointer-events-none rounded-[40px] md:rounded-[130px]" 
              style={{ backgroundImage: 'radial-gradient(white 1px, transparent 1px)', backgroundSize: '20px 20px' }} 
          />
          
          {/* Logo */}
          <div className="absolute top-1/4 left-1/2 -translate-x-1/2 opacity-10 text-white font-serif text-4xl md:text-6xl font-bold select-none pointer-events-none whitespace-nowrap">
            TEXAS HOLD'EM
          </div>

          {/* 中央区域：底池和公共牌 */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full flex flex-col items-center gap-6 md:gap-8 z-10">
            {/* 底池计数器 */}
            <div className="bg-black/40 px-6 py-2 rounded-full border border-yellow-500/30 backdrop-blur-md z-20">
              <div className="text-yellow-400 font-bold text-lg md:text-xl flex items-center gap-2">
                <span>Pot:</span>
                <span>${gameState.pot || 0}</span>
              </div>
            </div>

            {/* 公共牌 */}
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
              
              {/* 占位符 */}
              {Array.from({ length: 5 - communityCards.length }).map((_, i) => (
                  <div key={`placeholder-${i}`} className="w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-white/10 bg-black/10" />
              ))}
            </div>
          </div>

          {/* 飞行筹码动画层 */}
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

        {/* 玩家 - 相对于游戏包装器定位 */}
        {legacyPlayers.map(player => (
            <div key={player.id} className={clsx(
                "absolute z-20 transition-all duration-500",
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
                    isActive={player.isActive}
                    isCurrentTurn={player.id === gameState.players[gameState.currentPlayerIndex]?.id && gameState.stage !== 'showdown' && gameState.stage !== 'idle'}
                    isWinner={handResults.find(r => r.playerId === player.id)?.isWinner}
                    handDescription={handResults.find(r => r.playerId === player.id)?.handName}
                    isMe={player.position === 'bottom'}
                    isDealer={player.isDealer || false}
                />
            </div>
        ))}

        {/* 游戏信息/获胜者覆盖层 */}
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
                            {legacyPlayers.find(p => p.id === winnerId)?.name} Wins!
                        </div>
                        <div className="text-xs text-yellow-200/80 font-semibold whitespace-nowrap">
                            {handResults.find(r => r.playerId === winnerId)?.description}
                        </div>
                    </div>
                </div>

                <div className="h-8 w-px bg-white/20" />

                <div className="text-sm text-gray-400 whitespace-nowrap">
                    Pot: <span className="text-white font-bold">${gameState.pot || 0}</span>
                </div>

                <button 
                    onClick={startNewHand}
                    className="ml-2 px-5 py-2 bg-yellow-500 text-black text-sm font-bold rounded-full hover:bg-yellow-400 transition-colors whitespace-nowrap"
                >
                    Play Again
                </button>
            </motion.div>
        )}

        {/* 开始按钮覆盖层 */}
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

      {/* 控制面板固定在屏幕底部 */}
      {gameState.stage !== 'idle' && gameState.stage !== 'showdown' && (
          <div className="fixed bottom-4 md:bottom-8 z-40">
              <Controls 
                onFold={handleFold}
                onCall={handleCall}
                onRaise={handleRaise}
                currentBet={gameState.currentBet || 20}
                playerChips={legacyPlayers[0]?.chips || 1000}
                potSize={gameState.pot || 0}
                disabled={!isMyTurn}
              />
          </div>
      )}
    </div>
  );
};
