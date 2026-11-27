import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Coins } from 'lucide-react';
import { playChipSound } from './chipSound';

type Contribution = { playerId: number; amount: number };
type ChipFlight = { id: number; playerId: number };

export function useChipFlights() {
  const [flights, setFlights] = useState<ChipFlight[]>([]);
  const cursor = useRef<{ hand: number; index: number } | null>(null);
  const nextId = useRef(0);
  const generation = useRef(0);

  useEffect(() => () => { generation.current++; }, []);

  const reset = useCallback(() => {
    generation.current++;
    cursor.current = null;
    setFlights([]);
  }, []);

  const observe = useCallback((hand: number, index: number, action?: Contribution, bigBlind = 0) => {
    const previous = cursor.current;
    if (previous && (hand < previous.hand || (hand === previous.hand && index <= previous.index))) return;
    cursor.current = { hand, index };
    // The first snapshot on a new connection establishes a baseline. Only live
    // advances after that can produce a flight.
    if (!previous || !action || action.amount <= 0) return;
    const flight = { id: nextId.current++, playerId: action.playerId };
    setFlights(current => [...current, flight]);
    const generationAtAction = generation.current;
    // 投入越多击数越多：档位按本次增量与大盲换算，见 chipSoundTier.ts。
    playChipSound(action.amount, bigBlind, () => generation.current === generationAtAction);
  }, []);

  const remove = useCallback((id: number) => {
    setFlights(current => current.filter(flight => flight.id !== id));
  }, []);

  return { flights, observe, reset, remove };
}

export function ChipFlights({ flights, remove }: { flights: ChipFlight[]; remove: (id: number) => void }) {
  const layer = useRef<HTMLDivElement>(null);
  const [positions, setPositions] = useState<Record<number, CSSProperties>>({});

  useEffect(() => {
    const table = layer.current?.parentElement;
    if (!table || flights.length === 0) return;
    const bounds = table.getBoundingClientRect();
    const pot = table.querySelector('[data-chip-pot]')?.getBoundingClientRect();
    if (!pot || bounds.width === 0 || bounds.height === 0) return;

    const centerX = (rect: DOMRect) => (rect.left + rect.width / 2 - bounds.left) / bounds.width * 100;
    const centerY = (rect: DOMRect) => (rect.top + rect.height / 2 - bounds.top) / bounds.height * 100;

    const measured = new Map<number, CSSProperties>();
    for (const flight of flights) {
      const seat = table.querySelector(`[data-chip-seat="${flight.playerId}"]`)?.getBoundingClientRect();
      if (!seat) {
        remove(flight.id);
        continue;
      }
      measured.set(flight.id, {
        '--chip-from-x': `${centerX(seat)}%`,
        '--chip-from-y': `${centerY(seat)}%`,
        '--chip-to-x': `${centerX(pot)}%`,
        '--chip-to-y': `${centerY(pot)}%`
      } as CSSProperties);
    }
    setPositions(current => Object.fromEntries(
      [...measured].map(([id, position]) => [id, current[id] ?? position])
    ));
  }, [flights, remove]);

  return (
    <div ref={layer} className="poker-chip-flights" aria-hidden="true">
      {flights.map(flight => positions[flight.id] && (
        <span
          key={flight.id}
          className="poker-chip-flight"
          data-chip-player={flight.playerId}
          style={positions[flight.id]}
          onAnimationEnd={() => remove(flight.id)}
        >
          <Coins size={13} />
        </span>
      ))}
    </div>
  );
}
