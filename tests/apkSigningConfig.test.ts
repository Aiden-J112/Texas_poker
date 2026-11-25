import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readApkVersion,
  readReleaseSigningConfig,
  releaseApkPath,
  resolveBuildMode,
  versionPropertiesPath,
} from '../scripts/apk-release-config.mjs';

/**
 * Issue #50 正式签名与覆盖升级的静态回归。
 *
 * 这里**不跑 Gradle**（工具链与 dist/ 共享，跑构建会和集成构建互相损坏），
 * 只断言配置与脚本的关键约束。这些断言针对「被误删 / 被误改」的回归：
 * - 有人删掉 release 签名绑定 → 正式包会退回未签名，安装失败；
 * - 有人改了 applicationId → 无法覆盖安装已有版本；
 * - 有人把 keystore.properties 或 .jks 提交进来 → 密钥泄露；
 * - 有人把 versionCode 写成两处 → 版本号漂移；
 * - 有人把 --release 改成默认 → 大家以为在发调试包，实际发正式包（或反之）。
 */

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const readText = (relative) => fs.readFileSync(path.join(repoRoot, relative), 'utf8');
const appBuildGradle = readText('android/app/build.gradle');
const rootGitignore = readText('.gitignore');

test('build.gradle 声明 signingConfigs.release 并绑定到 buildTypes.release', () => {
  assert.match(appBuildGradle, /signingConfigs\s*\{/, 'build.gradle 必须保留 signingConfigs 块');
  assert.match(
    appBuildGradle,
    /release\s*\{[^}]*storeFile\s+releaseKeystore/s,
    'signingConfigs.release 必须用 releaseKeystore，不能把路径硬编码进仓库',
  );
  assert.match(
    appBuildGradle,
    /storePassword\s+releaseStorePassword/,
    'signingConfigs.release 必须从配置读取口令，不能写死口令',
  );
  assert.match(appBuildGradle, /keyAlias\s+releaseKeyAlias/, 'signingConfigs.release 必须从配置读取别名');
  assert.match(
    appBuildGradle,
    /release\s*\{[^}]*signingConfig\s+signingConfigs\.release/s,
    'buildTypes.release 必须绑定 signingConfigs.release，否则产物是未签名包',
  );
  // 调试路径不能被改动：其他人的票依赖 npm run apk:debug 继续可用。
  assert.match(
    appBuildGradle,
    /debug\s*\{[^}]*\.debug-keystore\/debug\.keystore/s,
    '调试签名必须仍指向 android/.debug-keystore/debug.keystore',
  );
});

test('release 缺签名配置时用中文报错拦截，而不是静默出包', () => {
  assert.match(appBuildGradle, /tasks\.register\('validateReleaseSigning'\)/, '必须注册 validateReleaseSigning 任务');
  assert.match(
    appBuildGradle,
    /tasks\.matching\s*\{[^}]*preReleaseBuild[^}]*\}\.configureEach\s*\{\s*dependsOn 'validateReleaseSigning'/s,
    'release 变体任务必须依赖 validateReleaseSigning，缺配置时构建中止',
  );
  assert.match(appBuildGradle, /GradleException\(releaseSigningProblem\)/, '缺配置时必须抛 GradleException（中文提示）');
  assert.match(appBuildGradle, /尚未配置正式签名/, '缺配置提示必须是中文且说明不会退回调试签名');
  // 配置读取顺序必须和 scripts/apk-release-config.mjs 一致：properties 文件 → 环境变量。
  assert.match(appBuildGradle, /keystore\.properties/, '必须读取 android/keystore.properties');
  for (const envName of [
    'TP_RELEASE_STORE_FILE',
    'TP_RELEASE_STORE_PASSWORD',
    'TP_RELEASE_KEY_ALIAS',
    'TP_RELEASE_KEY_PASSWORD',
  ]) {
    assert.match(appBuildGradle, new RegExp(envName), `必须支持环境变量 ${envName}`);
  }
});

test('applicationId 保持 com.texaspoker.lan（覆盖安装的前提）', () => {
  assert.match(
    appBuildGradle,
    /applicationId\s+"com\.texaspoker\.lan"/,
    'applicationId 必须仍是 com.texaspoker.lan，否则无法覆盖安装已有版本',
  );
  const capacitorConfig = readText('capacitor.config.ts');
  assert.match(
    capacitorConfig,
    /appId:\s*'com\.texaspoker\.lan'/,
    'capacitor.config.ts 的 appId 必须与 applicationId 一致',
  );
});

