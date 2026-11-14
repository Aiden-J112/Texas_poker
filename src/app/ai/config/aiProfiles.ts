import { AIConfig, defaultConfig } from './aiConfig';
import { AIStyleProfile } from '../strategy/styleProfile';

export type AIProfileId = 'simple' | 'jax';
export type BotProfileId = AIProfileId | 'talibus' | 'talibus-plus';
type SelectableBotProfileId = Exclude<BotProfileId, 'talibus-plus'>;

/** Strength order only: simple < jax < talibus < talibus-plus. */
const BOT_PROFILE_ORDER: readonly BotProfileId[] = ['simple', 'jax', 'talibus', 'talibus-plus'];

/** Online lobby labels; Talibus+ stays out of the remote protocol. */
export const BOT_PROFILE_LABELS: Record<SelectableBotProfileId, string> = {
  simple: '简单',
  jax: 'Jax',
  talibus: 'Talibus'
};

/** Solo lobby offers every local profile, including Talibus+. */
export const SOLO_BOT_PROFILE_LABELS: Record<BotProfileId, string> = {
  ...BOT_PROFILE_LABELS,
  'talibus-plus': 'Talibus+'
};

export const getBotProfileLabel = (profileId: BotProfileId): string =>
  profileId === 'talibus-plus' ? 'Talibus+' : BOT_PROFILE_LABELS[profileId];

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

/** Protocol fallback only: missing or short remote arrays are padded with simple. */
export const normalizeBotProfiles = (value: unknown, botCount: number): BotProfileId[] =>
  Array.from({ length: Math.max(0, Math.floor(botCount)) }, (_, index) => {
    const normalized = normalizeBotProfileId(
      Array.isArray(value) && typeof value[index] === 'string' ? value[index] : undefined);
    // 联机协议保持原有档位：Talibus+ 只在本地生效。
    return normalized === 'talibus-plus' ? 'simple' : normalized;
  });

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
