# BUG列表

> 文档更新：AI（Codex）
> 日期：2026-03-28
> 补充日期：2026-11-06（#6 综合自动回归；下文保留各历史记录原日期）
> 审查收尾：2026-11-07（本节使用独立证据，以下历史记录原日期不变）

## 筹码音听感像敲玻璃（#55）

- 2026-11-26 用户试听否决线上筹码碰撞音：实测 `chip-collision.wav` 频谱平坦度 0.00、最强单频占 42% 能量、76% 能量集中在 0.8–2 kHz 一条窄带，是单音共鸣而非撞击声。
- 原型试听了三轮共 19 个候选（单枚／摞叠／洒落、陶瓷音色、节奏变体）。用户选定 D4 的陶瓷音色与 E4 的渐宽节奏，随后要求做 1–5 击五档按筹码量选用。
- 正式实现：`chipSoundTier.ts` 按大盲倍数等比切档（1 BB→1 击，20 BB→5 击）；`chipSound.ts` 加载五个音源并按档播放。F4 与用户选定的 E4 间隔完全一致。
- 2026-11-27 验证：`chipSoundTier` 单测覆盖边界、单调性、改盲注自动缩放与异常输入；`npm run check:chip-sound` 在真实页面确认 1 大盲跟注落第 1 档、All-in 995 筹码落第 5 档、五档均随包解码成功，以及 `AudioContext` 不可用时牌局仍能推进。真机听感仍待 K Pad 验收。

## 分享链接不带房间号，扫码后还要再输一次（#56）

