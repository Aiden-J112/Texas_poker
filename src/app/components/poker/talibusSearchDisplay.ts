import type { BotDecisionRecord } from '../../adapters/SimpleGameAdapter';
import type { TalibusSearchMetadata } from '../../ai/engine/AIDecisionService';
import { tierHasSearch } from '../../ai/config/aiProfiles';
import type { OpponentMemoryPhase } from '../../ai/learning/opponentMemory';
import type { MemoryPairSkipReason, TalibusMemoryPairReview } from '../../ai/talibus/memoryPairReview';
import type { TalibusMemoryStat, TalibusSearchReason } from '../../ai/talibus/search';

export type TalibusSearchBadgeTone = 'changed' | 'kept' | 'incomplete' | 'model-fallback';

export interface TalibusSearchBadge {
  tone: TalibusSearchBadgeTone;
  label: string;
}

export interface TalibusSearchFact {
  label: string;
  value: string;
}

/** 记忆归因徽标：区分「已参考记忆」「配对确认改选」「归因未确认」。 */
export type TalibusMemoryBadgeTone = 'memory-referenced' | 'memory-confirmed' | 'memory-pending';

export interface TalibusMemoryBadge {
  tone: TalibusMemoryBadgeTone;
  label: string;
}

/** 搜索未完成的原因文案；决策记录徽标与 AI 建议面板共用同一套说法。 */
export const SEARCH_REASON_LABELS: Record<TalibusSearchReason, string> = {
  timeout: '超时',
  'insufficient-samples': '样本不足',
  'unsupported-state': '局面无法还原',
  'decision-error': '决策异常',
  'engine-rejected': '引擎拒绝'
};

const MEMORY_PHASE_LABELS: Record<OpponentMemoryPhase, string> = {
  preflop: '翻前',
  postflop: '翻后'
};

const MEMORY_STAT_LABELS: Record<TalibusMemoryStat, string> = {
  fold: '弃牌倾向',
  aggression: '加注倾向'
};

const MEMORY_PAIR_REASON_LABELS: Record<MemoryPairSkipReason, string> = {
  budget: '预算不足',
  timeout: '配对超时',
  error: '配对异常',
  aborted: '已取消',
  'original-incomplete': '原搜索未完成',
  'memory-diverged': '记忆侧未复现实际出牌',
  'sample-diverged': '两侧模拟抽样不一致',
  'sample-missing': '两侧无对应模拟决策',
  'world-diverged': '两侧模拟发牌不一致'
};

export const ACTION_LABELS: Record<BotDecisionRecord['action'], string> = {
  fold: '弃牌',
  check: '过牌',
  call: '跟注',
  raise: '加注'
};

export const formatActionAmount = (action: BotDecisionRecord['action'], amount: number) =>
  (action === 'raise' || action === 'call') && amount > 0 ? ` $${amount}` : '';

const formatAction = (action: BotDecisionRecord['action'], amount: number) =>
  `${ACTION_LABELS[action]}${formatActionAmount(action, amount)}`;

/**
 * 带搜索档位（Xhigh/Max）的决策状态：优先看搜索元数据；搜索没跑起来时，
 * 若原模型也回退则标为模型回退。High 档记录没有搜索信息，不显示徽标。
 */
export const getTalibusSearchBadge = (
  record: Pick<BotDecisionRecord, 'botProfile' | 'source' | 'search'>
): TalibusSearchBadge | null => {
  const search = record.search;
  if (search) {
    if (search.status === 'changed') return { tone: 'changed', label: '搜索改选' };
    if (search.status === 'kept') return { tone: 'kept', label: '沿用原模型' };
    const reason = search.reason ? SEARCH_REASON_LABELS[search.reason] : null;
    return { tone: 'incomplete', label: reason ? `搜索未完成（${reason}）` : '搜索未完成' };
  }
  if (tierHasSearch(record.botProfile) && record.source !== 'model') {
    return { tone: 'model-fallback', label: '原模型回退' };
  }
  return null;
};

