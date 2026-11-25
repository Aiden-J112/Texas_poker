# 正式签名 APK 与覆盖升级

日期：2026-11-24。对应 [Issue #50](https://github.com/Aiden-J112/Texas_poker/issues/50)，上级规格 [#42](https://github.com/Aiden-J112/Texas_poker/issues/42) 验收矩阵最后一行「签名安装与升级」。
调试包的构建与真机步骤见 [安卓调试 APK：构建、安装与真机验证步骤](apk-build-and-device-verification.md)。

本文描述**正式发布包**的签名、构建、校验与升级流程。密钥本身不在仓库里，也不在本文里。

## 1. 应用标识（覆盖安装的前提）

| 项目 | 值 | 说明 |
| --- | --- | --- |
| `applicationId` | `com.texaspoker.lan` | 与调试包、`capacitor.config.ts` 的 `appId` 一致。**改动它等于换应用，旧版无法升级** |
| `minSdkVersion` | 24 | Android 7.0 起 |
| `targetSdkVersion` / `compileSdkVersion` | 35 / 35 | 见 `android/variables.gradle` |

覆盖安装的三个条件：

1. `applicationId` 相同（已固定，不随版本变）；
2. 新旧包**签名一致**（同一个签名库）；
3. 新包 `versionCode` **严格大于**旧包。

任一不满足会失败：签名不同报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`（需先卸载，设置会丢）；
`versionCode` 没变大报 `INSTALL_FAILED_VERSION_DOWNGRADE`。

## 2. 版本号：唯一来源 `android/version.properties`

```properties
versionCode=1
versionName=1.0.0
```

**只有这一个文件定义版本号。** `android/app/build.gradle` 从它读取（写死字面量会被
`tests/apkSigningConfig.test.ts` 拦住）；`scripts/build-apk.mjs` 打印与写构建记录、
`scripts/verify-apk-signature.mjs` 核对 APK 时也读同一份。

递增方式（不要手工改两处）：

```powershell
node scripts/bump-apk-version.mjs 1.1.0            # versionCode 自动 +1
node scripts/bump-apk-version.mjs 1.1.0 --code 12  # 显式指定 versionCode（补号用）
node scripts/bump-apk-version.mjs 1.1.0 --dry-run  # 只看将要写什么
```

规则：

- `versionCode` 是整数，**每次对外发布必须至少 +1**；已发布过的号不能复用。
- `versionName` 是给人看的版本，建议语义化版本（`1.1.0`、`1.1.0-rc.1`）。
- 脚本会拒绝降号（`--code` 不大于当前值时直接失败）。
- 调试包与正式包共用这个 `versionCode`。两者签名不同、互相不能覆盖，所以不冲突；
  但若设备上装着**调试包**，必须先卸载才能装正式包（见 7.1）。

## 3. 生成正式签名库（一次性）

签名库与口令**不入版本库**，也不写进 Issue、聊天记录或任何文档。放在仓库之外、你自己控制且会备份的地方。

用仓库内置 JDK 的 `keytool`（路径已核对存在）：

```powershell
.\.android-toolchain\jdk-21.0.13.1+2\bin\keytool.exe -genkeypair -v `
  -keystore "D:\secure\texaspoker-release.jks" `
  -alias texaspoker `
  -keyalg RSA -keysize 4096 -validity 10000 `
  -dname "CN=Texas Poker LAN, O=Texas Poker, C=CN"
```

- `-keystore` 的路径换成你自己的安全位置（示例只是占位，**不要**放进仓库目录）。
- 执行时会交互式要求输入签名库口令与密钥口令。
- `-validity 10000`（约 27 年）：签名证书过期后无法再用原签名升级，正式签名库别设太短。
- **PKCS12 签名库只有一个口令**：`storePassword` 与 `keyPassword` 填同一个值。
- 本机部分目录有 ACL 限制，`keytool` 报 `FileNotFoundException ... 拒绝访问` 时换一个有写权限的目录。
  不要先建空文件再让 `keytool` 写入（会报「密钥库文件已存在」），让 `keytool` 自己新建。

生成后确认别名与指纹：

```powershell
.\.android-toolchain\jdk-21.0.13.1+2\bin\keytool.exe -list -v `
  -keystore "D:\secure\texaspoker-release.jks" -alias texaspoker
```

密钥保管（流程，不指定具体位置）：

1. 签名库只存一份在受控位置，另做至少一份离线备份（异地或离线介质）。
2. 口令与签名库分开保管；口令只通过本地 `android/keystore.properties` 或环境变量交给构建。
3. 拿到签名库 + 口令就能发布顶替本应用的更新，因此只在发布机上临时放置口令。
4. **签名库丢失 = 永远无法再发布同签名升级**（只能换应用标识重新发布，老用户设置会丢）。备份比什么都重要。
5. 签名库泄露无法「吊销已发布应用」：只能作废该应用标识并重新发布。

## 4. 把签名配置交给构建（二选一）

### 方式 A：本地属性文件（推荐）

```powershell
Copy-Item android\keystore.properties.example android\keystore.properties
# 然后编辑 android/keystore.properties，填入真实路径与口令
```

`android/keystore.properties` 已在 `.gitignore` 中（另有 `android/**/*.jks`、`android/**/*.keystore` 兜底），
**绝不会**被提交。模板 `android/keystore.properties.example` 入库，只含占位文字。

### 方式 B：环境变量

```powershell
$env:TP_RELEASE_STORE_FILE="D:\secure\texaspoker-release.jks"
$env:TP_RELEASE_STORE_PASSWORD="<签名库口令>"
$env:TP_RELEASE_KEY_ALIAS="texaspoker"
$env:TP_RELEASE_KEY_PASSWORD="<密钥口令>"
```

读取优先级：`android/keystore.properties` → 环境变量。两边都没有时，正式构建**直接拒绝**并给出中文指引，
不会退回调试签名。

## 5. 构建正式包（lead 集成时执行这一条）

```powershell
npm run apk:release
```

脚本做的事：`vite build --mode online` → `npx cap copy android` → Gradle `assembleRelease` →
算 SHA-256 → 打印版本/路径/大小/校验值 → 写一条构建记录到 `output/apk-releases/`。

其它入口：

- `npm run apk:release -- --skip-web`：复用已有 `dist/`，改完原生代码时更快。
- 调试包链路完全未变：`npm run apk:debug`、`npm run apk:sync`。

产物：`android/app/build/outputs/apk/release/app-release.apk`

构建记录（每次一份 JSON，含版本、路径、字节数、SHA-256、构建命令、时间）：

```
output/apk-releases/v<versionName>-<versionCode>-<sha256前12位>.json
```

`output/apk-releases/` 在 `.gitignore` 中。**校验值不写进受版本控制的文档**，避免仓库里留会过期的哈希；
对外发布时把该 JSON 里的字段贴到 Issue 或发布说明即可。

## 6. 校验构建产物

```powershell
node scripts/verify-apk-signature.mjs                  # 校验 release 包（默认）
node scripts/verify-apk-signature.mjs --debug          # 校验 debug 包
node scripts/verify-apk-signature.mjs --apk "路径\app-release.apk"
node scripts/verify-apk-signature.mjs --expect-sha256 <记录里的 SHA-256>
```

脚本用 `.android-toolchain/sdk/build-tools/35.0.0/apksigner.bat` 验签、`aapt.exe` 读清单，输出中文：

- 签名者 DN、证书 SHA-256、签名方案（v1/v2/v3）；
- `applicationId`、`versionCode`、`versionName`；
- 文件 SHA-256、字节数。

判定：`applicationId` 必须是 `com.texaspoker.lan`；正式包的签名者**不能**是 `CN=Android Debug`
（反过来，`--debug` 校验到正式签名也会报错）。不通过时退出码为 1，可直接串进脚本或 CI。

不想用脚本时，等价的手工命令（已核对 `apksigner.bat`、`aapt.exe` 都在该目录）：

```powershell
$env:JAVA_HOME = (Resolve-Path '.android-toolchain/jdk-21.0.13.1+2').Path
& '.\.android-toolchain\sdk\build-tools\35.0.0\apksigner.bat' verify --verbose --print-certs `
  'android\app\build\outputs\apk\release\app-release.apk'
& '.\.android-toolchain\sdk\build-tools\35.0.0\aapt.exe' dump badging `
  'android\app\build\outputs\apk\release\app-release.apk'
```

## 7. 安装与同签名覆盖升级

本机 `adb` 不在 PATH 上，下面统一用工具链内的 `platform-tools/adb.exe`（路径已核对存在）。
全局装了 adb 时把 `& '.\.android-toolchain\sdk\platform-tools\adb.exe'` 换成 `adb` 即可。

### 7.1 首次安装

```powershell
& '.\.android-toolchain\sdk\platform-tools\adb.exe' install "android\app\build\outputs\apk\release\app-release.apk"
```

也可以把 APK 拷到设备上允许「安装未知来源」后点击安装。

如果设备上已装**调试包**：两者签名不同，会报 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`，必须先
`& '.\.android-toolchain\sdk\platform-tools\adb.exe' uninstall com.texaspoker.lan`（会清掉该应用的
本地设置），再装正式包。**这一步只在调试包 → 正式包之间发生。**

### 7.2 同签名覆盖升级（保留设置）

```powershell
& '.\.android-toolchain\sdk\platform-tools\adb.exe' install -r "android\app\build\outputs\apk\release\app-release.apk"
```

`-r` 表示替换安装、保留应用数据。要点：

1. 旧包与新包**签名相同**（同一个签名库）；
2. 新包 `versionCode` **严格大于**旧包（见第 2 节）；
3. 用 `adb install -r`，不要先 uninstall；
4. 安装后核对版本：
   `& '.\.android-toolchain\sdk\platform-tools\adb.exe' shell dumpsys package com.texaspoker.lan | Select-String versionName`

### 7.3 设置保留验证 checklist（真机，当前**未测**）

截至 2026-11-24 本机 `adb devices` 为空（用
`& '.\.android-toolchain\sdk\platform-tools\adb.exe' devices` 复核，无设备），
覆盖升级与设置保留**尚未在真机验证**。按下面步骤逐条打勾：

- [ ] 在设备上安装**旧版**正式包（例如 `versionCode=1`），打开应用。
- [ ] 把可观察的设置改成非默认值：输入并保存**昵称**（存 `texaspoker.online.nickname.v1`），
      并入座一桌拿到会话（存 `texaspoker.online.session.v1`，用于重连）。
- [ ] 记录当前版本：
      `& '.\.android-toolchain\sdk\platform-tools\adb.exe' shell dumpsys package com.texaspoker.lan | Select-String versionCode`
- [ ] 递增版本并构建新版：`node scripts/bump-apk-version.mjs 1.0.1` → `npm run apk:release`
- [ ] 校验新包：`node scripts/verify-apk-signature.mjs`，确认签名者与旧包相同、`versionCode` 比旧包大。
- [ ] 覆盖安装：`& '.\.android-toolchain\sdk\platform-tools\adb.exe' install -r "android\app\build\outputs\apk\release\app-release.apk"`
- [ ] 重新打开应用：昵称仍在（不用重输）；入座页能凭原会话回到原座位（若牌桌还在）。
- [ ] 确认没有出现 `INSTALL_FAILED_UPDATE_INCOMPATIBLE`（签名不一致）或
      `INSTALL_FAILED_VERSION_DOWNGRADE`（versionCode 没递增）。
- [ ] 失败时记录：错误码、旧/新 `versionCode`、两侧签名指纹
      （`apksigner verify --print-certs` 的 `Signer #1 certificate SHA-256 digest`）。

## 8. 发布检查清单

每次对外发版按顺序：

1. `node scripts/bump-apk-version.mjs <新版本>`（或确认版本号已经是本次要发的值）
2. 确认 `android/keystore.properties` 存在且指向正确的签名库（`git status` 里**不应**出现它）
3. `npm run apk:release`
4. `node scripts/verify-apk-signature.mjs`（必要时加 `--expect-sha256`）
5. 把 `output/apk-releases/*.json` 里的版本、路径、字节数、SHA-256、构建命令贴到 Issue／发布说明
6. 真机：首次安装 + 同签名覆盖升级（第 7 节 checklist）
7. 记录未测项与设备条件（型号、系统版本、网络、外网状态）

## 9. 当前状态

| 项目 | 状态 |
| --- | --- |
| 正式签名配置（Gradle） | 已实现，静态测试覆盖（`tests/apkSigningConfig.test.ts`） |
| 版本号单一来源与递增脚本 | 已实现，静态测试覆盖；dry-run 与真实递增均实测过（已还原） |
| `npm run apk:release` 构建分支 | 已实现；未执行真实 Gradle 构建（工具链共享，留给 lead 集成） |
| 缺签名配置时拒绝构建 | 已实测：打印中文指引并以退出码 1 结束 |
| 签名校验脚本 | 已实测：调试包识别为 `CN=Android Debug`；用临时自签库重签的副本识别为正式签名 |
| 正式签名 APK 产物与 SHA-256 | **未测**（本票不跑 Gradle） |
| 同签名覆盖升级与设置保留 | **未测**（`adb devices` 为空，无真机） |
