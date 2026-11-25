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

- 首次入座成功后，服务端下发 `sessionId`（随机不可猜测字符串）。客户端保存 `{ code, sessionId, playerId }`。
- `sessionId` 与某次 WebSocket 连接分离。浏览器或 APK 只向原连接地址发送保存在本机的凭据，连接断开时座位和会话保留。
- 重连：新建连接后发送 `resume_session`，凭 `sessionId` 恢复原座位。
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
| 房主失联 | — | — | 关闭房间 |

## 6. 局域网入口

- 房主 APK 在同一端口同时提供网页与 `/ws`，浏览器打开 `http://<房主IP>:<端口>/` 后与 `ws://<房主IP>:<端口>/ws` 同源连接。
- APK 客人通过 NSD 输入房间号搜索，得到 `{ host, port }` 后连 `ws://<host>:<port>/ws`。
- 首版使用明文 HTTP/WS，**不提供传输加密**；保护范围、候选方案取舍与实测证据见
  [首版局域网传输保护与配对决策](transport-protection-decision.md)。
  简单说：座位归属与凭据保密、动作合法性有保护；帧的机密性与完整性**没有**保护，
  只适用于同一局域网内的熟人局，不把「浏览器能打开」当作满足正式传输保护。

