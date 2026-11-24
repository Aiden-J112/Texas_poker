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
 *
 * 可选环境变量：
 *   APK_PROXY=127.0.0.1:7890  # 需要代理下载依赖时设置，脚本会转成 Gradle 的代理参数
 *
 * 应用图标：图标资源由 scripts/generate-app-icon.mjs 生成并随仓库提交，构建前会跑一次
 * `--check` 确认磁盘上的图标与生成脚本一致（不一致就报错并提示重新生成，而不是悄悄改写）。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

const args = new Set(process.argv.slice(2));
const syncOnly = args.has('--sync-only');
const skipWeb = args.has('--skip-web');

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

function main() {
  log(`仓库根目录：${repoRoot}`);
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

  // 3) 打调试包。Gradle 需要代理时由 APK_PROXY 提供。
  ensureDebugKeystore(env);
  const gradleArgs = ['-p', path.join(repoRoot, 'android'), 'assembleDebug', '--console=plain'];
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
