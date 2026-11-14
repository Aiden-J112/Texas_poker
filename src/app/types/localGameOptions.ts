import type { GameStateSnapshot } from './gameTypes';
import type { AIDecisionServiceOptions, TalibusDecisionOptions } from '../ai/engine/AIDecisionService';
import type { TalibusSearchConfig } from '../ai/talibus/search';

/** Local startup dependencies; these options are never read from remote messages. */
export interface LocalGameOptions {
  initialChips?: readonly number[];
  stageTransitionDelayMs?: number;
  talibus?: Omit<TalibusDecisionOptions, 'signal'>;
  /** Optional Talibus+ search tuning used by local play and adapter tests. */
  talibusSearch?: Partial<TalibusSearchConfig>;
  onJaxRangeDecision?: AIDecisionServiceOptions['onJaxRangeDecision'];
  decideBotAction?: (
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: readonly string[]
  ) => { action: 'fold' | 'check' | 'call' | 'raise'; amount?: number };
}
