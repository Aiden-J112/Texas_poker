#!/usr/bin/env node
/**
 * 校验 APK 的签名者、versionCode、versionName 与 applicationId，输出中文结果。
 *
 * 用法：
 *   node scripts/verify-apk-signature.mjs                        # 校验 release 包（默认）
 *   node scripts/verify-apk-signature.mjs --debug                # 校验 debug 包
 *   node scripts/verify-apk-signature.mjs --apk path/to/app.apk   # 校验指定 APK
 *   node scripts/verify-apk-signature.mjs --expect-sha256 <HEX>   # 同时核对文件 SHA-256
 *   node scripts/verify-apk-signature.mjs --json                  # 输出 JSON（供脚本消费）
 *
 * 用到的工具全部在仓库内的 .android-toolchain（不入版本库）：
 *   - sdk/build-tools/35.0.0/apksigner.bat  验签（--print-certs 打印签名者）
 *   - sdk/build-tools/35.0.0/aapt.exe       dump badging 取 versionCode / applicationId
 * 不跑 Gradle，可在任意一台装了工具链的机器上独立复核发布包。
 *
 * 退出码：0 = 全部通过；1 = 校验失败或工具链缺失（消息为中文可执行指引）。
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { debugApkPath, releaseApkPath, repoRoot } from './apk-release-config.mjs';

const toolchainRoot = path.join(repoRoot, '.android-toolchain');
const jdkHome = path.join(toolchainRoot, 'jdk-21.0.13.1+2');
const sdkHome = path.join(toolchainRoot, 'sdk');
const buildToolsDir = path.join(sdkHome, 'build-tools', '35.0.0');

const logPrefix = '[verify-apk]';

function log(message) {
  console.log(`${logPrefix} ${message}`);
}

function fail(message, hint) {
  console.error(`\n${logPrefix} 校验失败：${message}`);
  if (hint) console.error(`\n${hint}`);
  process.exit(1);
}

function toolPath(name) {
  const candidates = process.platform === 'win32' ? [`${name}.bat`, `${name}.exe`, name] : [name];
  for (const candidate of candidates) {
    const full = path.join(buildToolsDir, candidate);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

/** Windows 上 .bat 需要交给 cmd 解析，其余平台直接执行。 */
function runTool(tool, toolArgs) {
  const onWindows = process.platform === 'win32' && tool.toLowerCase().endsWith('.bat');
  const command = onWindows ? process.env.ComSpec || 'cmd.exe' : tool;
  const commandArgs = onWindows ? ['/d', '/s', '/c', `"${tool}"`, ...toolArgs] : toolArgs;
  return spawnSync(command, commandArgs, {
    cwd: repoRoot,
    env: { ...process.env, JAVA_HOME: jdkHome },
    encoding: 'utf8',
    windowsVerbatimArguments: onWindows,
  });
}

function parseArgs(argv) {
  const options = { debug: false, apk: null, expectSha256: null, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--debug') options.debug = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--apk') options.apk = argv[++index];
    else if (arg === '--expect-sha256') options.expectSha256 = argv[++index];
    else fail(`无法识别的参数：${arg}`, '可用参数：--debug、--apk <路径>、--expect-sha256 <HEX>、--json。');
  }
  return options;
}

function checkToolchain() {
  if (!fs.existsSync(toolchainRoot)) {
    fail(
      '未找到 .android-toolchain 目录，无法校验 APK。',
      [
        '本项目把构建工具链锁定在仓库根的 .android-toolchain/（不入版本库）：',
        `  ${path.join(toolchainRoot, 'jdk-21.0.13.1+2')}`,
        `  ${buildToolsDir}`,
        '请按 docs/android-apk/apk-build-and-device-verification.md「2. 工具链」准备后再试。',
      ].join('\n'),
    );
  }
}