test('versionCode / versionName 只有 android/version.properties 一个来源', () => {
  assert.match(appBuildGradle, /rootProject\.file\('version\.properties'\)/, 'Gradle 必须从 android/version.properties 读版本');
  assert.match(appBuildGradle, /versionCode\s+apkVersionCode\b/, 'versionCode 必须引用读到的值');
  assert.match(appBuildGradle, /versionName\s+apkVersionNameText\b/, 'versionName 必须引用读到的值');
  assert.doesNotMatch(
    appBuildGradle,
    /versionCode\s+\d+\s*$/m,
    'build.gradle 不允许再写死 versionCode 字面量（会出现两个来源）',
  );
  assert.doesNotMatch(
    appBuildGradle,
    /versionName\s+"[^"]*"\s*$/m,
    'build.gradle 不允许再写死 versionName 字面量（会出现两个来源）',
  );

  const version = readApkVersion();
  assert.equal(version.ok, true, `android/version.properties 必须可读：${version.ok ? '' : version.problems?.join(' ')}`);
  assert.ok(Number.isInteger(version.versionCode) && version.versionCode > 0, 'versionCode 必须是正整数');
  assert.ok(version.versionName.length > 0, 'versionName 不能为空');
  assert.equal(version.sourcePath, versionPropertiesPath, '版本号来源路径必须是 android/version.properties');
});

