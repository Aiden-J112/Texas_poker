import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_PROFILE_LABELS,
  SOLO_BOT_PROFILE_LABELS,
  getBotProfileLabel,
  getSuggestionProfileId,
  normalizeBotProfiles,
  resizeBotProfiles
} from '../src/app/ai/config/aiProfiles';

test('单机大厅提供 simple/jax/talibus/talibus-plus 四档，默认仍是普通 Talibus', () => {
  assert.deepEqual(Object.keys(SOLO_BOT_PROFILE_LABELS), ['simple', 'jax', 'talibus', 'talibus-plus']);
  assert.equal(SOLO_BOT_PROFILE_LABELS['talibus-plus'], 'Talibus+');
  assert.equal(SOLO_BOT_PROFILE_LABELS.talibus, 'Talibus');
  assert.deepEqual(resizeBotProfiles(undefined, 2), ['talibus', 'talibus']);
});

test('联机大厅与单机共用同一套档位，Talibus+ 不再被协议剥离', () => {
  assert.deepEqual(Object.keys(BOT_PROFILE_LABELS), ['simple', 'jax', 'talibus', 'talibus-plus']);
  // 协议归一化保留 Talibus+；缺失或非法槽位仍按 simple 补齐。
  assert.deepEqual(normalizeBotProfiles(['talibus-plus'], 1), ['talibus-plus']);
  assert.deepEqual(normalizeBotProfiles(['talibus-plus', 'jax'], 3), ['talibus-plus', 'jax', 'simple']);
  assert.deepEqual(normalizeBotProfiles(['bogus'], 1), ['simple']);
});

test('桌上显示 Talibus+，建议档位仍为普通 Talibus', () => {
  assert.equal(getBotProfileLabel('talibus-plus'), 'Talibus+');
  assert.equal(getSuggestionProfileId(['talibus', 'talibus-plus']), 'talibus');
});