/** 从 apksigner verify --print-certs 的输出里取签名者 DN 与证书指纹。 */
function readSignature(apkPath) {
  const apksigner = toolPath('apksigner');
  if (!apksigner) {
    fail(`找不到 apksigner：${buildToolsDir}`, '请确认 .android-toolchain/sdk/build-tools/35.0.0/apksigner.bat 存在。');
  }
  const result = runTool(apksigner, ['verify', '--verbose', '--print-certs', apkPath]);
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error || result.status !== 0) {
    fail(
      `apksigner 校验未通过（退出码 ${result.status ?? '启动失败'}）。`,
      `${output.trim()}\n\n可能原因：APK 未签名、签名损坏，或用调试签名冒充正式包。`,
    );
  }
  const dn = output.match(/Signer #1 certificate DN:\s*(.+)/)?.[1]?.trim();
  const certSha256 = output.match(/Signer #1 certificate SHA-256 digest:\s*([0-9a-fA-F]+)/)?.[1]?.toUpperCase();
  const schemes = ['v1', 'v2', 'v3']
    .filter((scheme) => new RegExp(`Verified using ${scheme} scheme[^:]*:\\s*true`).test(output))
    .map((scheme) => scheme.toUpperCase());
  return { dn, certSha256, schemes, raw: output };
}

/** 用 aapt dump badging 取 applicationId / versionCode / versionName。 */
function readBadging(apkPath) {
  const aapt = toolPath('aapt');
  if (!aapt) {
    fail(`找不到 aapt：${buildToolsDir}`, '请确认 .android-toolchain/sdk/build-tools/35.0.0/aapt.exe 存在。');
  }
  const result = runTool(aapt, ['dump', 'badging', apkPath]);
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error || result.status !== 0) {
    fail(`aapt dump badging 执行失败（退出码 ${result.status ?? '启动失败'}）。`, output.trim());
  }
  const line = output.split(/\r?\n/).find((row) => row.startsWith('package:')) ?? '';
  const packageName = line.match(/name='([^']+)'/)?.[1];
  const versionCode = line.match(/versionCode='(\d+)'/)?.[1];
  const versionName = line.match(/versionName='([^']*)'/)?.[1];
  if (!packageName || !versionCode) {
    fail('无法从 APK 清单解析 applicationId / versionCode。', line || output.trim());
  }
  return { packageName, versionCode: Number(versionCode), versionName: versionName ?? '' };
}

function sha256OfFile(apkPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(apkPath)).digest('hex').toUpperCase();
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  checkToolchain();

  const apkPath = options.apk
    ? path.resolve(repoRoot, options.apk)
    : (options.debug ? debugApkPath(repoRoot) : releaseApkPath(repoRoot));
  if (!fs.existsSync(apkPath)) {
    fail(
      `找不到 APK：${apkPath}`,
      [
        '还没有构建过这个包。正式包请先执行：',
        '  npm run apk:release',
        '调试包：',
        '  npm run apk:debug',
      ].join('\n'),
    );
  }

  const signature = readSignature(apkPath);
  const badging = readBadging(apkPath);
  const sha256 = sha256OfFile(apkPath);
  const { size } = fs.statSync(apkPath);

  const isDebugSigner = /CN=Android Debug/i.test(signature.dn ?? '');
  const expectedKind = options.debug ? 'debug' : 'release';
  const problems = [];
  // 正式包绝不允许落在调试签名上；调试包反向提示（避免把调试包当正式包发出去）。
  if (expectedKind === 'release' && isDebugSigner) {
    problems.push('这是调试签名（CN=Android Debug），不是正式签名。正式包必须用 android/keystore.properties 指定的签名库。');
  }
  if (expectedKind === 'debug' && !isDebugSigner) {
    problems.push('这是正式签名包，不是调试包；校验调试包时请确认 APK 路径。');
  }
  if (badging.packageName !== 'com.texaspoker.lan') {
    problems.push(`applicationId 是 ${badging.packageName}，应为 com.texaspoker.lan（否则无法覆盖安装已有版本）。`);
  }
  if (options.expectSha256 && sha256 !== options.expectSha256.toUpperCase()) {
    problems.push(`SHA-256 不匹配：实际 ${sha256}，期望 ${options.expectSha256.toUpperCase()}。`);
  }

  const report = {
    apkPath,
    kind: expectedKind,
    sizeBytes: size,
    sha256,
    applicationId: badging.packageName,
    versionCode: badging.versionCode,
    versionName: badging.versionName,
    signerDn: signature.dn ?? '(未知)',
    signerCertSha256: signature.certSha256 ?? '(未知)',
    signatureSchemes: signature.schemes,
    debugSigner: isDebugSigner,
    ok: problems.length === 0,
    problems,
  };

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  }

  log(`APK：${apkPath}`);
  console.log(`类型：${expectedKind === 'release' ? '正式签名包' : '调试包'}`);
  console.log(`大小：${size} 字节（${(size / 1024 / 1024).toFixed(2)} MB）`);
  console.log(`SHA-256：${sha256}`);
  console.log(`applicationId：${badging.packageName}`);
  console.log(`版本：versionName ${badging.versionName || '(空)'}（versionCode ${badging.versionCode}）`);
  console.log(`签名者：${signature.dn ?? '(未知)'}`);
  console.log(`证书 SHA-256：${signature.certSha256 ?? '(未知)'}`);
  console.log(`签名方案：${signature.schemes.length > 0 ? signature.schemes.join(' / ') : '(未识别)'}`);

  if (problems.length > 0) {
    console.error(`\n${logPrefix} 校验未通过：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }

  console.log(`\n${logPrefix} 校验通过。`);
  if (expectedKind === 'release') {
    console.log('下一步：adb install -r 覆盖安装到已装同签名旧版的设备，确认设置保留（步骤见 docs/android-apk/release-signing-and-upgrade.md）。');
  }
}

main();
