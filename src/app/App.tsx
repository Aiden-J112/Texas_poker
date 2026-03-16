
import { IntegratedPokerGame } from "@/app/components/poker/IntegratedPokerGame";
import { SoloPokerGame } from "@/app/components/poker/SoloPokerGame";

export default function App() {
  const mode = import.meta.env.VITE_GAME_MODE || 'online';
  const isSolo = mode === 'solo' || mode === 'offline' || mode === 'local';

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      {isSolo ? <SoloPokerGame /> : <IntegratedPokerGame />}
    </div>
  );
}
