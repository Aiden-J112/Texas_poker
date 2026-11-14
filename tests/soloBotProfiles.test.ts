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

test('联机档位标签不变且不出现 Talibus+', () => {
  assert.deepEqual(Object.keys(BOT_PROFILE_LABELS), ['simple', 'jax', 'talibus']);
  assert.equal(normalizeBotProfiles(['talibus-plus'], 1)[0], 'simple');
});

test('桌上显示 Talibus+，建议档位仍为普通 Talibus', () => {
  assert.equal(getBotProfileLabel('talibus-plus'), 'Talibus+');
  assert.equal(getSuggestionProfileId(['talibus', 'talibus-plus']), 'talibus');
});
