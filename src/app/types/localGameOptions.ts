import type { GameStateSnapshot } from './gameTypes';
import type { AIDecisionServiceOptions, TalibusDecisionOptions } from '../ai/engine/AIDecisionService';

/** Local startup dependencies; these options are never read from remote messages. */
export interface LocalGameOptions {
  initialChips?: readonly number[];
  stageTransitionDelayMs?: number;
  talibus?: Omit<TalibusDecisionOptions, 'signal'>;
  onJaxRangeDecision?: AIDecisionServiceOptions['onJaxRangeDecision'];
  decideBotAction?: (
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: readonly string[]
  ) => { action: 'fold' | 'check' | 'call' | 'raise'; amount?: number };
}
