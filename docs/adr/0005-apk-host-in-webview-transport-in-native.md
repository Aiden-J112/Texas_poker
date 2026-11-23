# ADR 0005：APK 房主在 WebView 内跑裁决，原生只做传输与发现

- 日期：2026-11-23
- 状态：已采纳（P2 原型阶段）
- 相关：[Issue #41](https://github.com/Aiden-J112/Texas_poker/issues/41)、[APK 规划](../android-apk/texas-poker-apk-lan-plan-2026-11-05.md) 第 4.3 节、[LanHost 契约](../android-apk/lan-host-bridge-contract.md)、[联机协议与重连](../android-apk/online-reconnect-protocol.md)

## 背景

规划第 4.3 节列出三条安卓房主路线，要求先用小型原型验证再固定：

1. 共用 TS 核心在前台 JS 环境运行，原生负责监听连接、收发消息与发现（优先验证）；
2. APK 嵌入移动端 Node 运行时，迁移现有 Node 服务（备选）；
3. 用 Kotlin 重写扑克规则（不建议）。

同时第 11 节要求：安卓房主还要向局域网提供网页，供 iPhone Safari 与未装 APK 的安卓 Chrome 加入。

## 决定

采用**路线一**，并把传输边界定死：

- **裁决在 WebView 的 JS 里。** `server/pokerHub.ts` 是与传输无关的牌局 Hub：房间、行动校验、
  结算、逐玩家视图过滤、对手记忆都在这里。它不使用任何 Node 专有 API，因此同一份代码
  既跑在 Node 里，也跑在 WebView 里。
- **原生只做传输与发现。** `LanHost` 原生插件（Java + NanoHTTPD）在同一个端口上提供
  APK 内的网页资源与 `/ws` WebSocket，并负责 NSD 注册与发现。原生层**不解析**任何牌局消息，
  只搬运 JSON 文本帧。
- **Node 与 APK 是同一 Hub 的两个适配层。** `server/createPokerServer.ts` 把 Hub 接到
  Node 的 HTTP + `ws` 上；`src/app/online/lanHostRuntime.ts` 把 Hub 接到原生插件上。
  规则与结算不会出现两套实现。

## 理由

- 复用现有规则、结算、AI 与测试，不需要为安卓再写一份规则。
- 不引入移动端 Node 运行时（路线二），避免 ARM64 依赖打包、进程生命周期与包体成本；
  而路线二的收益主要是复用服务端结构，但服务端结构已经通过「Hub 与传输分离」被复用了。
- 不重写 Kotlin 规则（路线三），避免长期维护两套规则。
- 单机与联机共用同一套规则核心，符合规划第 8 节的准入条件。

## 代价与边界

- 房主必须保持前台；切后台或进程被杀即结束本桌，不做自动迁移与恢复。这是产品已确认的首版边界。
- 房主的 UI 也走正常玩家视图，但房主进程本身可被改造成作弊客户端；该方案只面向熟人局。
- 原型阶段局域网传输是**明文 HTTP/WS**，不提供加密与鉴权，不能当作正式传输保护方案。
- `LanHost` 目前只枚举 IPv4 非回环网卡；IPv6-only 网络下发现不到房间。

## 后续

真机验收（#41 第 4 节）通过后，再决定是否需要：
- 正式的传输保护与配对方案；
- 浏览器加入的正式入口（目前是房主链接 + 二维码 + 手输地址）；
- 房主后台保活的取舍。

这些都是规划 P3／P4 的范围，不在本 ADR 内提前固定。
