import type { GameStateManager } from '../../services/GameStateManager';

type PotLayer = ReturnType<GameStateManager['getPotBreakdown']>[number];

interface TablePotProps {
  total: number;
  layers?: readonly PotLayer[];
  players: ReadonlyArray<{ id: number; chips: number; isActive: boolean }>;
}

function getFormedPotAmounts(layers: readonly PotLayer[], players: TablePotProps['players']) {
  const allInIds = new Set(players.filter(player => player.isActive && player.chips === 0).map(player => player.id));
  if (allInIds.size === 0) return [];

  const amounts: number[] = [];
  let amount = 0;
  // Settlement layers include every contribution level. The live display
  // groups matched layers until a player who is all-in stops being eligible.
  const matchedLayers = layers.filter(layer => !layer.isUncalled);
  for (const [index, layer] of matchedLayers.entries()) {
    amount += layer.amount;
    const nextLayer = matchedLayers[index + 1];
    if (!nextLayer || layer.eligiblePlayerIds.some(id => allInIds.has(id) && !nextLayer.eligiblePlayerIds.includes(id))) {
      amounts.push(amount);
      amount = 0;
    }
  }
  return amounts;
}

export function TablePot({ total, layers = [], players }: TablePotProps) {
  const amounts = getFormedPotAmounts(layers, players);

  return (
    <div data-chip-pot className="bg-black/40 px-6 py-2 rounded-full border border-yellow-500/30 backdrop-blur-md z-20 max-w-full">
      <div className="text-yellow-400 font-bold text-lg md:text-xl flex justify-center items-center gap-2">
        <span>Pot:</span>
        <span>${total}</span>
      </div>
      {amounts.length > 1 && (
        <ul aria-label="已形成底池" className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-sm text-yellow-100">
          {amounts.map((amount, index) => (
            <li key={index} className="whitespace-nowrap">{index === 0 ? 'Main Pot' : `Side Pot ${index}`}: ${amount}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
