import assert from 'node:assert/strict';
import {
  CHIP_SOUND_TIERS,
  chipSoundTierIndex,
  chipSoundTierRanges
} from '../components/poker/chipSoundTier';

const BB = 10;

// 1. 边界：区间包含端点，相邻两档不重叠、不跳号
const cases: Array<[number, number]> = [
  [0, 0],
  [1, 0],
  [10, 0],
  [21, 0],   // 2.1 BB 以下仍是 1 击
  [22, 1],
  [44, 1],
  [45, 2],   // 4.5 BB
  [94, 2],
  [95, 3],   // 9.5 BB
  [199, 3],
  [200, 4],  // 20 BB 达到最高档
  [201, 4],
  [1000, 4]
];
for (const [chips, expected] of cases) {
  assert.equal(chipSoundTierIndex(chips, BB), expected, `${chips} 筹码应落在第 ${expected + 1} 档`);
}
console.log('PASS 档位边界：10/21→1 击，22/44→2 击，45/94→3 击，95/199→4 击，200+→5 击');

// 2. 击数单调不降，且始终落在 1–5
const hitsOf = (chips: number) => CHIP_SOUND_TIERS[chipSoundTierIndex(chips, BB)];
let previousHits = 0;
for (let chips = 1; chips <= 400; chips++) {
  const hits = hitsOf(chips);
  assert.ok(hits >= 1 && hits <= 5, `${chips} 筹码的击数 ${hits} 不在 1–5`);
  assert.ok(hits >= previousHits, `${chips} 筹码的击数不应比更小金额少`);
  previousHits = hits;
}
assert.equal(hitsOf(400), 5);
console.log('PASS 击数单调不降，且始终落在 1–5');

// 3. 大盲变化时阈值整体按比例跟随（这是选"大盲倍数"而不是绝对值的原因）
assert.equal(chipSoundTierIndex(42, 20), 0, '2.1 BB 以下仍是 1 击');
assert.equal(chipSoundTierIndex(44, 20), 1, '2.2 BB 进入 2 击');
assert.equal(chipSoundTierIndex(400, 20), 4, '20 BB 达到最高档');
console.log('PASS 改盲注后阈值自动缩放');

// 4. 异常输入不炸，且退化为最低档
for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5, 0]) {
  assert.equal(chipSoundTierIndex(bad, BB), 0, `${bad} 应退化为 1 击`);
}
assert.equal(chipSoundTierIndex(200, 0), 4, '大盲缺失时按 1 筹码 = 1 BB 处理');
assert.equal(chipSoundTierIndex(200, Number.NaN), 4, '大盲非法时同样退化');
console.log('PASS 异常输入退化到最低档，不抛异常');

// 5. 区间展示与实际分档一致（含分界值恰好是整数的情形，曾用 floor 算错）
const ranges = chipSoundTierRanges(BB);
assert.deepEqual(ranges, [
  { hits: 1, from: 0, to: 21 },
  { hits: 2, from: 22, to: 44 },
  { hits: 3, from: 45, to: 94 },
  { hits: 4, from: 95, to: 199 },
  { hits: 5, from: 200, to: null }
]);
for (const range of ranges) {
  const index = ranges.indexOf(range);
  assert.equal(chipSoundTierIndex(range.from, BB), index, `区间下界 ${range.from} 应落在本档`);
  if (range.to !== null) {
    assert.equal(chipSoundTierIndex(range.to, BB), index, `区间上界 ${range.to} 应落在本档`);
    assert.equal(chipSoundTierIndex(range.to + 1, BB), index + 1, `区间上界 +1 应进入下一档`);
  }
}
console.log('PASS 区间展示与实际分档一致');

// 6. 盲注 20 时区间同样对齐（验证不是恰好对 BB=10 成立的巧合）
const ranges20 = chipSoundTierRanges(20);
for (const range of ranges20) {
  const index = ranges20.indexOf(range);
  assert.equal(chipSoundTierIndex(range.from, 20), index, `BB=20 时区间下界 ${range.from} 应落在本档`);
  if (range.to !== null) {
    assert.equal(chipSoundTierIndex(range.to, 20), index, `BB=20 时区间上界 ${range.to} 应落在本档`);
    assert.equal(chipSoundTierIndex(range.to + 1, 20), index + 1, `BB=20 时区间上界 +1 应进入下一档`);
  }
}
console.log('PASS 换盲注后区间与分档仍然一致');

console.log('\nchipSoundTier 全部通过');

