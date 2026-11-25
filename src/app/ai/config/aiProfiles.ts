import { AIConfig, defaultConfig } from './aiConfig';
import { AIStyleProfile } from '../strategy/styleProfile';

export type AIProfileId = 'simple' | 'jax';
export type BotProfileId = AIProfileId | 'talibus' | 'talibus-plus';

/** Strength order only: simple < jax < talibus < talibus-plus. */
const BOT_PROFILE_ORDER: readonly BotProfileId[] = ['simple', 'jax', 'talibus', 'talibus-plus'];

/** Lobby labels; 单机与联机大厅都提供全部档位，包括 Talibus+。 */
export const BOT_PROFILE_LABELS: Record<BotProfileId, string> = {
  simple: '简单',
  jax: 'Jax',
  talibus: 'Talibus',
  'talibus-plus': 'Talibus+'
};

/** Solo lobby alias kept for existing imports; the two lobbies now offer the same profiles. */
export const SOLO_BOT_PROFILE_LABELS: Record<BotProfileId, string> = BOT_PROFILE_LABELS;

export const getBotProfileLabel = (profileId: BotProfileId): string =>
  SOLO_BOT_PROFILE_LABELS[profileId];

const DEFAULT_FIRST_BOT_PROFILE: BotProfileId = 'talibus';

/** Talibus seats keep Jax as the rule-based fallback. */
export const getRuleProfileId = (profileId: BotProfileId): AIProfileId =>
  profileId === 'talibus' || profileId === 'talibus-plus' ? 'jax' : profileId;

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

export const normalizeBotProfileId = (value?: string): BotProfileId =>
  value === 'talibus' || value === 'talibus-plus' ? value : normalizeProfileId(value);

const getStrongestBotProfile = (
  profiles: readonly BotProfileId[],
  fallback: BotProfileId = 'simple'
): BotProfileId => profiles.reduce<BotProfileId>(
  (strongest, profile) => BOT_PROFILE_ORDER.indexOf(profile) > BOT_PROFILE_ORDER.indexOf(strongest) ? profile : strongest,
  fallback
);

/**
 * Solves the lobby default for each bot slot: the first bot is Talibus, later slots inherit
 * the strongest existing slot. Existing selections keep their order.
 */
export const resizeBotProfiles = (profiles: readonly BotProfileId[] | undefined, botCount: number): BotProfileId[] => {
  const count = Math.max(0, Math.floor(botCount));
  const next = (profiles ?? []).slice(0, count).map(profile => normalizeBotProfileId(profile));
  while (next.length < count) {
    next.push(next.length === 0 ? DEFAULT_FIRST_BOT_PROFILE : getStrongestBotProfile(next));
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
 * 改变座位数时同时收敛电脑数量、档位与记忆开关。
 *
 * 缩座必须把多出来的电脑一起裁掉，否则界面显示 0 个电脑、实际却带着旧配置开局
 * （包括原座位开启的对手记忆）。联机大厅用它；单机大厅的 `clampBots` 与之等价。
 * 已在桌的真人数通过 `humanCount` 传入时一并换算，保证「真人＋电脑 ≤ 座位数」。
 */
export const applySeatCountChange = (
  seatCount: number,
  botCount: number,
  botProfiles: readonly BotProfileId[] | undefined,
  humanCount = 1
): { botCount: number; botProfiles: BotProfileId[] } => {
  const nextBotCount = clampBotCountForHumans(botCount, seatCount, humanCount);
  return { botCount: nextBotCount, botProfiles: resizeBotProfiles(botProfiles, nextBotCount) };
};

/**
 * 协议归一化：缺失、非法与非 Talibus+ 的座位保持原档位（缺省 simple），
 * 只有 `talibus-plus` 会被保留——联机与单机共用同一套档位。
 */
export const normalizeBotProfiles = (value: unknown, botCount: number): BotProfileId[] =>
  Array.from({ length: Math.max(0, Math.floor(botCount)) }, (_, index) =>
    normalizeBotProfileId(
      Array.isArray(value) && typeof value[index] === 'string' ? value[index] : undefined));

/** Solo suggestions never drop below Jax, even when every bot is simple. */
export const getSuggestionProfileId = (profiles: readonly BotProfileId[]): BotProfileId => {
  const strongest = getStrongestBotProfile(profiles, 'simple');
  return strongest === 'talibus' || strongest === 'talibus-plus' ? 'talibus' : 'jax';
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
