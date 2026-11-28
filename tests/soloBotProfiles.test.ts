import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_TIER_LABELS,
  DEFAULT_BOT_TIER,
  applySeatCountChange,
  clampBotCount,
  clampBotCountForHumans,
  getBotTierLabel,
  getRuleProfileId,
  getSuggestionTier,
  normalizeBotTier,
  normalizeBotTiers,
  resizeBotTiers,
  tierHasSearch,
  tierUsesModel
} from '../src/app/ai/config/aiProfiles';
import { isMemoryTier } from '../src/app/ai/talibus/memorySeatPolicy';

test('单机与联机大厅共用 Low/Medium/High/Xhigh/Max 五档，新座位默认 Xhigh', () => {
  assert.deepEqual(Object.keys(BOT_TIER_LABELS), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(Object.values(BOT_TIER_LABELS), ['Low', 'Medium', 'High', 'Xhigh', 'Max']);
  assert.equal(getBotTierLabel('xhigh'), 'Xhigh', '档位名写作 Xhigh，无连字符');
  assert.equal(DEFAULT_BOT_TIER, 'xhigh');
  assert.deepEqual(resizeBotTiers(undefined, 2), ['xhigh', 'xhigh']);
  assert.deepEqual(resizeBotTiers(['medium'], 2), ['medium', 'xhigh']);
});

test('协议归一化：缺省用默认档位，非法显式值回退到最低档', () => {
  assert.deepEqual(normalizeBotTiers(['max'], 1), ['max']);
  assert.deepEqual(normalizeBotTiers(['max', 'medium'], 3), ['max', 'medium', 'xhigh']);
  assert.deepEqual(normalizeBotTiers(['bogus'], 1), ['low']);
  assert.deepEqual(normalizeBotTiers(undefined, 2), ['xhigh', 'xhigh']);
});

test('旧档位 ID 与旧记忆开关只在输入侧做别名，输出只出新 ID', () => {
  assert.equal(normalizeBotTier('simple'), 'low');
  assert.equal(normalizeBotTier('jax'), 'medium');
  assert.equal(normalizeBotTier('talibus'), 'high');
  assert.equal(normalizeBotTier('talibus-plus'), 'xhigh');
  // 旧客户端开的记忆不能静默丢失：talibus-plus + true 升级成 Max。
  assert.deepEqual(normalizeBotTiers(['talibus-plus', 'talibus-plus'], 2, [true, false]), ['max', 'xhigh']);
  // 记忆开关只对旧 Talibus+ 座位生效，其他旧档位即使带 true 也不升级。
  assert.deepEqual(normalizeBotTiers(['talibus', 'jax'], 2, [true, true]), ['high', 'medium']);
  // 新档位不受旧开关影响：用户明确选的 Xhigh 不能被一个废弃字段改写成 Max。
  assert.deepEqual(normalizeBotTiers(['xhigh'], 1, [true]), ['xhigh'], 'xhigh + 旧开关仍为 Xhigh');
  assert.deepEqual(normalizeBotTiers(['xhigh', 'max'], 2, [true, true]), ['xhigh', 'max']);
  // 已是 Max 的座位重复送开关不会再变。
  assert.deepEqual(normalizeBotTiers(['max'], 1, [true]), ['max']);
});

test('档位强度与能力：High 起用模型，Xhigh/Max 带搜索，只有 Max 带记忆', () => {
  assert.equal(getRuleProfileId('low'), 'simple');
  assert.equal(getRuleProfileId('medium'), 'jax');
  assert.equal(getRuleProfileId('high'), 'jax');
  assert.equal(getRuleProfileId('max'), 'jax');
  assert.deepEqual(
    (['low', 'medium', 'high', 'xhigh', 'max'] as const).map(tierUsesModel),
    [false, false, true, true, true]
  );
  assert.deepEqual(
    (['low', 'medium', 'high', 'xhigh', 'max'] as const).map(tierHasSearch),
    [false, false, false, true, true]
  );
  assert.deepEqual(
    (['low', 'medium', 'high', 'xhigh', 'max'] as const).map(isMemoryTier),
    [false, false, false, false, true]
  );
});

test('AI 建议档位：下限 Medium、上限 Xhigh，Max 不参与', () => {
  assert.equal(getSuggestionTier(['low']), 'medium', '全 Low 桌按 Medium 建议');
  assert.equal(getSuggestionTier(['low', 'low']), 'medium');
  assert.equal(getSuggestionTier(['medium']), 'medium');
  assert.equal(getSuggestionTier(['high', 'medium']), 'high');
  assert.equal(getSuggestionTier(['xhigh', 'high']), 'xhigh');
  assert.equal(getSuggestionTier(['max']), 'xhigh', 'Max 桌按 Xhigh 建议');
  assert.equal(getSuggestionTier(['max', 'xhigh']), 'xhigh');
  assert.equal(getSuggestionTier([]), 'medium', '没有电脑时仍给出最低建议档');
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
  assert.deepEqual(applySeatCountChange(4, 3, ['high', 'medium', 'low'], 3),
    { botCount: 1, botTiers: ['high'] }, '缩座时电脑档位随真人数一起收敛');
});

test('缩座同步收缩电脑数量与档位', () => {
  const tiers = ['max', 'xhigh', 'high', 'medium', 'low'] as const;
  const shrunk = applySeatCountChange(2, 5, [...tiers]);
  assert.equal(shrunk.botCount, 1, '2 座最多 1 个电脑');
  assert.deepEqual(shrunk.botTiers, ['max'], '档位数组随缩座收缩');

  const smallest = applySeatCountChange(1, 5, [...tiers]);
  assert.equal(smallest.botCount, 0);
  assert.deepEqual(smallest.botTiers, []);

  const grown = applySeatCountChange(6, 2, ['max', 'high']);
  assert.equal(grown.botCount, 2, '放大座位不自动增加电脑');
  assert.deepEqual(grown.botTiers, ['max', 'high']);
});
