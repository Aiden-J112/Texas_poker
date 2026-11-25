import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canPlaySolo,
  decideAppEntry,
  isApkRuntime,
  resolveEntrySelection,
  type ModeEntryInput
} from '../src/app/mode/appModeEntry';
import { backToPicker, createModeSession, enterMode } from '../src/app/mode/modeSession';
import { describeModeRuntime } from '../src/app/mode/runtimeFacts';

/**
 * 入口判定的验收口径（#43）：
 * - APK 是运行时环境，不看构建期的 VITE_GAME_MODE；
 * - 局域网能力缺失只影响联机入口，单人对战必须照常可用；
 * - 浏览器保持原有直进行为，不出现 APK 专属入口；
 * - 本机有已保存的联机会话时优先恢复原座位，而不是重开新房。
 */

const apk = (hasLanHost: boolean, savedSession: ModeEntryInput['savedSession'] = null): ModeEntryInput => ({
  runtime: { isNativePlatform: true, platform: 'android', hasLanHost },
  forcedMode: 'online',
  savedSession
});

const browser = (forcedMode: string | null): ModeEntryInput => ({
  runtime: { isNativePlatform: false, platform: null, hasLanHost: false },
  forcedMode,
  savedSession: null
});

test('APK 是运行时判定：即使构建期 VITE_GAME_MODE=online 也显示入口选择', () => {
  // 现有 APK 用 `vite build --mode online` 打包；入口若仍按构建期二选一，
  // APK 里就只剩联机界面——这正是本票要修的问题。
  const decision = decideAppEntry(apk(true));
  assert.equal(decision.kind, 'picker');
  assert.equal(decision.runtime, 'apk');
  if (decision.kind !== 'picker') return;
  assert.deepEqual(decision.options.map(option => option.mode), ['solo', 'create-room', 'join-room']);
  assert.equal(decision.recommended, 'solo');
});

test('APK 且 LanHost 不可用：仍能进单人，联机入口给出可执行提示', () => {
  assert.equal(isApkRuntime({ isNativePlatform: true, platform: 'android', hasLanHost: false }), true);
  const decision = decideAppEntry(apk(false));
  assert.equal(decision.kind, 'picker');
  assert.equal(canPlaySolo(decision), true, '没有局域网插件也必须能玩单人');

  const solo = resolveEntrySelection(decision, 'solo');
  assert.deepEqual(solo, { mode: 'solo', screen: 'solo' });

  for (const mode of ['create-room', 'join-room'] as const) {
    assert.equal(resolveEntrySelection(decision, mode), null, `${mode} 在无插件时不可进入`);
    if (decision.kind !== 'picker') return;
    const option = decision.options.find(entry => entry.mode === mode);
    assert.equal(option?.available, false);
    assert.match(option?.unavailableReason ?? '', /单人对战/, '提示要指出单人对战仍可用');
  }
});

test('浏览器环境：不出现 APK 专属入口，保持原有直进行为', () => {
  const solo = decideAppEntry(browser('solo'));
  assert.deepEqual(solo, { kind: 'direct', screen: 'solo', runtime: 'browser' });
  assert.equal(canPlaySolo(solo), true);

  for (const mode of ['online', null, undefined, 'apk']) {
    const decision = decideAppEntry(browser(mode as string | null));
    assert.deepEqual(decision, { kind: 'direct', screen: 'online', runtime: 'browser' });
    // 浏览器玩家不应看到任何 APK 入口或模式列表。
    assert.equal('options' in decision, false);
    assert.equal(canPlaySolo(decision), false, '浏览器联机构建不额外暴露单人入口');
  }
});

test('已有会话：优先恢复原座位，而不是重开新房', () => {
  const decision = decideAppEntry(apk(true, { code: 'ABC12', wsUrl: 'ws://192.168.1.23:8090/ws' }));
  assert.equal(decision.kind, 'picker');
  if (decision.kind !== 'picker') return;
  assert.equal(decision.options[0].mode, 'resume-session');
  assert.equal(decision.recommended, 'resume-session');
  assert.match(decision.options[0].label, /继续/);
  assert.match(decision.options[0].description, /ABC12/);
  assert.deepEqual(resolveEntrySelection(decision, 'resume-session'), {
    mode: 'resume-session',
    screen: 'online'
  });
});

test('没有房主地址的旧会话不能当恢复入口，改为推荐单人', () => {
  const decision = decideAppEntry(apk(true, { code: 'ABC12' }));
  assert.equal(decision.kind, 'picker');
  if (decision.kind !== 'picker') return;
  assert.equal(decision.options.some(option => option.mode === 'resume-session'), false);
  assert.equal(decision.recommended, 'solo');
});

test('单人入口与局域网能力、会话、构建模式都无关', () => {
  for (const input of [apk(true), apk(false), apk(true, { code: 'ZZZ99', wsUrl: 'ws://10.0.0.2:8090/ws' })]) {
    const decision = decideAppEntry(input);
    assert.equal(canPlaySolo(decision), true);
    assert.deepEqual(resolveEntrySelection(decision, 'solo'), { mode: 'solo', screen: 'solo' });
  }
});

test('运行时探测：非原生环境一律按浏览器处理，插件探测不抛错', () => {
  assert.deepEqual(describeModeRuntime(undefined, false), {
    isNativePlatform: false,
    platform: null,
    hasLanHost: false
  });
  // Capacitor 存在但返回 web：属于浏览器，不能出现 APK 入口。
  const web = describeModeRuntime({ isNativePlatform: () => false, getPlatform: () => 'web' }, false);
  assert.equal(decideAppEntry({ runtime: web, forcedMode: 'online' }).kind, 'direct');
  // 原生 iOS 没有 LanHost：也不是 APK 入口环境。
  const ios = describeModeRuntime({ isNativePlatform: () => true, getPlatform: () => 'ios' }, false);
  assert.equal(isApkRuntime(ios), false);
  assert.equal(decideAppEntry({ runtime: ios }).kind, 'direct');
});

test('单机与联机界面互斥：进入单人后联机意图被清空，返回入口再进联机不带入单人会话', () => {
  const decision = decideAppEntry(apk(true, { code: 'ABC12', wsUrl: 'ws://192.168.1.23:8090/ws' }));
  const picker = createModeSession(decision);
  assert.equal(picker.screen, 'picker');

  const online = enterMode(picker, 'resume-session', { resumeTarget: 'ws://192.168.1.23:8090/ws' });
  assert.equal(online.screen, 'online');
  assert.equal(online.onlineIntent, 'resume-session');
  assert.equal(online.resumeTarget, 'ws://192.168.1.23:8090/ws');

  // 回入口 → 切单人：恢复地址必须丢掉，否则单机路径会带着上一桌的房主地址。
  const back = backToPicker(online);
  assert.deepEqual(back, { screen: 'picker', session: online.session, onlineIntent: null, resumeTarget: null });
  const solo = enterMode(back, 'solo');
  assert.equal(solo.screen, 'solo');
  assert.equal(solo.onlineIntent, null);
  assert.equal(solo.resumeTarget, null);
  assert(solo.session > online.session, '每次进入玩法都要换 session，强制重挂载');

  // 再建房：从单机回入口后进入联机，不带任何单人残留。
  const create = enterMode(backToPicker(solo), 'create-room');
  assert.equal(create.screen, 'online');
  assert.equal(create.onlineIntent, 'create-room');
  assert.equal(create.resumeTarget, null);
  assert(create.session > solo.session);
});