export const getTalibusSearchFacts = (search: TalibusSearchMetadata): TalibusSearchFact[] => {
  const facts: TalibusSearchFact[] = [
    { label: '原动作', value: formatAction(search.original.action, search.original.amount) },
    { label: '完成轮次', value: `${search.samples} 轮` },
    { label: '搜索耗时', value: `${Math.round(search.durationMs)} ms` }
  ];
  if (search.candidates?.length) {
    facts.push({
      label: '候选摘要',
      value: search.candidates
        .map(candidate => {
          const profit = candidate.averageProfit >= 0 ? `+${candidate.averageProfit.toFixed(1)}` : candidate.averageProfit.toFixed(1);
          return `${formatAction(candidate.action, candidate.amount)} ${profit}（${candidate.samples} 轮）`;
        })
        .join(' / ')
    });
  }
  return facts;
};

/** 把座位号解析成牌桌上的玩家名称；拿不到时退回 `Bot N`。 */
export type TalibusPlayerNameResolver = (playerId: number) => string | undefined;

const playerName = (resolveName: TalibusPlayerNameResolver | undefined, playerId: number): string =>
  resolveName?.(playerId) || `Bot ${playerId}`;

/**
 * 记忆参考事实：参考了哪些对手、哪些倾向、各有多少次观察。
 * 没有参考到任何记忆时返回空数组，保证原有三条搜索事实不变。
 */
export const getTalibusMemoryFacts = (
  search: TalibusSearchMetadata,
  resolveName?: TalibusPlayerNameResolver
): TalibusSearchFact[] => {
  const memory = search.memory;
  if (!memory || memory.adjustments <= 0) return [];

  const facts: TalibusSearchFact[] = [
    {
      label: '参考对手',
      value: memory.opponents.length
        ? memory.opponents.map(id => playerName(resolveName, id)).join('、')
        : '无'
    },
    {
      label: '模拟调整',
      // 只统计概率真的被改动的模拟行动：光有证据但分布没变不算参考。
      value: `${memory.adjustments} 次模拟行动的概率被记忆调整`
    }
  ];

  for (const reference of memory.references) {
    // 观察窗口有上限，机会次数更多时一并说明，避免把滑动窗口当成全部观察。
    const sampleText =
      reference.opportunities > reference.samples
        ? `${reference.samples} 次观察 / ${reference.opportunities} 次机会`
        : `${reference.samples} 次观察`;
    facts.push({
      label: `${playerName(resolveName, reference.playerId)} ${MEMORY_PHASE_LABELS[reference.phase]}${MEMORY_STAT_LABELS[reference.stat]}`,
      value: `${Math.round(reference.rate * 100)}%（${sampleText} · 强度 ${reference.strength.toFixed(2)}）`
    });
  }
  return facts;
};

/** 配对复核结论：只有两侧最终动作确实不同才写成「配对确认改选」。 */
export const getTalibusMemoryPairFact = (
  pair: TalibusMemoryPairReview | undefined
): TalibusSearchFact | null => {
  if (!pair) return null;
  if (pair.status === 'confirmed' && pair.memory && pair.baseline) {
    return {
      label: '配对复核',
      value: `确认改选：记忆侧 ${formatAction(pair.memory.action, pair.memory.amount)} → 基线侧 ${formatAction(pair.baseline.action, pair.baseline.amount)}`
    };
  }
  if (pair.status === 'unconfirmed' && pair.memory) {
    return {
      label: '配对复核',
      value: `两侧同为 ${formatAction(pair.memory.action, pair.memory.amount)}，记忆未改变最终动作`
    };
  }
  const reason = pair.reason ? MEMORY_PAIR_REASON_LABELS[pair.reason] : '未完成';
  return { label: '配对复核', value: `归因未确认（${reason}）` };
};

/**
 * 记忆归因徽标：配对没跑 → 只说明「已参考记忆」；配对没跑完 → 归因未确认；
 * 配对跑完且两侧动作相同 → 记忆未改选；两侧动作不同 → 配对确认改选。
 */
export const getTalibusMemoryBadge = (
  record: Pick<BotDecisionRecord, 'search' | 'memoryPair'>
): TalibusMemoryBadge | null => {
  const pair = record.memoryPair;
  if (pair?.status === 'confirmed') return { tone: 'memory-confirmed', label: '配对确认改选' };
  if (pair?.status === 'unconfirmed') return { tone: 'memory-referenced', label: '记忆未改选' };
  if (pair) return { tone: 'memory-pending', label: '归因未确认' };
  if (record.search?.memory?.adjustments) {
    return { tone: 'memory-referenced', label: '已参考记忆' };
  }
  return null;
};
