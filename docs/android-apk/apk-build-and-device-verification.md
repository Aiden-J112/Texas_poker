# 安卓调试 APK：构建、安装与真机验证步骤

日期：2026-11-23（2026-11-24 补记真实入口与模式切换）。对应 [Issue #41](https://github.com/Aiden-J112/Texas_poker/issues/41) 的 P2 原型。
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

构建开始前会校验应用图标资源与生成脚本一致（见第 7 节）；改了图标参数却忘了重新生成会直接报错。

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

### 2026-11-25 真机复测

用户报告本轮使用 K Pad、手机和电脑，在同一普通 Wi-Fi 上试玩，外网全程保持连接。手机扫码进入，电脑在浏览器中输入房主链接加入。手机系统与浏览器版本未记录。本轮未走另一台 APK 按房间号搜房的路径，K Pad 自开热点未测。

| 场景 | 观察结果 |
| --- | --- |
| K Pad 单人对战 | 可从 APK 进入并正常游玩。首次安装后断网冷启动和拒绝局域网权限仍待单独验证。 |
| K Pad 建房、手机和电脑同桌 | K Pad 可主持牌桌，手机扫码、电脑输入浏览器链接加入后正常游玩。未逐端核对底牌可见性。 |
| 客人退出、返回与主动离桌 | 两名客人退出后点回，牌局仍可正常进行。主动离桌也未妨碍其他玩家继续。未记录原座位、筹码和恢复方式。 |
| 房主短暂切后台 | 可看到 120 秒恢复窗口，K Pad 在窗口内返回后继续正常游戏。未验证超时、杀进程或旧桌结束后浏览器返回加入页。 |
| K Pad 横竖屏与滚动 | 可横竖屏旋转，原先显示不全的区域可通过上下滚动查看，本轮未再观察到阻碍操作的裁切。 |

### 2026-11-28 K Pad 预发布验收（#51）

用户在 K Pad 上验证了 `1.0.0`（`versionCode 1`）调试签名包，构建提交为 `610f9c8`。手机扫码后直接入座，无需输入房间号。界面和筹码动画、音效均可用。用户同时确认此前的掉线续桌体验正常，已同意将本批改动合入 `main`。手机型号、系统与浏览器版本以及本轮外网状态未记录。

- K Pad 安装时显示「更新」，用户报告更新成功。已比对本轮与上一轮调试包，应用标识、签名证书及 `versionCode` 一致。
- 本轮未逐项记录热点、第二台 APK 搜房、断外网加入、首次安装后断网冷启动、底牌可见性及旧桌退出的测试结果。正式签名、递增版本号覆盖升级和设置保留待验证。
- GitHub 预发布使用本轮同一份 APK，适用于可信局域网试玩。正式签名及升级流程见 [签名与升级](release-signing-and-upgrade.md)。

## 4.1 APK 内模式入口（#43）

从 2026-11-24 起，APK 冷启动后先显示模式入口，可在同一个安装包内切换
「单人对战 / 创建牌桌 / 加入牌桌」；有可恢复的本机联机会话时，首位多一项「继续牌桌」。
入口是**运行时**判定，与 APK 用哪种 Vite 模式打包无关；电脑浏览器（`dev`、`dev:online`、
`dev:solo`、服务端发布）行为不变，仍然直接进入对应界面，不会多出入口页。

| 项目 | 现状 |
| --- | --- |
| 入口判定与设计 | `src/app/mode/appModeEntry.ts`（纯函数）+ `runtimeFacts.ts`（环境探测）+ `App.tsx`（挂载）；详见 [APK 内模式入口](apk-mode-entry.md) |
| 单机是否依赖局域网能力 | 不依赖。单机链路不调用 `getLanHostController()`／`start()`；拒绝局域网权限只影响两个联机入口 |
| 单机与联机隔离 | 同一时刻只挂载一个玩法界面，另一个卸载时执行 `SimpleGameAdapter.dispose()`，联机界面卸载时还会停止本机宿主；每次进入玩法换 `key` |
| 浏览器层验证命令 | `npm run check:mode-entry`（真实联机服务 + solo／online 两个 Vite 实例 + Playwright） |
| 浏览器层结果（2026-11-24） | 通过 6 项：APK 两种视口下拒绝权限仍能进单人并打完一手（LanHost 零调用）、单机→入口→建房不带入单机状态且权限提示可操作、已有会话优先恢复、浏览器 online／solo 行为不变 |
| 真机断网冷启动、真机拒绝局域网权限 | **未测**：本机 `adb devices` 为空，无连接设备 |

截图与结果 JSON 在 `output/playwright/mode-entry/`（已 gitignore）。

## 5. 未验证的部分（必须在真机完成）

1. 首次安装后断网冷启动，以及普通 Wi-Fi 和 K Pad 热点两种网络的对照。
2. 另一台 APK 用房间号搜房并加入，未装 APK 的安卓 Chrome 加入。
3. K Pad、iPhone Safari、未装 APK 的安卓 Chrome 同桌完成一手，逐端核对公共状态和底牌可见性。已有 K Pad、手机、电脑同桌的游玩证据。
4. 记录掉线重连前后的座位和筹码，分别验证当手弃牌、已全下时保留结算资格，以及离线期间跳过发牌和盲注。
5. 房主超时、主动结束或被强制结束时，各端的状态和提示，以及旧桌客人能否回加入页并进入新桌。
6. 安卓手机上的横屏布局复验。K Pad 横竖屏与滚动在 2026-11-25 的真机复测中通过。
7. **APK 内模式入口**：断网冷启动进单人打完一手，以及真机拒绝局域网权限后仍能进单人（见第 4.1 节；那一节只有浏览器层模拟，不是真机证据）。
8. **邀请链接直入（#56）**：K Pad 建房后，iPhone Safari 与未装 APK 的安卓 Chrome 分别用系统相机扫二维码、把「复制链接」粘到浏览器，确认打开即入座、不需要再输房间号；同一设备刷新或重复打开邀请回到原座位；再断开外网重复一遍。浏览器层证据见第 5.2 节。
9. 正式签名包的首次安装，以及同签名旧版 → 新版的覆盖安装与设置保留（步骤见
   [正式签名 APK 与覆盖升级](release-signing-and-upgrade.md) 第 7.3 节）。

### 5.1 #48 局域网短测

当前设备条件不足，用户确认暂缓补测 APK 房间号搜房、热点对照及权限／发现失败场景。保留 2026-11-25 的普通 Wi-Fi 网页加入证据，其余场景仍为未测。

K Pad 安装调试包并开房。准备一台安卓手机和一台 iPhone。安卓手机先不装 APK，分别跑完两种网络的浏览器加入，再安装同一个调试包跑房间号发现。旧 APK 的卸载会清除本机数据，需保留数据时使用另一台未装 APK 的安卓设备。

| 网络 | APK 搜房 | 浏览器加入 |
| --- | --- | --- |
| 普通 Wi-Fi，路由器断开外网 | 安卓手机输入房间号，记录是否搜到及是否能实际入座 | iPhone Safari 与未装 APK 的安卓 Chrome 扫码或粘邀请链接，确认打开即入座（#56），同桌完成一手 |
| K Pad 自开热点，不共享外网 | 同上，记录搜索耗时与重试结果 | 同上，记录系统、浏览器版本和失败提示 |

关闭各客人的移动数据，保留局域网连接。每次记录设备型号、系统与浏览器版本，发现失败时也检查房主网页能否打开，以区分发现和连接。结果回填 [#48](https://github.com/Aiden-J112/Texas_poker/issues/48)，再决定是否需要备用入口。

### 5.2 邀请链接直入的浏览器层证据（#56）

```powershell
npm run check:invite-join     # 等价于 npx tsx scripts/check-invite-join.ts
```

脚本起一个真实联机服务（同时扮演房主网页与邀请地址），用 Playwright 打开真实页面。
每个玩家一个浏览器上下文（相当于一台设备），因此 localStorage 不跨设备共享，
「同一台手机再打开一次邀请」用同一上下文的新页面模拟。
截图与结果在 `output/playwright/invite-join/`（已 gitignore）。

| 场景 | 结果 |
| --- | --- |
| 打开 `/?room=<房间号>` | 通过：直接入座并显示「等待房主开始游戏…」，未点「加入房间」；会话记下房主地址；地址栏的 `room` 参数已清掉 |
| 同一页刷新 | 通过：按本机会话回原座位（同一 `playerId`），重连凭据轮换 |
| 同一设备重复打开同一邀请 | 通过：仍回原座位，不产生第二个座位 |
| 同一设备连续打开三个标签页（复审 P2 复现路径） | 通过：三个页面始终是同一个 `playerId`，房主侧只有 2 个座位；第 1 页被接管时提示「这个座位已在另一个标签页继续（房间 …）」 |
| 恢复回执延迟（复审 P2 第二轮） | 通过：用 `routeWebSocket` 扣住第二页的 `session_resumed`，等第一页先被拒再放行；期间本机存储仍是旧凭据且未被删除，第三页仍回原座位，房主侧只有 2 个座位 |
| 同桌打完一手 | 通过：邀请入座的是真实座位，能参与发牌与结算 |
| 房间不存在（`ZZZZZ`） | 通过：提示「这桌已不存在或已结束（房间 ZZZZZ）。可以手动输入房间号加入，或向房主索取新邀请链接」，房间号保留在输入框，「加入房间」仍可用 |
| 房间已满（2 座 0 电脑，第三台设备） | 通过：提示「这桌已满（房间 …）」并给出同样两条出路 |
| 房间已开局 | 通过：提示「这桌已开局，参与名单保持不变（房间 …）」 |
| 普通房主网页地址（不带 `room`） | 通过：不预置房间号、无邀请提示，手动输号加入照旧 |

真机项（iPhone Safari／安卓 Chrome 扫码、断外网）**未测**：本机 `adb devices` 为空，
未连接任何设备；安卓打包按约定由集成负责人统一构建。这两项列入第 5 节第 8 条，
随 [#51](https://github.com/Aiden-J112/Texas_poker/issues/51) 的候选 APK 一起验收。

**未覆盖的两条已知边界**（代码已按现状处理，真机验收时需留意）：

- 二维码只取 `startHost` 返回的第一个局域网地址。多网卡（Wi-Fi＋热点、VPN）时它未必是朋友能连到的那个；届时以「复制链接」改用可达地址作为兜底。
- 恢复原座位的判据是「本机会话的 `wsUrl` 与当前连接目标完全相同」。房主 IP 变化（DHCP 续租、热点重开）后同一房间号会走 `join_room` 新开座位，而不是恢复旧座位。

**同一设备多标签页的座位归属**（#56 复审 P2，已修复）：真机验收时若在多个标签页间切换，被接管的那页会提示「这个座位已在另一个标签页继续」，点「加入房间」可回到这一桌；这属于预期行为，不是座位丢失。根因、修法与回归证据见 [BUG 记录](../迁移后存在的BUG列表.md#同设备多标签页重复入座p22026-11-28-复审修复)。

### 6.1 K Pad 顶部裁切与横屏（#45）

**根因。** `.poker-lobby` 是 `.poker-table` 内的 `position: absolute; inset: 0` 覆盖层。
绝对定位的容器自己不会滚动：横屏矮视口下分享面板（二维码 + 房间号 + 复制按钮 + 玩家列表）
比视口高时，`align-content: center` 会把溢出的部分推到滚动原点**之上**，于是顶部再也滚不回来
——这就是真机上「屏幕顶部有一段内容显示不全、房间号被裁切」的表现。
`.poker-game[data-stage='idle'] .poker-table { min-height: 640px }` 又给 idle 阶段的表格
写死了高度，横屏矮视口下进一步把覆盖层顶出可视区。

**修复**（`src/styles/poker-layout.css`）：

- `.poker-lobby` 改为真正的滚动容器（`overflow-y: auto` + `overscroll-behavior: contain`
  + `-webkit-overflow-scrolling: touch`），padding 改用 `max(8px, env(safe-area-inset-*))`
  让第一行避开状态栏／刘海；
- 居中改用 `align-content: safe center`：放得下时保持居中，放不下时回退到顶端对齐，
  溢出落在可滚动范围内；
- idle 阶段表格高度从固定 640px／440px 改为 `min(..., 100%)`，跟随实际舞台高度；
- 横屏矮视口（`max-height: 640px` 且 `min-width: 560px`）把二维码与文字改为并排并缩小二维码，
  让房间号与二维码同屏可见；
- 新增 `RotateHint`：只在「触屏 + 窄竖屏 + 已进入牌桌」时提示旋转，桌面指针不会被误触发。

**回归入口**：`npm run check:landscape`（`scripts/run-landscape.ts` + `scripts/check-landscape.mjs`）。
它启动真实 Vite 单机／联机前端与真实联机服务，用 `window.Capacitor` 伪装置身 APK 房主，
断言房间号、二维码、复制按钮、开始按钮滚动后都能落进视口并成为命中目标、
关键按钮不小于 44×44、任何「内容比容器高」的容器必须真的可滚动。

| 场景 | 结果 |
| --- | --- |
| K Pad 横屏 1280×800 / 1024×768 / 1024×600 | 通过 |
| 安卓手机横屏 800×360 | 通过 |
| 竖屏 375×667（触屏）：牌桌阶段出现旋转提示且不遮挡操作 | 通过 |
| 竖屏 375×667（桌面指针）：不出现旋转提示，布局不变 | 通过 |
| 横屏 667×375（触屏）：不出现提示 | 通过 |

**红→绿证据**：把 `poker-layout.css` 回退到修复前，4 个横屏场景全部失败；修复后 7 个场景全部通过。

**K Pad 真机复验：通过。** 用户可横竖屏旋转，通过上下滚动看到原先显示不全的内容。安卓手机横屏仍待复验。

## 6. 原型阶段的已知限制

- **传输是明文 HTTP/WS，不提供加密**（首版决策与实测证据见
  [传输保护与配对决策](transport-protection-decision.md)）。同网设备可能读到私有手牌与重连凭据。适用场景为可信的家庭 Wi-Fi 或自开热点上的熟人局。
- 房间号用于找桌，首版不加额外配对码。重连使用入座时下发的 128 位会话凭据，每次重连轮换。
- 房主切后台有 120 秒宽限，原进程和牌局仍在时可回前台续打。超时、主动结束或进程被杀后，本桌结束（见[规则第 8 节第 15 条](../德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看)）。
- NSD 发现失败时会退化为逐个尝试已搜到的服务；浏览器加入不依赖 NSD。
- 正式签名、图标、六座大厅与 UI 适配已按 [#44](https://github.com/Aiden-J112/Texas_poker/issues/44)、[#45](https://github.com/Aiden-J112/Texas_poker/issues/45)、[#47](https://github.com/Aiden-J112/Texas_poker/issues/47)、[#50](https://github.com/Aiden-J112/Texas_poker/issues/50) 交付；真机验收仍以 [#51](https://github.com/Aiden-J112/Texas_poker/issues/51) 为准。
- 应用图标已在首版 [#44](https://github.com/Aiden-J112/Texas_poker/issues/44) 交付（见第 7 节），
  但尚未取得真机桌面截图。

## 7. 应用图标

对应 [Issue #44](https://github.com/Aiden-J112/Texas_poker/issues/44)：桌面图标改为可识别的原创德州扑克主题，
替换 Capacitor 模板的蓝色 X 形占位图。

### 7.1 设计与规则

- **主视觉**：两张扇形展开的底牌，左黑桃、右红桃，牌堆下方压一枚红色筹码；底色是台呢绿 `#0B3B2C`。
- **全部原创**：图形由 `scripts/generate-app-icon.mjs` 用几何参数直接绘制，不引用任何网络素材或第三方图标库。
- **可复现**：只用 Node 内置模块（`zlib` 写 PNG），不需要 `npm install`，不联网；同样输入必定产出同样字节。

![图标预览：遮罩模拟、各密度方形与圆形图标](icon-preview.png)

### 7.2 资源清单

| 路径 | 作用 | 尺寸 |
| --- | --- | --- |
| `mipmap-anydpi-v26/ic_launcher.xml` | 自适应图标（方形/圆角遮罩入口） | — |
| `mipmap-anydpi-v26/ic_launcher_round.xml` | 自适应图标（圆形遮罩入口） | — |
| `values/ic_launcher_background.xml` | 背景色 `#0B3B2C` | — |
| `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher_foreground.png` | 自适应前景（透明底，图案居中） | 108 / 162 / 216 / 324 / 432 |
| `mipmap-{...}/ic_launcher.png` | legacy 方形图标（带底色） | 48 / 72 / 96 / 144 / 192 |
| `mipmap-{...}/ic_launcher_round.png` | legacy 圆形图标（圆形遮罩，圆外透明） | 48 / 72 / 96 / 144 / 192 |
| `drawable*/splash.png` | 启动画面，与新图标统一配色 | 沿用模板原尺寸 |
| `docs/android-apk/icon-preview.png` | 预览拼版（交付物，不随 APK 打包） | 1280 × 900 |

尺寸换算：桌面图标基准 48dp，前景 108dp。密度倍数 1 / 1.5 / 2 / 3 / 4，所以
`mdpi 48·108`、`hdpi 72·162`、`xhdpi 96·216`、`xxhdpi 144·324`、`xxxhdpi 192·432`。

### 7.3 裁切安全区

自适应图标画布是 108dp × 108dp，但启动器只会显示其中一部分：

| 区域 | 直径 | 说明 |
| --- | --- | --- |
| 完整画布 | 108dp | 可能被任意裁切，不要放信息 |
| 可见区域 | 72dp（半径 36dp） | 常见启动器最多显示到这里 |
| **安全区** | **66dp（半径 33dp）** | 圆形、圆角、方形遮罩都保证保留 |

当前图案（含投影模糊）的最大半径是 **32.1dp**，全部落在 66dp 安全圆内，
因此圆形、圆角、方形三种遮罩都不会切掉主体。改动图形参数后重新生成，
脚本会在结尾打印新的最大半径，`tests/appIcon.test.ts` 会重新校验这一条。

### 7.4 复现命令

```powershell
node scripts/generate-app-icon.mjs            # 重新生成全部图标 + 启动画面 + 预览拼版
node scripts/generate-app-icon.mjs --check    # 只校验磁盘资源与脚本是否一致（不写文件）
node scripts/generate-app-icon.mjs --no-preview  # 只生成资源，不重画预览拼版
node --import tsx tests/appIcon.test.ts      # 图标静态回归
```

`npm run apk:debug` / `npm run apk:sync` 启动时会先跑一次 `--check`：
如果改了图形参数却没重新生成，构建会直接报错并提示重跑生成命令，不会打出图标与源码不一致的包。

需要提交的文件：上面 7.2 表中除预览图外的资源 + `scripts/generate-app-icon.mjs` + `tests/appIcon.test.ts` + 预览图。

### 7.5 验证状态

| 项目 | 结果 |
| --- | --- |
| `node --import tsx tests/appIcon.test.ts` | 通过（7 项）：各密度存在与尺寸、前景为 RGBA、adaptive XML 引用、安全区无溢出且覆盖率达标、圆形图标四角透明/中心不透明、方形图标不透明、预览图存在 |
| 安全区实测 | 5 个密度均为 0 个主体像素越出 33dp；最大不透明半径 29.1–29.8dp（含柔和投影后总外沿 32.1dp） |
| `node scripts/generate-app-icon.mjs --check` | 通过：30 个文件与脚本一致，可复现 |
| `npx tsc --noEmit` | 通过 |
| **真机桌面截图（手机 / K Pad、小尺寸与圆形裁切）** | **未测**：本机 `adb devices` 为空，无已连接设备 |