- 2026-11-27 现状：`buildShareUrl` 只拼房主页地址，二维码与「复制链接」都指向 `http://<房主IP>:<端口>/`，浏览器打开后必须再手输房间号；与 #56 要的「扫码即入座」不符。
- 设计取舍：邀请只携带房间号（`?room=CODE`），不携带重连凭据；入座仍走 `join_room`／`resume_session` 的既有校验，服务端协议不改。
- 修复：契约抽到 `src/app/online/invite.ts`（`buildInviteUrl`／`parseInviteRoomCode`／`buildSearchWithoutInvite`／`describeInviteJoinError`），读写地址栏的副作用在 `src/app/online/inviteLocation.ts`，`share.ts` 只保留二维码渲染与剪贴板。入座成功后清掉地址栏参数，避免在牌桌上刷新时重复入座；失败时清掉失效邀请但保留房间号，并提示「可以手动输入房间号加入，或向房主索取新邀请链接」。
- 2026-11-27 验证：`tests/inviteLink.test.ts` 覆盖生成（含已有路径／查询串）、解析（大小写、空白、无关参数、非法字符、长度）、入座后清理与三类失败文案；`npm run check:invite-join` 在真实 WebSocket 上验证邀请直入、刷新与重复打开回原座位、房间不存在／已满／已开局提示，以及普通房主地址仍手动输号加入。真机扫码（iPhone Safari／安卓 Chrome）与无外网场景仍待 [#51](https://github.com/Aiden-J112/Texas_poker/issues/51) 验收。

### 同设备多标签页重复入座（P2，2026-11-28 复审修复）

- **现象**：Chrome 实测同一设备三个标签页依次打开同一邀请，玩家 ID 为 2 → 2 → 5。第二页已恢复原座位，第三页却新占了一个座位。
- **根因**：同一设备的多个标签页共享 localStorage 里的那一份凭据。第二页重连成功后服务端轮换 `sessionId` 并写回存储，第一页手里的旧凭据随即失效；第一页收到 `session_expired` 时无条件 `forgetSession()` → `clearSavedSession()`，把第二页刚换到的**有效**凭据一起删掉。第三页打开时本机已无凭据，只能走 `join_room` 新占座位。
- **修复**：凭据清理改为「只清能证明属于本页／本桌的那一份」。`clearSavedSessionIfMatches(session)` 仅在存储里仍是这份凭据时才删；`clearSavedSessionForRoom({ code, wsUrl })` 供「这一桌结束」使用，只清本桌、不动同一设备上另一桌的凭据，且房间号相同但房主地址不同的不认（不同房主可能生成同一个房间号）。`session.ts` 新增 `isSameSession`／`isSessionSuperseded`／`classifySessionExpiry`／`describeSupersededSession`／`describeStaleSession`，把收尾路径变成可单测的纯函数。组件用 `sessionSentRef` 记住本页发出的凭据，被接管时只清本页内存状态并提示，不动共享存储；被接管的页面也不再自动用共享凭据重连（否则两个标签页会互相踢座位），只有玩家明确点「加入房间」才回到这一桌。
- **第二轮复审（回执延迟顺序）**：`invalid_session` 无法证明座位已消失——服务端只比对凭据，而同一座位的新连接会把凭据轮换掉。若第二页已被服务端接管、它的 `session_resumed` 还没送达、新凭据尚未写回本机，第一页先被拒时存储里仍是旧凭据，此时删除就等于删掉第二页即将写回的那一份，第三页照样新占座位。因此收尾改为三分支：`room-ended` 才清本桌凭据；`superseded`（存储里已是另一页的新凭据）只清本页；`stale`（存储里仍是本页发出的那份）**一律不删**，只清本页内存并提示「重连凭据已失效，座位可能已在另一个标签页继续」。房间号在提示与输入框里都保留，点「加入房间」不会被空输入框拦下。
- **验证**：`tests/sessionCredential.test.ts` 8 组单测覆盖同凭据判定（含房主地址）、只清自己那份、跨房间不误删、房间结束只清本桌且认房主地址、三类收尾分支（含房间结束优先于被接管）、两种提示文案与无 `localStorage` 时不抛错；`npm run check:invite-join` 新增 `invite-resume-race` 场景，用 `routeWebSocket` 扣住第二页的 `session_resumed`，在第一页被拒之后才放行，断言存储里仍是旧凭据、第三页仍回原座位、房主侧只有 2 个座位。红绿确认：回退「stale 不删」后该场景在第二页收不到「已回到原座位」而失败，恢复后通过。

## 边池浏览器回归偶发读取下一手派彩（#42）

- 2026-11-25 在 `main` 用与 APK 集成分支相同的浏览器预热复现 `single-all-in-side-pot` 的 `20 !== 650`。服务端确认第 2 手派彩 650、第 3 手派彩 20。一次 `Check`／`Call` 点击等待了 10.6 秒，跨过第 2 手结算，命中自动发起的第 3 手里的同名按钮。
- `finishHand` 将单次点击尝试限制为 500 ms，按钮消失时重新判断结算，保留每一步原有等待预算。联机断言同时校验当前手牌编号与权威派彩总额。受控浏览器复现中，旧脚本读到 20，修正后读到 650。
- 修正后在集成分支快照连续运行 `npx tsx scripts/run-review.ts` 5 轮，每轮 4 个浏览器场景均通过；随后完整 `npm run check` 退出 0，77 个测试文件、类型检查、前后端构建和浏览器回归均通过。

## 联机重连与 APK 局域网原型（#41）

> 2026-11-23 · [#41](https://github.com/Aiden-J112/Texas_poker/issues/41) · 实施自测中发现并修复，非复审缺陷

### 掉线保座后大厅座位表整条消失（P2，本轮修复）

- **现象**：非房主掉线后，规则要求保座，但赛前大厅里这名玩家连同座位一起消失——房主侧的「当前玩家」列表少一个人，名字也显示不出来。
- **根因**：`getRoomSeatAssignments` 用 `room.connections.has(id)` 过滤 `joinOrder`。确认失联时 `handleDisconnect` 只从 `room.connections` 删除连接、保留 `joinOrder` 里的座位，于是「在座但不在线」的玩家被这条过滤剔除；昵称又只挂在连接对象上，连接没了就无从显示。
- **修复**：房间新增 `seatNames`（座位 → 昵称），建房、入座、改名时写入，主动离桌时随座位删除；大厅座位表改为按 `joinOrder` 遍历，掉线座位保留并标记 `isDisconnected`。已开局的 `buildRoomState` 也优先读座位名。
- **证据**：新增 `tests/browserJoin.ws.test.ts`；修复前「a dropped browser guest keeps the seat」超时并报座位消失，修复后通过。真实 Chrome 端到端（`scripts/check-browser-join.ts`）确认：客人刷新后房主侧仍看到原座位且标记掉线，客人凭凭据回到原座位、座位数不变。

### 房主切换连接目标后建房抢跑（P2，本轮修复）

- **现象**：APK 房主点「创建房间」，界面停在「尚未连接到房主服务」。
- **根因**：`startLanHost()` 里 `setConnectionTarget(...)` 只是排入一次状态更新，随后的 `connectionStatus` 检查读到的仍是旧连接的已断开状态。
- **修复**：把建房请求挂到 `pendingCreateRef`，等新传输真正 `connected` 后再发出。
- **未验证范围**：真机上的实际点击路径仍待设备验收。

### 新克隆仓库无法出包（P2，本轮修复）

- **现象**：`npm run apk:debug` 在本机可出包，但 `.debug-keystore/debug.keystore` 被 `.gitignore` 忽略，换一台机器或新克隆会因缺少调试签名库失败。
- **修复**：`scripts/build-apk.mjs` 发现签名库缺失时用内置 JDK 的 `keytool` 生成一次（口令与别名同 AGP 默认调试签名）。已实测删除该库后重新构建仍能出包，签名者 `CN=Android Debug`。

### 2026-11-24 独立复审

- **离桌后大厅失去连接**。返回大厅时原实现同时销毁 WebSocket，连接地址不变，页面无法再次建房或加入。现等待离桌确认并保留浏览器大厅连接；APK 房主离桌后停止自己的宿主，回到可重新开房的状态。
- **搜房清凭据、首手遗漏掉线座位、旧连接关闭误伤新连接**。按房主地址使用本机凭据；开局先保留全体已入座成员，再跳过掉线成员的发牌、盲注和庄家轮转；只处理仍关联该座位的连接事件。重连后恢复可继续发牌的倒计时。
- **同一街的合法第二次行动被吞掉**。使用真实公开行动序号区分每次轮到玩家的时点；服务端按座位和请求编号去重。
- **原生宿主退出与保活未接通**。Android Activity 退到后台时停止宿主；浏览器和 APK 客人发应用心跳，原生连接在读超时后摘除；被接管的原生连接会发关闭帧。
- **验证**。正式网页回归通过三客户端场景：客人掉线保座、两台在线客户端推进、同街房主第二次跟注、原座位重连并参加下一手、主动离桌后重开和房主刷新关桌。其他设备范围见[真机验证说明](android-apk/apk-build-and-device-verification.md#5-未验证的部分必须在真机完成)。

## 联机 Talibus+ 与房间级记忆（#38）

> 2026-11-17 · [#38](https://github.com/Aiden-J112/Texas_poker/issues/38) · 交付自测，非复审缺陷

### 房间记忆回归恢复及隔离补强（2026-11-18）

- 恢复跨手回归。按实际决策的牌桌归属匹配记忆实例，要求房间 A 在第二手写入新观察后，同一份搜索快照仍保留第一手的观察。
- 按记忆实例记录成功写入的公开行动，逐份核对原房间、独立房间和重建房间的快照。独立房间和重建房间均从第一手计数，复用相同的电脑玩家 ID。
- 独立进程分别模拟第二手开手时清空、第二手首次写入前清空，以及向独立房间或重建房间各混入一条来自 A 的同手号、同电脑玩家 ID、同值观察。四种注入均触发对应断言，正常回归通过。

### 第二轮 Codex 复审修复（2026-11-18）

- **建房前缩座创建与界面不同的配置（P2）**：`handleSeatCountChange` 只改了 `seatCount`，没有收敛 `botCount`，而档位数组用旧 `botCount` 重建。复现：6 座 5 电脑缩到 2 座后，下拉显示 0 个电脑、页面仍留 5 组配置，建房后实际有 1 个电脑并保留原座位的记忆开关。修复：新增 `clampBotCount`／`applySeatCountChange`（`aiProfiles.ts`），缩座时同步收敛电脑数量、档位与记忆开关；联机 `handleSeatCountChange` 与 `handleBotCountChange` 都走这一处。单机的 `clampBots` 语义与之等价，未改动。
- **`configure_room` 省略 `memorySeats` 时保留旧值（P3）**：服务端曾回退 `room.memorySeats`，与规则第 8 节第 12 条和 ADR 0004 的「缺省关闭」矛盾。已改为省略即全部关闭，并同步规则文档与 ADR。`botProfiles` 保持原有「省略回退旧值」语义（ADR 0001 的既有约定，改单座位时无需重传全部）。
- **房间隔离回归会漏报跨手记忆丢失（P2）**：两个房间的电脑玩家都从 `-1` 编号，原用例按 `playerId` 过滤探针，实际取到了 B 房间的数据；注入「每手清空记忆」的缺陷后仍然通过并报告「A 累计 11 条」。修复：探针按房间号标记并按房间过滤，断言改为直接的跨手证据——要求存在 `lastRecordedHand < currentHand` 且观察数 > 0 的探针。红绿验证：注入 `room.opponentMemory.reset()` 到开手流程后，新用例报「房间 A 的记忆应当跨手保留（currentHand=2, lastRecordedHand=2）」；移除缺陷后通过（A 累计 27 条）。

### 第一轮 Codex 复审修复（2026-11-17）

- **联机 Talibus+ 学不到同桌其他 Bot 的公开行动（P2）**：`OpponentMemory.record()` 曾用 `playerId < 0` 拒绝入库，而联机电脑玩家以 `-1`、`-2`… 作为牌桌参与者 id，于是记忆里只有真人的记录，Bot 之间的行动全部被丢弃。记忆键必须与牌桌 id 一致（`memoryAdjustment` 用同一个 id 反查），因此修复是放宽校验而不是另做 id 映射。红绿验证：回退该修复后用例报「应当学到另一个电脑玩家（id -2），实际记录到的 id：1」；修复后记录到 `-2`。
- **退出后再建房带入上一桌的档位与记忆开关（P2）**：`resetRoom` 只清了房间号与对局状态，没有复位 `seatCount`/`botCount`/`botProfiles`/`memorySeats`，建房又会显式提交这些值；同时档位与记忆控件只在建房后出现，建房前无法调整。修复：`resetRoom` 一并复位到大厅默认（3 座 1 电脑、普通 Talibus、记忆全关），并把座位／电脑数量／档位／记忆开关抽成 `BotSetupFields`，建房前表单与房间大厅共用。实测访客从「Talibus+ 且开启记忆」的牌桌退出后，自己建房得到普通 Talibus、记忆关闭。
- **联机侧缺少「记忆真的调整了模拟概率」的证据（P2）**：原用例只检查「快照已交给搜索」，`shifted` 为 0 时仍然通过。修复测试推理，让模拟里同时出现「面对下注」机会与含 fold／continue 两类质量的分布；现断言开启记忆的座位至少一次 `shifted > 0`（实测 15 次模拟调整），关闭记忆的座位始终为 0。
- **房间隔离缺少观察数据检查（P3）**：新增探针捕获每次搜索收到的记忆快照，直接断言房间 A 跨手累积（实测 11 条观察）、房间 B 与重建房间的起点观察只来自本手自己的行动。顺带纠正一处错误假设：不同房间的 Bot id 可以相同（各自从 `-1` 开始分配），隔离依赖「每房间独立 `OpponentMemory` 实例」而非 id 唯一。
- **规则文档冲突（P3）**：第 8 节第 7 条原写「电脑档位可调整」，与第 12 条和服务端的开局后锁定矛盾；已改为二者一并锁定并指向第 12 条。历史记录（`游戏自查修复规格`、`阶段梳理`、本文件更早条目）保留原日期与原文，不回改。

### 原始交付记录

- 记录口径：观察只能来自「已成功执行且真正写入公开行动日志」的行动。服务端把记录点放在 `executeAction` 成功分支之后，并复核 `publicHand.actions` 长度恰好加一；重复提交的 `player_action` 先被引擎拒绝，因此不会重复扣款也不会重复写观察。搜索内部模拟不经过该函数。
- 作用域：记忆实例从单机适配器迁移到 `Room.opponentMemory`，`Room.memoryHandNumber` 单独计数房间内手数（与全局 `handNumber` 区分）。跨手累积，房间关闭即随 `rooms.delete` 丢弃；新建房间重新 `new OpponentMemory()`，因此不同房间互不共享、重建房间从空开始。
- 行动位卡死预防：服务端 Talibus+ 分支把取种子包进 `decide()` 闭包并 `catch(() => null)`，取种失败时不调用决策服务，直接落到 `applyTalibusAction` 的安全出牌路径，与 #37 第 12 轮修复同口径。
- 已在自测中确认并修正的两处测试侧问题（非产品缺陷）：多真人房间必须驱动「当前能行动的那个客户端」而不是固定驱动 host，否则牌局会停在另一位真人的行动位；`talibusSearch.inferenceTimeoutMs` 必须与 `timeLimitMs` 一起压小，否则每轮模拟都要等满默认 3 秒推理上限，回退用例无法在时限内跑完。
- 验证：`npm test` 67 个测试文件全通过（新增 `talibusPlusRoom.ws.test.ts`、`talibusPlusMemory.ws.test.ts`、`talibusMemoryRoom.ws.test.ts`、`talibusPlusFallback.ws.test.ts`）；`npm run check` 全流程通过（含类型检查、前后端构建、响应式浏览器回归「全部自动检查通过」）。双客户端实测（Chrome 1366×768，房间 A7SCF）：联机大厅档位下拉含 Talibus+，「全部设为」可选 Talibus+，逐座位记忆开关仅 Talibus+ 可勾选且默认关闭，非房主看到同一份配置且只读，从 Talibus+ 切走再切回记忆保持关闭；开局后牌桌两侧都显示档位与「对手记忆」徽标（仅 Bot 1 带徽标），控制台零错误。截图见 `output/playwright/issue-38-online/`。
- 已知限制：断线重连不在本轮范围。房主断线仍关闭房间、非房主断线按离桌处理，记忆随房间存活，没有跨连接恢复能力；相关内容沿用 APK 规划的后续阶段。

## Talibus+ 对手记忆第 12 轮复审修复（#37）

> 2026-11-16 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `3f52a42` 提出的剩余问题

- 抽种子异常会让 Bot 卡在行动位（P2）：第 11 轮把 `drawSeed` 放在异步决策的异常回退之前同步执行，向 Talibus+ 适配器注入一条抛错的 `random` 时，异常直接冒出 `runTalibusAction`，本版只打印错误并清空 `pending`，公开行动日志没有 Bot 动作，回合停在 Bot。对照上一版，同类错误能经 `.catch(() => null)` 提交安全跟注并推进。
- 修复：`SimpleGameAdapter.runTalibusAction` 给取种单独包 try/catch——抛错时记一条 `Talibus turn seed failed` 日志、`turnSeed` 保持 `undefined`，并且**不再调用决策服务**（`decideBotAction` 分支同样会拿到这条坏 `random`，会在模型 roll 上再抛一次），让 `proposed` 保持 `null` 落到 `applyTalibusAction` 既有的安全出牌路径：提交 `check`/`call`/`fold` 之一、写入 `botDecisions`（`source: 'safe-fallback'`、`fallbackReason: 'decision-error'`），随后照常 `progressAfterSuccessfulAction()` 推进回合。取种成功路径的抽样契约完全不变。
- 回归：`tests/talibusMemoryAdapter.test.ts` 新增「抽种抛错时 Bot 走安全出牌并推进回合，不卡在行动位」——两人桌注入每次调用都抛错的 `random`，真人翻牌前跟注后等待 Bot 行动；断言决策记录为安全出牌、动作写入公开动作流（`actionIndex` 对齐）、`model` 统计为 0（没有走模型决策），并等待回合推进（行动交回真人或进入下一街）。日志中翻牌后 Bot 再次决策时同样安全落地，说明整手牌都能推进到底。
- 同一轮复审的另两项结论：兼容性说明经实现比对**发现原叙述与代码不符，已按实际口径重写**（见上一节「实际抽样口径」——模型 roll 直接读注入流下一值，种子只派生搜索侧；历史固定随机输入的逐位结果会变，是因为流被多消耗一次）；同桌浏览器配对可观察性回归因环境超时未在本轮复现，保持待真人试玩验收口径。

## Talibus+ 对手记忆第 11 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `f287e48` 提出的剩余问题

- 记忆开关在「零调整」时仍会改变实际出牌（P1，第 10 轮遗留）：配对门槛第 5–10 轮一路收紧，但 `SimpleGameAdapter` 仍把 `pairingEnabled = memoryEvidence` 同时当成「要不要把记忆交给搜索」和「要不要切抽样契约」两个开关——只要门槛判定为真，`worldSeed` 就从 `decisionSeed(hand, playerId, actionIndex)` 派生，门槛为假时才退回调用方的 `random`。于是**同一个公开局面、同一模型输出、同一条注入随机流**下，开关两侧的抽样来源不同：开记忆时用确定性种子，关记忆时用注入流，两者即使「没有任何记忆调整」也会落到不同动作。复审给的反例即此形态（河牌、真人下注 60、Bot 恰剩 60 只能弃牌或跟注全下、搜索 `status: kept`、`memory.adjustments: 0`），验收条件为「同一公开局面、同一模型输出和随机输入下，若没有任何记忆调整，开关应得到相同的实际动作和金额」。
- 修复：`seededRandom.ts` 新增 `drawSeed(random)`，把调用方随机流的一次采样折成 32 位种子；`SimpleGameAdapter` 的 Talibus+ 分支**每个决策点无条件**先 `drawSeed(this.options.talibus?.random ?? Math.random)`，再把 `worldSeed` 与 `searchRandom = createSeededRandom(turnSeed)` 交给 `decideTalibusPlusAction`。记忆证据从此只决定「要不要把记忆上下文交给搜索」（`memorySnapshot && memoryEvidence`），不再决定抽样契约，`pairingEnabled` 随之删除，配对复核门槛改写为 `memorySnapshot && memoryEvidence && turnSeed !== undefined && applied.search?.memory?.adjustments`。死代码 `decisionSeed` 一并移除（唯一调用点已换成 `drawSeed`）。
- **实际抽样口径（第 12 轮据实现校正）**：种子只负责搜索侧。`decideBotAction` 里原模型动作的 roll 仍是 `(options.random ?? Math.random)()`，即**直接读取注入流的下一个值**，不经种子派生；由 `searchRandom` 派生的只有搜索的模拟发牌与模拟动作抽样。所以同一决策点会从注入流连取两个值：第一个折成搜索种子，第二个作模型 roll。这也正是「相同随机输入下历史路线一结果会变」的原因——流被多消耗了一次，而非模型 roll 改了来源。
- 兼容性取舍（明确记录）：路线一「固定随机输入逐位复现」不再成立——同一条注入流现在先被消耗一次用于抽种子（种子只派生搜索侧 `worldSeed`/`searchRandom`；原模型动作的 roll 仍直接读注入流的下一个值，详见第 12 轮「实际抽样口径」）。但结果依然**完全由注入流决定**（换一条流即换一个种子、换一套模拟牌），且不再被记忆开关左右；`tests/talibusPlusSearch.test.ts` 里「不传 `worldSeed` 时保持调用方随机契约」的搜索层用例不受影响（那是直接调 `searchTalibusAction` 的口径，适配器现在总会传 `worldSeed`）。
- 回归：`tests/talibusMemoryAdapter.test.ts` 新增「河牌短码：没有任何记忆调整时，开关不改变实际出牌与金额」——用 `buildHeadsUpTable` 把适配器的 `gameStateManager` 换成河牌局面（真人下注 60、Bot 恰剩 60，合法动作仅 `fold`/`call`），给开记忆一侧灌入一条「无压力加注」观察让门槛成立（此时 Bot 不能加注，`adjustments` 必为 0），断言两侧 `search.status`、`action`、`amount` 全等。**关键点：这条用例必须包住 `decideTalibusPlusAction` 记录实际传入的抽样契约**，只看最终动作会漏判——旧实现两侧碰巧都 `kept` 时动作相同，差异藏在抽样来源里；因此断言关闭侧 `worldSeed` 也必须是数字、且与开启侧相等，另加 `calls.length === 1` 保证真的走到搜索入口。`git stash` 回退源码修复后该用例确实失败（报「关闭记忆也必须从调用方随机流抽种子」，`actual: undefined`），连原有 4 条种子用例共 5 条失败，说明能捕获原缺陷。原有 4 条种子相关用例同步改写：`worldSeed`/`searchRandom` 恒存在，且**同一条注入流在开关两侧给出同一个种子**；空证据/仅自身记录时改为断言 `opponentMemory === undefined`（不再断言种子缺失）。

## Talibus+ 对手记忆第 10 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `b07ec6b` 提出的剩余问题

- 固定网格加单次二分仍不保证全局最优（剩余 P2）：第 9 轮改用「导数符号扫描 + 在符号变化的那一格内二分求极值点」，但一格内可能同时存在两个零点，而二分只能收敛到其中一个；一旦收敛点略低于门槛、同一格内另一零点已越线，就会漏判。复现（默认 tuning、同一对手、`currentHand=1100`、`potBeforeAction=1073741824`）：48 条观察叠出的曲线在压力 `0.9997426124254287` 处 `fold.weight = 1.0000000000000495e-9` 已越过 `1e-9`，门槛却返回 `false`；唯一触发二分的那一格是 `[0.9996557673811912, 1.0004257233440876]`，首个中点导数 `2.826807025338717e-20`（非零），二分落点 `1.0002352231703164` 处权重 `9.999999999999504e-10` 恰好落在门槛下方。
- 修复：`memoryAdjustment.ts` 的 `hasUsablePressureEvidence` 改为**分支定界**求全局最大值。对区间 `[low, high]`，每一项的 sup 在离该样本压力最近处取到，因此 `U = Σ wᵢ/(1+mᵢ²)`（`mᵢ` 为样本压力到区间的距离）是严格上界：`U ≤ 门槛` 即可剪掉整段，否则二分继续检查，中点越线立即返回 `true`。判定阈值下调 `1e-12` 相对量（`target = 1e-9 × (1 - 1e-12)`），因为复审构造的反例只比阈值高 `5e-14` 相对量、双精度下「恰好等于阈值」本来没有稳定答案；区间窄到函数变化低于该分辨率仍无法排除时保守判为可用，此时权重 `≈1e-9` 对分布的影响本身低于双精度可分辨范围（`evidenceStrength(1e-9) ≈ 1e-9 / priorStrength`）。保留两个快路径：任一样本自身权重越门槛直接可用、新旧权重之和 `≤ target` 直接不可用。
- 回归：`tests/talibusMemoryAdjustment.test.ts` 新增「配对门槛：网格加单次二分在多零点区间里仍会漏判」——用上述 48 条观察断言压力 `0.9997426124254287` 处 `describeOpponentEvidence` 非 `null` 且 `fold.weight > 1e-9`、门槛为 `true`；把实现 `git stash` 回第 9 轮版本后该用例确实失败（13 通过 1 失败），说明能捕获原缺陷。另用临时脚本复跑两个复审反例（第 9 轮四条观察 → `true`、第 10 轮 48 条 → `true`）与分散压力反例（仍 `false`）；性能上 240 条陈旧散布 0.07–0.13 ms、240 条密集铺满 `[0, 3]` 0.5–1.9 ms、贴近阈值的稀疏 8/16/32/64 条 0.01–0.03 ms，最坏剪枝没有退化。

## Talibus+ 对手记忆第 9 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `69a2fbb` 提出的剩余问题

- 压力桶门槛的极值搜索不保证取到全局最大（剩余 P2）：第 8 轮用「600 点等距网格选最优点 + 最优点相邻一格内三分细化」估计最大有效权重。总和是若干单峰函数的叠加、可以有多峰，网格误差一旦把略低的峰选成最优，三分法就留在那个峰附近，另一座已越过门槛的峰永远看不到。复现（默认 tuning、同一对手、`currentHand=307`）：四条河牌弃牌、`potBeforeAction` 均 `1000000`、`amountToCall` 分别 `332791/767209/2013821/2586179`（压力 `0.332791/0.767209/2.013821/2.586179`）时门槛返回 `false`、估得最大权重 `9.99998796308241e-10`，而压力 `0.6872489729674369` 处 `describeOpponentEvidence` 非 `null`、`fold.weight = 1.000000449381391e-9` 已越过 `1e-9`。
- 修复：`memoryAdjustment.ts` 用 `hasUsablePressureEvidence(observations, context, tuning)` 替换 `maxPressureEvidenceWeight`。仍保留两个快路径（任一样本自身权重越门槛直接可用；新旧权重之和 `≤ 1e-9` 时因折扣项 `≤ 1` 直接判不可用），之后改为**对导数做符号扫描 + 二分求全部极值点**：`F(p) = Σ wᵢ/(1+uᵢ²)`、`dF/dp = (2/scale)·Σ wᵢuᵢ/(1+uᵢ²)²`，常数因子为正只取符号；在样本压力区间上按 `max(600, ceil(区间/scale*50))` 步扫描，遇到导数符号变化就在该步区间内二分 100 次求极值点并计入最大值，一旦最大值越过 `1e-9` 立即返回。依据：连续可导函数在闭区间的最大值必在端点或导数为零处，局部极大一定伴随导数由正变负；单样本导数特征尺度约 `0.4 × pressureScale`，远大于网格步长，扫描不会跨过成对零点。**注意：一个扫描步内可能同时有两个零点，二分只收敛到其中一个，这条做法不保证取到全局最大值；第 10 轮已改为分支定界，见上一节。**
- 回归：`tests/talibusMemoryAdjustment.test.ts` 新增「配对门槛：多个压力峰时不能只看网格选中的那一个峰」——用上述四条观察断言压力值、`currentHand=307` 时 `describeOpponentEvidence` 在 `0.6872489729674369` 处非 `null` 且 `fold.weight > 1e-9`、门槛为 `true`；另用旧实现脚本复跑确认该反例在旧方法下确实返回 `9.99998796308241e-10` / `false`，说明用例能捕获原缺陷。此外用 120 组随机压力样本与 200 万步暴力扫描做差分，门槛判定与「是否存在过阈值的决策压力」完全一致（0 漏判、0 误判）。

## Talibus+ 对手记忆第 8 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `722d2a2` 提出的剩余问题

- 压力桶门槛忽略压力相似度（剩余 P2）：上一轮把门槛拆成「压力桶整桶、进攻桶只算主动下注」后，压力桶仍只累计 `recencyWeight`，而读它的 `estimateFoldTendency`、`estimateContinuationRaiseTendency` 还会除以 `1 + distance²`（`distance = (observation.pressure - context.pressure) / pressureScale`，`pressureScale = 0.35`）。于是一组压力分散但都已陈旧的观察能凑过门槛，却没有任何一个当前压力真能读出证据。复现：同一对手两次河牌弃牌、底池均 100、跟注额 10 与 90（压力 `0.1`/`0.9`）、`currentHand=307` 时两条新旧权重 `6.14e-10`、`6.59e-10`，合计 `1.27e-9` 越过 `1e-9` 门槛，但任意当前压力都至少距其中一个样本 `0.4`，弃牌估计器有效权重上界 `max(权重) × [1 + 1/(1 + (0.4/0.35)²)] ≈ 9.44e-10` 仍低于门槛，两条 `continuation` 均为 `null`、主动进攻观察为零；真实适配器里首行动 Bot 拿到 `worldSeed=2754620642`，搜索 `status: kept`、`memory.adjustments: 0`。
- 修复：`memoryAdjustment.ts` 新增 `maxPressureEvidenceWeight(observations, context, tuning)` 估计「当前可用的最大有效权重」——任一样本自身权重越过门槛时直接返回（常见快路径）；折扣项 `1/(1+distance²) ≤ 1`，故新旧权重之和低于门槛时直接判不可用；否则在样本压力区间 `[最低, 最高]` 上以 600 个等距网格点求 `Σ weightᵢ / (1 + dᵢ²)` 的最大值，再在最优点相邻一格内三分法细化 80 次（每个样本的折扣项关于自身压力单峰、区间外单调，总和最大值必落在样本压力区间内）。门槛改为 `maxPressureEvidenceWeight(...) > 1e-9`，与估计器的有效权重口径一致；进攻桶仍用 `reachesRecencyThreshold`（估计器 `estimateAggressionTendency(..., false)` 不做压力折扣）。**注意：这条「网格 + 最优点细化」的做法不保证取到全局最大值，第 9 轮已改为导数符号扫描 + 二分求全部极值点，见上一节。**
- 回归：`tests/talibusMemoryAdjustment.test.ts` 新增「配对门槛：压力桶也要算上压力相似度折扣，不能只累计新旧权重」——断言两条压力 `0.1`/`0.9` 的观察在 `currentHand=307` 时门槛 `false`、`describeOpponentEvidence` 在 `[0, 0.1, 0.5, 0.9, 1.5]` 各压力下全为 `null`；压力相近（跟注均 60）的观察门槛为 `true`。适配器端复跑确认：压力分散的记录不再注入 `worldSeed`/`searchRandom`。

## Talibus+ 对手记忆第 7 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `1e95b5c` 提出的剩余问题

- 进攻桶内部仍混合两种机会口径（剩余 P2）：`hasUsableOpponentMemoryEvidence` 上一轮只做到「压力桶与进攻桶分别累加」，但进攻桶自己内部也混着两类观察——估计器 `estimateAggressionTendency(..., false)` 只读 `facingPressure === false` 的主动下注观察，面对下注的加注机会走的是压力桶，这一类进攻桶观察不会被任何估计器读取。复现：同一对手 `hand=1` 记一次转牌无压力 check、再一次河牌有加注权的 call，`currentHand=301`、默认半衰期时压力桶 `9.31e-10`、进攻桶主动下注 `9.31e-10`、进攻桶面对下注 `9.31e-10`，进攻桶合计 `1.86e-9` 越过门槛，而 `estimateFoldTendency`/`estimateContinuationRaiseTendency`/`estimateAggressionTendency(..., false)` 与两种场景的 `describeOpponentEvidence` 全为 `null`；真实适配器里首行动 Bot 拿到 `worldSeed=2633797040`，搜索 `status: kept`、`memory.adjustments: 0`。
- 修复：`memoryAdjustment.ts` 的 `hasUsableOpponentMemoryEvidence` 把进攻桶先 `filter(observation => !observation.facingPressure)` 再判门槛，并抽出 `reachesUsableWeight(observations, context, tuning)` 辅助函数统一「按新旧程度累加、越过 `1e-9` 即可用」的逻辑；压力桶整桶累加（弃牌倾向与面对下注的继续加注都读它），进攻桶只算主动下注那一类。门槛现在与三个估计器实际读取的数据一一对应。
- 回归：`tests/talibusMemoryAdjustment.test.ts` 新增「配对门槛：进攻桶内部也要按机会口径分开，面对下注的加注机会不计入主动进攻」——断言两类观察分别落桶、`currentHand=301` 时门槛 `false` 且 `describeOpponentEvidence` 为 `null`、`currentHand=1` 时为 `true`。

## Talibus+ 对手记忆第 6 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `768cef5` 提出的 2 个新问题

- 已 all-in 的对手仍被算作可用证据（新问题 1）：`opponentIds` 原先只筛 `inGame && isActive`，而 all-in 玩家这两个标志仍为 `true`，只有 `chips === 0`。复现是四座桌给座位 2 历史观察、让它带 10 筹码开局发大盲后 all-in，首行动 Bot 仍拿到 `worldSeed`/`searchRandom`，真实搜索却 `memory.adjustments: 0`。现在 `SimpleGameAdapter` 的 `opponentIds` 过滤加上 `player.chips > 0`，与 `GameStateManager.canPlayerActInCurrentRound`（`inGame && isActive && chips > 0`）口径一致；新增用例断言 all-in 对手的记录不会触发种子注入。
- 跨桶累加让已失效观察重新越过阈值（新问题 2）：`hasUsableOpponentMemoryEvidence` 原先把 `pressure.observations` 与 `aggression.observations` 合并累加，而三个估计器分别检查各自桶；同一次「有加注权的跟注」会同时写入两个桶，于是一次 `hand=1` 的河牌跟注在 `currentHand=301` 时每桶权重 `9.31e-10`（低于 `1e-9` 门槛）、合并后 `1.86e-9`（高于门槛），门槛判为有证据而 `describeOpponentEvidence` 实际返回 `null`。现在改为**按桶分别累加**，任一桶自身越过门槛才返回 `true`；新增临界用例（`currentHand=301` 断言 `false`、`currentHand=1` 断言 `true`）并同时断言同一情形下 `describeOpponentEvidence` 为 `null`。
- 说明：第 5 轮章节里「门槛与估计器一致」的表述在本轮（按桶分别累加）后只对「累加范围」成立；压力桶还要计入压力相似度折扣（第 8 轮补上），进攻桶内部还要按机会口径过滤（第 7 轮补上），见前两节。

## Talibus+ 对手记忆第 5 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `4caeb18` 提出的剩余问题

- 配对门槛仍把用不上的记录当证据（第 5 轮剩余问题）：上一轮用 `hasOpponentMemoryEvidence` 只检查全桌四个累计 `opportunities` 桶，只要有任何座位有记录就判定可配对。但 `adjustForOpponentMemory` 会跳过行动者自己，已弃牌/不在牌局的座位也不会被参考，搜索走不到的阶段同样用不上，于是「只有自身记录」「只有已弃牌玩家记录」「河牌搜索只有翻前观察」这些情况下仍会注入 `worldSeed`/`searchRandom`，白白架空调用方的 `random`（实测注入 `worldSeed: 208261063`，真实搜索却 `adjustments: 0`）。现在改由 `memoryAdjustment.ts` 的 `hasUsableOpponentMemoryEvidence(memory, { searcherId, phases, currentHand, opponentIds })` 判定：排除自身与不在牌局的座位，只统计 `usableMemoryPhases(stage)` 覆盖的阶段（翻前决策可推进到翻后，故翻前含两阶段，翻后只含翻后），并按 `recencyWeight` 累加权重、门槛与估计器一致（`weight > 1e-9`），观察衰减到不可用时不注入种子。`facingPressure`/`canRaise` 不放进门槛：它们由估计器按每个模拟决策现场判定，放进门槛会把「对手仍可能加注」误判成没有证据。
- 回归覆盖：四座首行动为 Bot 的入口，空快照、只有自身记录两种情形 `worldSeed`/`searchRandom` 均为 `undefined`；把观察记到仍在牌局的对手座位后才注入。

## Talibus+ 对手记忆第 4 轮复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · codex 审阅 `e4082f4` 提出的 3 个新问题

- 空证据仍切换抽样契约（新问题 1）：`OpponentMemory.getSnapshot()` 在一条观察都没有时也返回 `{lastRecordedHand: 0, players: []}`，适配器原先用「快照非空」判断能否配对，导致开记忆但无证据时仍注入 `worldSeed`/`searchRandom`，架空了调用方的 `random`。现在由 `hasUsableOpponentMemoryEvidence`（见上一节，第 5 轮已收紧到「本次搜索可用的对手证据」）决定是否配对；记忆快照照常传给搜索，但无可用证据时不注入种子。回归覆盖四座首行动为 Bot 的入口：空证据时 `worldSeed`/`searchRandom` 均为 `undefined`，灌入对手观察后才注入。
- 抽样比较漏检（新问题 2）：`compareDecisionSamples` 原用 `Map<string, number>` 存记忆侧 roll，同键后出现的样本会覆盖先出现的样本；最小反例「记忆侧同键 `[0.1, 0.2]`、基线侧 `[0.2]`」原返回 `{shared: 1, diverged: false}`。现在改为 `Map<string, number[]>` 按出现顺序逐对比较，任一对 roll 不一致即 `diverged`；两侧没有任何对应样本时 `shared === 0`，配对复核记新增的 `sample-missing`（显示「归因未确认（两侧无对应模拟决策）」），不再让空比较算通过。校准脚本同时改为逐条断言每条配对 `sharedSamples > 0`，一条正常配对不能掩盖另一条空比较。
- 报告表述收紧（新问题 3）：`captures` 在 JSON 里只有 `{count, kinds}` 汇总，报告不再声称含 240 条候选明细；40.6% 改为「这一批候选的样本比例（候选全部落在 models 组、以翻前为主）」，不再称为机制上界。
- 措辞修正：P2-3 的结论改为「恢复路线一随机契约」，不再声称与 `da06a56` 逐字段一致。

## Talibus+ 对手记忆复审修复（#37）

> 2026-11-15 · [#37](https://github.com/Aiden-J112/Texas_poker/pull/37) · 复审意见 [6891832059](https://github.com/Aiden-J112/Texas_poker/pull/37#issuecomment-6891832059)

- 模拟行动抽样（P1）：此前每个候选、每轮共享同一条 `args.random`，一侧提前弃牌后相同模拟决策会拿到错位的 roll。现在按「决策输入指纹」派生独立 roll：`hashDecisionInput` 对调整前的模型输入与合法动作掩码做 FNV-1a 哈希，`deterministicRollSource(worldSeed)` 用 `seedFrom(worldSeed, round, playerId, inputKey)` 派生该决策的随机数，抽样不再随分支长度漂移；`onDecisionSample` 收集两侧样本，配对复核新增 `sample-diverged` 判定，校准脚本对 32 条配对断言两侧对应决策抽样一致。
- 零压力进攻倾向（P2-2）：`AggressionStats` 拆分 `openingOpportunities/openingRaises` 与 `facingOpportunities/facingRaises`，`record()` 按 `facingPressure` 分桶；`describeOpponentEvidence` 在零压力时用进攻机会口径，面对压力时用「有加注权且继续」的继续加注口径，面对压力无继续样本时加注维度沿用基线而不是回退总体进攻率。
- 未启用配对时的随机契约（P2-3）：只有显式传入 `worldSeed` 才启用确定性派生，未传时发牌与行动抽样都回到调用方的 `random`，路线一调用者行为不变；补了「同一 random 流结果一致、不同 random 流牌序不同、传 worldSeed 后与 random 解耦」的兼容回归。
- 换手取消的配对计数（P2-4）：引用次数在出牌时已累加，取消复核若直接返回会让侧栏出现「引用数 > 三类结论之和」。现在同桌换手或本回合取消一律记 `skipped/aborted`，重开桌与退出仍按手清理并丢弃；`dispose()` 置 `disposed` 后不再写统计；浏览器回归脚本 `waitForPairs` 超时改为断言失败，不再静默返回。
- 真实出牌入口验收（P2-5）：新增从 `SimpleGameAdapter` 触发真实出牌的固定用例，核对提交到 `handActions` 的动作与金额等于记忆侧建议、基线侧确实不同、复盘记录收到「确认改选」、侧栏徽标与文案一致、`记忆参考 = 确认改选 + 未改选 + 归因未确认` 守恒。
- 校准报告口径：配对候选如实写成「按运行顺序先收满的 240 个」（非分层抽样，实测全部落在 models 组），32 条抽样的组别构成、街分布、确认改选数与比例均按该批次实测值记录，并新增「两侧对应模拟决策抽样一致」实测行。
- 验证：`npm test` 63 个测试文件通过、`npx tsc --noEmit`、`npm run build`、`npm run server:build`、`git diff --check` 通过；`npm run check:talibus-plus-memory` 通过（最近一次：375px 3 手 8 次参考／0 确认改选／1 未改选／7 归因未确认，1366px 2 手 7 次参考／1 确认改选／4 未改选／2 归因未确认；计数随机器负载波动，脚本要求每视口「确认改选 + 未改选 > 0」）；完整校准 6 组／120 手／240 桌次重跑，`dealtSha256 534c4e27…` 不变、`replaySha256 bff9844c…`（抽样修复导致随机流解耦，属预期变化），32 条配对中 13 条确认改选、两侧模拟发牌与抽样均 32/32 一致，逐条复核每条配对都有 ≥64 个共享模拟决策。数据见[校准报告](bot模型优化/Talibus+对手记忆校准报告_2026-11-15.md)。

## Talibus+ 验收异常路径修复（#26）

> 2026-11-14 · [#26](https://github.com/Aiden-J112/Texas_poker/issues/26)

- 返修复验补充：最后一次模拟推理在截止后返回时，Promise 的回调可能抢在超时计时器之前执行。搜索现在按单调时钟核对单次推理的截止时间，结算后的完整轮次和最终结果也必须通过整段预算检查。固定时钟回归覆盖最后一次推理迟到及此前完整轮次的保留。
- 改选和原动作均被拒绝后，最终回退记录同时保留搜索失败与实际出牌来源。单机适配器回归校验只提交一个成功动作，并分别计入搜索尝试、未完成和原模型回退。
- 对打使用有限的整段预算或单次模拟推理上限时，JSON 标记为 `deterministic: false`。重置牌桌的过期结果测试按合法动作掩码放行原模型推理，再确认正在等待的模拟推理已被取消。
- 本轮补修验证：64 项定向测试、`npm run check` 的 53 个测试文件及构建和浏览器回归、375px 与 1366px 的 `npm run check:talibus-plus` 均通过。另跑 12 组／24 手，底牌与动作哈希、净筹码差和改选次数均与下文 A/B 数据一致。单独设置 `--inference-timeout=1` 的 2 手对打记录 8 次超时，确定性标记为 false。

- 搜索超时：整段搜索时间上限或单次模拟推理超时，即使已完成 16 轮以上完整样本，也统一返回 `skipped/timeout`、沿用该回合原模型动作，适配器记「搜索未完成（超时）」。此前已攒够 `minSamples` 时会忽略超时继续改选，可能用被截断的样本提交动作。确定性回归分别覆盖「下一轮模拟推理超时」和「整段上限到达」，断言最终动作、原因、`samples=16` 与统计；换手、重置、退出仍丢弃过期结果。
- 引擎拒绝：搜索改选动作被真实牌桌拒绝时，先提交同一回合原模型抽出的动作；成功则记 `failed/engine-rejected`、`changed=false`，动作仍归 Talibus 并计入搜索未完成。只有原动作也无法提交时才进入 Jax／安全动作回退。回归断言最终动作与公开行动记录一致，成功动作只落地一次。
- 统计口径：整桌 `fallback` 继续包含普通 Talibus 的回退；搜索统计行的「原模型回退」只统计 Talibus+ 座位，混搭同桌时不再把普通 Talibus 的回退算进来。
- 可复现对打：默认使用固定牌序种子与固定 32 轮，关闭搜索墙钟和单次推理超时；原模型动作、搜索与异步 Jax 回退分别使用受控随机流。同一配置连续两次 12 组／24 手，底牌哈希 `8f0be4f0…`、动作重放哈希 `f85ad82d…`、净筹码差 `-1192` 完全一致。单机试玩仍保留 6 秒搜索段上限，可用 `--time-limit` 显式测量预算。
- 验证：`npm run check` 全部通过（53 个测试文件、类型检查、前端／服务端构建、响应式浏览器回归）；`npm run check:talibus-plus` 通过（375px 三手 9 次搜索、5 改选／4 沿用；1366px 一手 4 次搜索、2 改选／2 沿用；默认全 Talibus 与两档同桌的座位、统计、徽标差异均符合预期）。首次全量检查在响应式回归的 30 秒导航上限处超时（Vite 冷启动实测约 46 秒），单独复跑复现；导航上限改为默认 60 秒后全量与专项均通过。数据与限制见[Talibus+ 首版对打报告](bot模型优化/Talibus+首版对打报告_2026-11-14.md)。

## 单机摊牌亮牌口径（弃牌获胜 / All-in / 普通摊牌）

> 2026-11-13 · [#24](https://github.com/Aiden-J112/Texas_poker/issues/24)

- 现象：单机一手牌因其他玩家全部弃牌结束（`showdownSummary.reason === 'fold'`）时，`handResults` 仍把唯一剩余玩家标成 `isWinner: true`（`Fold Win`），`Player` 的 `showCards ?? isWinner` 据此在摊牌阶段翻开该玩家底牌。人类弃牌后泄露的通常是电脑玩家底牌。另一处缺失：双方 All-in 比牌时只亮赢家，All-in 败方保持牌背；联机按规则 9.2 会在下注结束后公开全部在局手牌。联机由服务端 `canSeeHand` 过滤，不受上述问题影响。
- 根因：赢家亮牌自 2026-03-07 的 `Player` 初始实现即存在；`71d91a6` 的弃牌获胜分支沿用 `isWinner: true`，`7fa46ce`（#11）只增加了 `showCards` 覆盖，未区分弃牌获胜、普通摊牌与 All-in 比牌。
- 修复：`SoloPokerGame` 在 `reason === 'fold'` 时向座位传 `showCards={false}`；适配器新增 `publicHandPlayerIds`，按联机相同条件在全部下注结束且存在 All-in 时公开全部在局手牌，UI 对这些座位传 `showCards={true}`；普通摊牌仍回落到 `isWinner`。赢家高亮、`Fold Win` 手牌描述、结算浮层与联机协议均未改。
- 验证：`npm run check` 通过 42 个测试文件、TypeScript 检查、前后端构建与全部响应式场景（含 solo／online 单 All-in 边池场景）。新增 `tests/allInReveal.adapter.test.ts`，断言 All-in 在下注结束后、摊牌前公开双方手牌，且弃牌获胜的公开集合为空。未执行安卓／iOS 真机复测。

## 电脑玩家最终审查修复

> 2026-11-10 · [#12](https://github.com/Aiden-J112/Texas_poker/issues/12)

- 多人离桌使已匹配层失去原有合格玩家时，联机结算和 Jax 使用相同的资格继承逻辑。四座固定回归中，两名玩家各投入 100 后离桌，大盲补 40 可争夺 300，跟注门槛为 13.33%。联机和策略对照的比牌派彩也共用实现。
- Talibus Worker 在模型临时缺失时清除失败会话，后续请求可重新加载。Jax 计算抛错或提议被拒绝时，单机和联机均以实际落桌的安全动作推进，诊断保留原有的模型加载或超时原因。
- 增强 Jax 每次电脑决策单独调度，定向回归覆盖连续电脑回合之间让出执行权、单机重置及销毁、两模式各连续完成三手。
- `npm run check:talibus` 的 Chrome 生产预览连续完成三手，执行 24 次模型动作，回退、外部请求和浏览器错误均为 0。另模拟本地模型 HTTP 404，观察到 Jax 回退后恢复文件，同一牌桌重新执行模型动作。Node Worker 回归在同一实例中补齐模型文件后重试通过。
- 使用 `node dist-server/index.js` 启动构建产物，确认本机 HTTP 提供完整模型，真实 WebSocket 对局执行了模型动作。构建后的 Worker 入口与共用模块合计 2,181 字节。
- `npm run benchmark:bots` 完成 72 手固定牌序和 100 手延续桌，执行 372 次实际模型动作，重放摘要与原记录一致。[重放与试玩步骤](bot模型优化/电脑玩家自动对照与单机试玩_2026-11-10.md)
- `npm run check` 完整复跑通过 38 个测试文件、类型检查、前后端构建和 35 个本机 Chrome 场景。首轮联机单一 All-in 边池场景等待操作按钮超时，专项及完整复跑均通过。完整复跑日志在 `output/playwright/spec-12-final-check-replay.log`。

## 联机结算后自动开手

> 2026-11-08 · [#10](https://github.com/Aiden-J112/Texas_poker/issues/10)

- 联机首次开桌由房主操作。之后若仍有至少两名有筹码的在桌玩家，服务器在结算时公布统一截止时刻，10 秒后自动发下一手。房主可提前开手，旧手牌的请求和计时器不会推进新手牌。
- 离桌后资格仍满足时沿用原时刻，人数不足时取消倒计时并保留末手结算。关闭房间清除计时器。自愿亮牌沿用原截止时刻。[规则第 8 节](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看)
- 可控时钟下的 5 个真实 WebSocket 用例覆盖到期前 1 毫秒、提前开手与到期的两种处理顺序、旧请求迟到、亮牌、离桌后剩余一名真人和一名电脑，以及人数不足和关房清理。Chrome 375×667 多页面复核了倒计时、提前开手、自动发牌和离桌取消。
- 初版 `npm run check` 通过 27 个测试文件、TypeScript 检查、前后端构建和 35 个 Chrome 场景。初版日志在 `output/playwright/issue-10/`。更新服务端时需同步更新网页，已经打开的旧页面需刷新以使用提前开手。
- 界面改用金色进度环，沿「下一手」按钮或访客的「自动发牌」标签外缘逆时针收短。浏览器回归检查各视口下的居中与间距，并在 375×667 下验证操作同排、提前开手、到期发牌和离桌取消。启用减少动态效果时进度环按秒更新。日志及房主、访客截图在 `output/playwright/issue-10-ring/`，真机尚未验收。

## 非房主主动离桌后无法继续联机

> 2026-11-08 · #9

- 现象：主动离桌被视为名单异常，结算后即使还有两名有筹码的玩家也无法开下一手。手牌进行中缺少返回大厅的按钮，轮到离桌者时也可能停在该座位。
- 修复：主动离桌立即解除入座。本手仍可能行动时按弃牌推进，All-in 或下注已结束时保留比牌资格。未跟注筹码退给原出资者，多人离桌后失去原有资格玩家的已匹配层仍参与派彩。下一手跳过离桌座位，剩余有筹码玩家不足两名时保留末手结算。[规则第 6、8 节](德州扑克流程与行为逻辑规范.md)
- 验证：真实 WebSocket 覆盖有筹码及零筹码离桌、轮到本人及其他人时离桌、离桌 All-in 派彩、下注锁定、终桌、原庄家座位轮转、未跟注返还和多人离桌筹码守恒，以及重复／过期离桌请求、房主离开和意外断线。本机 Chrome 375×667 通过对局中点击返回大厅与房主保留结算的流程。
- `npm run check` 通过 26 个测试文件、TypeScript 检查、前后端构建及 33 个 Chrome 场景。日志位于 `output/playwright/issue-9/check-final.log`。手机真机尚未复测。

### 发布版实测补充（2026-11-08）

- 三人桌中途关闭一个非房主连接，剩余两人结算后仍收到「本桌参与名单已变化」。真实 WebSocket 复现同一提示，结算余额为 115／95／90。服务端此前只将主动离桌加入离桌名单，断线分支会让牌桌名单校验拒绝开手。
- 主动离桌与 WebSocket 关闭现在共用离桌流程。收到关闭事件立即推进。若连接没有触发关闭事件，服务端每 15 秒发送心跳，下一次检查仍无响应时关闭该连接。房主断线关闭房间。
- WebSocket 回归验证断开者为当前或非当前行动者、房主断线关闭房间，以及剩余两名有筹码玩家正常续局。隔离端口启动发布产物，Chrome 实际点击「下一手」并收到新手牌桌状态，原有座位和筹码正确。发布产物日志位于 `output/playwright/issue-9-disconnect/production-smoke.log`。
- `npm run check` 复跑通过 26 个测试文件、类型检查、前后端构建及 34 个 Chrome 场景。新增场景实际关闭第三个玩家的浏览器页面并验证其余两人续局。首轮既有联机边池场景的等待超时见 `check.log`，完整通过见同目录的 `check-final.log`。

## 联机摊牌隐私与主动亮牌

> 2026-11-08 · #11

- 普通比牌时，联机界面只翻开赢家的牌，其他客户端却收到输家的手牌及牌型描述。
- 服务器的本手公开名单控制手牌和牌型明细，联机界面展示收到的牌。下一手发牌时清除公开状态。详见 [规则第 9 节](德州扑克流程与行为逻辑规范.md#9-手牌公开与结算展示)。
- 多客户端回归验证了盖牌隐私、主池和边池 All-in 的亮牌时机、主动亮牌后派彩稳定，以及伪造、重复、过期和未发牌座位的请求处理。
- `npm run check` 通过 24 个测试文件、TypeScript 检查、前后端构建和 32 个本机 Chrome 场景。浏览器覆盖小屏点击 `Show Hand`、对手翻牌、下一手复位及六人 All-in 全员翻牌。日志保存在 `output/playwright/issue-11-final.log`。

## 对局中看不到已形成的边池（2026-11-08，#8）

- 现象：三人各投 150，其中一人 All-in，另两人下一街各投 100 后，牌桌只显示总额 650，要等结算才能看见主池 450、边池 200。
- 修复：两种模式复用底池层级，按在局 All-in 档位汇总已匹配筹码。只有形成边池才在牌桌总额下列出明细，弃牌者已匹配的投入仍计入相应池。结算沿用正式底池明细和未跟注返还。
- 验证：375×667 Chrome 单机与联机通过 450／200 的结算前与结算后检查，派彩合计 650。组件测试覆盖普通对局、单人超额、多档边池及弃牌投入。结算展示测试验证相同资格和获奖者的相邻层合并，未跟注返还单列。全量复跑日志为 `output/playwright/issue-8/check.log`，修正浏览器等待时序前的超时记录在 `check-timing-failure.log`。手机真机尚未复测。

## 离桌未跟注返还复核（2026-11-07）

- 现象：三真人 7/100/100、盲注 5/10，UTG 跟注全下 7，已投 10 的 BB 离桌。SB 跟 2 后，总底池 24 只派 21、剩余 3 滞留；SB 若弃牌，原 BB 的未跟注 3 被错给弃牌赢家。
- 修复：单出资者层保留原出资者作为返还收款人，单机／服务器在比牌与弃牌结算中均直接返还原金额，不依赖仍在局资格或牌力评估。公共展示 helper 排除 `isUncalled` 层；离桌者可以收回自己筹码，但不成为争夺底池赢家／平分者。连接、离桌及名单变化拒绝开手的产品规则保持不变。
- 新证据：`11-departed-return-ws-red.log` 记录 Call 漏派与 Fold 错派；`12-departed-return-winner-red.log`、`13-return-display-helper-red.log` 记录纯返还被误列赢家。WS 两例与 helper 6 例绿灯分别见 `14-departed-return-ws-green.log`、`15-return-display-helper-green.log`，均在 `output/review-fixes/`。
- 最终完整验证：`output/review-fixes/18-check-departed-return-final.log` 退出 0，通过 24 测试文件、TypeScript、两端构建和 32 浏览器场景，三个汇总无错误，52 PNG 本地保留；同步重建跟踪的服务端产物。两条真实 WS 路径均 pot=0、payouts 合计等于 totalPot，207 总筹码守恒，重复请求和名单变化后的拒绝开手保留结果。
- 中间失败保留：第 17 轮浏览器首桌未加载，实际依赖请求返回 `504 Outdated Optimize Dep`；原 JSON 保留为 `output/review-fixes/17-responsive-error.json`，未计入通过。测试 Vite 实例改用独立临时 `cacheDir` 后，第 18 轮完整通过；未改生产 Vite 配置或停止用户服务。以下旧日志不作为本轮验证；真机／真人跨设备验收仍待反馈。

## 最终审查修复并完整自动回归（2026-11-07）

### 短大盲的跟注显示与扣款仍使用名义 BB

- 现象：双人 100/7、盲注 5/10，SB 实际只欠 2，但显示 Call 5 并先扣 5，随后把多扣 3 当作返还；另一有筹码玩家弃牌后也会出现同一问题。
- 修复：公开有效跟注目标由 `GameStateManager.getCurrentBet()` 统一计算，下注轮完成、Call、Check、合法动作和 UI／AI 快照一致；多人仍有两名有筹码玩家时保留名义 BB 及完整最小加注。100/7 只扣 2，形成 14 争夺底池，不生成伪造返还。
- 红绿与验证：`tests/shortBlind.adapter.test.ts`、`tests/shortBlind.ws.test.ts` 各 5 场景通过，覆盖 HU、多人弃牌转唯一有筹码玩家及既有 5／3 短盲。红灯 `output/review-fixes/01-effective-call-adapter-red.log`（5 != 2）、`04-effective-call-ws-red.log`（10 != 7），对应绿灯 `03-effective-call-fold-adapter-green.log`、`05-effective-call-ws-green.log`。真实两模式浏览器确认 Call 2、余额 95 → 93、底池 14、无返还。

### 只有一名 All-in 时真实边池明细被隐藏

- 现象：B 一人全下，A／C 下一街继续下注形成 420 主池与 20 边池；没有返还时，两模式原来按 All-in 人数隐藏全部明细。
- 修复：按实际多个底池层或存在未跟注返还展示明细，保留“未跟注返还”的单出资者标签及共同出资的弃牌主池标签。
- 红绿与完整验证：真实浏览器 `07-review-browser-red.log` 在 420 主池明细不可访问处失败；`09-review-browser-green.log` 与最终 `10-check-final.log` 通过两模式金额、获奖者及小屏可达性。最终 `npm run check` 通过 23 个测试文件、类型检查、前端／服务端构建和 32 场景（22+6+4），三个浏览器汇总均 `errors: []`；同步重建 `dist-server/index.js`。新增 6 张截图，共 52 张；完整范围见[审查收尾记录](综合回归与真机试玩_2026-11-06.md#2026-11-07-最终审查收尾)。安卓／iOS 真机、触控硬件及真人跨设备联机仍未验收。

## 已修复并综合自动回归（2026-11-06，#6）

### 旧核心共享状态、Jax 随机失败及缺少聚合入口

- 根因与修复：旧自定义 `beforeEach` 只执行一次，改用 Node 测试生命周期，27 例分别通过公开操作建立牌桌。Jax 的 Monte Carlo equity 可跨过大于 0.7 的牌力分类门槛，种子 82 固定复现 0.715／strongMade 和旧 50/50 断言失败；逐例种子 1 保留 mediumMade／50/50 意图，另固定验证 strongMade 的 22/78 分布与重复性，未改变生产 AI 风格。
- 验证入口：`npm test` 发现并逐文件执行 `src/` 与 `tests/` 的全部测试，失败时继续其他文件并最终非零；`npm run check` 聚合测试、类型检查、前／后端构建及浏览器流程。旧核心红灯时聚合退出 1 的证据已保留，不以跳过或重试获得通过。

### 短盲虚假回应、弃牌获胜泄牌与未跟注明细

- 修复：只有一名有筹码玩家时，按仍在局对手实际投入判断是否欠回应；双人 100/5 与 100/3 自动补牌，三人 100/100/3 保留名义大盲要求。仅真实比牌结算向其他客户端亮出仍在局手牌，弃牌获胜不公开他人手牌。底池明细用仅一名出资者判断未跟注返还，保留共同出资的弃牌主池，并在存在返还时显示金额与归属。
- 2026-11-06 最终验证：23 个测试文件、TypeScript、前端与服务端构建全部通过；单机与三真实 WebSocket 客户端同桌连续三手覆盖普通比牌、短码再行动、边池、零码观看、终桌和重复输入，2150 总筹码守恒。原 22 个布局场景及 6 个终桌／恢复／下一手旋转场景全部通过，两个汇总 `errors: []`；46 张截图本地保留。
- 证据及限制：完整冻结源码检查日志为 `output/issue6/16-check-final.log`，红绿记录、浏览器截图和用户步骤见[综合回归与真机试玩](综合回归与真机试玩_2026-11-06.md)。这补齐 #2–#5 的本机浏览器与跨票自动回归；CSS 视口模拟不等于安卓／iOS 真机、触控硬件或真人跨设备联机验收，仍待实际反馈。

## 已修复并自动回归（2026-11-06，#4）

以下 #2–#5 章节保留各票交付时的验证与限制；后续补齐的自动检查见上方 #6，未改变历史记录的原验收日期。

### 零筹码玩家进入下一手及重复开手隐式补码

- 现象：显式 0 被 `||` 回填为默认筹码；开手把所有座位设为在局并发牌，按钮和盲注未跳过零筹码玩家；联机行动中重复开手会重建引擎，失败开手也可能先清空结算。
- 修复：使用空值默认，按开手时正余额筛选本手资格并按物理座位轮转。先结算再检查资格，保留本手 All-in 权益；不足两名有筹码玩家或活动手重复请求不改变上一手结果。单机和联机共享开手可用性语义，显示零码观看、停止原因与重置／返回大厅入口；输光房主仍保留权限。
- 2026-11-06 用户确认：联机开桌后保持名单和座位数，变更参与者返回大厅重建，不允许通过配置变化或离开后开手静默补码；电脑档位可变。服务端拒绝开桌后新增玩家／名单配置变化及名单不匹配的下一手，公开状态同步拒绝原因。
- 2026-11-06 验证：`tests/zeroChips.adapter.test.ts` 7 组、`tests/zeroChips.ws.test.ts` 8 组通过。固定脚本覆盖同一玩家与房主输光、多个及全部零码、身份／座位／连接保持、全下本手权益、双人行动顺序和下一次按钮轮转、总筹码守恒、重复无法继续保留完整结算、档位可改但不补码。`npx tsc --noEmit`、`npm run build`、`npm run server:build` 通过。
- 限制：页面实际点击与跨票综合回归随 #6；安卓／iOS 真机、真人联机尚未验收。历史记录与原日期保留。

## 已修复并自动回归（2026-11-06，#5）

### 手机按钮越界与固定信息面板遮挡

- 现象：375×667 下 Fold 越过屏幕左侧，AI 建议覆盖牌桌且顶部越界；固定横向 Controls 与浮层依赖桌面尺寸。
- 修复：共享 `poker-layout.css` 按 CSS 视口分配牌桌和操作区，小屏网格布局、低高度横屏分栏；牌桌及长内容独立滚动，预留操作区并考虑安全区。手牌说明与当前行动者位于操作信息区；建议默认收起且有内部滚动和关闭按钮；结算、边池与长名换行。两种模式继续使用同一连接／适配器，旋转只改变布局。
- 2026-11-06 验证：`npm run check:responsive` 在真实 Chrome 大厅／按钮及 WebSocket 边界检查 375×667、667×375 两模式两人／六人行动／结算核心 16 项，390×844、844×390、768×1024、1024×768、1366×768 代表 20 项；全部通过位置边界、中心命中与 44px 主操作目标检查，并实际 Fold、结算、下一手。另通过建议内部滚动／关闭、当前行动者身份与同手旋转、真实加入和 `Call 140 (All-in)`，六人全下增量 990／实际投入 1000 与多层底池及单人返还访问；控制台／运行时错误为零。截图及机器结果保存在 `output/playwright/responsive/`。类型检查、前端和服务端构建通过。
- 限制：CSS 视口模拟不代表安卓／iOS 真机验收；真人联机、真实移动浏览器工具栏及设备安全区尚未测试。单人返还层原有文案的明确化交 #6 综合回归。

## 已修复并自动回归（2026-11-06，#3）

### 短码 All-in 错误开放再次加注

- 现象：A 从 10 加到 100、B All-in 到 150、C 跟注后，A 仍被允许再次加注；Controls 只按轮到自己统一启用，AI 建议显示的动作集也可能含无权执行的 Raise。
- 根因：`hasActed` 同时被用作回应与加注权限，且合法动作未记录每位玩家最近完成行动的下注基准；前端未消费已有合法动作列表。
- 修复：独立记录行动下注额与完整幅度；完整加注及累计短码按规则重开，短码保留完整幅度，下注轮开始清空基准。`raise` 和公开 `placeBet` 拒绝越权增额，非法数值不污染状态；可过牌时仍保留原有 Fold。两个模式的 Controls 消费权威动作集，并按扣除跟注额后的余额设置增量范围，All-in 请求保持增量语义，Call 显示实际投入。simple／jax 最终动作、建议动作集及显示概率均只保留合法动作。
- 2026-11-06 验证：`GameStateManager.raiseRights.test.ts` 的 12 场景、`tests/raiseRights.adapter.test.ts` 的 5 场景和 `tests/raiseRights.ws.test.ts` 的 4 场景通过。覆盖 150 短码限制、240 完整加注重开、189／190 累计门槛、首次不足 BB 下注与按玩家独立基准、下一街边池、非法加注快照不变及两个 AI 档位；类型检查和两个构建通过。合并 #2 后其引擎／适配器／WebSocket 回归通过。
- 限制：真实页面按钮及滑条点击回归随 #5 完成；安卓／iOS 真机、真人联机未验收。历史记录与原日期保留。

## 已修复并自动回归（2026-11-06，#2）

### All-in 后尚待回应却提前推进牌局

- 现象：两人各 100、盲注 5/10，一人 All-in 到 100 后，另一人尚欠 90 即触发下一街；仅剩一名有筹码玩家也仍可能暴露无人能回应的 Raise。
- 根因：下注轮完成判定将“可行动人数不超过一人”直接视为完成；阶段切换等待期间的动作入口未禁止重复动作。
- 修复：保留唯一有筹码玩家的跟注／弃牌决定；其已补齐或无人可行动时自动补牌；`raise`／`placeBet`／合法动作集合禁止向全部 All-in 对手加注。单机适配器和联机权威入口在下注轮已完成时拒绝重复输入。
- 2026-11-06 验证：`GameStateManager.allIn.test.ts`、`SimpleGameAdapter.allIn.test.ts` 与 `tests/allIn.ws.test.ts` 通过。覆盖足额／不足额跟注、主池和未跟注返还、弃牌、无人可行动、多人继续下注、等待中重复动作、非法 Raise、余额守恒及结算稳定；真实 WebSocket 另验证公共状态一致与未摊牌手牌隐私。类型检查、前端和服务端构建通过。
- 限制：浏览器操作区与 #3 的合法动作按钮接线合并后验收；真人联机及安卓／iOS 真机测试尚未执行。历史记录与其原日期不变。

## 已修复（2026.3.28）

### 1. 联机中机器人弃牌后，其余玩家点击 Fold 无效
**现象**
- 多人联机对局里，机器人弃牌后，后续轮到真人玩家时点击 `Fold` 无响应（服务端拒绝动作），表现为“弃牌按钮失效”。

**根因**
- 联机服务端 `handlePlayerAction()` 仅允许 `getValidActions()` 返回的动作。
- `GameStateManager.getValidActions()` 在 `amountToCall = 0` 时不返回 `fold`，导致真人在可 `check` 的轮次无法执行 `fold`。

**修复**
- 更新 `server/index.ts`：
  - 人类玩家在自己回合执行动作时，`fold` 不再受 `getValidActions()` 限制；
  - 下发到前端的 `humanValidActions` 与实际行为对齐，始终补齐 `fold`。

**验证**
- 类型检查：`npx tsc --noEmit` 通过。
- 联机手测：待执行多人回归（机器人弃牌后，真人可继续正常 `fold`）。

### 2. 联机牌桌视觉顺序与真实位次顺序不一致（看起来像“盲注/行动错位”）
**现象**
- 真人联机中，用户按牌桌视觉“顺时针”观察时，会出现“庄位后像是大盲-小盲”或“行动顺序和桌面顺序不一致”的体感。
- 典型表现：桌面上看起来某玩家应先行动，但实际由另一个方向的玩家先行动。

**根因**
- `IntegratedPokerGame` / `SoloPokerGame` 的 `SEAT_LAYOUTS` 不是按顺时针映射。
- 规则引擎内部位次推进（庄/盲注/首行动位）是按 seatIndex 递增推进的，导致“视觉方向”与“真实位次方向”不一致，产生错觉。

**修复**
- 更新 `src/app/components/poker/IntegratedPokerGame.tsx` 与 `src/app/components/poker/SoloPokerGame.tsx`：
  - 座位布局改为严格顺时针映射（从自己座位 `bottom` 开始，seatIndex 递增即顺时针）。
- 新增回归测试 `src/app/__tests__/GameStateManager.turnOrder.test.ts`，校验 4 人局与 heads-up 的庄位/盲注/翻前首行动/翻后首行动顺序。

**验证**
- 回归测试：`npx tsx "src/app/__tests__/GameStateManager.turnOrder.test.ts"` 通过。
- 构建验证：`npm run build` 通过。

## 已修复（2026.3.20）

### 1. Showdown 单一赢家被误显示为 `Split Pot`（单机/联机）
**现象**
- 在全下与边池场景下，即使牌力上只有单一赢家（例如 `AA55` 胜 `AA44`），结算弹层仍显示 `Split Pot`。
- 部分局面同时把“返还给原下注者的未被跟注筹码”当作“赢家分池”处理，导致多名“赢家”显示。

**根因**
- 前端结算弹层以 `showdownSummary.payouts.amount > 0` 推导赢家列表，未区分“争夺底池获胜”和“未被跟注返还”。
- `SimpleGameAdapter` 与联机 `server/index.ts` 的 `handResults.isWinner`、`showdownWinnerId` 也基于 `payout>0`，放大了误判。

**修复**
- 新增 `src/app/utils/showdownUtils.ts`：
  - 赢家展示优先取“可争夺玩家数 > 1 的底池”赢家；
  - 仅当同一争夺底池存在多个赢家时标记 `Split Pot`；
  - 无争夺底池赢家时才回退到 `payouts`。
- 更新 `SoloPokerGame` / `IntegratedPokerGame` 结算弹层文案逻辑，避免单一赢家误报 `Split Pot`。
- 更新 `SimpleGameAdapter` 与 `server/index.ts`：
  - `showdownWinnerId` 改为基于争夺底池赢家；
  - `handResults.isWinner` 改为争夺底池赢家集合，而非 `payout>0`。
- 规则文档第 6 节补充：
  - `Split Pot` 仅指同池平手；
  - 未被跟注超额投入返还不计作平分赢家。

**验证**
- 类型检查：`npx tsc --noEmit` 通过。
- 回归测试：`npx tsx "src/app/__tests__/ShowdownUtils.test.ts"` 通过。
- 构建：`npm run build`、`npm run server:build` 通过。

## 已修复（2026.3.17）

### 1. 联机大厅一直“连接中”，无法创建/加入房间
**现象**
- 启动联机测试/发布后，页面状态长期停留在“连接中...”，点击创建房间或加入房间无响应。

**根因**
- `IntegratedPokerGame` 在改动过程中缺失了 WebSocket 建连生命周期与消息分发逻辑。
- 创建/加入房间没有连接状态守卫，导致连接失败时用户侧没有明确反馈。

**修复**
- 补回 `onopen/onmessage/onerror/onclose` 与消息路由处理。
- 恢复 `startGame` / `handleFold` / `handleCheck` / `handleCall` / `handleRaise` 动作函数。
- 创建/加入房间前新增连接状态检查与错误提示。

**验证**
- 构建验证通过：`npm run build`。
- 联机功能回归：待人工执行多人联机流程确认。

### 2. 联机发布报错 `EADDRINUSE :::3000`
**现象**
- 执行 `npm run start` 时提示端口 `3000` 已被占用，服务无法启动。

**根因**
- 机器上存在残留 `node` 进程监听 `3000`。

**修复**
- 新增端口清理脚本与命令：`clean:port3000` / `clean:ports`。
- 发布/测试链路接入端口清理：`prestart`、`online:test`。

**验证**
- 端口清理命令可执行并可释放残留端口。
- 发布链路回归：待人工执行 `npm run online:publish` 确认。

## 已修复（2026.3.16）

### 1. 弃牌后新手牌仍显示上局结算弹层，导致看似“开局即结算/卡死”
**现象**
- 单机或联机在弃牌结束后点击 “Play Again”，结算弹层未清理，遮挡操作，表现为“每回合发牌就自动结算、无法继续”。

**根因**
- `SoloPokerGame` / `IntegratedPokerGame` 仅在 `stage === 'idle'` 时清理 `winnerIds` 与 `handResults`，导致新手牌进入 `pre-flop` 后仍保留上局结果。

**修复**
- 非 `showdown` 阶段统一清空 `winnerIds` 与 `handResults`，避免上局结算弹层残留。

**验证**
- 弃牌后点击 “Play Again” 可正常进入新手牌，结算弹层不再残留。
- 单机/联机均可继续进行，无“开局即结算”错觉。

### 2. 联机模式其他玩家手牌无牌背
**现象**
- 其他玩家的手牌区域只显示空框，没有背面卡牌。

**根因**
- 服务端出于隐私只下发自己手牌，其他玩家 `cards=[]`，前端以空框占位导致无背面显示。

**修复**
- `Player` 在非 `idle` 阶段对非自己玩家渲染背面卡牌占位。
- 联机与单机统一传入 `gameStage` 控制显示逻辑。

**验证**
- 联机对局中，非自己玩家显示背面卡牌，直到摊牌才可能揭示。

### 3. 结算后再开局筹码重置，赢家未继承底池
**现象**
- 一局结束后点击 “Play Again”，所有人筹码回到初始值，上一局赢家未保留底池收益（单机/联机）。

**根因**
- 单机 `SoloPokerGame.startGame()` 每次都会 `configurePlayers` 重新播种筹码。
- 联机 `handleStartGame()` 每次重建 `GameStateManager` 并以 1000 筹码重新加人。

**修复**
- 单机：`startGame` 不再重复 `configurePlayers`，改为直接开启新手牌。
- 联机：玩家/座位未变化时复用现有 `GameStateManager` 开新手牌，保留筹码；仅配置变化时重建。
- 开局前在 `showdown` 状态先完成结算，避免丢失底池分配。

**验证**
- 结束一局后点击 “Play Again”，筹码在新手牌中延续，赢家筹码包含上局底池。
- 单机/联机均保持底池收益累积。

## 已修复（2026.3.12）

### 1. 小盲位翻前无法加注只能 Call
**现象**
- 作为小盲在翻前下注阶段，无法完成加注，只能 Call。

**根因**
- `GameStateManager.raise()` 用“本次追加金额”与 `minRaiseTotal` 做比较，没有叠加玩家已投入的盲注，导致小盲的最小加注判断失真。
- `lastRaiseSize` 更新同样基于“本次追加金额”，在存在盲注投入时被低估。

**修复**
- 以“总下注额（currentBet + raiseSize）”进行最小加注校验。
- `lastRaiseSize` 按总下注额变化更新。
- 不足最小加注的 all-in 仍不重新开放行动（规则不变）。

**验证**
- 小盲在翻前可正常做最小加注（总额 3BB）。
- 加注后 `lastRaiseSize` 正常更新，后续最小加注生效。

## 已修复（2026.3.7）

### 1. 玩家手牌区没有实际发牌
**现象**
- 玩家手牌区没有实际发牌，并且到后面的几个阶段也不会发牌。

**根因**
- `IntegratedPokerGame` 本地先“发牌”，但 `startGame()` 后适配器回写状态时把 `cards` 覆盖掉（核心状态源未真正发牌）。

**修复**
- 在 `GameStateManager.startGame()` 内生成洗牌并给每位玩家发两张手牌，保证核心状态源始终具备 `players[].cards`。
- `IntegratedPokerGame` 不再本地重复发牌，改为完全以适配器推送的 `players[].cards` 渲染。

**验证**
- 点击开局后，每位玩家 UI 显示两张手牌（非空占位符）。
- 连续多局开局，手牌仍正常出现且会变化。

### 2. 没有庄家标记
**现象**
- 虽然最开始会有玩家发大盲注和小盲注，但是庄家标记没有正确加载。
- 预期：每一局结束后轮转庄家；庄家下一位是小盲，再下一位是大盲。

**根因**
- UI 渲染 `Player` 时没有传入 `isDealer`。
- 盲注位置计算固定使用 `players[0]/players[1]`，与“庄家轮转”脱钩。

**修复**
- `IntegratedPokerGame` 渲染玩家时显式传入 `isDealer`，让庄家按钮可见。
- `GameStateManager.startGame()` 按 dealer 计算 SB/BB，并将行动位设置为 BB 的下一位；支持 heads-up（2人局：庄家=小盲）。

**验证**
- 每局开局界面能看到一名玩家的庄家按钮。
- 连续多局，庄家按钮会在玩家之间轮转，且 SB/BB 扣款位置随之变化。

## 待补充/待排查

### 3. 行动阶段需要连续点击三次才会推进（已修复）
**现象**
- 在小盲/大盲下完注后，点击一次“跟注/加注”不会立刻推进到下一阶段，通常需要连续点击多次（3人桌常见为3次）。
- 后续 flop/turn/river 阶段同样存在该问题。

**根因**
- `SimpleGameAdapter.playerAction()` 会把按钮点击直接作用在“当前索引玩家”上，而不是限定为玩家自己。
- 机器人没有自动行动逻辑，所以每点击一次只推进一个座位，导致需要按人数重复点击。
- 自动行动触发点只挂在“玩家动作之后”，开局若首行动位是机器人（如机器人做庄的某些局面）不会自动起手。
- 与 `poker_ai` 迁移关系：无直接关系。问题位于前端集成层 `SimpleGameAdapter` 的回合驱动时机，不在 `poker_ai` 决策模块内。

**修复**
- 在 `SimpleGameAdapter` 中限制：只有当前行动位是玩家（id=0）时才接受手动操作。
- 增加机器人自动行动推进：玩家动作成功后，机器人会自动执行 check/call（异常时 fold 兜底），直到回到玩家回合或该轮下注结束。
- `startGame()` 后立即检测首行动位：若是机器人则自动执行其回合，避免“机器人做庄但不先行动”。
- 新增阶段推进去重：避免重复触发 `nextState()` 导致潜在跳街问题。
- UI 层同步修复：`IntegratedPokerGame` 按真实 `currentPlayerIndex` 判断当前行动位；非玩家回合时禁用操作按钮。

**验证**
- 3人桌 pre-flop：玩家点击一次“跟注”后，机器人自动完成动作并推进阶段，不再需要连续点击。
- 轮转到机器人首行动位时（含机器人做庄的起手局面），无需玩家点击，机器人会自动先行动。
- flop/turn/river：同样单次点击即可完成玩家动作并自动推进回合流转。
- `npm run build` 通过。

### 4. 在除一位外、其他玩家都弃牌的情况下，游戏仍然会继续进行到河牌阶段才会结算（已修复）
**现象**
- 牌局在只剩一名存活玩家时，仍继续发 flop / turn / river，直到河牌后才展示结算。

**根因**
- 核心状态机和适配层未在“剩余在局玩家 <= 1”时触发提前终局，仍按常规街道推进。

**修复**
- `GameStateManager` 增加单人存活判定，并在满足条件时直接进入 `showdown`。
- `SimpleGameAdapter` 在动作推进、自动行动、阶段切换前统一做终局拦截，命中即强制结算，避免继续发牌。

### 5. 当一名机器人弃牌后，另外一名机器人的行动流程会卡顿（已修复）
**现象**
- 某机器人弃牌后，剩余机器人回合推进不稳定，出现停顿或阶段推进异常。

**根因**
- 加注后未重置其他玩家的 `hasActed`，会导致下注轮完成判定与行动流转出现偏差。
- 终局边界缺少统一拦截，导致“该结算”与“继续推进”路径存在竞争。

**修复**
- `GameStateManager.placeBet()` 在“当前下注被抬高”时，重置其余在局玩家 `hasActed=false`，保证下注轮判定正确。
- `SimpleGameAdapter` 增加统一终局守卫，避免机器人在应终局时继续跑行动循环。

### 6. 有一些情况下，游戏到最后结算阶段时，会直接变成白屏（已修复）
**现象**
- 在部分 showdown 边界场景，页面出现运行时异常并白屏。

**根因**
- `showdown` 渲染对数据形态假设过强（如弃牌直接胜出、结果为空、牌面边界），异常时缺少兜底。

**修复**
- `IntegratedPokerGame` 对 `showdown` 分支新增“弃牌直接获胜”与空结果兜底。
- `evaluateWinner()` 增加输入校验与 `try/catch`，异常时返回空结果而非抛错。

### 7. 没有做出 Call 和 Check 的区分（已修复）
**现象**
- 无需跟注金额时，界面仍展示 `Call`，与实际可执行动作语义不一致。

**根因**
- 控制区按钮文案固定为 `Call`，未根据待跟注金额动态切换。

**修复**
- 适配层新增 `amountToCall` 输出。
- `Controls` 改为动态按钮：`amountToCall > 0` 显示 `Call X`，否则显示 `Check`，并调用对应动作。

## 备注
- 与 BUG 追踪无关的“优化与重构建议”已移至 `docs/项目结构与阶段梳理_AI.md` 的“下一步计划”。

## APK 建房和加入入口共用表单（#53）

- 原先模式状态已记录联机入口意图，但联机界面未使用它。现在按意图展示独立的建房配置或房间号搜索，回入口重进时清空上一流程的地址及表单。
- `npm run check:mode-entry` 覆盖模拟 APK 权限拒绝、选择发现结果后经真实 WebSocket 入座和继续牌桌。安卓设备上的 NSD 发现与入座待测。

## 恢复回执丢失后无法回到原座位（#56）

- 确认轮换前，房主保留可恢复断开座位的上一份凭据。有活跃连接时该凭据不能抢回座位。浏览器成功保存轮换后的凭据再确认，房主随后作废旧凭据。
- 回归覆盖两次连续丢回执、活跃连接保护、确认后作废旧凭据及浏览器手动恢复原座位。真机扫码与断外网留待 #51。
