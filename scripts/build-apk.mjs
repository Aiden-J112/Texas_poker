#!/usr/bin/env node
/**
 * 安卓调试包构建脚本。
 *
 * 流程：vite 产出网页资源 → npx cap copy 同步进 APK → Gradle assembleDebug → 打印 APK 路径。
 *
 * 之所以用 Node 脚本而不是 npm 里的一行 shell：
 * 1) 跨平台（Windows / macOS / Linux 都能跑）；
 * 2) 由脚本自己设置 JDK / Android SDK / Gradle 缓存与临时目录的环境变量，
 *    避免 Gradle 因 TMP 指向系统临时目录而加载 native-platform.dll 失败；
 * 3) 工具链缺失时能用中文直接说清缺什么。
 *
 * 用法：
 *   node scripts/build-apk.mjs            # 完整构建（网页 + 同步 + 打包）
 *   node scripts/build-apk.mjs --sync-only  # 只构建网页并同步到 android 工程
 *   node scripts/build-apk.mjs --skip-web   # 复用已有 dist，直接同步 + 打包
 *   node scripts/build-apk.mjs --release    # 正式签名包 assembleRelease（需要 android/keystore.properties）
 *
 * 可选环境变量：
 *   APK_PROXY=127.0.0.1:7890  # 需要代理下载依赖时设置，脚本会转成 Gradle 的代理参数
 *   TP_RELEASE_STORE_FILE / TP_RELEASE_STORE_PASSWORD / TP_RELEASE_KEY_ALIAS / TP_RELEASE_KEY_PASSWORD
 *                             # 正式签名配置（也可写在 android/keystore.properties）
 *
 * 应用图标：图标资源由 scripts/generate-app-icon.mjs 生成并随仓库提交，构建前会跑一次
 * `--check` 确认磁盘上的图标与生成脚本一致（不一致就报错并提示重新生成，而不是悄悄改写）。
 */

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  readApkVersion,
  readReleaseSigningConfig,
  releaseApkPath,
  releaseRecordDir,
  resolveBuildMode,
} from './apk-release-config.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

// 默认仍是调试包：--release 必须显式给出，避免误发未签名/调试签名的包。
// 参数解析放在 apk-release-config.mjs，测试可以直接断言这个默认语义。
const buildMode = resolveBuildMode(process.argv.slice(2));
const syncOnly = buildMode.syncOnly;
const skipWeb = buildMode.skipWeb;
const releaseBuild = buildMode.mode === 'release';

/** 构建过程中统一输出的前缀，便于在 npm 日志里分辨。 */
const logPrefix = '[apk]';

function log(message) {
  console.log(`${logPrefix} ${message}`);
}

function fail(message, hint) {
  console.error(`\n${logPrefix} 构建失败：${message}`);
  if (hint) {
    console.error(`\n${hint}`);
  }
  process.exit(1);
}

/** 工具链路径：全部锁定在仓库内的 .android-toolchain，不依赖机器上的全局安装。 */
const toolchainRoot = path.join(repoRoot, '.android-toolchain');
const jdkHome = path.join(toolchainRoot, 'jdk-21.0.13.1+2');
const sdkHome = path.join(toolchainRoot, 'sdk');
const gradleHome = path.join(toolchainRoot, 'gradle-home');
const tmpDir = path.join(toolchainRoot, 'tmp');
const gradleDirName = 'gradle-8.11.1';

function findGradleLauncher() {
  const gradleBinDir = path.join(toolchainRoot, gradleDirName, 'bin');
  if (!fs.existsSync(gradleBinDir)) {
    return null;
  }
  // Windows 用 gradle.bat，其它平台用 gradle。
  const candidates = process.platform === 'win32'
    ? ['gradle.bat', 'gradle']
    : ['gradle', 'gradle.bat'];
  for (const name of candidates) {
    const full = path.join(gradleBinDir, name);
    if (fs.existsSync(full)) {
      return full;
    }
  }
  return null;
}

