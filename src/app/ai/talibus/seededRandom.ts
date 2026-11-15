/**
 * 确定性伪随机流：同一 seed 给出同一序列。
 *
 * 同条件配对复核要求“基础动作抽样与模拟发牌完全一致”，
 * 因此记忆侧与基线侧各自新建一条同 seed 的随机流，而不是共享被消耗过的状态。
 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

/** 把若干非负整数折成一个稳定种子（FNV-1a，按小端字节展开）。 */
export function seedFrom(...values: readonly number[]): number {
  let hash = 2166136261 >>> 0;
  for (const value of values) {
    const normalized = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
    for (let shift = 0; shift < 32; shift += 8) {
      hash ^= (normalized >>> shift) & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  return hash >>> 0;
}

/** 由手牌序号、座位与行动序号折算出稳定的决策种子。 */
export function decisionSeed(hand: number, playerId: number, actionIndex: number): number {
  return seedFrom(hand, playerId, actionIndex);
}
