## APK 内模式入口（#43）

同一个 APK 内切换「单人对战 / 创建牌桌 / 加入牌桌」。入口是**运行时**判定，
不看构建期的 `VITE_GAME_MODE`；浏览器行为不变。

| 环境 | 启动后看到 | 依据 |
| --- | --- | --- |
| 安卓 APK（Capacitor 原生 + android） | 模式入口页：单人对战、创建牌桌、加入牌桌；有可恢复会话时多一项「继续牌桌」并默认推荐 | `src/app/mode/appModeEntry.ts` 的 `decideAppEntry` |
| APK 但 LanHost 插件不可用（系统不支持） | 仍显示三个入口，「创建牌桌／加入牌桌」置灰并说明「单人对战不受影响」 | 同上，`LAN_UNAVAILABLE_REASON` |
| 电脑浏览器 · `npm run dev:solo` / `vite --mode solo` | 直接进单机，无入口页 | `decideAppEntry` 的 direct 分支 |
| 电脑浏览器 · `npm run dev` / `dev:online` / 服务端发布 | 直接进联机大厅，无入口页 | 同上 |

判定与渲染分层：

- `src/app/mode/appModeEntry.ts`：纯函数，输入运行时事实（是否原生、平台、是否有 LanHost、已保存会话、构建期模式），输出入口决策。逻辑全部由此处的 `tests/appModeEntry.test.ts` 覆盖。
- `src/app/mode/runtimeFacts.ts`：只做环境探测，把 Capacitor 与 `isAndroidHostAvailable()` 的结果喂给纯函数。**探测不启动任何原生服务，也不申请权限**。
- `src/app/mode/modeSession.ts`：入口 → 玩法的切换状态（纯函数），保证单机与联机界面互斥、每次进入都换 `key`。
- `src/app/mode/ModePicker.tsx`：只渲染决策结论。
- `src/app/App.tsx`：按决策挂载 `SoloPokerGame` 或 `IntegratedPokerGame`；APK 玩法界面顶部多一条「返回入口」。

### 单机不依赖局域网能力

单机链路是 `App.tsx` → `SoloPokerGame` → `SimpleGameAdapter`，不经过 `lanHostRuntime`。
`isAndroidHostAvailable()` 只读 `Capacitor.Plugins.LanHost` 的注册表，不做网络与权限操作；
拒绝局域网权限只会在玩家点「创建牌桌／加入牌桌」时由原生 `startHost()` 返回
`LAN_PERMISSION_DENIED`，界面用 `describeLanHostError` 显示可执行提示，玩家可以随时回入口进单人。

模式切换的隔离：同一时刻只挂载一个玩法界面；`enterMode` 每次自增 `session` 并作为 React `key`，
上一个界面因此被卸载（`SimpleGameAdapter.dispose()` 执行），联机界面卸载时还会 `stop()` 本机局域网宿主。
「返回入口」会清空本次的联机意图与房主地址，所以从单机回入口再建房不带入单机牌桌，反之亦然。

### 浏览器层证据（2026-11-24，本机 Windows 11）

```powershell
npm run check:mode-entry     # 等价于 npx tsx scripts/run-mode-entry.ts
```

脚本起一个真实联机服务 + solo／online 两个 Vite 实例，用 Playwright 在真实页面上操作；
APK 场景由 `addInitScript` 注入 `window.Capacitor`（原生 + android + LanHost 插件），
且插件的 `startHost`／`publishRoom`／`discoverRooms` 全部以 `LAN_PERMISSION_DENIED` 拒绝。
截图与结果在 `output/playwright/mode-entry/`（已 gitignore）。

| 场景 | 结果 |
| --- | --- |
| APK，拒绝局域网权限，667×375 与 375×667 | 通过：入口出现且三个入口都可滚到、可点、≥44px；进单人配 2 座 1 电脑，弃牌打完一手到结算；全程 `LanHost` 方法调用数为 0 |
| APK：单人 → 返回入口 → 创建牌桌 | 通过：联机大厅回到默认 3 座 1 电脑、无单机结算残留；权限被拒时显示「系统拒绝了局域网权限…」；再回单人仍能开局 |
| APK：本机已有联赛会话 | 通过：入口首位是「继续牌桌（房间 ABC12）」且默认推荐，点进去连的是保存的房主地址 |
| 浏览器 online | 通过：无入口页、无「返回入口」，直接进联机大厅并完成一手 |
| 浏览器 solo | 通过：无入口页，直接进单机并完成一手 |

真机项（断网冷启动、真机拒绝局域网权限）**未测**：本机 `adb devices` 为空，未连接任何设备。
安卓打包也未执行（按共享简报约定由集成负责人统一构建）。

### 2026-11-26：联机入口分流（#53）

- 「创建牌桌」先显示建房配置，提交时启动本机宿主。
- 「加入牌桌」按输入的房间号搜索。选择匹配的牌桌后连接并入座，有同桌凭据时恢复原座位。离开当前流程后再进入时重新填写表单。
- 「继续牌桌」用保存的房主地址恢复；旧会话失效后回到加入表单。现有网页继续从联机大厅进入。
- `npm run check:mode-entry` 用真实 WebSocket 验证入座与恢复，局域网发现结果由测试注入。真机 NSD 仍待测。