function checkToolchain() {
  if (!fs.existsSync(toolchainRoot)) {
    fail(
      '未找到 .android-toolchain 目录。',
      [
        '本项目约定把构建工具链放在仓库根的 .android-toolchain/ 下（不入版本库）。',
        '需要的目录结构：',
        '  .android-toolchain/jdk-21.0.13.1+2/   JDK 21',
        '  .android-toolchain/sdk/               Android SDK（platforms/android-35、build-tools/35.0.0、platform-tools）',
        `  .android-toolchain/${gradleDirName}/  Gradle 8.11.1`,
        '',
        '请先准备工具链，或按 docs/android-apk 下的说明配置后再运行 npm run apk:debug。',
      ].join('\n'),
    );
  }

  const missing = [];
  if (!fs.existsSync(path.join(jdkHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'))) {
    missing.push(`JDK 21：${jdkHome}`);
  }
  if (!fs.existsSync(path.join(sdkHome, 'platforms', 'android-35'))) {
    missing.push(`Android SDK 平台 android-35：${path.join(sdkHome, 'platforms', 'android-35')}`);
  }
  if (!fs.existsSync(path.join(sdkHome, 'build-tools', '35.0.0'))) {
    missing.push(`Android build-tools 35.0.0：${path.join(sdkHome, 'build-tools', '35.0.0')}`);
  }
  const gradleLauncher = findGradleLauncher();
  if (!gradleLauncher) {
    missing.push(`Gradle ${gradleDirName}：${path.join(toolchainRoot, gradleDirName, 'bin')}`);
  }
  if (!fs.existsSync(path.join(repoRoot, 'android'))) {
    missing.push(`android/ 工程目录：${path.join(repoRoot, 'android')}（先执行 npx cap add android）`);
  }

  if (missing.length > 0) {
    fail(
      '工具链不完整：\n  - ' + missing.join('\n  - '),
      '请补齐上述路径后重试。工具链不入版本库，见 .gitignore 中的 .android-toolchain/。',
    );
  }

  return gradleLauncher;
}

/**
 * 组装子进程环境变量。
 *
 * Gradle 在这些目录里读写缓存与临时文件；把 TMP/TEMP/TMPDIR 指到仓库内，
 * 才能避免本机上 native-platform.dll 加载失败的问题。
 */
function buildEnv() {
  for (const dir of [gradleHome, tmpDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const env = { ...process.env };
  env.JAVA_HOME = jdkHome;
  env.ANDROID_HOME = sdkHome;
  env.ANDROID_SDK_ROOT = sdkHome;
  env.GRADLE_USER_HOME = gradleHome;
  env.TMPDIR = tmpDir;
  env.TEMP = tmpDir;
  env.TMP = tmpDir;
  env.LANG = env.LANG || 'zh_CN.UTF-8';
  return env;
}

/** 统一用当前 Node 直接跑 JS 入口，避免 Windows 上 npx/.cmd 的解析差异。 */
function runNodeScript(entryRelativePath, entryArgs, description, env) {
  const entry = path.join(repoRoot, entryRelativePath);
  if (!fs.existsSync(entry)) {
    fail(`找不到 ${entryRelativePath}，依赖可能未安装完整。`, '请先执行 npm install。');
  }
  log(`${description}…`);
  const result = spawnSync(process.execPath, [entry, ...entryArgs], {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
  });
  if (result.error) {
    fail(`${description}时无法启动子进程：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${description}失败（退出码 ${result.status}）。`);
  }
}

function runGradle(gradleLauncher, gradleArgs, env) {
  log(`执行 Gradle：${gradleArgs.join(' ')}`);
  // Windows 上 gradle.bat 不是可执行文件，spawnSync 直接调用会 EINVAL，
  // 必须交给 cmd /c 解析；其它平台照常直接执行 gradle 脚本。
  const onWindows = process.platform === 'win32';
  const command = onWindows ? process.env.ComSpec || 'cmd.exe' : gradleLauncher;
  const commandArgs = onWindows
    ? ['/d', '/s', '/c', `"${gradleLauncher}"`, ...gradleArgs]
    : gradleArgs;
  const result = spawnSync(command, commandArgs, {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
    windowsVerbatimArguments: onWindows,
  });
  if (result.error) {
    fail(`无法启动 Gradle：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      `Gradle 构建失败（退出码 ${result.status}）。`,
      '常见原因：依赖下载被网络阻断（可设置 APK_PROXY=127.0.0.1:7890 后重试）、SDK 组件缺失。',
    );
  }
}

/**
 * 把 APK_PROXY 转成 Gradle 的代理参数（调试与正式构建共用）。
 *
 * 行为与原先写在 main() 里的调试路径一致：设置了 APK_PROXY 才追加 -D*.proxyHost/Port。
 */
function applyProxyOptions(env) {
  const proxy = process.env.APK_PROXY;
  const gradleOpts = [];
  if (proxy) {
    const [host, port] = proxy.split(':');
    if (host && port) {
      gradleOpts.push(
        `-Dhttps.proxyHost=${host}`,
        `-Dhttps.proxyPort=${port}`,
        `-Dhttp.proxyHost=${host}`,
        `-Dhttp.proxyPort=${port}`,
      );
      log(`已启用代理：${proxy}`);
    }
  }
  if (gradleOpts.length > 0) {
    env.GRADLE_OPTS = [process.env.GRADLE_OPTS, gradleOpts.join(' ')].filter(Boolean).join(' ');
  }
}

/**
 * 安装命令提示。
 *
 * 本机 `adb` 不在 PATH 上，必须用工具链里的 platform-tools/adb.exe；
 * 存在时直接打印完整绝对路径，避免发布者照着文档敲 adb 却报「找不到命令」。
 */
function adbInstallHint(apkPath) {
  const adbName = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const toolchainAdb = path.join(sdkHome, 'platform-tools', adbName);
  const adb = fs.existsSync(toolchainAdb) ? `& "${toolchainAdb}"` : 'adb';
  return `${adb} install -r "${apkPath}"`;
}

/**
 * 正式签名包的产物后处理：算 SHA-256、写构建记录、打印安装与升级命令。
 *
 * 校验值不写进受版本控制的文档，而是落到 `output/apk-releases/`（已 gitignore）：
 * 每次发布都留下一条可追溯记录，仓库里不留会过期的哈希。
 */
function finishReleaseBuild() {
  const apkPath = releaseApkPath(repoRoot);
  if (!fs.existsSync(apkPath)) {
    fail('Gradle 报告成功，但没有找到预期的正式签名 APK。', `预期路径：${apkPath}`);
  }
  const version = readApkVersion();
  if (!version.ok) {
    fail(`构建完成但读不出版本号：${version.problems.join(' ')}`);
  }
  const bytes = fs.readFileSync(apkPath);
  const { size } = fs.statSync(apkPath);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();

  const recordDir = releaseRecordDir(repoRoot);
  fs.mkdirSync(recordDir, { recursive: true });
  const recordPath = path.join(recordDir, `v${version.versionName}-${version.versionCode}-${sha256.slice(0, 12)}.json`);
  const record = {
    builtAt: new Date().toISOString(),
    versionCode: version.versionCode,
    versionName: version.versionName,
    applicationId: 'com.texaspoker.lan',
    apkPath,
    sizeBytes: size,
    sha256,
    command: 'npm run apk:release',
    builtBy: process.env.USERNAME || process.env.USER || 'unknown',
  };
  fs.writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');

  log('正式签名包构建完成。');
  console.log(`\n版本：versionName ${version.versionName}（versionCode ${version.versionCode}）`);
  console.log(`路径：${apkPath}`);
  console.log(`大小：${size} 字节（${(size / 1024 / 1024).toFixed(2)} MB）`);
  console.log(`SHA-256：${sha256}`);
  console.log(`构建记录：${recordPath}`);
  console.log('\n校验签名与版本：node scripts/verify-apk-signature.mjs');
  console.log(`安装／升级（覆盖安装保留设置）：${adbInstallHint(apkPath)}`);
}

/**
 * 确保调试签名库存在。
 *
 * `android/app/build.gradle` 把调试签名指向 `android/.debug-keystore/debug.keystore`，
 * 因为本机无法写 `%USERPROFILE%\.android`（AGP 会因 debug.keystore.lock 报 AccessDeniedException）。
 * 该签名库不入版本库，因此新克隆的仓库必须先由本脚本生成一次；
 * 密钥口令与别名与 AGP 默认调试签名一致，不影响安装与覆盖升级。
 */
function ensureDebugKeystore(env) {
  const keystoreDir = path.join(repoRoot, 'android', '.debug-keystore');
  const keystore = path.join(keystoreDir, 'debug.keystore');
  if (fs.existsSync(keystore)) return;

  fs.mkdirSync(keystoreDir, { recursive: true });
  log('未找到调试签名库，正在生成（仅首次）…');
  const keytool = path.join(jdkHome, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool');
  const result = spawnSync(keytool, [
    '-genkeypair',
    '-keystore', keystore,
    '-storepass', 'android',
    '-keypass', 'android',
    '-alias', 'androiddebugkey',
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-dname', 'CN=Android Debug,O=Android,C=US',
  ], { cwd: repoRoot, env, stdio: 'inherit' });

  if (result.error || result.status !== 0) {
    fail(
      `生成调试签名库失败：${result.error?.message ?? `退出码 ${result.status}`}`,
      `可以手工执行：\n  "${keytool}" -genkeypair -keystore "${keystore}" -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US"`,
    );
  }
  log('调试签名库已生成。');
}

/**
 * 校验应用图标资源与生成脚本一致。
 *
 * 图标本身随仓库提交（Gradle 只认 res/ 下的文件，不能运行时生成），
 * 这里只做一致性检查：有人改了图形参数却忘了重新生成时，尽早用中文报错，
 * 而不是打出一个图标和源码对不上的包。
 */
function checkAppIcon(env) {
  const entry = path.join(repoRoot, 'scripts', 'generate-app-icon.mjs');
  if (!fs.existsSync(entry)) {
    fail('找不到 scripts/generate-app-icon.mjs，无法校验应用图标。');
  }
  log('校验应用图标资源…');
  const result = spawnSync(process.execPath, [entry, '--check'], {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
  });
  if (result.error) {
    fail(`校验应用图标时无法启动子进程：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      '应用图标与生成脚本不一致。',
      '请执行 node scripts/generate-app-icon.mjs 重新生成图标（会同时刷新 docs/android-apk/icon-preview.png），再重新构建。',
    );
  }
}

/**
 * 正式包的前置检查：版本号唯一来源可读 + 正式签名配置齐备。
 *
 * 任何一项不满足都直接退出并给出中文可执行指引。这一步刻意放在 Gradle 之前：
 * 免得先花几分钟构建网页，最后才因为没签名库而失败。
 */
function preflightReleaseEnvironment() {
  const version = readApkVersion();
  if (!version.ok) {
    fail(
      `版本号唯一来源不可用：${version.problems.join(' ')}`,
      `文件：${version.sourcePath}\n请先从版本库恢复 android/version.properties，或在其中写入合法的 versionCode 与 versionName。`,
    );
  }
  log(
    `版本号来源：${path.relative(repoRoot, version.sourcePath)}` +
    `（versionCode ${version.versionCode}，versionName ${version.versionName}）`,
  );

  const signing = readReleaseSigningConfig();
  if (!signing.ok) {
    fail(`正式签名未就绪：${signing.problems.join(' ')}`, signing.hint);
  }
  log(`正式签名来源：${signing.source === 'keystore.properties' ? 'android/keystore.properties' : '环境变量 TP_RELEASE_*'}`);
  return version;
}

function main() {
  log(`仓库根目录：${repoRoot}`);
  if (buildMode.unknown.length > 0) {
    // 不忽略未知参数：把 --release 敲成 --relase 时会静默产出调试包，是最坏的结果。
    fail(
      `无法识别的参数：${buildMode.unknown.join(' ')}`,
      '可用参数：--release（正式签名包）、--skip-web（复用已有 dist）、--sync-only（只同步资源）。',
    );
  }
  if (releaseBuild && syncOnly) {
    fail('--release 与 --sync-only 不能同时使用。', '只同步资源请用 npm run apk:sync；打正式包请去掉 --sync-only。');
  }

  // 正式包：先校验签名配置与版本来源（不依赖工具链），缺任何一项都用中文拒绝，绝不退回调试签名。
  const releaseVersion = releaseBuild ? preflightReleaseEnvironment() : null;

  const gradleLauncher = checkToolchain();
  const env = buildEnv();

  // 0) 图标资源一致性（只检查，不自动改写仓库文件）。
  checkAppIcon(env);

  // 1) 网页资源：与线上模式一致，避免打进单机模式的构建产物。
  if (!skipWeb) {
    runNodeScript('node_modules/vite/bin/vite.js', ['build', '--mode', 'online'], '构建网页资源', env);
  } else {
    log('跳过网页构建（--skip-web / --sync-only）。');
  }

  const distIndex = path.join(repoRoot, 'dist', 'index.html');
  if (!fs.existsSync(distIndex)) {
    fail('dist/index.html 不存在，没有可同步的网页资源。', '请先执行 npm run build 或去掉 --skip-web。');
  }

  // 2) 同步进 android 工程（cap copy 只复制资源，不会改写 Gradle 配置）。
  runNodeScript(
    'node_modules/@capacitor/cli/bin/capacitor',
    ['copy', 'android'],
    '同步网页资源到 android 工程',
    env,
  );

  if (syncOnly) {
    log('仅同步模式完成：android/app/src/main/assets/public 已更新。');
    return;
  }

  if (releaseBuild) {
    // 3R) 打正式签名包。不生成调试签名库，也不回退到调试签名。
    log(`正式包版本：versionName ${releaseVersion.versionName}（versionCode ${releaseVersion.versionCode}）`);
    applyProxyOptions(env);
    runGradle(gradleLauncher, ['-p', path.join(repoRoot, 'android'), 'assembleRelease', '--console=plain'], env);
    finishReleaseBuild();
    return;
  }

  // 3) 打调试包。Gradle 需要代理时由 APK_PROXY 提供。
  ensureDebugKeystore(env);
  const gradleArgs = ['-p', path.join(repoRoot, 'android'), 'assembleDebug', '--console=plain'];
  applyProxyOptions(env);

  runGradle(gradleLauncher, gradleArgs, env);

  // 4) 打印产物位置与大小。
  const apkPath = path.join(repoRoot, 'android', 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  if (!fs.existsSync(apkPath)) {
    fail('Gradle 报告成功，但没有找到预期的 APK 文件。', `预期路径：${apkPath}`);
  }
  const { size } = fs.statSync(apkPath);
  log('构建完成。');
  console.log(`\n调试包：${apkPath}`);
  console.log(`大小：${size} 字节（${(size / 1024 / 1024).toFixed(2)} MB）`);
  console.log('\n安装到已连接设备：adb install -r "' + apkPath + '"');
}

main();
