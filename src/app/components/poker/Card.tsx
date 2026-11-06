import React from 'react';
import { motion } from 'motion/react';
import { Card as CardType } from './utils';
import { clsx } from 'clsx';

interface CardProps {
  card?: CardType; // If undefined, it's face down
  hidden?: boolean;
  className?: string;
}

const suitSymbols: Record<string, string> = {
  hearts: '♥',
  diamonds: '♦',
  clubs: '♣',
  spades: '♠'
};

const suitColors: Record<string, string> = {
  hearts: 'text-red-500',
  diamonds: 'text-red-500',
  clubs: 'text-gray-900',
  spades: 'text-gray-900'
};

export const Card: React.FC<CardProps> = ({ card, hidden = false, className }) => {
  const isFaceUp = card && !hidden;

  return (
    <motion.div
      role="img"
      aria-label={isFaceUp ? `${card.rank} ${suitSymbols[card.suit]}` : '牌背'}
      layout
      initial={{ scale: 0.8, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      className={clsx(
        'poker-card relative w-16 h-24 md:w-20 md:h-28 rounded-lg border-2 shadow-md flex items-center justify-center select-none bg-white',
        !isFaceUp && 'bg-blue-800 border-white',
        className
      )}
    >
      {isFaceUp ? (
        <div className={clsx('flex flex-col items-center justify-between w-full h-full p-1 md:p-1.5', suitColors[card.suit])}>
          <div className="poker-card-corner self-start text-xs md:text-sm font-bold leading-none flex flex-col items-center">
            <span>{card.rank}</span>
            <div className="text-[10px] md:text-xs leading-none">{suitSymbols[card.suit]}</div>
          </div>
          <div className="poker-card-symbol text-xl md:text-3xl">{suitSymbols[card.suit]}</div>
          <div className="poker-card-corner-bottom self-end text-xs md:text-sm font-bold leading-none rotate-180 flex flex-col items-center">
            <span>{card.rank}</span>
            <div className="text-[10px] md:text-xs leading-none">{suitSymbols[card.suit]}</div>
          </div>
        </div>
      ) : (
        <div className="w-full h-full bg-blue-700 rounded-md m-1 opacity-80 bg-[radial-gradient(#fff_1px,transparent_1px)] [background-size:4px_4px]" />
      )}
    </motion.div>
  );
};
