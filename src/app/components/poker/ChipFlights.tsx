import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Coins } from 'lucide-react';
import collisionSound from './chip-collision.wav';

type Contribution = { playerId: number; amount: number };
type ChipFlight = { id: number; playerId: number };

export function useChipFlights() {
  const [flights, setFlights] = useState<ChipFlight[]>([]);
  const cursor = useRef<{ hand: number; index: number } | null>(null);
  const nextId = useRef(0);
  const audio = useRef<{ context: AudioContext; buffer: AudioBuffer | null } | null>(null);

  useEffect(() => {
    let disposed = false;
    const unlock = () => {
      try {
        if (!audio.current) {
          const sound = { context: new AudioContext(), buffer: null as AudioBuffer | null };
          audio.current = sound;
          void fetch(collisionSound)
            .then(response => response.arrayBuffer())
            .then(bytes => sound.context.decodeAudioData(bytes))
            .then(buffer => { if (!disposed) sound.buffer = buffer; })
            .catch(() => {});
        }
        if (audio.current.context.state !== 'running') {
          void audio.current.context.resume().catch(() => {});
        }
      } catch {
        // Audio can be unavailable or blocked in a browser or WebView.
      }
    };
    window.addEventListener('pointerup', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      disposed = true;
      window.removeEventListener('pointerup', unlock);
      window.removeEventListener('keydown', unlock);
      const sound = audio.current;
      audio.current = null;
      void sound?.context.close().catch(() => {});
    };
  }, []);

  const reset = useCallback(() => {
    cursor.current = null;
    setFlights([]);
  }, []);

  const observe = useCallback((hand: number, index: number, action?: Contribution) => {
    const previous = cursor.current;
    if (previous && (hand < previous.hand || (hand === previous.hand && index <= previous.index))) return;
    cursor.current = { hand, index };
    // The first snapshot on a new connection establishes a baseline. Only live
    // advances after that can produce a flight.
    if (!previous || !action || action.amount <= 0) return;
    const flight = { id: nextId.current++, playerId: action.playerId };
    setFlights(current => [...current, flight]);
    const sound = audio.current;
    if (sound?.buffer && sound.context.state === 'running') {
      try {
        const source = sound.context.createBufferSource();
        source.buffer = sound.buffer;
        source.connect(sound.context.destination);
        source.start(sound.context.currentTime + 0.28);
      } catch {
        // Audio feedback must never interrupt a hand.
      }
    }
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

    setPositions(current => {
      const next: Record<number, CSSProperties> = {};
      for (const flight of flights) {
        const seat = table.querySelector(`[data-chip-seat="${flight.playerId}"]`)?.getBoundingClientRect();
        if (!seat) continue;
        next[flight.id] = current[flight.id] ?? {
          '--chip-from-x': `${centerX(seat)}%`,
          '--chip-from-y': `${centerY(seat)}%`,
          '--chip-to-x': `${centerX(pot)}%`,
          '--chip-to-y': `${centerY(pot)}%`
        } as CSSProperties;
      }
      return next;
    });
    for (const flight of flights) {
      if (!table.querySelector(`[data-chip-seat="${flight.playerId}"]`)) remove(flight.id);
    }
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
