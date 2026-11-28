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

/** 把字符串折成一个稳定种子（与 `seedFrom` 同一条 FNV-1a）。 */
export function seedFromString(value: string): number {
  let hash = 2166136261 >>> 0;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index) & 0xff;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 从调用方的随机流里抽一个 32 位种子。
 *
 * Talibus+ 每个决策点都先抽一个种子，原模型动作与模拟发牌/动作抽样全部由它派生：
 * 同一条注入流必然给出同一个种子，因此记忆开关、记忆证据都不会改变抽样契约；
 * 换成另一条注入流又会给出另一个种子，外部随机注入仍然完全决定结果。
 */
export function drawSeed(random: () => number): number {
  const value = random();
  const clamped = Number.isFinite(value) ? Math.min(1 - Number.EPSILON, Math.max(0, value)) : 0;
  return Math.floor(clamped * 0x100000000) >>> 0;
}
