/**
 * 筹码音效的分级选择（Issue #55）。
 *
 * 一次筹码投入按"本次投入增量"的筹码量选用 1–5 击的音效，投入越多，击数越多。
 * 分级以**大盲倍数**为基准而不是筹码绝对值：盲注或初始筹码调整时，阈值自动跟随，
 * 不会像写死 10/200 那样整体失准。
 *
 * 级差是等比的（公比 20^(1/4) ≈ 2.115），把分辨率留给小注——实战下注多集中在 2–15 BB，
 * 线性切分会让中间三档几乎用不上。
 */

/** 五档各自的击数，索引 0 对应最小注。 */
export const CHIP_SOUND_TIERS = [1, 2, 3, 4, 5] as const;

/** 相邻两档之间的分界，单位是大盲倍数；达到即进入更高一档，20 BB 封顶。 */
const TIER_CUTS_BB = [2.115, 4.472, 9.457, 20] as const;

/** 大盲缺失或非法时退化为 1 筹码 = 1 BB，保证仍然单调而不抛异常。 */
const unitOf = (bigBlind: number) => (Number.isFinite(bigBlind) && bigBlind > 0 ? bigBlind : 1);

/**
 * 选档。
 * @param contribution 本次实际投入的筹码增量（不含盲注与派奖，调用方负责排除）
 * @param bigBlind 当前大盲，用于把筹码换算成大盲倍数
 * @returns 档位索引：0 = 1 击，4 = 5 击
 */
export function chipSoundTierIndex(contribution: number, bigBlind: number): number {
  if (!Number.isFinite(contribution) || contribution <= 0) return 0;
  const bb = contribution / unitOf(bigBlind);
  let index = 0;
  while (index < TIER_CUTS_BB.length && bb >= TIER_CUTS_BB[index]) index++;
  return index;
}

/**
 * 各档覆盖的筹码区间，供界面上解释分级用。
 * `from` 与 `to` 都含；最高一档 `to` 为 null。
 *
 * 上界要向上取整再减一：分界值本身属于**更高**那一档，所以 `cut * bigBlind`
 * 恰好是整数时（例如 20 BB × 10 = 200），用 floor 会把 200 算进第四档，
 * 与 `chipSoundTierIndex` 的真实结果矛盾。
 */
export function chipSoundTierRanges(bigBlind: number): Array<{ hits: number; from: number; to: number | null }> {
  const unit = unitOf(bigBlind);
  const upperInclusive = (cut: number) => Math.ceil(cut * unit) - 1;
  return CHIP_SOUND_TIERS.map((hits, index) => ({
    hits,
    from: index === 0 ? 0 : upperInclusive(TIER_CUTS_BB[index - 1]) + 1,
    to: index === CHIP_SOUND_TIERS.length - 1 ? null : upperInclusive(TIER_CUTS_BB[index])
  }));
}
