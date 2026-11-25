# 安卓调试 APK：构建、安装与真机验证步骤

日期：2026-11-23。对应 [Issue #41](https://github.com/Aiden-J112/Texas_poker/issues/41) 的 P2 原型。
本文记录**已在本机实际执行过**的步骤，未执行的部分单独标注为「未验证」。

## 1. 一键构建

```powershell
npm install          # 首次
npm run apk:debug    # 构建网页 + 同步进 APK + Gradle assembleDebug
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`

其它入口：
- `npm run apk:sync`：只构建网页并同步进 `android/`，不打包。
- `npm run apk:debug -- --skip-web`：复用已有 `dist/`，只同步 + 打包（改原生代码时更快）。
- `npm run apk:release`：正式签名包（`assembleRelease`），流程见 [正式签名 APK 与覆盖升级](release-signing-and-upgrade.md)。

## 2. 工具链

脚本把工具链锁定在仓库根的 `.android-toolchain/`，不依赖机器上的全局安装，也不入版本库。

| 组件 | 版本 | 位置 |
| --- | --- | --- |
| JDK | Adoptium 21.0.13.1+2 | `.android-toolchain/jdk-21.0.13.1+2` |
| Android SDK Platform | android-35 | `.android-toolchain/sdk/platforms/android-35` |
| Android Build-Tools | 35.0.0 | `.android-toolchain/sdk/build-tools/35.0.0` |
| Android Platform-Tools | 35.0.2 | `.android-toolchain/sdk/platform-tools` |
| Gradle | 8.11.1 | `.android-toolchain/gradle-8.11.1` |

缺失时脚本会用中文列出缺哪一项，而不是抛 Gradle 堆栈。

### 本机构建环境说明

1. **Gradle 缓存与临时目录必须在仓库内。** 本机把 `TMP`/`TEMP` 指向仓库外时，Gradle 加载
   `native-platform.dll` 会失败并报 `Could not initialize native services`。`scripts/build-apk.mjs`
   已自动把 `GRADLE_USER_HOME`/`TMPDIR`/`TEMP`/`TMP` 指到 `.android-toolchain/` 内，手工调 Gradle 时也要照做。

2. **本机需要代理才能下载 Gradle/Android 依赖。** 系统代理在 `127.0.0.1:7890`，而 Java 不继承系统代理。
   需要联网拉依赖时设置：

   ```powershell
   $env:APK_PROXY="127.0.0.1:7890"
   npm run apk:debug
   ```

   依赖已经缓存后不需要代理。手工用 `curl` 下载 Google 的构件时，若报
   `CRYPT_E_REVOCATION_OFFLINE`，加 `--ssl-no-revoke`。

3. **调试签名库不入版本库，首次构建自动生成。** `android/app/build.gradle` 把调试签名指向
   `android/.debug-keystore/debug.keystore`（本机无法写 `%USERPROFILE%\.android`，AGP 会因
   `debug.keystore.lock` 报 `AccessDeniedException`）。该库已在 `.gitignore` 中忽略；
   `npm run apk:debug` 发现缺失时会用内置 JDK 的 `keytool` 生成一次，口令与别名同 AGP 默认调试签名。
   已实测：删掉该库后重新构建仍能出包，签名者为 `CN=Android Debug`。

4. **几个与 Capacitor 默认模板不同的构建参数**，改动原因都写在对应文件的注释里：
   AGP 8.7.3（配合 Gradle 8.11.1）、`compileSdk`/`targetSdk` 35、全局锁定 `buildToolsVersion 35.0.0`、
   把 `node_modules/` 下模块的 `buildDir` 重定向到 `android/.build/`（本机对 `node_modules` 写入被 ACL 拒绝）。

## 3. 安装到真机

```powershell
& '.\.android-toolchain\sdk\platform-tools\adb.exe' install -r "android\app\build\outputs\apk\debug\app-debug.apk"
```

（本机 `adb` 不在 PATH 上，所以用工具链内的 `platform-tools/adb.exe`；全局装了 adb 时直接用 `adb` 亦可。）
也可以把 APK 拷到设备上允许「安装未知来源」后点击安装。覆盖安装需要沿用原调试签名。

### 原生传输层单元测试

```powershell
$env:JAVA_HOME = (Resolve-Path '.android-toolchain/jdk-21.0.13.1+2').Path
$env:ANDROID_HOME = (Resolve-Path '.android-toolchain/sdk').Path
$env:GRADLE_USER_HOME = (Resolve-Path '.android-toolchain/gradle-home').Path
$env:TEMP = (Resolve-Path '.android-toolchain/tmp').Path
$env:TMP = $env:TEMP
$env:TMPDIR = $env:TEMP
& '.\.android-toolchain\gradle-8.11.1\bin\gradle.bat' -p android testDebugUnitTest --console=plain
```

覆盖静态资源、缓存头、SPA 回退与 `/ws` 握手/收发，不需要模拟器或真机。

## 3.1 正式签名与发布包

正式签名与调试签名的区别、密钥生成与保管、版本号递增、校验值记录和覆盖升级 checklist，
单独维护在 [正式签名 APK 与覆盖升级](release-signing-and-upgrade.md)。要点：

- 构建命令 `npm run apk:release`（Gradle `assembleRelease`），产物
  `android/app/build/outputs/apk/release/app-release.apk`。
- 密钥不入库：`android/keystore.properties` 与 `android/**/*.jks` 已在 `.gitignore`；模板是
  `android/keystore.properties.example`。缺配置时脚本与 Gradle 都会用中文拒绝，不会退回调试签名。
- 版本号唯一来源是 `android/version.properties`；递增用 `node scripts/bump-apk-version.mjs <版本>`。
- 校验：`node scripts/verify-apk-signature.mjs`（apksigner + aapt，中文输出签名者与 `versionCode`）；
  构建记录（含 SHA-256）落在 `output/apk-releases/`，不写进受版本控制的文档。
- 覆盖安装：`adb install -r`，前提是 `applicationId` 相同、同签名、`versionCode` 严格递增。
- **真机未测**：截至 2026-11-24 本机 `adb devices` 为空，正式签名包的覆盖升级与设置保留没有真机证据，
  checklist 见新文档第 7.3 节。

从调试包换装正式包时必须先卸载：两者签名不同，系统会拒绝覆盖安装（`INSTALL_FAILED_UPDATE_INCOMPATIBLE`）。

## 4. 已验证的部分（2026-11-23，本机 Windows 11）

| 项目 | 结果 |
| --- | --- |
| `npm run check:fast`（71 个测试文件 + 类型检查 + 前后端构建） | 通过 |
| 协议测试页加入与重连（真实 Chrome 157，2026-11-23 当时的脚本） | 通过：房主网页可打开、同源 `/ws` 建连、浏览器入座拿到凭据、**客人刷新后房主侧仍看到原座位并标记掉线、凭本机凭据回到原座位且凭据轮换、座位数不变**；房主刷新按规则结束本桌（`Room not found`） |
| `npm run apk:debug` | 通过，BUILD SUCCESSFUL |
| APK 产物 | `app-debug.apk`，22,480,460 字节（21.44 MB），SHA256 `2A958985E210C0873FDBBC3C6820CD9BF20AFDEB6ABF8E5DBF06C129CF5B2333` |
| APK 清单 | `package=com.texaspoker.lan`，`versionCode=1`，`minSdk 24`，`targetSdk 35`，`compileSdk 35`，应用名「德州扑克」，权限含 `INTERNET`/`ACCESS_NETWORK_STATE`/`ACCESS_WIFI_STATE`/`NEARBY_WIFI_DEVICES`，**不含 `CAMERA`**（已用 `aapt dump badging` 核对） |
| APK 内容 | `assets/public/` 含 `index.html`、打包后的 JS/CSS，以及 `talibus/strategy_shared_best_ring.onnx`（16.8 MB）与 ort wasm，故首次冷启动不依赖外网 |
| 原生类 | dex 内确认存在 `LanHostPlugin`、`LanHttpServer`、`LanDiscovery`、`MainActivity` |
| 局域网行为 | `android/app/src/test/java/com/texaspoker/lan/LanHttpServerTest.java` 的 14 个 JVM 单元测试全部通过：静态资源与 MIME、哈希资源长缓存、SPA 回退（含未知资源路径）、`/ws` 握手与 clientId 下发、客户端→服务端消息保序、服务端→客户端写回、未知 clientId 静默丢弃、断开事件、重复 stop、端口占用回退、缺少 index.html 的可执行报错 |

### 2026-11-24 复审验证

| 项目 | 结果 |
| --- | --- |
| 仓库快线 | 71 个测试文件、类型检查、前后端构建通过 |
| Chrome 正式界面浏览器回归 | 三客户端同源加入；首手保留离线座位并跳过发牌和盲注；房主同一街两次跟注均生效；访客重连后参与下一手；主动离桌后可建房；房主刷新关桌 |
| Android JVM 单测 | 14 个原生 HTTP／WebSocket 测试通过 |
| 调试包 | 22,481,093 字节，签名 `CN=Android Debug`，SHA-256 `B0AB3D7DAB8BB0863BBEF3210B2B69F737C5DB9EDA46E6B9A264EE19195F3205` |

复审构建时，ADB 未发现连接的设备。

### 2026-11-24 真机试玩

用户测试了本次交付的调试 APK。K Pad 主持牌桌，加入 1 名电脑玩家，iPhone 扫码后从网页加入。系统版本、浏览器及其版本、局域网类型和外网状态未记录。

| 场景 | 观察结果 |
| --- | --- |
| K Pad 建房、iPhone 扫码加入并开局 | 通过。三名参与者为 K Pad 房主、iPhone 玩家和 1 名电脑玩家，能正常开局和游玩。 |
| iPhone 在牌局中途掉线后重连 | 通过。房主和电脑玩家照常推进牌局，iPhone 重连后可以参加下一手。 |
| K Pad 开房与分享界面 | 屏幕顶部有一段内容似乎显示不全。房间分享区域可见房间号被裁切。屏幕方向和复现条件待补。 |
| K Pad 切到后台、返回并重新建房 | K Pad 切后台后，iPhone 显示正在尝试重连。K Pad 返回时回到大厅，提示重新建房，符合原型结束旧桌的约定。K Pad 创建新房后，iPhone 仍停留在旧桌的重连提示，未自动回到大厅。重连提示持续时间和具体触发条件待补。 |

## 5. 未验证的部分（必须在真机完成）

1. 首次安装后断网冷启动，以及普通 Wi-Fi 和 K Pad 热点两种网络的对照。
2. 另一台 APK 用房间号搜房并加入，未装 APK 的安卓 Chrome 加入。
3. 三台真机同桌完成一手，核对公共状态和底牌可见性。
4. 记录掉线重连前后的座位和筹码，分别验证当手弃牌、已全下时保留结算资格，以及离线期间跳过发牌和盲注。
5. 房主主动离桌或被强制结束时，各端的状态和提示。
6. 手机和 K Pad 横屏布局，复测 K Pad 顶部内容和房间号裁切。
7. 正式签名包的首次安装，以及同签名旧版 → 新版的覆盖安装与设置保留（步骤见
   [正式签名 APK 与覆盖升级](release-signing-and-upgrade.md) 第 7.3 节）。

## 6. 原型阶段的已知限制

- **传输是明文 HTTP/WS**，不提供加密。原型只面向同一局域网内的熟人局，
  不能当作正式传输保护方案。
- 房间号不是密码，只是找桌标识；重连靠入座时下发的 128 位会话凭据。
- 房主切后台或进程被杀即结束本桌，不做自动房主迁移。
- NSD 发现失败时会退化为逐个尝试已搜到的服务；浏览器加入不依赖 NSD。
- 没有正式签名、图标打磨、六座大厅与完整 UI 适配，这些属于后续实现任务。
