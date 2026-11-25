/**
 * 安卓正式签名与版本号的共享读取逻辑。
 *
 * 只有一处来源：
 * - 版本：`android/version.properties`（Gradle、build-apk、verify、bump 都读它）；
 * - 签名：`android/keystore.properties` → 环境变量 `TP_RELEASE_*`（Gradle 的读取顺序与这里一致）。
 *
 * 本模块只做读取与校验，不生成密钥、不写任何口令。构建脚本拿它做「缺配置就中文拒绝」的前置检查，
 * 测试拿它验证缺文件时的报错路径，避免真的要跑 Gradle 才能发现问题。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));

/** 仓库根目录（scripts/ 的上一级）。 */
export const repoRoot = path.resolve(scriptDir, '..');

export const versionPropertiesPath = path.join(repoRoot, 'android', 'version.properties');
export const keystorePropertiesPath = path.join(repoRoot, 'android', 'keystore.properties');
/** 与 Gradle 的 `file(...)` 语义一致：相对路径以 android/app 为基准。 */
export const androidAppDir = path.join(repoRoot, 'android', 'app');

/**
 * 解析 `.properties` 文本（Java properties 的常用子集）。
 *
 * 支持 `#`/`!` 注释、`key=value`、`key:value`，以及 `\\`、`\:`、`\=`、`\n`、`\t` 转义。
 * 按 UTF-8 解码（与 Gradle 侧的 `withReader('UTF-8')` 对齐），所以中文口令也能用。
 * 不实现多行续行——签名配置不需要，写错时也会被后面的校验拦住。
 */
export function parseProperties(text) {
  // 去掉 UTF-8 BOM：Windows PowerShell 5.1 的 Set-Content -Encoding UTF8 会写 BOM，
  // 不去掉时第一个键会变成「BOM+versionCode」，表现为「文件明明有却读不到」。
  const source = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const result = {};
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const separatorIndex = findSeparatorIndex(line);
    if (separatorIndex < 0) continue;
    const key = unescapeProperties(line.slice(0, separatorIndex).trim());
    const value = unescapeProperties(line.slice(separatorIndex + 1).trim());
    if (key) result[key] = value;
  }
  return result;
}

function findSeparatorIndex(line) {
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '=' || char === ':') return index;
  }
  return -1;
}

function unescapeProperties(value) {
  return value.replace(/\\(.)/g, (_, char) => {
    switch (char) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      default: return char;
    }
  });
}

/**
 * 读取版本号唯一来源。
 *
 * @returns {{ ok: true, versionCode: number, versionName: string, sourcePath: string }
 *   | { ok: false, problems: string[], sourcePath: string }}
 */
export function readApkVersion() {
  const sourcePath = versionPropertiesPath;
  if (!fs.existsSync(sourcePath)) {
    return {
      ok: false,
      sourcePath,
      problems: [`缺少版本号唯一来源 android/version.properties（预期路径：${sourcePath}）。`],
    };
  }
  const properties = parseProperties(fs.readFileSync(sourcePath, 'utf8'));
  const versionCodeText = (properties.versionCode ?? '').trim();
  const versionName = (properties.versionName ?? '').trim();
  const problems = [];
  if (!/^\d+$/.test(versionCodeText)) {
    problems.push(`versionCode 必须是正整数，当前为「${versionCodeText}」。`);
  } else if (Number(versionCodeText) < 1) {
    problems.push('versionCode 必须大于 0。');
  }
  if (!versionName) {
    problems.push('versionName 不能为空。');
  }
  if (problems.length > 0) {
    return { ok: false, sourcePath, problems };
  }
  return { ok: true, sourcePath, versionCode: Number(versionCodeText), versionName };
}

const RELEASE_ENV_KEYS = ['TP_RELEASE_STORE_FILE', 'TP_RELEASE_STORE_PASSWORD', 'TP_RELEASE_KEY_ALIAS', 'TP_RELEASE_KEY_PASSWORD'];

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function isAbsolutePath(candidate) {
  return path.isAbsolute(candidate) || /^[A-Za-z]:[\\/]/.test(candidate);
}

/**
 * 读取正式签名配置（与 android/app/build.gradle 的读取顺序一致）。
 *
 * 优先级：`android/keystore.properties` → 环境变量 `TP_RELEASE_*`。
 * 密钥库相对路径以 `android/app` 为基准解析（Gradle 在 app 模块里调用 `file()`）。
 *
 * @param {{ env?: Record<string, string | undefined>, rootDir?: string }} [options]
 * @returns {{ ok: true, storeFile: string, storePassword: string, keyAlias: string,
 *   keyPassword: string, source: 'keystore.properties' | 'environment' }
 *   | { ok: false, problems: string[], hint: string }}
 */
