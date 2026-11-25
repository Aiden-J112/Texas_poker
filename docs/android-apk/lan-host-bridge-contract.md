# LanHost 原生桥接契约（P2 原型）

日期：2026-11-23。用于 [Issue #41](https://github.com/Aiden-J112/Texas_poker/issues/41) 的安卓房主原型。
本文件只定义 JS ↔ 原生插件的接口边界，不定义牌局规则；牌局规则仍以
[德州扑克流程与行为逻辑规范](../德州扑克流程与行为逻辑规范.md) 为准。

## 1. 职责划分

| 层 | 运行位置 | 职责 |
| --- | --- | --- |
| 规则与房间状态 | WebView JS（运行中的 React 应用） | 唯一裁决者：发牌、行动校验、结算、逐玩家视图过滤 |
| HTTP 静态托管 | Android 原生 | 向局域网提供 APK 内的网页资源，使 iPhone Safari / 未装 APK 的安卓 Chrome 能打开牌桌页面 |
| WebSocket 服务 | Android 原生 | 承接浏览器与另一台 APK 的传输连接，把文本消息转交 JS，把 JS 的回复写回连接 |
| 房间号发现 | Android 原生（NSD/mDNS） | APK 端按房间号搜索房主 |
| 心跳与生命周期 | 混合 | 原生负责连接存活；JS 负责 `resume` 语义 |

原生层不解析牌局消息，只做传输。JS 通过 `PokerHub` 处理全部语义。

## 2. 插件

名称：`LanHost`（`com.texaspoker.lan.lanhost`）。

### 2.1 `startHost(options: { port?: number }): Promise<{ port: number; urls: string[] }>`

- 在全部网卡上监听，首选 `options.port`，被占用时顺延（最多尝试 20 个端口）。
- 同一端口提供：
  - `GET /`、`GET /assets/*`（含 MIME、缓存头）→ APK `assets/public` 下的网页资源；
  - `GET /ws`（`Upgrade: websocket`）→ WebSocket；
  - 其余路径回退到 `index.html`（SPA 路由）。
- `urls` 为可用局域网地址，形如 `http://192.168.1.23:8090`，按「私网优先、Wi-Fi 优先」排序。
- 已启动时重复调用返回当前端口，不重复监听。

### 2.2 `stopHost(): Promise<void>`

停止监听、关闭所有连接、撤销 NSD 注册。可重复调用。

**不再在退到后台时自动调用。** 房主切后台要走 120 秒宽限（见
[规则第 8 节第 15 条](../德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) 与
[协议第 5.1 节](online-reconnect-protocol.md#51-房主宽限apk-房主120-秒)），
一停监听客人就立刻断线、NSD 也不再广播房间号。后台信号改由 `appState` 事件上报，是否暂停由 Hub 决定。

### 2.3 `send(options: { clientId: string; data: string }): Promise<void>`

把 JS 生成的文本消息写回指定客户端。`clientId` 无效或连接已关闭时静默丢弃（不抛错，避免牌局被网络异常打断）。

### 2.4 `closeClient(options: { clientId: string }): Promise<void>` 与事件

向指定 WebSocket 发送关闭帧，并移出可写连接列表。连接已关闭或找不到时静默返回。Hub 接管旧连接时调用。

| 事件 | 载荷 | 时机 |
| --- | --- | --- |
| `connect` | `{ clientId: string }` | WebSocket 握手完成 |
| `disconnect` | `{ clientId: string }` | 连接关闭（对端关闭、心跳超时、宿主停止） |
| `message` | `{ clientId: string; data: string }` | 收到一条完整文本帧 |
| `appState` | `{ foreground: boolean }` | Activity 回到前台（`true`）或退到后台（`false`） |

前三条事件都必须在主线程外的安全时机投递；`message` 的顺序必须与收到顺序一致。
`appState` 只上报前后台事实，**不携带任何牌局内容**：宽限计时、暂停与恢复全部由 Hub 决定，
原生层仍然不解析牌局消息（ADR 0005）。

### 2.5 `publishRoom(options: { port: number; roomCode: string; name: string }): Promise<void>`

用 NSD 注册 `_texaspoker._tcp.` 服务：
- 服务名 `TexasPoker-<roomCode>`；
- TXT 记录：`code=<roomCode>`、`v=1`、`name=<name>`（去掉逗号与控制字符）。

### 2.6 `unpublishRoom(): Promise<void>`

撤销注册。未注册时静默返回。

### 2.7 `discoverRooms(options: { timeoutMs?: number }): Promise<{ services: Service[] }>`

```ts
type Service = { roomCode: string; host: string; port: number; name: string };
```

- 默认 `timeoutMs = 4000`，到时返回已发现的服务列表。
- `host` 必须是可直连的字面 IPv4/IPv6；若 NSD 只给出未解析的主机名，插件须先解析再返回，解析失败的服务不得进入结果。
- 解析不到房间号的服务丢弃。

## 3. 失败语义

| 情况 | 表现 |
| --- | --- |
| 未授予局域网/网络权限 | `startHost` 或 `discoverRooms` reject，`code` 为 `LAN_PERMISSION_DENIED` |
| 无可用网卡（未连 Wi-Fi 且未开热点） | `startHost` 成功但 `urls` 为空数组 |
| 端口全部被占用 | reject，`code` 为 `PORT_UNAVAILABLE` |
| NSD 不可用（部分机型禁用 mDNS） | `publishRoom` / `discoverRooms` reject，`code` 为 `NSD_UNAVAILABLE` |

JS 侧必须把这四种情况转成可执行提示，不得静默失败。