test('正式签名文件与签名库都不入库', () => {
  const ignoreRules = rootGitignore;
  assert.match(ignoreRules, /^android\/keystore\.properties$/m, '.gitignore 必须忽略 android/keystore.properties');
  const hasJksRule = /^android\/\*\*\/\*\.jks$/m.test(ignoreRules);
  const hasKeystoreRule = /^android\/\*\*\/\*\.keystore$/m.test(ignoreRules);
  assert.ok(hasJksRule || hasKeystoreRule, '.gitignore 必须兜底忽略 android/ 下的 .jks/.keystore 签名库');
  assert.match(ignoreRules, /^output\/apk-releases\/$/m, '.gitignore 必须忽略发布校验值目录 output/apk-releases/');

  // 模板必须存在，但只能是占位值（防止有人把真实口令填进 example 再提交）。
  const example = readText('android/keystore.properties.example');
  assert.match(example, /^storeFile=/m, '模板必须给出 storeFile 示例');
  assert.doesNotMatch(example, /storePassword=(?!在此填写)/, '模板里的 storePassword 只能是占位文字，不能是真实口令');

  // 真实的 keystore.properties 若存在，必须确实被 git 忽略（用 git check-ignore 复核规则真的生效）。
  const gitCheck = spawnSync('git', ['check-ignore', '--no-index', 'android/keystore.properties'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (gitCheck.error) {
    // 没装 git 时跳过这条（CI 默认有 git，本地偶尔没有）。
  } else {
    assert.equal(gitCheck.status, 0, 'git 必须真正忽略 android/keystore.properties（规则写错会漏掉）');
  }

  // 版本库里不能出现任何签名库或口令文件。
  const tracked = spawnSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' });
  if (!tracked.error && tracked.status === 0) {
    const leaked = tracked.stdout
      .split(/\r?\n/)
      .filter((file) => /(\.jks|\.keystore|keystore\.properties)$/i.test(file))
      .filter((file) => !file.endsWith('keystore.properties.example'));
    assert.deepEqual(leaked, [], `签名材料被提交进版本库：${leaked.join(', ')}（必须移出并轮换密钥）`);
  }
});

test('build-apk.mjs 的 --release 是显式分支，默认仍是调试包', () => {
  const buildScript = readText('scripts/build-apk.mjs');
  assert.match(buildScript, /--release/, '脚本必须支持 --release');
  assert.match(buildScript, /resolveBuildMode\(/, '构建模式必须走 resolveBuildMode（默认非 release）');
  assert.match(buildScript, /assembleRelease/, '正式包必须调用 Gradle assembleRelease');
  assert.match(buildScript, /assembleDebug/, '调试包路径必须保留 assembleDebug');
  assert.match(buildScript, /createHash\('sha256'\)/, '必须用 node:crypto 算 SHA-256，不依赖外部命令');
  assert.match(buildScript, /releaseRecordDir\(/, '校验值必须写入 gitignore 的记录目录，而不是受版本控制的文档');

  // npm 入口：lead 集成时只执行 npm run apk:release 这一条。
  const packageJson = JSON.parse(readText('package.json'));
  assert.equal(
    packageJson.scripts['apk:release'],
    'node scripts/build-apk.mjs --release',
    'package.json 必须提供 apk:release 入口',
  );
  assert.equal(packageJson.scripts['apk:debug'], 'node scripts/build-apk.mjs', '调试入口不能被改动');
  assert.equal(packageJson.scripts['apk:sync'], 'node scripts/build-apk.mjs --sync-only', '同步入口不能被改动');

  // 默认语义：不传参数 = debug；只有显式 --release 才是 release。
  assert.equal(resolveBuildMode([]).mode, 'debug', '不传参数时必须是调试包');
  assert.equal(resolveBuildMode(['--skip-web']).mode, 'debug', '--skip-web 不能意外切到正式包');
  assert.equal(resolveBuildMode(['--sync-only']).mode, 'debug', '--sync-only 不能意外切到正式包');
  assert.equal(resolveBuildMode(['--release']).mode, 'release', '--release 必须切到正式包');
  assert.equal(resolveBuildMode(['--release', '--skip-web']).mode, 'release', '--release 与 --skip-web 可以组合');
  assert.deepEqual(resolveBuildMode(['--bogus']).unknown, ['--bogus'], '未知参数要能被识别');
});

test('正式签名配置缺失时读取结果为失败并给出中文指引', () => {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-signing-test-'));
  try {
    fs.mkdirSync(path.join(emptyRoot, 'android'), { recursive: true });
    const missing = readReleaseSigningConfig({ rootDir: emptyRoot, env: {} });
    assert.equal(missing.ok, false, '没有 keystore.properties 与 TP_RELEASE_* 时必须判定为未配置');
    assert.ok(missing.problems.length >= 4, '必须逐项列出缺什么');
    assert.match(missing.hint, /拒绝构建 release 包/, '提示必须明确拒绝构建正式包');
    assert.match(missing.hint, /keystore\.properties\.example/, '提示必须给出可执行的处理办法');

    // 只配部分环境变量也算未就绪（不能半套配置就出包）。
    const partial = readReleaseSigningConfig({
      rootDir: emptyRoot,
      env: { TP_RELEASE_STORE_FILE: 'D:/secure/release.jks' },
    });
    assert.equal(partial.ok, false, '只配 storeFile 也必须判定为未就绪');
    assert.ok(
      partial.problems.some((problem) => problem.includes('storePassword')),
      '必须指出缺 storePassword',
    );
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }
});

test('keystore.properties 完整时解析成功（相对路径按 android/app 解析）', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-signing-ok-'));
  try {
    const appDir = path.join(tempRoot, 'android', 'app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'release.jks'), 'placeholder-keystore', 'utf8');
    fs.writeFileSync(
      path.join(tempRoot, 'android', 'keystore.properties'),
      ['storeFile=release.jks', 'storePassword=秘密口令', 'keyAlias=texaspoker', 'keyPassword=秘密口令'].join('\n'),
      'utf8',
    );
    const config = readReleaseSigningConfig({ rootDir: tempRoot, env: {} });
    assert.equal(config.ok, true, `配置齐备时必须成功：${config.ok ? '' : config.problems?.join(' ')}`);
    assert.equal(config.keyAlias, 'texaspoker');
    assert.equal(config.storeFile, path.join(appDir, 'release.jks'), '相对 storeFile 必须按 android/app 解析');

    // 文件存在但路径写错时要报「文件不存在」，而不是把 Gradle 堆栈甩给用户。
    fs.writeFileSync(
      path.join(tempRoot, 'android', 'keystore.properties'),
      ['storeFile=不存在.jks', 'storePassword=秘密口令', 'keyAlias=texaspoker', 'keyPassword=秘密口令'].join('\n'),
      'utf8',
    );
    const wrongPath = readReleaseSigningConfig({ rootDir: tempRoot, env: {} });
    assert.equal(wrongPath.ok, false, '签名库路径写错时必须判定为未就绪');
    assert.ok(
      wrongPath.problems.some((problem) => problem.includes('签名库文件不存在')),
      '必须明确提示签名库文件不存在',
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('正式包产物路径与调试包路径分开', () => {
  const apkPath = releaseApkPath(repoRoot);
  assert.ok(apkPath.endsWith(path.join('outputs', 'apk', 'release', 'app-release.apk')), '正式包必须在 release 目录下');
  assert.ok(!apkPath.includes(`${path.sep}debug${path.sep}`), '正式包不能落在 debug 目录');
});

test('发布文档存在且写明升级与校验步骤', () => {
  const docPath = path.join(repoRoot, 'docs', 'android-apk', 'release-signing-and-upgrade.md');
  assert.ok(fs.existsSync(docPath), '必须新增 docs/android-apk/release-signing-and-upgrade.md');
  const doc = fs.readFileSync(docPath, 'utf8');
  assert.match(doc, /keytool/, '文档必须给出 keytool 生成签名库的命令');
  assert.match(doc, /apk:release/, '文档必须给出正式包构建命令');
  assert.match(doc, /SHA-256/i, '文档必须说明校验值记录方式');
  assert.match(doc, /adb install -r/, '文档必须给出覆盖安装命令');
  assert.match(doc, /versionCode/, '文档必须说明 versionCode 严格递增规则');
  assert.match(doc, /未测/, '真机项未验证时必须明确标注「未测」');

  const verificationDoc = path.join(repoRoot, 'docs', 'android-apk', 'apk-build-and-device-verification.md');
  const verification = fs.readFileSync(verificationDoc, 'utf8');
  assert.match(verification, /正式签名与发布包/, 'APK 构建文档必须新增「正式签名与发布包」小节');
  assert.match(verification, /release-signing-and-upgrade\.md/, '小节必须链接到新文档');
});