export function readReleaseSigningConfig(options = {}) {
  const env = options.env ?? process.env;
  const root = options.rootDir ?? repoRoot;
  const propertiesPath = path.join(root, 'android', 'keystore.properties');
  const properties = fs.existsSync(propertiesPath)
    ? parseProperties(fs.readFileSync(propertiesPath, 'utf8'))
    : {};
  const fromFile = Object.keys(properties).length > 0;

  const pick = (propertyName, envName) =>
    fromFile
      ? firstNonEmpty(properties[propertyName], env?.[envName])
      : firstNonEmpty(env?.[envName]);

  const storeFileText = pick('storeFile', 'TP_RELEASE_STORE_FILE');
  const storePassword = pick('storePassword', 'TP_RELEASE_STORE_PASSWORD');
  const keyAlias = pick('keyAlias', 'TP_RELEASE_KEY_ALIAS');
  const keyPassword = pick('keyPassword', 'TP_RELEASE_KEY_PASSWORD');

  const problems = [];
  if (!storeFileText) problems.push('缺少 storeFile（签名库路径）。');
  if (!storePassword) problems.push('缺少 storePassword（签名库口令）。');
  if (!keyAlias) problems.push('缺少 keyAlias（密钥别名）。');
  if (!keyPassword) problems.push('缺少 keyPassword（密钥口令）。');

  const storeFile = storeFileText
    ? (isAbsolutePath(storeFileText) ? storeFileText : path.resolve(path.join(root, 'android', 'app'), storeFileText))
    : null;
  if (storeFile && !fs.existsSync(storeFile)) {
    problems.push(`签名库文件不存在：${storeFile}（检查 storeFile 是否写对，窗口路径注意用正斜杠或双反斜杠）。`);
  }

  if (problems.length > 0) {
    return {
      ok: false,
      problems,
      hint: [
        '正式签名未配置，已拒绝构建 release 包（不会退回调试签名）。',
        '',
        '处理办法（二选一）：',
        `  1) 复制 android/keystore.properties.example 为 android/keystore.properties 并填入真实值（该文件已被 .gitignore 忽略，绝不提交）；`,
        `  2) 设置环境变量 ${RELEASE_ENV_KEYS.join('、')}。`,
        '',
        '还没有签名库时用内置 JDK 生成（放到仓库之外的安全位置）：',
        '  .android-toolchain\\jdk-21.0.13.1+2\\bin\\keytool.exe -genkeypair -v -keystore D:\\secure\\texaspoker-release.jks -alias texaspoker -keyalg RSA -keysize 4096 -validity 10000',
        '',
        '完整流程见 docs/android-apk/release-signing-and-upgrade.md。',
      ].join('\n'),
    };
  }

  return {
    ok: true,
    storeFile,
    storePassword,
    keyAlias,
    keyPassword,
    source: fromFile ? 'keystore.properties' : 'environment',
  };
}

/** 按 release 构建产物约定拼出 APK 路径。 */
export function releaseApkPath(root = repoRoot) {
  return path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
}

/** 按 debug 构建产物约定拼出 APK 路径。 */
export function debugApkPath(root = repoRoot) {
  return path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
}

/** 每次 release 构建的校验值记录目录（已 gitignore，不把哈希写进受版本控制的文档）。 */
export function releaseRecordDir(root = repoRoot) {
  return path.join(root, 'output', 'apk-releases');
}

/**
 * 解析 build-apk.mjs 的命令行参数。
 *
 * 单独抽出来的原因：`--release` 必须是**显式**选项，默认仍是调试包——这条语义要被测试
 * 直接断言，而不是靠在脚本源码里数关键字。build-apk.mjs 只调用本函数。
 *
 * @param {string[]} argv 不含 node 与脚本路径的参数
 * @returns {{ mode: 'debug' | 'release', syncOnly: boolean, skipWeb: boolean, unknown: string[] }}
 */
export function resolveBuildMode(argv) {
  const args = new Set(argv ?? []);
  const known = new Set(['--release', '--sync-only', '--skip-web', '--debug']);
  return {
    mode: args.has('--release') ? 'release' : 'debug',
    syncOnly: args.has('--sync-only'),
    skipWeb: args.has('--skip-web'),
    unknown: [...args].filter((arg) => !known.has(arg)),
  };
}
