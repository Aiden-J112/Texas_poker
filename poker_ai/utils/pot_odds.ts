// 计算pot odds的工具函数
// 计算底池赔率，帮助判断是否应该跟注
export interface PotOddsResult {
  potOdds: number; // 底池赔率 (0-1)
  potOddsPercentage: number; // 底池赔率百分比
  requiredEquity: number; // 需要的胜率
  shouldCall: boolean; // 是否应该跟注
  potSize: number; // 底池大小
  callAmount: number; // 跟注金额
}

export class PotOddsCalculator {
  // 计算底池赔率
  calculate(potSize: number, callAmount: number, currentEquity: number = 0): PotOddsResult {
    if (callAmount === 0) {
      return {
        potOdds: 1,
        potOddsPercentage: 100,
        requiredEquity: 0,
        shouldCall: true,
        potSize,
        callAmount
      };
    }

    // 计算底池赔率
    const totalPot = potSize + callAmount;
    const potOdds = callAmount / totalPot;
    const potOddsPercentage = potOdds * 100;

    // 计算需要的胜率
    const requiredEquity = potOdds;

    // 判断是否应该跟注
    const shouldCall = currentEquity >= requiredEquity;

    return {
      potOdds,
      potOddsPercentage,
      requiredEquity,
      shouldCall,
      potSize,
      callAmount
    };
  }

  // 计算隐含赔率
  calculateImpliedOdds(potSize: number, callAmount: number, expectedWinnings: number, currentEquity: number = 0): PotOddsResult {
    if (callAmount === 0) {
      return {
        potOdds: 1,
        potOddsPercentage: 100,
        requiredEquity: 0,
        shouldCall: true,
        potSize,
        callAmount
      };
    }

    // 计算隐含底池赔率
    const totalPot = potSize + expectedWinnings;
    const potOdds = callAmount / totalPot;
    const potOddsPercentage = potOdds * 100;

    // 计算需要的胜率
    const requiredEquity = potOdds;

    // 判断是否应该跟注
    const shouldCall = currentEquity >= requiredEquity;

    return {
      potOdds,
      potOddsPercentage,
      requiredEquity,
      shouldCall,
      potSize,
      callAmount
    };
  }

  // 计算赔率比
  calculateOddsRatio(potSize: number, callAmount: number): number {
    if (callAmount === 0) return Infinity;
    return potSize / callAmount;
  }

  // 计算风险回报率
  calculateRiskRewardRatio(callAmount: number, potentialWin: number): number {
    if (callAmount === 0) return Infinity;
    return potentialWin / callAmount;
  }
}

// 便捷函数：快速计算底池赔率
export function quickPotOdds(potSize: number, callAmount: number): PotOddsResult {
  const calculator = new PotOddsCalculator();
  return calculator.calculate(potSize, callAmount);
}

// 便捷函数：计算是否应该跟注
export function shouldCall(potSize: number, callAmount: number, equity: number): boolean {
  const calculator = new PotOddsCalculator();
  const result = calculator.calculate(potSize, callAmount, equity);
  return result.shouldCall;
}
