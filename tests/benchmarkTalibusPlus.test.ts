import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dealScope,
  decisionSeeds,
  lineupA,
  lineupB,
  seededRandom
} from '../scripts/benchmark-talibus-plus';

test('固定牌序 scope 与随机流可复现', () => {
  const first = dealScope(3);
  assert.equal(first, dealScope(3));
  assert.match(first, /\/fixed\/3$/);
  assert.notEqual(first, dealScope(4));

  const left = seededRandom(`${first}/deck`);
  const right = seededRandom(`${first}/deck`);
  assert.deepEqual(Array.from({ length: 8 }, left), Array.from({ length: 8 }, right));
});

test('原模型动作随机流不受搜索消耗影响', () => {
  const scope = dealScope(1);
  const actionScope = `${scope}/action/flop/2/1`;
  const searchScope = `${scope}/search/flop/2/1`;

  const seeds = decisionSeeds(scope, 'flop', 2, 1);
  // 搜索先大量消耗随机数，动作流仍从第一个值开始。
  seeds.search();
  seeds.search();
  seeds.search();
  assert.equal(seeds.action(), seededRandom(actionScope)());

  const replay = decisionSeeds(scope, 'flop', 2, 1);
  assert.equal(replay.combined(), seededRandom(actionScope)());
  const searchReference = seededRandom(searchScope);
  assert.equal(replay.combined(), searchReference());
  assert.equal(replay.combined(), searchReference());
});

test('两档换位线阵互为逆序，保证每个座位各打一次', () => {
  assert.equal(lineupA.length, 6);
  assert.deepEqual(lineupB, [...lineupA].reverse());
  for (const policy of ['talibus', 'talibus-plus'] as const) {
    assert.equal(lineupA.filter(value => value === policy).length, 3);
    assert.equal(lineupB.filter(value => value === policy).length, 3);
  }
  for (let seat = 0; seat < 6; seat++) {
    assert.notEqual(lineupA[seat], lineupB[seat], `座位 ${seat} 两档应互换`);
  }
});
