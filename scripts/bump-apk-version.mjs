#!/usr/bin/env node
/**
 * 递增 APK 版本号（唯一来源：android/version.properties）。
 *
 * 用法：
 *   node scripts/bump-apk-version.mjs 1.1.0        # versionName 改为 1.1.0，versionCode 自动 +1
 *   node scripts/bump-apk-version.mjs 1.1.0 --code 12  # 显式指定 versionCode（用于补号／回滚后重发）
 *   node scripts/bump-apk-version.mjs --dry-run 1.1.0  # 只打印将要写入的内容，不改文件
 *
 * 只改 version.properties 里的两行，注释原样保留；Gradle、构建脚本与校验脚本都从这同一份文件读取，
 * 因此不存在「改了两处不一致」的问题。同签名覆盖安装要求 versionCode 严格递增，
 * 详见 docs/android-apk/release-signing-and-upgrade.md。
 */

import fs from 'node:fs';
import process from 'node:process';
import { readApkVersion, versionPropertiesPath } from './apk-release-config.mjs';

function fail(message) {
  console.error(`\n[version] 失败：${message}`);
  process.exit(1);
}

function log(message) {
  console.log(`[version] ${message}`);
}

const rawArgs = process.argv.slice(2);
const dryRun = rawArgs.includes('--dry-run');
const args = rawArgs.filter((arg) => !arg.startsWith('--'));

const codeIndex = rawArgs.indexOf('--code');
const explicitCodeText = codeIndex >= 0 ? rawArgs[codeIndex + 1] : undefined;
if (codeIndex >= 0 && (!explicitCodeText || !/^\d+$/.test(explicitCodeText))) {
  fail('--code 后面要跟一个正整数，例如 --code 12。');
}

const versionName = args[0];
if (!versionName) {
  fail('缺少新的 versionName。用法：node scripts/bump-apk-version.mjs <versionName>（如 1.1.0）。');
}
if (!/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(versionName)) {
  fail(`versionName「${versionName}」建议用语义化版本，如 1.1.0 或 1.1.0-rc.1。`);
}

const current = readApkVersion();
if (!current.ok) {
  fail(`读取当前版本失败：${current.problems.join(' ')}\n文件：${current.sourcePath}`);
}

const nextCode = explicitCodeText ? Number(explicitCodeText) : current.versionCode + 1;
if (nextCode <= current.versionCode) {
  fail(
    `新的 versionCode（${nextCode}）必须大于当前值（${current.versionCode}）：` +
    '同签名覆盖安装要求严格递增，降号会被系统拒绝（INSTALL_FAILED_VERSION_DOWNGRADE）。',
  );
}
if (versionName === current.versionName) {
  log(`提示：versionName 未变化（仍是 ${versionName}），只递增了 versionCode。`);
}

// 读时去掉 BOM、写时统一不带 BOM：手改文件时可能被编辑器/PS 5.1 写入 BOM，
// 带 BOM 时行首的 `versionCode=` 匹配不到，替换会静默落空。
const originalRaw = fs.readFileSync(versionPropertiesPath, 'utf8');
const original = originalRaw.charCodeAt(0) === 0xFEFF ? originalRaw.slice(1) : originalRaw;
const updated = original
  .replace(/^versionCode=.*$/m, `versionCode=${nextCode}`)
  .replace(/^versionName=.*$/m, `versionName=${versionName}`);

if (!/^versionCode=\d+$/m.test(updated) || !/^versionName=.+$/m.test(updated)) {
  fail('替换后格式异常，已中止（未写入文件）。请检查 android/version.properties 是否被改坏。');
}

if (dryRun) {
  log(`将写入（dry-run，未改动文件）：versionCode=${nextCode}，versionName=${versionName}`);
  process.exit(0);
}

fs.writeFileSync(versionPropertiesPath, updated, 'utf8');
log(`已更新 ${versionPropertiesPath}`);
log(`versionCode：${current.versionCode} → ${nextCode}`);
log(`versionName：${current.versionName} → ${versionName}`);
console.log('\n下一步：确认 android/keystore.properties 已配置正式签名，然后执行 npm run apk:release。');
