import React from 'react';
import { Card } from './Card';
import { Card as CardType } from './utils';
import { User, Coins, Star } from 'lucide-react';
import { motion } from 'motion/react';
import { clsx } from 'clsx';
import { getBotProfileLabel, type BotProfileId } from '../../ai/config/aiProfiles';

interface PlayerProps {
  name: string;
  chips: number;
  cards: CardType[];
  chipsInPot?: number;
  isCurrentTurn?: boolean;
  isMe?: boolean;
  isActive?: boolean;
  isSittingOut?: boolean;
  isDeparted?: boolean;
  isDisconnected?: boolean;
  isWinner?: boolean;
  showCards?: boolean;
  handDescription?: string;
  isDealer?: boolean; // 新增：庄家标记
  gameStage?: string; // 新增：游戏阶段
  botProfile?: BotProfileId;
  /** 该 AI 座位是否开启对手记忆（只有 Talibus+ 座位可能为 true）。 */
  memoryEnabled?: boolean;
}

export const Player: React.FC<PlayerProps> = ({ 
  name, 
  chips, 
  cards, 
  chipsInPot = 0,
  isCurrentTurn, 
  isMe = false,
  isActive = true,
  isSittingOut = false,
  isDeparted = false,
  isDisconnected = false,
  isWinner,
  showCards,
  handDescription,
  isDealer = false,
  gameStage,
  botProfile,
  memoryEnabled = false
}) => {
  const shouldShowBacks = !isSittingOut && (!(isDeparted || isDisconnected) || isActive) && !isMe && gameStage && gameStage !== 'idle';
  const missingCardCount = Math.max(0, 2 - cards.length);

  return (
    <div role="group" data-is-me={isMe} aria-label={`${name}，筹码 ${chips}${botProfile ? `，档位 ${getBotProfileLabel(botProfile)}` : ''}${memoryEnabled ? '，对手记忆开启' : ''}${isCurrentTurn ? '，当前行动者' : ''}`} className={clsx("poker-player flex flex-col items-center gap-2 transition-all duration-300", !isActive && "opacity-50 grayscale")}>
      
      {/* Cards */}
      <div className="poker-player-cards flex -space-x-4 mb-2">
        {cards.map((card, index) => (
          <motion.div
            key={`${card.id}-${index}`} // 使用卡片ID确保唯一性
            initial={{ y: -20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ delay: index * 0.1 }}
          >
            <Card card={card} hidden={!isMe && !(showCards ?? isWinner)} />
          </motion.div>
        ))}
        {missingCardCount > 0 && shouldShowBacks && (
          Array.from({ length: missingCardCount }).map((_, index) => (
            <Card key={`back-${index}`} />
          ))
        )}
        {missingCardCount > 0 && !shouldShowBacks && !isSittingOut && (
           <>
            <div className="poker-card-placeholder w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-dashed border-white/20" />
            <div className="poker-card-placeholder w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 border-dashed border-white/20 -ml-4" />
           </>
        )}
      </div>

      {isSittingOut && <div className="text-xs text-amber-200" role="status">筹码已用完 · 留座观看</div>}
      {isDeparted && <div className="text-xs text-slate-300" role="status">已离桌</div>}
      {isDisconnected && <div className="text-xs text-amber-200" role="status">掉线 · 保留座位</div>}

      {/* Avatar & Info */}
      <div className={clsx(
        "poker-player-info relative flex items-center gap-2 px-4 py-2 rounded-full border-2 bg-slate-900/80 backdrop-blur-sm shadow-xl min-w-[140px]",
        isCurrentTurn ? "border-yellow-400 shadow-[0_0_15px_rgba(250,204,21,0.5)]" : "border-slate-700",
        isWinner ? "border-green-500 shadow-[0_0_20px_rgba(34,197,94,0.6)]" : ""
      )}>
        {/* 庄家按钮 */}
        {isDealer && (
          <motion.div
            initial={{ scale: 0, rotate: -180 }}
            animate={{ scale: 1, rotate: 0 }}
            className="absolute -top-2 -right-2 w-6 h-6 bg-yellow-400 rounded-full flex items-center justify-center shadow-lg border-2 border-yellow-600"
          >
            <Star className="w-3 h-3 text-yellow-800 fill-current" />
          </motion.div>
        )}
        
        <div className="poker-player-avatar w-8 h-8 rounded-full bg-slate-700 flex items-center justify-center overflow-hidden border border-slate-600 shrink-0">
            <User className="text-slate-400 w-5 h-5" />
        </div>
        <div className="poker-player-info-text flex flex-col overflow-hidden">
            <span className="poker-player-name text-white text-xs font-bold leading-none">{name}</span>
            {botProfile && (
              <span className="mt-0.5 self-start rounded bg-slate-700/80 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-slate-200">
                {getBotProfileLabel(botProfile)}
              </span>
            )}
            {memoryEnabled && (
              <span
                data-testid="seat-memory-badge"
                className="mt-0.5 self-start rounded bg-emerald-600/80 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-emerald-50"
              >
                对手记忆
              </span>
            )}
            <div className="flex items-center gap-1 text-yellow-400 text-xs">
                <Coins className="w-3 h-3 shrink-0" />
                <span>${chips}</span>
            </div>
        </div>
      </div>

      <div className="px-3 py-1 rounded-full border border-blue-400/40 bg-blue-500/15 text-[11px] font-semibold text-blue-200">
        Bet: ${chipsInPot}
      </div>

      {/* Hand Result Description */}
      {handDescription && (
        <motion.div 
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className={clsx(
                "poker-player-description px-3 py-1 rounded-md text-xs font-bold shadow-lg border",
                isWinner 
                    ? "bg-yellow-500 text-black border-yellow-300" 
                    : "bg-slate-800 text-slate-300 border-slate-600"
            )}
        >
            {handDescription}
        </motion.div>
      )}
    </div>
  );
};
