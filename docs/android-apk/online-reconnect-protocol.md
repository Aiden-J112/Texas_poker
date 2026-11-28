# 联机协议与重连会话（P2 原型）

日期：2026-11-23。用于 [Issue #41](https://github.com/Aiden-J112/Texas_poker/issues/41)。
规则语义见 [德州扑克流程与行为逻辑规范](../德州扑克流程与行为逻辑规范.md) 第 8 节第 8、14 条。

## 1. 传输与裁决分离

牌局裁决（`PokerHub`）不依赖具体传输。三种部署共用同一份裁决代码：

| 部署 | 传输 | 裁决所在进程 |
| --- | --- | --- |
| 电脑联机服务（现有） | Node `ws` | Node |
| APK 房主 | 原生插件 `LanHost` 的 HTTP/WS 服务 | WebView（JS） |
| 浏览器 / APK 客人 | WebSocket | 对端房主的裁决进程 |

传输只负责搬运 JSON 文本帧；不得解析牌局语义。

## 2. 会话与座位

- 座位上限 6。真人与电脑共用同一份座位表：按 `joinOrder`（含保座未重连的座位）排在前，电脑按 Bot 槽位排在其后。
- 大厅 `room_state.players[].seatIndex` 与开局后 `game_state.state.players[].seatIndex` 由同一套顺序决定，大厅显示哪一号座，开局就坐在哪一号座。
- 房主可在大厅改座位数与电脑数量；真人与电脑合计不超过座位数，座位数不能小于已在桌的真人数量。前者超出时服务端把电脑数量压到 `座位数 - 真人数`，后者直接回 `error` 并保留原配置。
- 首次入座成功后，服务端下发 `sessionId`（随机不可猜测字符串）。客户端保存 `{ code, sessionId, playerId }`。
- `sessionId` 与某次 WebSocket 连接分离。浏览器或 APK 只向原连接地址发送保存在本机的凭据，连接断开时座位和会话保留。
- 重连：新建连接后发送 `resume_session`，凭 `sessionId` 恢复原座位。 客户端收到 `requiresCredentialAck: true` 且成功保存轮换后的凭据后，发 `ack_session` 确认。确认前，若接手连接已断开，客户端可用这次恢复请求所用的旧凭据再试；有活跃连接时，旧凭据不能接管座位。确认后立即作废旧凭据。
- 主动离桌（`leave_room`）**销毁**会话，座位不保留。
- 房主会话失效或房主离开 → 关闭房间。

### 2.1 客户端 → 服务端

```jsonc
{ "type": "resume_session", "code": "ABC12", "sessionId": "…" }
{ "type": "player_action", "action": "raise", "amount": 40, "requestId": "…" }
{ "type": "ping" }
```

### 2.2 服务端 → 客户端

```jsonc
// 入座成功；type 为 room_joined 或 session_resumed
{ "type": "room_joined", "code": "ABC12", "playerId": 3, "sessionId": "…", "hostId": 1, … }
{ "type": "session_resumed", "code": "ABC12", "playerId": 3, "sessionId": "…", "hostId": 1, … }
// 会话无法恢复（房间已结束、会话已销毁或凭据不匹配）
{ "type": "session_expired", "code": "ABC12", "message": "…" }
{ "type": "pong" }
```

`room_state.players[]` 与 `game_state.state.players[]` 新增 `isDisconnected: boolean`。
`isDeparted` 只表示**主动离桌**且座位不再保留；掉线保座用 `isDisconnected`。

## 3. 请求去重

- `player_action` 携带 `requestId` 时，房间保留最近 512 条带编号的成功请求。同一座位重复发送相同的 `requestId` 时，只执行一次。
- 同一个行动点复用 `requestId`。客户端根据手牌号、阶段和公开行动序号识别新的行动点。
- 未携带 `requestId` 时沿用原有行为（由回合与动作合法性校验兜底），不额外去重。

## 4. 存活检测

- 传输层心跳：Node 适配层继续使用 WebSocket ping/pong。
- 应用层心跳：客户端每 5 秒发 `ping`；APK 宿主在 socket 读超时（20 秒）时清理连接。客户端连续约 20 秒收不到回包时重建连接。
- 判定失联走「保座」路径（`sittingOut`），不走「主动离桌」。

## 5. 保座与重连状态机

| 事件 | 座位 | 会话 | 当手处理 |
| --- | --- | --- | --- |
| 网络中断（失联） | 保留 | 保留 | 按第 8 节第 8 条弃牌或保留结算资格 |
| `resume_session` 成功 | 保留 | 凭据轮换 | 从下一手正常入局 |
| `leave_room` | 销毁 | 销毁 | 同失联的当手处理，但下一手移除座位 |
| `resume_session`（旧连接仍在） | 保留 | 凭据轮换 | 旧连接被关闭，不产生第二个座位 |
| 房主失联（未声明宽限） | — | — | 关闭房间 |
| 房主切后台（声明了 `hostGraceMs`） | 保留 | 保留 | 暂停推进，见第 5.1 节 |

### 5.1 房主宽限（APK 房主，120 秒）

规则见 [规则第 8 节第 15 条](../德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看)。

- **只由适配层声明开启。** `createPokerHub({ hostGraceMs })` 传正数才启用；电脑版联机服务不传，保持「房主断线即关桌」的旧行为。APK 房主在 `lanHostRuntime.ts` 传 `HOST_GRACE_MS`（120 000）。
- **触发信号来自原生 `appState` 事件**（`{ foreground: boolean }`），不是断线。原生退到后台时**不再停止监听**——一停监听，客人立刻断线、NSD 也不再广播房间号，宽限就无从谈起。
- **暂停**：不发新牌、不推进阶段、不让电脑玩家行动、不推进下一手倒计时。`pendingStageTransition` 与 `pendingNextHand` 的剩余时间被记下后清除定时器；`pendingBotTurn` 直接中止（Bot 尚未执行动作，恢复后从同一行动点重来，不会重复扣款）。
- **恢复**：按记下的剩余时间重新排期，先补上暂停期间累计的离桌（`deferredLeavePlayerIds`），再从同一行动点续打。暂停前后的计时只生效一次。
- **结束**：超过宽限、房主主动结束、或确认原桌已不存在时结束原桌，`room_closed` 带 `reason`（`host_left` / `host_timeout`），客人据此显示不同文案并退回加入页。
- **进程被杀**：客人收不到 `room_closed`，按最后下发的 `awaitingHostDeadline` 自行收尾，不得停留在旧桌的重连提示里。

新增的客户端可见字段（`room_state` 与 `game_state` 同名字段）：

```jsonc
{
  "awaitingHost": true,            // 牌桌正在等房主回到前台
  "awaitingHostDeadline": 1732..., // 宽限截止的服务器时刻；未暂停时为 null
  "reason": "host_timeout"         // 仅 room_closed：host_left | host_timeout
}
```

`awaitingHost` 为真时，`nextHandDeadline` 一律为 `null`、`canHumanAct` 一律为 `false`，客人不能行动也不能提前开手。


六座混合桌（真人＋电脑）与纯真人桌走同一张状态表。掉线座位在本手按弃牌处理或保留 All-in 结算资格，下一手跳过发牌、盲注与庄家轮转；重连后先从最新个人视图同步，再从下一手可参加的牌入局，不补码、不恢复已弃手牌。

## 6. 局域网入口

- 房主 APK 在同一端口同时提供网页与 `/ws`，浏览器打开 `http://<房主IP>:<端口>/` 后与 `ws://<房主IP>:<端口>/ws` 同源连接。
- 房主分享的二维码与「复制链接」指向邀请链接 `http://<房主IP>:<端口>/?room=<房间号>`（#56）。浏览器读到 `room` 参数后直接入座，不再要求玩家二次输入；邀请**不携带**重连凭据。
- 入座成功或失败后都会清掉地址栏里的 `room` 参数：成功后刷新按本机保存的会话回原座位，失败后房间号保留在输入框里供手动重试。纯计算（生成、解析、失败文案）在 `src/app/online/invite.ts`，读写地址栏的副作用在 `src/app/online/inviteLocation.ts`。
- **同一设备多标签页共享一份凭据**（#56 复审 P2）：后开的页面重连成功会轮换 `sessionId`，先前那页手里的随即过期。关键约束是 `invalid_session` **无法证明座位已消失**——服务端只比对凭据，同一座位的新连接会把凭据轮换掉，本页被拒完全可能只是另一页刚接手（甚至它的新凭据还没写回本机）。因此只有确认房间结束才清凭据：`classifySessionExpiry` 分 `room-ended`（清本桌）/ `superseded`（存储里已是另一页的新凭据，只清本页）/ `stale`（存储里仍是本页那份，一律不删，只清内存）。`clearSavedSessionIfMatches` 按身份删，`clearSavedSessionForRoom` 按桌删并核对房主地址（不同房主可能生成同一房间号）。被接管的页面也不再自动用共享凭据重连，只有明确点「加入房间」才回到这一桌。详见 [BUG 记录](../迁移后存在的BUG列表.md#同设备多标签页重复入座p22026-11-28-复审修复)。
- 失败原因来自既有校验，前端只翻译不改判据：服务端 `join_room` 的 `Room not found.`／`Room is full.`／已开局拒绝、`resume_session` 的 `session_expired`，以及传输层断开（`{ kind: 'network' }`）。三种提示都保留「手动输入房间号加入」与「向房主索取新邀请」两条出路。
- APK 客人通过 NSD 输入房间号搜索，得到 `{ host, port }` 后连 `ws://<host>:<port>/ws`。
- 首版使用明文 HTTP/WS，**不提供传输加密**；保护范围、候选方案取舍与实测证据见
  [首版局域网传输保护与配对决策](transport-protection-decision.md)。
  简单说：座位归属与凭据保密、动作合法性有保护；帧的机密性与完整性**没有**保护，
  只适用于同一局域网内的熟人局，不把「浏览器能打开」当作满足正式传输保护。

