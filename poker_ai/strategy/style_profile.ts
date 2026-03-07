export interface AIStyleProfile {
  aggression: number;     // 强牌下注频率
  bluffRate: number;      // 弱牌诈唬频率
  semiBluffRate: number;  // 中等牌半诈唬
  looseFactor: number;    // 容忍 -EV call
  betSizing: number;      // pot 比例
}

export const TightAggressive: AIStyleProfile = {
  aggression: 0.75,
  bluffRate: 0.08,
  semiBluffRate: 0.2,
  looseFactor: 0.1,
  betSizing: 0.6
};

export const LooseAggressive: AIStyleProfile = {
  aggression: 0.85,
  bluffRate: 0.2,
  semiBluffRate: 0.35,
  looseFactor: 0.3,
  betSizing: 0.8
};
