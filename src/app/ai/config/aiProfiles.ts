import { AIConfig, defaultConfig } from './aiConfig';
import { AIStyleProfile } from '../strategy/styleProfile';

/** 规则层实现：两套具体策略实现，不是用户可见档位。 */
export type AIProfileId = 'simple' | 'jax';

/**
 * 用户可见的电脑玩家档位，按强度递增：Low < Medium < High < Xhigh < Max。
 *
 * 强度比较就是 `BOT_TIER_ORDER` 的下标比较；对手记忆不再是独立开关，
 * 而是 Max 档位的组成部分（见 `isMemoryTier`）。
 *
 * 注意：协议与状态里的字段名仍沿用 `botProfiles` / `botProfile`，值是档位 ID。
 */
export type BotTier = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Strength order only: low < medium < high < xhigh < max. */
const BOT_TIER_ORDER: readonly BotTier[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** 单机与联机大厅共用这套显示名，内部 ID 与显示名一一对应。 */
export const BOT_TIER_LABELS: Record<BotTier, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Xhigh',
  max: 'Max'
};

export const getBotTierLabel = (tier: BotTier): string => BOT_TIER_LABELS[tier];

/** 新建牌桌、新增未配置座位与协议缺省槽位统一用这一档。 */
export const DEFAULT_BOT_TIER: BotTier = 'xhigh';

/** AI 建议的档位下限：全 Low 桌也按 Medium 建议。 */
const SUGGESTION_MIN_TIER: BotTier = 'medium';
/** AI 建议的档位上限：Max 桌按 Xhigh 建议（带搜索、不带记忆）。 */
const SUGGESTION_MAX_TIER: BotTier = 'xhigh';

/**
 * 旧档位 ID → 新档位（不含记忆）。
 *
 * 只在输入侧解析：老客户端、旧配置与旧测试送来的值都还能落到正确强度；
 * 所有输出（协议、界面、日志、决策记录）只出新 ID。
 */
const LEGACY_BOT_TIER_ALIASES: Record<string, BotTier> = {
  simple: 'low',
  jax: 'medium',
  talibus: 'high',
  'talibus-plus': 'xhigh'
};

const tierRank = (tier: BotTier): number => BOT_TIER_ORDER.indexOf(tier);

const isBotTier = (value: unknown): value is BotTier =>
  typeof value === 'string' && (BOT_TIER_ORDER as readonly string[]).includes(value);

/** 该档位是否带在线搜索：Xhigh 与 Max。 */
export const tierHasSearch = (tier: BotTier): boolean => tier === 'xhigh' || tier === 'max';

/** 该档位是否使用策略模型（High 及以上）；低于 High 的档位走规则策略。 */
export const tierUsesModel = (tier: BotTier): boolean => tierRank(tier) >= tierRank('high');

/** High 及以上档位以 Jax 作为规则回退；Low 用 Simple 规则。 */
export const getRuleProfileId = (tier: BotTier): AIProfileId => (tier === 'low' ? 'simple' : 'jax');

export interface AIStrategyRules {
  usePreflopRangeFilter: boolean;
  useThreeBbResponse: boolean;
  useOutsGate: boolean;
  useMediumDrawMix: boolean;
  minPostflopRaisePotRatio: number;
}

export interface AIProfile {
  id: AIProfileId;
  label: string;
  config: AIConfig;
  style: AIStyleProfile;
  rules: AIStrategyRules;
}

const simpleConfig: AIConfig = {
  ...defaultConfig
};

const jaxConfig: AIConfig = {
  ...defaultConfig,
  aggression: 0.78,
  bluffRate: 0.08,
  tightness: 0.78,
  callThreshold: 0.28,
  raiseThreshold: 0.45,
  foldThreshold: 0.3,
  monteCarloSamples: 1500
};

export const AI_PROFILES: Record<AIProfileId, AIProfile> = {
  simple: {
    id: 'simple',
    label: '简单',
    config: simpleConfig,
    style: {
      aggression: 0.3,
      bluffRate: 0.1,
      semiBluffRate: 0.2,
      looseFactor: 0.1,
      betSizing: 0.6
    },
    rules: {
      usePreflopRangeFilter: false,
      useThreeBbResponse: false,
      useOutsGate: false,
      useMediumDrawMix: false,
      minPostflopRaisePotRatio: 0
    }
  },
  jax: {
    id: 'jax',
    label: 'Jax',
    config: jaxConfig,
    style: {
      aggression: 0.78,
      bluffRate: 0.08,
      semiBluffRate: 0.28,
      looseFactor: 0.08,
      betSizing: 0.6
    },
    rules: {
      usePreflopRangeFilter: true,
      useThreeBbResponse: true,
      useOutsGate: true,
      useMediumDrawMix: true,
      minPostflopRaisePotRatio: 0.5
    }
  }
};

export const normalizeProfileId = (value?: string): AIProfileId =>
  value === 'jax' ? 'jax' : 'simple';

/**
 * 把任意输入解析成档位。
 *
 * 合法新 ID 原样返回；旧 ID 按别名映射；其余（缺省、非法、非字符串）一律回退到最低档。
 */
