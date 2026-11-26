import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_PROFILE_LABELS,
  SOLO_BOT_PROFILE_LABELS,
  applySeatCountChange,
  clampBotCount,
  clampBotCountForHumans,
  getBotProfileLabel,
  getSuggestionProfileId,
  normalizeBotProfiles,
  resizeBotProfiles
} from '../src/app/ai/config/aiProfiles';
import { normalizeMemorySeatsForProfiles } from '../src/app/ai/talibus/memorySeatPolicy';

test('单机大厅提供 simple/jax/talibus/talibus-plus 四档，新座位默认 Talibus+', () => {
  assert.deepEqual(Object.keys(SOLO_BOT_PROFILE_LABELS), ['simple', 'jax', 'talibus', 'talibus-plus']);
  assert.equal(SOLO_BOT_PROFILE_LABELS['talibus-plus'], 'Talibus+');
  assert.equal(SOLO_BOT_PROFILE_LABELS.talibus, 'Talibus');
  assert.deepEqual(resizeBotProfiles(undefined, 2), ['talibus-plus', 'talibus-plus']);
  assert.deepEqual(resizeBotProfiles(['jax'], 2), ['jax', 'talibus-plus']);
});

test('联机大厅与单机共用同一套档位，Talibus+ 不再被协议剥离', () => {
  assert.deepEqual(Object.keys(BOT_PROFILE_LABELS), ['simple', 'jax', 'talibus', 'talibus-plus']);
  // 协议归一化保留 Talibus+；缺失槽位采用默认档位，非法显式档位按 simple 处理。
  assert.deepEqual(normalizeBotProfiles(['talibus-plus'], 1), ['talibus-plus']);
  assert.deepEqual(normalizeBotProfiles(['talibus-plus', 'jax'], 3), ['talibus-plus', 'jax', 'talibus-plus']);
  assert.deepEqual(normalizeBotProfiles(['bogus'], 1), ['simple']);
});

test('桌上显示 Talibus+，建议档位仍为普通 Talibus', () => {
  assert.equal(getBotProfileLabel('talibus-plus'), 'Talibus+');
  assert.equal(getSuggestionProfileId(['talibus', 'talibus-plus']), 'talibus');
});

test('电脑数量最多占 seatCount - 1 个座位', () => {
  assert.equal(clampBotCount(5, 2), 1, '2 座最多 1 个电脑');
  assert.equal(clampBotCount(5, 1), 0, '座位数不足时不留电脑');
  assert.equal(clampBotCount(-3, 6), 0);
  assert.equal(clampBotCount(2, 6), 2, '没超上限时保持原值');
  assert.equal(clampBotCount(3.7, 6), 3, '小数向下取整');
  assert.equal(clampBotCount(Number.NaN, 6), 0);
});

test('多名真人入座后电脑上限是 seatCount - 真人数（#47）', () => {
  assert.equal(clampBotCountForHumans(5, 6, 1), 5, '只有房主时保持原上限');
  assert.equal(clampBotCountForHumans(5, 6, 3), 3, '3 名真人、6 座最多 3 个电脑');
  assert.equal(clampBotCountForHumans(2, 4, 3), 1, '4 座 3 真人最多 1 个电脑');
  assert.equal(clampBotCountForHumans(3, 3, 3), 0, '座位全被真人占满时没有电脑位');
  assert.equal(clampBotCountForHumans(3, 3, 5), 0, '真人数超过座位数时至少不再是负数');
  assert.deepEqual(applySeatCountChange(4, 3, ['talibus', 'jax', 'simple'], 3),
    { botCount: 1, botProfiles: ['talibus'] }, '缩座时电脑档位随真人数一起收敛');
});

test('缩座同步收缩电脑数量、档位与记忆开关（复审 P2）', () => {
  // 6 座 5 个电脑，前两个是开启记忆的 Talibus+。
  const profiles = ['talibus-plus', 'talibus-plus', 'talibus', 'jax', 'simple'] as const;
  const memorySeats = normalizeMemorySeatsForProfiles([true, true, false, false, false], [...profiles]);
  assert.deepEqual(memorySeats, [true, true, false, false, false]);

  // 缩到 2 座：只能留 1 个电脑，档位与开关都要跟着裁掉。
  const shrunk = applySeatCountChange(2, 5, [...profiles]);
  assert.equal(shrunk.botCount, 1, '2 座最多 1 个电脑');
  assert.deepEqual(shrunk.botProfiles, ['talibus-plus'], '档位数组随缩座收缩');
  assert.deepEqual(
    normalizeMemorySeatsForProfiles(memorySeats, shrunk.botProfiles),
    [true],
    '记忆开关随缩座收缩，只剩保留座位的设置'
  );

  // 缩到 1 座：没有电脑。
  const smallest = applySeatCountChange(1, 5, [...profiles]);
  assert.equal(smallest.botCount, 0);
  assert.deepEqual(smallest.botProfiles, []);

  // 放大座位不新增电脑，档位与开关保持原样。
  const grown = applySeatCountChange(6, 2, ['talibus-plus', 'talibus']);
  assert.equal(grown.botCount, 2, '放大座位不自动增加电脑');
  assert.deepEqual(grown.botProfiles, ['talibus-plus', 'talibus']);
});
