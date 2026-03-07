import { GameStateSnapshot } from '../../types/gameTypes';
import { AIConfig, defaultConfig } from '../config/aiConfig';
import { AIDecision, AIManager } from './AIManager';
import { AIStateMapper } from './AIStateMapper';

export type AIAction = 'fold' | 'check' | 'call' | 'raise';

export interface AIActionDecision {
  action: AIAction;
  amount: number;
  confidence: number;
  reasoning: string;
}

export class AIDecisionService {
  private readonly mapper = new AIStateMapper();
  private readonly manager: AIManager;
  private readonly humanPlayerId: number;

  constructor(config: AIConfig = defaultConfig, humanPlayerId: number = 0) {
    this.manager = new AIManager(config);
    this.humanPlayerId = humanPlayerId;
  }

  public decideAction(
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[]
  ): AIActionDecision {
    const aiState = this.mapper.mapSnapshot(snapshot, this.humanPlayerId);
    const aiPlayer = aiState.players.find(player => player.id === playerId);
    if (!aiPlayer) {
      return { action: 'check', amount: 0, confidence: 0, reasoning: 'Missing player state.' };
    }

    const raw = this.manager.chooseAction(aiPlayer, aiState);
    return this.normalizeDecision(raw, snapshot, playerId, validActions);
  }

  private normalizeDecision(
    raw: AIDecision,
    snapshot: GameStateSnapshot,
    playerId: number,
    validActions: string[]
  ): AIActionDecision {
    const player = snapshot.players.find(item => item.id === playerId);
    if (!player) {
      return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }

    const callAmount = Math.max(0, snapshot.currentBet - player.chipsInPot);
    const supportsRaise = validActions.includes('raise') || validActions.includes('bet');
    const supportsCall = validActions.includes('call');
    const supportsCheck = validActions.includes('check');
    const supportsFold = validActions.includes('fold');

    if (raw.action === 'raise' || raw.action === 'bet') {
      if (!supportsRaise) {
        return this.fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw);
      }

      const minRaise = Math.max(snapshot.blinds.big, snapshot.currentBet || snapshot.blinds.big);
      const maxRaise = Math.max(0, player.chips - callAmount);
      const requestedRaise = Math.max(minRaise, Math.floor(raw.amount || minRaise));
      const raiseAmount = Math.min(requestedRaise, maxRaise);

      if (raiseAmount > 0) {
        return {
          action: 'raise',
          amount: raiseAmount,
          confidence: raw.confidence,
          reasoning: raw.reasoning
        };
      }
    }

    if (raw.action === 'call' && supportsCall) {
      return { action: 'call', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }

    if (raw.action === 'check' && supportsCheck) {
      return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }

    if (raw.action === 'fold' && supportsFold) {
      return { action: 'fold', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }

    return this.fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw);
  }

  private fallbackForUnavailableAction(
    supportsCall: boolean,
    supportsCheck: boolean,
    supportsFold: boolean,
    raw: AIDecision
  ): AIActionDecision {
    if (supportsCall) {
      return { action: 'call', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }
    if (supportsCheck) {
      return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }
    if (supportsFold) {
      return { action: 'fold', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
    }
    return { action: 'check', amount: 0, confidence: raw.confidence, reasoning: raw.reasoning };
  }
}

