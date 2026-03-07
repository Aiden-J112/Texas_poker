// AI配置文件
// 存储AI风格参数、游戏配置参数、策略参数等
export interface AIConfig {
  // AI风格参数
  aggression: number; // 攻击性指数 (0-1)
  bluffRate: number; // 诈唬率 (0-1)
  tightness: number; // 紧密度 (0-1)
  
  // 游戏配置参数
  minBet: number; // 最小下注金额
  bigBlind: number; // 大盲注
  smallBlind: number; // 小盲注
  
  // 策略参数
  callThreshold: number; // 跟注阈值
  raiseThreshold: number; // 加注阈值
  foldThreshold: number; // 弃牌阈值
  
  // 模拟参数
  monteCarloSamples: number; // Monte Carlo模拟次数
}

// 默认配置
export const defaultConfig: AIConfig = {
  // 初级AI配置 - 自动call任何牌
  aggression: 0.3,
  bluffRate: 0.1,
  tightness: 0.2,
  
  minBet: 10,
  bigBlind: 20,
  smallBlind: 10,
  
  callThreshold: 0.1, // 很低的跟注阈值，几乎总是跟注
  raiseThreshold: 0.8, // 很高的加注阈值，很少加注
  foldThreshold: 0.05, // 很低的弃牌阈值，几乎从不弃牌
  
  monteCarloSamples: 1000
};

// 中级AI配置
export const mediumConfig: AIConfig = {
  aggression: 0.5,
  bluffRate: 0.2,
  tightness: 0.5,
  
  minBet: 10,
  bigBlind: 20,
  smallBlind: 10,
  
  callThreshold: 0.3,
  raiseThreshold: 0.6,
  foldThreshold: 0.2,
  
  monteCarloSamples: 2000
};

// 高级AI配置
export const advancedConfig: AIConfig = {
  aggression: 0.7,
  bluffRate: 0.3,
  tightness: 0.7,
  
  minBet: 10,
  bigBlind: 20,
  smallBlind: 10,
  
  callThreshold: 0.5,
  raiseThreshold: 0.4,
  foldThreshold: 0.3,
  
  monteCarloSamples: 3000
};
