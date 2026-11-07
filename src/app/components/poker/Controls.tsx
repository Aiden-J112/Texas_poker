
import React, { useState, useEffect } from 'react';
import { clsx } from 'clsx';
import * as Slider from '@radix-ui/react-slider';

interface ControlsProps {
  onFold: () => void;
  onCheck: () => void;
  onCall: () => void;
  onRaise: (amount: number) => void;
  callAmount: number;
  currentBet: number;
  minRaiseSize: number;
  bigBlind: number;
  gameStage: 'idle' | 'pre-flop' | 'flop' | 'turn' | 'river' | 'showdown';
  playerChips: number;
  potSize: number;
  disabled?: boolean;
  validActions?: readonly string[];
}

export const Controls: React.FC<ControlsProps> = ({ 
  onFold, 
  onCheck,
  onCall, 
  onRaise, 
  callAmount,
  currentBet, 
  minRaiseSize,
  bigBlind,
  gameStage,
  playerChips,
  potSize,
  disabled,
  validActions
}) => {
  const normalizedMinRaise = Math.max(1, minRaiseSize);
  const maxRaiseSize = Math.max(0, playerChips - callAmount);
  // Ensure we don't exceed player chips (allow short all-in below min)
  const safeMinRaise = Math.min(normalizedMinRaise, maxRaiseSize);
  const allows = (action: string) => !disabled && (!validActions || validActions.includes(action));
  const canRaise = allows('raise') && maxRaiseSize > 0;
  
  const [raiseAmount, setRaiseAmount] = useState(safeMinRaise);

  useEffect(() => {
      // Reset raise amount to min when turn changes or betting resets
      setRaiseAmount(safeMinRaise);
  }, [currentBet, safeMinRaise]);

  const handleSliderChange = (value: number[]) => {
      setRaiseAmount(value[0]);
  };

  const setPercentage = (percent: number) => {
      const amount = Math.floor(potSize * percent);
      // Clamp between min and max
      const clamped = Math.max(safeMinRaise, Math.min(amount, maxRaiseSize));
      setRaiseAmount(clamped);
  };

  const handleAllIn = () => {
      setRaiseAmount(maxRaiseSize);
  };

  const isCheckAction = callAmount <= 0;
  const isBetAction = currentBet <= 0;
  const isPreflop = gameStage === 'pre-flop';
  const targetThreeBbTotal = bigBlind * 3;
  const targetThreeBbRaise = targetThreeBbTotal - currentBet;
  const canQuickThreeBb = isPreflop
    && bigBlind > 0
    && targetThreeBbRaise >= normalizedMinRaise
    && targetThreeBbRaise <= maxRaiseSize;
  const actionContribution = Math.min(
    playerChips,
    isBetAction ? raiseAmount : callAmount + raiseAmount
  );
  const actualCallAmount = Math.min(callAmount, playerChips);

  const handleThreeBb = () => {
      if (!canQuickThreeBb) return;
      setRaiseAmount(targetThreeBbRaise);
  };

  return (
    <div className={clsx(
      "poker-controls flex items-center gap-2 md:gap-4 p-3 md:p-4 bg-slate-900/90 backdrop-blur rounded-xl border border-slate-700 shadow-2xl transition-opacity",
      disabled && "opacity-50 pointer-events-none"
    )}>
      <button 
        onClick={onFold}
        disabled={!allows('fold')}
        className="px-4 md:px-6 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-lg shadow-lg active:scale-95 transition-all text-sm md:text-base"
      >
        Fold
      </button>
      <button 
        onClick={isCheckAction ? onCheck : onCall}
        disabled={!allows(isCheckAction ? 'check' : 'call')}
        className="px-4 md:px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg shadow-lg active:scale-95 transition-all text-sm md:text-base"
      >
        {isCheckAction ? 'Check' : `Call ${actualCallAmount}${actualCallAmount < callAmount ? ' (All-in)' : ''}`}
      </button>
      
      {canRaise && <>
      {/* Divider */}
      <div className="poker-controls-divider w-px h-10 bg-slate-700 mx-1 md:mx-2"></div>

      {/* Bet / Raise Controls */}
      <div className="poker-raise-controls flex items-center gap-3 md:gap-4">
          <div className="poker-raise-input flex flex-col w-40 md:w-64 gap-2">
            <div className="flex justify-between items-center text-xs font-medium text-slate-300">
               <div className="flex gap-1">
                 {canQuickThreeBb && (
                   <button 
                      onClick={handleThreeBb} 
                      className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-600 transition-colors"
                   >
                      3BB
                   </button>
                 )}
                 <button 
                    onClick={() => setPercentage(0.5)} 
                    className="px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-600 transition-colors"
                 >
                    1/2 Pot
                 </button>
                 <button 
                    onClick={handleAllIn} 
                    className="px-1.5 py-0.5 bg-red-900/50 hover:bg-red-900/80 text-red-200 rounded border border-red-800/50 transition-colors"
                 >
                    All In
                 </button>
               </div>
               <span className="text-green-400 font-bold whitespace-nowrap">
                 本次投入 ${actionContribution}
               </span>
            </div>
            
            <Slider.Root 
                aria-label="加注增量"
                className="relative flex items-center select-none touch-none w-full h-4"
                value={[raiseAmount]}
                max={maxRaiseSize}
                min={safeMinRaise}
                step={10}
                onValueChange={handleSliderChange}
            >
                <Slider.Track className="bg-slate-700 relative grow rounded-full h-[3px]">
                    <Slider.Range className="absolute bg-green-500 rounded-full h-full" />
                </Slider.Track>
                <Slider.Thumb className="block w-4 h-4 bg-white shadow-[0_2px_10px] shadow-black/50 rounded-full hover:bg-green-50 focus:outline-none focus:ring-2 focus:ring-green-500 transition-transform active:scale-110" />
            </Slider.Root>
          </div>

          <button 
            onClick={() => onRaise(raiseAmount)}
            className="px-4 md:px-6 py-2 bg-green-600 hover:bg-green-700 text-white font-bold rounded-lg shadow-lg active:scale-95 transition-all text-sm md:text-base whitespace-nowrap"
          >
            {isBetAction ? 'Bet' : 'Raise'}
          </button>
      </div>
      </>}
    </div>
  );
};
