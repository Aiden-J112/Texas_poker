import type { AIAction, AIActionDecision, TalibusDecision } from './AIDecisionService';

export function safeBotAction(validActions: readonly string[]): AIAction {
  if (validActions.includes('check')) return 'check';
  return validActions.includes('call') ? 'call' : 'fold';
}

export function tryBotDecision<T>(decide: () => T): T | null {
  try {
    return decide();
  } catch {
    return null;
  }
}

export function applyTalibusAction(
  proposed: TalibusDecision | null,
  validActions: readonly string[],
  execute: (action: AIAction, amount: number) => boolean,
  decideJax: () => AIActionDecision,
  startedAt: number
): TalibusDecision | undefined {
  if (proposed && execute(proposed.action, proposed.amount)) return proposed;

  if (proposed?.source === 'talibus') {
    const jax = tryBotDecision(decideJax);
    if (jax && execute(jax.action, jax.amount)) {
      return {
        action: jax.action,
        amount: jax.amount,
        source: 'jax-fallback',
        reason: 'engine-rejected',
        durationMs: performance.now() - startedAt,
        insights: jax.insights,
        reasoning: jax.reasoning,
        confidence: jax.confidence
      };
    }
  }

  const action = safeBotAction(validActions);
  if (!execute(action, 0)) return undefined;
  const reason = !proposed ? 'decision-error' : proposed.source === 'talibus' ? 'engine-rejected' : proposed.reason;
  return { action, amount: 0, source: 'safe-fallback', reason, durationMs: performance.now() - startedAt };
}