export const normalizeBotTier = (value: unknown): BotTier => {
  if (isBotTier(value)) return value;
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_BOT_TIER_ALIASES, value)) {
    return LEGACY_BOT_TIER_ALIASES[value];
  }
  return 'low';
};

const getStrongestBotTier = (
  tiers: readonly BotTier[],
  fallback: BotTier = 'low'
): BotTier => tiers.reduce<BotTier>(
  (strongest, tier) => tierRank(tier) > tierRank(strongest) ? tier : strongest,
  fallback
);

/**
 * Keep existing selections and fill each new seat with the shared lobby default.
 */
export const resizeBotTiers = (tiers: readonly BotTier[] | undefined, botCount: number): BotTier[] => {
  const count = Math.max(0, Math.floor(botCount));
  const next = (tiers ?? []).slice(0, count).map(tier => normalizeBotTier(tier));
  while (next.length < count) {
    next.push(DEFAULT_BOT_TIER);
  }
  return next;
};

/** 电脑玩家最多占 seatCount - 1 个座位（至少留一个真人位）。 */
export const clampBotCount = (botCount: number, seatCount: number): number => {
  const maxBots = Math.max(0, Math.floor(seatCount) - 1);
  const raw = Number.isFinite(botCount) ? Math.floor(botCount) : 0;
  return Math.max(0, Math.min(raw, maxBots));
};

/**
 * 大厅里电脑数量的真实上限：真人与电脑合计不超过座位数。
 *
 * `clampBotCount` 只保证留一个真人位；已经有多名真人入座时，
 * 电脑数量还要再压到 `seatCount - humanCount`，否则大厅显示与实际开局不一致。
 */
export const clampBotCountForHumans = (botCount: number, seatCount: number, humanCount: number): number =>
  Math.min(clampBotCount(botCount, seatCount), Math.max(0, Math.floor(seatCount) - Math.floor(humanCount)));

/**
 * 改变座位数时同时收敛电脑数量与档位。
 *
 * 缩座必须把多出来的电脑一起裁掉，否则界面显示 0 个电脑、实际却带着旧配置开局。
 * 联机大厅用它；单机大厅的 `clampBots` 与之等价。
 * 已在桌的真人数通过 `humanCount` 传入时一并换算，保证「真人＋电脑 ≤ 座位数」。
 */
export const applySeatCountChange = (
  seatCount: number,
  botCount: number,
  botTiers: readonly BotTier[] | undefined,
  humanCount = 1
): { botCount: number; botTiers: BotTier[] } => {
  const nextBotCount = clampBotCountForHumans(botCount, seatCount, humanCount);
  return { botCount: nextBotCount, botTiers: resizeBotTiers(botTiers, nextBotCount) };
};

/**
 * 协议归一化：缺失的座位使用大厅默认值，非法的显式值回退到最低档。
 *
 * 旧客户端的逐座位「对手记忆」开关仍然参与解析，但**只对旧档位 ID** 生效：
 * 原始值是 `talibus-plus` 且开关为真时升级成 Max，保证旧客户端开的记忆不会静默丢失。
 *
 * 判断必须看归一化之前的原始值：新 ID `xhigh` 与旧 ID `talibus-plus` 归一化后都是 `xhigh`，
 * 若按归一化结果升级，一个已经废弃的输入字段就能把用户明确选择的 Xhigh 改写成 Max。
 * 新客户端不再发送这个字段。
 */
export const normalizeBotTiers = (
  value: unknown,
  botCount: number,
  legacyMemorySeats?: unknown
): BotTier[] => Array.from({ length: Math.max(0, Math.floor(botCount)) }, (_, index) => {
  if (!Array.isArray(value) || !(index in value)) return DEFAULT_BOT_TIER;
  const raw = value[index];
  const tier = normalizeBotTier(raw);
  const legacyMemory = Array.isArray(legacyMemorySeats) && legacyMemorySeats[index] === true;
  return legacyMemory && raw === 'talibus-plus' ? 'max' : tier;
});

/**
 * AI 建议档位：本桌最强档位封顶到 Xhigh，下限 Medium。
 *
 * 全 Low 桌返回 Medium，Max 桌返回 Xhigh；Max 本身不参与建议，
 * 因为建议不带对手记忆，按 Xhigh 计算才与「实际会用的能力」一致。
 */
export const getSuggestionTier = (tiers: readonly BotTier[]): BotTier => {
  const strongest = getStrongestBotTier(tiers, 'low');
  if (tierRank(strongest) < tierRank(SUGGESTION_MIN_TIER)) return SUGGESTION_MIN_TIER;
  if (tierRank(strongest) > tierRank(SUGGESTION_MAX_TIER)) return SUGGESTION_MAX_TIER;
  return strongest;
};

export const getAIProfile = (profileId: AIProfileId): AIProfile => {
  const profile = AI_PROFILES[profileId];
  return {
    ...profile,
    config: { ...profile.config },
    style: { ...profile.style },
    rules: { ...profile.rules }
  };
};
