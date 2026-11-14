import type { BotDecisionRecord } from '../../adapters/SimpleGameAdapter';
import type { TalibusSearchMetadata } from '../../ai/engine/AIDecisionService';
import type { TalibusSearchReason } from '../../ai/talibus/search';

export type TalibusSearchBadgeTone = 'changed' | 'kept' | 'incomplete' | 'model-fallback';

export interface TalibusSearchBadge {
  tone: TalibusSearchBadgeTone;
  label: string;
}

export interface TalibusSearchFact {
  label: string;
  value: string;
}

const SEARCH_REASON_LABELS: Record<TalibusSearchReason, string> = {
  timeout: '超时',
  'insufficient-samples': '样本不足',
  'unsupported-state': '局面无法还原',
  'decision-error': '决策异常',
  'engine-rejected': '引擎拒绝'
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
 * Talibus+ 的决策状态：优先看搜索元数据；搜索没跑起来时，若原模型也回退则标为原模型回退。
 * 普通 Talibus 记录没有搜索信息，不显示徽标。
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
  if (record.botProfile === 'talibus-plus' && record.source !== 'talibus') {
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
