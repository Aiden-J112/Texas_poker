import type { AIAction, AIActionDecision, TalibusDecision, TalibusSearchMetadata } from './AIDecisionService';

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

  const rejectedSearch: TalibusSearchMetadata | undefined = proposed?.search && {
    ...proposed.search,
    status: 'failed',
    reason: 'engine-rejected',
    changed: false
  };
  const searchMetadata = rejectedSearch ? { search: rejectedSearch } : {};

  // 真实牌桌拒绝搜索改选时，先退回同一回合原模型抽出的动作；
  // 只有原动作也无法提交时，才降级到 Jax／安全动作。
  if (proposed?.source === 'talibus' && proposed.search?.changed) {
    const original = proposed.search.original;
    if ((original.action !== proposed.action || original.amount !== proposed.amount)
      && execute(original.action, original.amount)) {
      return {
        ...proposed,
        action: original.action,
        amount: original.amount,
        ...searchMetadata
      };
    }
  }

  if (proposed?.source === 'talibus') {
    const jax = tryBotDecision(decideJax);
    if (jax && execute(jax.action, jax.amount)) {
      return {
        action: jax.action,
        amount: jax.amount,
        source: 'jax-fallback',
        reason: 'engine-rejected',
        durationMs: performance.now() - startedAt,
        ...searchMetadata,
        insights: jax.insights,
        reasoning: jax.reasoning,
        confidence: jax.confidence
      };
    }
  }

  const action = safeBotAction(validActions);
  if (!execute(action, 0)) return undefined;
  const reason = !proposed ? 'decision-error' : proposed.source === 'talibus' ? 'engine-rejected' : proposed.reason;
  return { action, amount: 0, source: 'safe-fallback', reason, durationMs: performance.now() - startedAt, ...searchMetadata };
}
