# 项目结构与阶段梳理（AI 维护版）

> 版本：v2.41
> 更新日期：2026-11-28（#56 复审 P2：同一设备多标签页重复入座）
> 目标：在一次对话内让新进入的协作者快速理解“现在做什么、哪里改、要注意什么”。
> 约定：本文件是当前状态与开发注意事项的“单点来源”，提交重要改动后要同步更新。

## 1. 当前在做什么（摘要）
- 2026-11-28 [#56](https://github.com/Aiden-J112/Texas_poker/issues/56) 复审 P2 修复：同一设备三个标签页依次打开同一邀请时，玩家 ID 曾是 2 → 2 → 5（第三页新占座位）。根因是多个标签页共享一份本机凭据，第二页重连轮换 `sessionId` 后第一页手里的即过期，而第一页收到 `session_expired` 时无条件删除本机存储，把第二页仍在用的有效凭据一起清掉。第二轮复审又发现回执延迟顺序：第二页已被服务端接管但新凭据还没写回时，第一页先被拒，此时存储里仍是旧凭据，删除同样会毁掉第二页那份。修复要点是**只有确认这一桌没了才删凭据**：`classifySessionExpiry` 分 `room-ended`（清本桌）/ `superseded`（存储里已是另一页的新凭据，只清本页）/ `stale`（存储里仍是本页那份，一律不删，只清内存并提示「座位可能已在另一个标签页继续」）。`clearSavedSessionIfMatches(session)` 按身份删，`clearSavedSessionForRoom({ code, wsUrl })` 按桌删且认房主地址（不同房主可能生成同一房间号）。组件用 `sessionSentRef` 记住本页发出的凭据，被接管后不再自动用共享凭据重连（避免两页互踢），只有明确点「加入房间」才回到这一桌，房间号在提示与输入框里都保留。服务端协议未改。`tests/sessionCredential.test.ts` 8 组单测；`npm run check:invite-join` 的三标签页场景与新增 `invite-resume-race`（用 `routeWebSocket` 扣住第二页回执）都断言三页同一 `playerId` 且房主侧只有 2 个座位，回退防护后两者均失败。[BUG 记录](迁移后存在的BUG列表.md#同设备多标签页重复入座p22026-11-28-复审修复) · [协议第 6 节](android-apk/online-reconnect-protocol.md#6-局域网入口)
- 2026-11-27 [#57](https://github.com/Aiden-J112/Texas_poker/issues/57) 电脑玩家档位改为用户自解释的五档 **Low / Medium / High / Xhigh / Max**，并按强度递增比较（数组下标即强度）。对手记忆不再是独立开关，而是 Max 档位的组成部分：删除逐座位「对手记忆」复选框、`memorySeats` 协议字段与 `Room.memorySeats`，`memorySeatPolicy.ts` 只留 `isMemoryTier` 与 `memorySearchContext`。内部 ID 一并改名（`BotTier`），旧 ID 与旧 `memorySeats` 只在输入侧做别名（旧 Talibus+ 且开关为真 → Max），输出一律是新 ID；历史报告、校准原始数据与 ADR 正文不回改，只加注记。默认档位 Xhigh；AI 建议档位 = `clamp(本桌最强档位, medium, xhigh)`，即全 Low 桌按 Medium、Max 桌按 Xhigh（带搜索不带记忆）建议，Xhigh 建议走异步只读搜索并显示「最多约 6 秒」等待提示（该 6 秒是推理与搜索共用的总预算，推理慢则搜索段相应缩短）。决策记录的「实际来源」改为实现中立表述（规则策略／模型策略／模型回退／安全回退），座位不再显示记忆徽标，复盘与侧栏保留记忆归因明细。`npm test` 79/79、`npx tsc --noEmit`、前后端构建、`npm run check:talibus`、`npm run check:talibus-plus`、`npm run check:talibus-plus-memory` 通过；真人试玩验收待做。[ADR 0006](adr/0006-bot-tier-rename.md) · [规则第 8 节第 12 条](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) · [档位新旧名对照](../GLOSSARY.md#档位新旧名对照)
- 2026-11-27 [#56](https://github.com/Aiden-J112/Texas_poker/issues/56) 房主分享的二维码与复制链接改为邀请链接 `http://<房主IP>:<端口>/?room=<房间号>`，浏览器打开即入座，不再需要二次输入房间号。纯计算（生成、解析、失败文案）在 `src/app/online/invite.ts`，读写地址栏的副作用在 `src/app/online/inviteLocation.ts`，`share.ts` 只留二维码渲染与剪贴板；入座仍走既有 `join_room`／`resume_session`，服务端未改协议，邀请也不携带重连凭据。失败分「服务端拒绝」与「传输断开」两类，由 `describeInviteJoinError` 翻译成原因并保留房间号，手动加入与普通房主地址行为不变。`npm run check:invite-join` 用真实 WebSocket 覆盖直入、刷新与重复打开回座、房间不存在／已满／已开局三类提示与普通地址手动加入；真机扫码与断外网仍待 #51 验收。[协议第 6 节](android-apk/online-reconnect-protocol.md#6-局域网入口) · [浏览器层证据](android-apk/apk-build-and-device-verification.md#52-邀请链接直入的浏览器层证据56) · [BUG 记录](迁移后存在的BUG列表.md#分享链接不带房间号扫码后还要再输一次56)
- 2026-11-25 安卓 APK 真机复测：K Pad 可单人游玩，并在同一 Wi-Fi 上主持手机和电脑同桌；客人退出返回和主动离桌后牌局仍可正常进行。房主在 120 秒宽限内切回可续打，K Pad 横竖屏与滚动复验通过。热点、断网冷启动、旧桌超时退出和正式签名验收待补。[真机复测](android-apk/apk-build-and-device-verification.md#2026-11-25-真机复测)
- 2026-11-25 [#42](https://github.com/Aiden-J112/Texas_poker/issues/42) 集成验证修复：边池浏览器回归的点击等待偶发跨到下一手，`main` 在同样预热条件下复现。脚本改为短尝试后重新判断结算，并核对同手的权威派彩。[BUG 记录](迁移后存在的BUG列表.md#边池浏览器回归偶发读取下一手派彩42)
- 2026-11-24 [#46](https://github.com/Aiden-J112/Texas_poker/issues/46) 房主切后台 120 秒宽限与旧桌重连收尾。规则新增第 8 节第 15 条。宽限是 **Hub 状态机**（`server/pokerHub.ts` 的 `hostGrace`），只在适配层声明 `hostGraceMs` 时启用：APK 房主传 120 000，电脑版联机服务不传，保持「房主断线即关桌」。暂停时记下 `pendingStageTransition` / `pendingNextHand` 剩余时间并清定时器、中止未执行的 Bot 轮次；恢复时按剩余时间重排并从同一行动点续打，不重放动作、不重复扣款。原生 `LanHostPlugin` 退到后台**不再停止监听**（一停监听客人立刻断线、NSD 也不再广播房间号），改为上报 `appState` 事件（`{ foreground }`），是否暂停由 Hub 决定，原生仍不解析牌局消息。`room_closed` 带 `reason`（`host_left` / `host_timeout`），客人据此显示不同结束文案并退回加入页；进程被杀时按最后下发的 `awaitingHostDeadline` 自行收尾。新增 `tests/hostGrace.lanHost.test.ts` 12 组验收，含「电脑版联机保持旧行为」。[规则第 8 节](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) · [协议 5.1](android-apk/online-reconnect-protocol.md) · [桥接契约](android-apk/lan-host-bridge-contract.md)
- 2026-11-24 [#47](https://github.com/Aiden-J112/Texas_poker/issues/47) 六座大厅与混合牌桌连续对局：座位上限 6，纯真人桌与真人＋电脑混合桌共用同一套座位表（`joinOrder` 真人在前、电脑按 Bot 槽位在后），大厅 `room_state` 的 `seatIndex` 与开局 `game_state` 的座位逐座一致。补掉一处真实缺陷：`configure_room` 原先允许把座位数改到小于已在桌真人数，会留下「3 人坐 2 座」且永远无法开局的房间；现在服务端回 `error` 并保留原配置（`server/pokerHub.ts` 的 `humanCount > seatCount` 分支），大厅下拉与电脑上限也按真人数收敛（`clampBotCountForHumans`，`applySeatCountChange` 新增 `humanCount` 参数）。新增 `tests/sixSeatTable.ws.test.ts` 六组真实 WebSocket 验收：六座大厅/开局座位一致与配置收敛、3 真人＋3 电脑连打三手（公共状态一致、逐端底牌不泄漏、6000 筹码守恒、档位按槽位生效）、6 真人连打两手、六座客人掉线（当手弃牌→其余继续→离线跳过发牌与盲注→原凭据回座并从下一手参与）、已全下客人掉线保留结算资格、重复 `requestId` 只扣款一次。[规则第 8 节](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) · [协议](android-apk/online-reconnect-protocol.md)
- 2026-11-24 安卓 APK 真机首测：K Pad 与 1 名电脑玩家开房，iPhone 扫码入座、实际游玩并在掉线重连后参加下一手。K Pad 分享界面房间号裁切，房主切后台后重开时 iPhone 仍停留在旧桌的重连提示，均待排查。[真机试玩](android-apk/apk-build-and-device-verification.md#2026-11-24-真机试玩)
- 2026-11-24 [#41](https://github.com/Aiden-J112/Texas_poker/issues/41) 复审：正式大厅验证加入、掉线保座、同街再次行动、重连入下一手及主动离桌后再建房。安卓原生层补齐退到后台时停止宿主、关闭被接管的连接及发现回调隔离。相同裁决继续由 Node 与 APK 共用。真机、热点和 Safari 仍待验收。[构建与验收](android-apk/apk-build-and-device-verification.md) · [BUG 记录](迁移后存在的BUG列表.md#2026-11-24-独立复审)
- 2026-11-18 [#38](https://github.com/Aiden-J112/Texas_poker/issues/38) 缩座同步收敛电脑数量、档位与记忆开关。`configure_room` 省略 `memorySeats` 时全部关闭。房间记忆回归要求第二手写入后仍能读到第一手观察，按实例保存写入记录并逐份核对快照。已验证开手清空、首次写入前清空以及同电脑玩家 ID、同手号的单条串房观察都会触发断言。（#57 后记忆并入 Max 档位，逐座位开关与 `memorySeats` 协议字段已删除，见上方条目。）[BUG 记录](迁移后存在的BUG列表.md#联机-talibus-与房间级记忆38)
- 2026-11-17 [#38](https://github.com/Aiden-J112/Texas_poker/issues/38)：联机支持 Talibus+ 与逐座位「对手记忆」。档位与开关语义与单机统一：`normalizeBotProfiles` 不再剥离 `talibus-plus`，`memorySeats` 与 `botProfiles` 同序、只对 Talibus+ 座位可能为真，服务端在 `create_room`／`configure_room` 归一化缺省、非法与非 Talibus+ 座位的设置，开局后档位与开关一并锁定。（#57 后档位改名为 Low/Medium/High/Xhigh/Max，记忆并入 Max，`normalizeBotProfiles` 与 `memorySeats` 已由 `normalizeBotTiers` 取代，见上方条目。）记忆从适配器移到房间：`Room` 持有自己的 `OpponentMemory` 与房间内手数（`memoryHandNumber`），跨手累积、关闭房间即丢弃，因此不同房间天然隔离、新房间从空记忆开始；记录口径复用单机「成功执行且真正写入公开行动日志」，重复提交、引擎拒绝与搜索模拟都不产生观察。服务端 `runTalibusTurn` 改为 Talibus+ 链路：开启记忆的座位按单机同口径判据（排除自身、已弃牌、已 all-in 与搜索走不到的阶段）决定是否传快照，每个决策点先从注入流抽 32 位种子派生搜索抽样，取种失败不调用决策服务而直接走安全出牌；关闭记忆的 Talibus+ 仍搜索。前端大厅新增逐座位记忆开关（仅 Talibus+ 可勾选）、牌桌座位新增「对手记忆」徽标，`room_state`／`game_state`／`room_joined` 同步 `memorySeats` 与 `memoryEnabled`；决策明细、上帝视角与配对复盘仍只在单机。Codex 复审后修掉两处 P2：记忆记录放宽 `playerId` 的非负限制（联机电脑玩家是负 id，原先学不到其他 Bot 的公开行动），`resetRoom` 复位座位／档位／记忆开关并把这几项控件抽成 `BotSetupFields` 供建房前表单复用（原先退出后再建房会带入上一桌设置）。[ADR 0004](adr/0004-online-talibus-plus-memory.md) · [规则第 8 节](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) · [BUG 记录](迁移后存在的BUG列表.md#联机-talibus-与房间级记忆38)
- 2026-11-16 [#37](https://github.com/Aiden-J112/Texas_poker/pull/37)：第 12 轮复审修复抽种子异常。`SimpleGameAdapter.runTalibusAction` 把 `drawSeed` 单独包 try/catch：抛错时记日志、`turnSeed` 留 `undefined`、且不再调用决策服务（`decideBotAction` 会拿同一条坏 `random` 在模型 roll 上再抛一次），让 `proposed` 保持 `null` 落到 `applyTalibusAction` 既有安全出牌路径，提交 `check`/`call`/`fold` 并照常推进回合。新增适配器回归：注入抛错 `random` 后断言 Bot 动作真的写入公开动作流、`model` 统计为 0、回合不再停在 Bot。同一轮复审的兼容性说明经与实现比对发现原叙述有误，已按实际口径改写：种子只派生搜索侧，**原模型动作的 roll 仍直接读注入流的下一个值**，同一决策点连取两个值，历史固定随机输入的逐位结果因此改变；同桌浏览器配对可观察性仍待真人试玩验收。[BUG 记录](迁移后存在的BUG列表.md#talibus-对手记忆第-12-轮复审修复37)
- 2026-11-15 [#37](https://github.com/Aiden-J112/Texas_poker/pull/37)：按第三轮复审意见修完并重跑校准，随后把 codex 审阅提出的 3 个新问题一并修掉。模拟行动抽样改为按「决策输入指纹」派生独立 roll（不再共享随分支推进的 `args.random`），配对复核新增 `sample-diverged` 判定；零压力进攻倾向改用进攻机会口径、面对压力用继续加注口径；未传 `worldSeed` 时恢复调用方随机契约；换手取消的复核记 `skipped/aborted` 保证「记忆参考 = 确认改选 + 未改选 + 归因未确认」守恒；补了从 `SimpleGameAdapter` 触发真实出牌的固定验收用例。第 4 轮又补：空证据（`players: []`）不再注入配对种子、`compareDecisionSamples` 改为按出现顺序逐对比较并对空比较记 `sample-missing`、校准脚本逐条断言每条配对都有共享决策。第 5–9 轮继续收紧配对门槛：`hasUsableOpponentMemoryEvidence` 只承认本次搜索真的能用上的对手观察（排除行动者自身、已弃牌、已 all-in、搜索走不到的阶段、衰减到门槛以下的记录），并按估计器的实际读取口径分桶累加——压力桶计入压力相似度折扣（第 8 轮；第 9 轮把「网格选峰 + 局部细化」改为导数符号扫描 + 二分求极值点，第 10 轮又因「一格内两个零点只收敛到一个」改为分支定界，用区间上界剪枝求全局最大值，避免多峰时漏判），进攻桶只取主动下注那一类，避免用不上的观察把「能否配对」虚抬成真。完整校准重跑：牌序哈希不变、动作重放哈希因随机流解耦而变化，32 条配对 13 条确认改选、两侧模拟发牌与抽样均 32/32 一致。第 11 轮把抽样契约与记忆证据彻底解耦：`SimpleGameAdapter` 的 Talibus+ 分支每个决策点无条件先 `drawSeed` 从调用方随机流抽一个 32 位种子，原模型动作 roll 与模拟发牌/抽样全部由它派生，记忆证据只决定「要不要把记忆交给搜索」，`pairingEnabled` 删除；零调整时记忆开关不再改变实际动作与金额（代价是路线一「固定随机输入逐位复现」不再成立，结果仍完全由注入流决定）。[校准报告](bot模型优化/Talibus+对手记忆校准报告_2026-11-15.md) · [BUG 记录](迁移后存在的BUG列表.md#talibus-对手记忆第-11-轮复审修复37)
- 2026-11-15 [#34](https://github.com/Aiden-J112/Texas_poker/issues/34) / [#35](https://github.com/Aiden-J112/Texas_poker/issues/35)：路线二「单机 Talibus+ 对手记忆」完成校准与交付。记忆默认关闭、按 Talibus+ 座位单独开关、同桌可混搭；关闭时搜索参数与路线一逐字段一致，「AI 建议」仍走路线一。出牌后只用本回合搜索剩余的预算做同条件配对复核，两侧同种子完整搜索都完成且最终动作不同才确认改选，否则记「归因未确认」。决策详情与「本手决策记录」显示参考对手、倾向、观察数与四态徽标（配对确认改选／记忆未改选／归因未确认／已参考记忆），侧栏显示记忆参考/配对确认改选计数，重新开桌清空记忆并把逐座位开关复位为默认关闭。分支 `codex/talibus-plus-opponent-memory` 已推送。[校准报告](bot模型优化/Talibus+对手记忆校准报告_2026-11-15.md) · [首版对打](bot模型优化/Talibus+首版对打报告_2026-11-14.md)
- 2026-11-14 [#26](https://github.com/Aiden-J112/Texas_poker/issues/26)：Talibus+ 完成自动化回归与用户单机试玩，用户反馈打法更灵活，补修版复玩未发现问题。搜索在推理返回和最终改选前复核截止时间，牌桌拒绝改选时优先提交同回合原动作，最终回退保留搜索失败原因。固定牌序对打默认按轮数与种子推进。[报告](bot模型优化/Talibus+首版对打报告_2026-11-14.md) · [BUG 记录](迁移后存在的BUG列表.md#talibus-验收异常路径修复26)
- 2026-11-13 [#20](https://github.com/Aiden-J112/Texas_poker/issues/20)：单机新增「上帝视角」。牌桌顶部全局开关默认关闭、每手新牌自动关闭、摊牌保持当前状态；开启后翻开全部电脑玩家底牌（含已弃牌者），座位显示最近决策角标并打开详情，摊牌出现「本手决策记录」按街时间轴抽屉。决策记录在每手内始终写入、新一手清空、不写 localStorage，Talibus 回退保留 Jax 解释并标注真实来源；「AI 建议」口径与输出不变，开关切换复用局面签名缓存。`npm test` 45 个文件、类型检查、构建与上帝视角响应式场景通过。
- 2026-11-13 [#24](https://github.com/Aiden-J112/Texas_poker/issues/24)：修复单机摊牌亮牌口径。弃牌获胜（`Fold Win`）保持牌背；普通摊牌只亮赢家；All-in 比牌在下注结束、发下一张公共牌前公开全部在局手牌（含败方），与联机及规则 9.2 一致。适配器新增 `publicHandPlayerIds`，UI 按公开集合传 `showCards`。`npm run check` 通过 42 个测试文件、类型检查、前后端构建与全部响应式场景。
- 2026-11-10 [#12](https://github.com/Aiden-J112/Texas_poker/issues/12) 最终审查修复了多人离桌时 Jax 的可争夺底池、模型加载恢复、回退诊断和连续电脑回合调度。联机摊牌和对照脚本共用比牌派彩。真人单机挑战仍待用户执行。[修复与验证](迁移后存在的BUG列表.md#电脑玩家最终审查修复)
- 2026-11-12 [#19](https://github.com/Aiden-J112/Texas_poker/issues/19)：单机与联机改为逐电脑玩家槽位设置简单／Jax／Talibus，新增槽位继承当前最强，默认开桌全 Talibus，开局后锁定；单机 AI 建议取最强档位且不低于 Jax。协议统一为 `botProfiles`，座位显示档位标签。设计见 [ADR 0001](adr/0001-per-bot-ai-profiles.md)。
- 2026-11-10 [#16](https://github.com/Aiden-J112/Texas_poker/issues/16)：`npm run benchmark:bots` 通过引擎与真实模型 Worker 对照三档策略。固定牌序为 12 组、六次座位轮换共 72 手，延续桌 100 手覆盖 6 至 3 名有筹码玩家。两组均无非法提议、引擎拒绝或 Talibus 回退。真人试玩由用户执行，安卓真机另行验证。[自动对照与两档单机开桌步骤](bot模型优化/电脑玩家自动对照与单机试玩_2026-11-10.md)
- 2026-11-10 [#15](https://github.com/Aiden-J112/Texas_poker/issues/15)：Jax 使用各对手的公开下注线路更新范围，并按可争夺的底池层估算行动者的权益。单机和真实 WebSocket 六座均完成连续三手。策略入口、旧版基线和耗时见 [AI 架构与验收记录](<bot模型优化/poker ai.md#10-jax-对手范围与权益>)。
- 2026-11-10 [#14](https://github.com/Aiden-J112/Texas_poker/issues/14)：联机可选 Talibus，权威服务器在本地 Worker 推理并按房间、手牌和行动状态复核后提交。真实六座对局、过期处理、规则与运行成本见 [AI 架构与验收记录](<bot模型优化/poker ai.md#9-talibus-联机策略>)。
- 2026-11-09 [#13](https://github.com/Aiden-J112/Texas_poker/issues/13)：单机新增 Talibus 档位，公开行动历史由规则引擎记录，异步决策经共享 AI 服务映射至引擎动作。牌桌显示真实模型与 Jax 回退次数，单机建议标明 Jax 来源。上游对照、Chrome 连续对局和不等筹码覆盖见 [AI 架构与验收记录](<bot模型优化/poker ai.md#8-talibus-单机策略>)。
- 2026-11-08 [#10](https://github.com/Aiden-J112/Texas_poker/issues/10)：`createPokerServer` 在结算后发布统一的自动开手截止时刻，联机页面用贴着「下一手」按钮或「自动发牌」标签的金色进度环倒计时。房主提前开手请求携带刚结算的手牌编号。提前发牌、资格不足或关闭房间时清除计时器，浏览结算和亮牌沿用原时刻。[规则第 8 节](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) · [验证记录](迁移后存在的BUG列表.md#联机结算后自动开手)
- 2026-11-08 [#9](https://github.com/Aiden-J112/Texas_poker/issues/9)：用户用发布版复测后确认，非房主主动返回大厅、关闭页面和中途断线均应允许其余玩家续局。服务端统一处理离桌并用心跳检测未关闭的失联连接。本手按行动资格推进并保留应得派彩与返还，下一手发牌、盲注和庄家轮转跳过离桌座位。房主断线关闭房间。[规则第 8 节](德州扑克流程与行为逻辑规范.md#8-连续开手零筹码与留座观看) · [离桌回归](迁移后存在的BUG列表.md#非房主主动离桌后无法继续联机)
- 2026-11-08 用户确认 #11 验收通过。`createPokerServer` 在牌局推进时更新本手公开名单，并按接收者过滤手牌与牌型结果。联机页面按收到的手牌渲染，结算后符合资格的玩家可用 `Show Hand`。请求绑定房间、本手与发送连接，只更新可见性。详见 [规则第 9 节](德州扑克流程与行为逻辑规范.md#9-手牌公开与结算展示)。
- 2026-11-08 [#8](https://github.com/Aiden-J112/Texas_poker/issues/8)：两种模式共用 `TablePot`，按在局 All-in 档位汇总已匹配投入。有边池时在公共牌上方列出各池，只有主池时显示总额。`npm run check` 通过 25 个测试文件、类型检查、前后端构建和 32 个浏览器场景。Chrome 375×667 验证两模式在结算前显示 450／200，结算派彩合计 650。日志及截图位于 `output/playwright/issue-8/`，手机真机尚未复测。
- 2026-11-07 返还复核补充：有效跟注目标降低后，BB 已投 10 并离桌、其他玩家只跟实际 7 时，未跟注 3 原来在比牌分支无收款人、弃牌分支错给胜者。核心单出资者层保留原出资者返还身份，单机／服务器两结算分支直接按原金额返还，公共展示 helper 排除纯返还赢家／平分／牌力标记；未修改连接或开桌流程。新增真实 WS Call／Fold 两例与 helper 两例，最终 `npm run check` 通过 24 文件、类型检查、前后端构建及原有 32 浏览器场景，三个汇总 `errors: []`。本轮最终证据 `output/review-fixes/18-check-departed-return-final.log`；第 17 轮的 Vite `504 Outdated Optimize Dep` 失败保留，测试 runner 已改为每实例独立临时缓存。前述两 P2 收尾与历史日期／日志继续保留，真机未验收。
- 2026-11-07 最终审查收尾：修复短 BB=7 时名义跟注额与实际回应义务不一致，以及只有一名 All-in 时真实边池明细被隐藏的两项 P2。`GameStateManager.getCurrentBet()` 统一对外有效跟注目标，Call、Check、合法动作与 UI／AI 快照同源；内部保留多人名义 BB 和完整加注幅度。单机与 WS 覆盖 100/7 只扣 2／底池 14、多人弃牌后即时改用实际投入；两页面按底池数量展示全部明细，保留未跟注返还标签。新一轮 `npm run check` 通过 23 测试文件、类型检查、两端构建、原 22+6 及新 4 浏览器场景，三个汇总 `errors: []`，52 张截图本地保留；本轮完整日志 `output/review-fixes/10-check-final.log`，独立红绿证据见[审查收尾](综合回归与真机试玩_2026-11-06.md#2026-11-07-最终审查收尾)。下文 2026-11-06 记录保留其原日期和证据，不替代真机验收。
- 2026-11-06 #6：`npm test` 逐文件隔离并聚合失败退出码，`npm run check` 串行执行测试、类型检查、两端构建与浏览器回归；23 个文件全部通过。旧核心 27 例独立构造公开操作局面；Jax 用固定种子复现随机 equity 跨分类导致的失败，保留原 mediumMade 断言与生产风格。同桌连续三手在单机和三个真实 WS 客户端中保持 2150 总筹码，覆盖短码限制、下一街边池、零码留座及只剩一人停止开手。补修双人短盲实际覆盖后自动补牌、fold-win 手牌隐私和未跟注返还文案。原 22 个布局场景与新增 6 个终桌恢复／下一手旋转场景通过且无浏览器错误；[完整记录及真机步骤](综合回归与真机试玩_2026-11-06.md)。本机 CSS 视口和 WS 通过，安卓／iOS 真机与真人跨设备联机仍待反馈。
- 以下 #2–#5 保留各票交付时的验证记录；随后完成的综合自动回归以本节 #6 及[综合回归记录](综合回归与真机试玩_2026-11-06.md)为准，真机结果仍待用户反馈。
- 2026-11-06 #4：显式零筹码不回填，先结算再计算新手资格；零筹码留座观看，本手 All-in 权益保留。按钮、盲注、发牌和行动跳过零筹码座位，多人转双人按规则轮转；不足两名有筹码玩家与重复开手均拒绝并保留结果。房主输光仍能管理，两个页面显示观看与停止原因，单机沿用重置、联机提供返回大厅。用户确认联机开桌后名单／座位保持，变更参与者需重新建房；档位可改且不补码。单机公开入口 7 组、真实 WebSocket 8 组固定脚本通过，实际页面与真机验收仍待综合回归。

- 2026-11-06 #5：牌桌滚动区与操作信息区按视口重排；共享 CSS 保留顺时针座位映射，手牌、当前行动者和合法操作持续可辨认。AI 建议默认收起，可内部滚动和关闭；结算／长名称／多边池可逐项访问。真实 Chrome 从两种模式大厅操作，375×667 与 667×375 的两人／六人桌行动和结算共 16 项检查通过，其他 5 类视口两模式代表组合共 20 项检查通过；同手旋转保持手牌、余额、行动者及 WebSocket 连接，真实加入、短额 All-in Call、增量上限／All In 载荷及多边池另有回归。安卓／iOS 真机与真人联机尚未验收。
- 2026-11-06 #3：按每玩家最近完成行动的下注额／完整幅度独立计算加注权，短码不降低 `lastRaiseSize`，累计达到门槛才重新开放；翻后首次不足 BB 下注及下一街重置已覆盖。两页 Controls 接入权威合法动作，修正增量上限、All-in 载荷和不足额 Call 实际投入；simple／jax 的建议动作及显示动作集同步合法集。规则引擎、单机公开入口和真实 WebSocket 回归通过；真实页面点击验证随 #5，真机验收未执行。
- 2026-11-06 #2：修复仅剩一名有筹码玩家仍欠跟注时提前推进；单机／联机等待其跟注或弃牌，无需回应时自动补牌。阶段等待拒绝重复动作，无有筹码对手时禁止加注。本票引擎、单机适配器和真实 localhost WebSocket 回归通过；手机／真人联机验收仍待执行，操作区合法按钮随 #3 合并验收。
- 主线目标：稳定下注规则与回合推进，保证行为与德州扑克规则一致。
- 当前重点：逐槽位档位的体验核对、AI 调优与回归（规则一致性、下注尺度、合法动作兜底）。
- 2026-11-05 流程初始化完成：GitHub Issues、五个默认 triage 标签、`docs/agents/` 配置、根目录术语表及 ADR 目录已建立；原开发规则已适配本项目。新任务与旧 BUG／历史资料的维护边界见 [文档索引](README.md)。尚未拆票或开始 APK 开发。
- 已完成：联机权威服务器 + 大厅接入，前端以 WebSocket 推送状态为准。
- 近期新增：联机测试/联机发布一键命令与端口清理脚本（见第 5 节）。
- 近期修复：联机结算后卡死（结算层残留）与非自己玩家手牌背面显示。
- 修复：结算弹层残留导致新手牌看似“开局即结算”（单机/联机）。
- 修复：再次开局时筹码被重置、赢家未保留上局底池（单机/联机）。
- 修复：联机大厅长期“连接中”、无法创建/加入房间。
- 修复：Showdown 单一牌力赢家误报 `Split Pot`（区分争夺底池赢家与返还筹码）。
- 新增：单机 AI 建议面板支持三层解释信息（风格参数/局面信号/策略输出），建议引擎按本桌最强档位计算且不低于 Jax。
- 修复：联机中当机器人弃牌后，真人玩家在可 check 场景下 Fold 被服务端拒绝的问题（现已允许真人在自己回合始终可弃牌）。
- 调整：联机大厅将“房间邀请码”文案改为“加入房间号”，并在房间页新增“一键复制房间号”按钮。
- 修复：牌桌座位渲染改为严格顺时针映射（从自己座位开始 seatIndex 递增即顺时针），消除“视觉顺序与真实位次顺序不一致”的错觉。

## 2. 项目结构速览（关键文件）
- UI 主入口：`src/app/App.tsx` -> `IntegratedPokerGame`
- UI 主界面：`src/app/components/poker/IntegratedPokerGame.tsx`
- 单机入口：`src/app/components/poker/SoloPokerGame.tsx`
- 控制面板：`src/app/components/poker/Controls.tsx`
- 联机服务器入口：`server/index.ts`
- 联机服务工厂：`server/createPokerServer.ts`；默认生产配置不变，`LocalGameOptions` 仅从本地构造注入固定筹码、Bot 动作和阶段延时，远端消息不可设置。
- 核心规则与状态机：`src/app/services/GameStateManager.ts`
- 适配层（离线参考）：`src/app/adapters/SimpleGameAdapter.ts`
- AI 入口：`src/app/ai/engine/AIDecisionService.ts`
- Talibus+ 搜索与推理：`src/app/ai/talibus/search.ts`, `src/app/ai/talibus/policy.ts`；展示与统计徽标在 `src/app/components/poker/talibusSearchDisplay.ts`
- 对手记忆：积累 `src/app/ai/learning/opponentMemory.ts`，概率调整 `src/app/ai/talibus/memoryAdjustment.ts`，逐座位开关 `src/app/ai/talibus/memorySeatPolicy.ts`，同条件配对复核 `src/app/ai/talibus/memoryPairReview.ts`，可复现随机流 `src/app/ai/talibus/seededRandom.ts`；联机的记忆实例挂在 `Room.opponentMemory`，按房间存活
- 摊牌与底池结算：`src/app/services/showdownSettlement.ts`, `src/app/services/potPayouts.ts`；单机 adapter、搜索和联机共用同一结算口径
- AI 策略与采样：`src/app/ai/engine/strategyEngine.ts`, `actionSampler.ts`
- 类型定义：`src/app/types/gameTypes.ts`
- 联机部署：`docs/联机对战部署指南.md`
- 测试：`src/app/__tests__/GameStateManager.test.ts`
- #6 回归入口：`npm test`（23 文件）与 `npm run check`（测试 → TypeScript → Vite → tsup → 真实 Chrome）。最终日志 `output/issue6/16-check-final.log`；`output/playwright/responsive/results.json` 22 场景、`terminal-results.json` 6 场景均为 `errors: []`，46 张截图本地保留。执行环境、红绿证据及覆盖范围见[综合回归记录](综合回归与真机试玩_2026-11-06.md)，生成产物不提交，已跟踪的 `dist-server/index.js` 与源码同步构建提交。
- 审查回归补充（2026-11-07）：`scripts/run-review.ts`／`check-review.mjs` 已接入 `check:responsive`，通过本地 `LocalGameOptions`、仅测试时的 Vite 构造参数注入和真实页面按钮，验证两模式 Call 2／扣 2 及单一 All-in 的 420 主池／20 边池金额和获奖者可访问；生产源码及远端协议没有测试开关。`review-results.json` 新增 4 场景，连同上方 22／6 场景，本轮共 32 场景。
- 返还边界回归补充（2026-11-07）：`tests/uncalledReturn.ws.test.ts` 使用三真人 7/100/100，公开 `leave_room` 后分别 Call／Fold，验证原 BB 收回 3、pot=0、payouts 合计等于 24／22、总筹码 207、重复请求稳定及固定名单拒绝开手；`ShowdownUtils.test.ts` 共 6 例验证比牌／弃牌赢家及纯返还排除。测试数由此前 23 增至 24；完整证据与启动缓存失败记录见[复核补充](综合回归与真机试玩_2026-11-06.md#2026-11-07-离桌返还复核补充)。
- #2 回归：`npx tsx src/app/__tests__/GameStateManager.allIn.test.ts`、`npx tsx src/app/__tests__/SimpleGameAdapter.allIn.test.ts`、`npx tsx tests/allIn.ws.test.ts`。2026-11-06 通过足额／不足额跟注、未跟注返还、弃牌、无人可行动、多人继续下注、重复／非法输入与联机手牌隐私；另通过 `npx tsc --noEmit`、前端构建、服务端构建（实际使用根目录已装工具的 Node CLI 等价执行）。
- #3 回归：`npx tsx src/app/__tests__/GameStateManager.raiseRights.test.ts`（12 场景）、`npx tsx tests/raiseRights.adapter.test.ts`（5 场景，含 simple／jax）和 `npx tsx tests/raiseRights.ws.test.ts`（4 场景）。2026-11-06 通过短码越权加注拒绝且余额不变、未行动者完整加注重开、累计 189／190 边界、翻后首注 6 时最小完整总额 16、独立玩家基准、下一街边池和非法数值不改状态；合并 #2 后其三组回归也通过，类型检查和前／后端构建通过。本机 WebSocket 在沙箱内被 EACCES 拒绝，授权的隔离外重跑通过。
- #5 回归：`npm run check:responsive` 一次启动本地单机／联机 Vite 与真实 WebSocket 服务；本地构造差异筹码，无生产调试端点。`scripts/check-responsive.mjs` 检查视口边界、中心点击命中、主要目标至少 44×44、真实动作与结算；`output/playwright/responsive/` 保存 36 张矩阵截图、4 张长边池／短 Call 截图和 `results.json`。2026-11-06 7 类 CSS 视口共 18 桌配置、另 4 个边界桌通过，控制台和运行时错误为零；类型检查及前／后端构建通过。截图本地留存，不把生成产物全量提交。真实移动浏览器工具栏／安全区及触控硬件未验收。

- #4 回归：`npx tsx tests/zeroChips.adapter.test.ts`（7 组）和 `npx tsx tests/zeroChips.ws.test.ts`（8 组）。2026-11-06 通过显式零初始化、连续零码座位、同一座位输光、多人与双人转换、翻前／翻后顺序、房主输光后留座及管理、多人输光、不足两人／全零拒绝、重复开手与完整结算保留、名单变化不补码和已开桌拒绝新人；固定随机源仅在测试中暂替，不提供远端测试筹码入口。类型检查和前／后端构建通过，页面与真机验收仍待 #6。

- #4 与 #5 集成复核：2026-11-06 合并后再次通过类型检查、#4 的 7／8 组回归，以及 `npm run check:responsive` 全部矩阵与补充场景，结果 `errors: []`。375×667 联机结算截图已目视核对“下一手”和“返回大厅”均可见；零码终桌专用按钮流程与真机仍由 #6 补充。

## 3. 联机数据流（实际运行路径）
1. UI 连接 WebSocket -> 创建/加入房间
2. 房主开始游戏 -> 服务器创建 `GameStateManager`
3. 服务器推送 `game_state` -> UI 渲染
4. 玩家动作 -> `player_action` -> 服务器校验与执行
5. 服务器驱动回合推进与 AI 行动
6. Showdown 由服务器结算并广播

## 4. 规则与动作语义（项目约定，详见规则文档）
- 规则单一事实来源：`docs/德州扑克流程与行为逻辑规范.md`
- `raise` 统一使用增量语义 `raiseSize`，若 UI/AI 使用 `totalTo` 必须转换。
- 最小加注基于 `lastRaiseSize` 与 `minRaiseTotal`，禁止用 `currentBet * 2` 代替。
- All-in 玩家不再进入行动队列，不阻塞下注轮结束。
- `Controls` 文案必须区分 `Check` 与 `Call`。

## 5. 在线测试与启动方式
### 5.1 联机发布（推荐）
- 一键：`npm run online:publish`
- 分步：`npm run build` -> `npm run server:build` -> `npm run start`

### 5.2 联机测试（推荐）
- 一键：`npm run online:test`
- 分步：`npm run server:dev` -> `npm run dev:online`
- 说明：测试/发布前可执行 `npm run clean:ports` 清理 `3000/5173` 端口占用。

### 5.3 单机开发（本地自玩）
- `npm run dev:solo`（仅前端，使用 `SimpleGameAdapter`）
- 由 `VITE_GAME_MODE=solo` 进入单机模式

### 5.4 真人三人测试流程
1. 启动服务器后，三名真人用浏览器访问同一地址。
2. 房主创建房间后，复制房间页显示的房间号分享给其他人。
3. 其他玩家输入“加入房间号”并加入同一房间。
4. 房主设置人数与机器人数量，开始游戏。
5. 完成一轮完整流程：翻前 -> 翻牌 -> 转牌 -> 河牌 -> 结算。
6. 至少覆盖一次加注、一次弃牌、一次全下场景。

### 5.5 验收点
- 只有当前玩家可操作，非当前玩家按钮禁用。
- 加注最小值正确，All-in 不重新开放行动。
- 结算在剩余 1 人时提前触发，不再继续发牌。

## 6. 文档索引与去重（减少重复写入）
- 按任务选读与文档状态：`docs/README.md`
- 协作流程：`AI_DEV_RULES.md`；工程技能配置：`docs/agents/`
- 术语：根目录 `GLOSSARY.md`；正式架构决策：`docs/adr/`
- 总览与阶段：`docs/项目结构与阶段梳理_AI.md`
- 规则单一事实来源：`docs/德州扑克流程与行为逻辑规范.md`
- AI 架构概览：`docs/bot模型优化/poker ai.md`
- AI 路线与阶段：`docs/bot模型优化/AI优化套餐计划.md`
- 联机部署：`docs/联机对战部署指南.md`
- BUG 记录：`docs/迁移后存在的BUG列表.md`
- 综合回归与用户试玩：`docs/综合回归与真机试玩_2026-11-06.md`
- 历史归档：`docs/旧日志/`、`docs/迁移计划/`

## 7. 下一步计划（短列表）

2026-11-05 补充：用户确定先完善下面这些游戏内容，再细化安卓 APK＋局域网＋浏览器加入架构。详见 [迁移规划](android-apk/texas-poker-apk-lan-plan-2026-11-05.md) 与 [术语表](../GLOSSARY.md)。规划已迁入本项目；工程技能初始化已完成，APK 架构尚未定稿、未发布工单、未开始 APK 实现。后续先验证关键技术，再按 to-tickets 拆可验收任务。原有功能记录未在此次文档治理中重新测试。

1. Bot AI 规则对齐与下注尺度调优。
2. 回归逐槽位档位选择及单机 `botProfiles`、联机 `botProfiles` 配置链路，再明确是否需要进一步的难度设计；`aiConfig` 保留兼容用途。本轮已补充单机混合槽位、联机逐槽位映射与开局锁定测试。
3. 联机真人回归测试与跨设备稳定性验证。
4. 低优先优化：UI 渲染性能与动画体验。

## 8. 维护约定（重要）
- 改动规则或动作语义时：先改 `docs/德州扑克流程与行为逻辑规范.md`，再改代码。
- 每次合并关键逻辑后：必须更新本文件的“当前在做什么”。

## 9. 本次问题复盘（Lesson Learned，2026-03-17）
### 9.1 现象
- 联机测试/联机发布可启动，但大厅长期显示“连接中...”，无法创建/加入房间。
- 发布链路间歇出现 `EADDRINUSE :::3000`。

### 9.2 根因
- 前端 `IntegratedPokerGame` 的 WebSocket 生命周期与消息分发逻辑在改动中缺失，导致连接状态无法从 `connecting` 切到 `connected`。
- 创建/加入房间动作未做连接状态守卫，用户点击后无反馈。
- 本机存在残留 `node` 进程占用 `3000`，导致发布启动冲突。
- 开发命令在不同终端下环境变量行为不一致，放大了定位成本。

### 9.3 已落地改进
- 恢复 WebSocket `onopen/onmessage/onerror/onclose` 处理与动作发送函数。
- 创建/加入房间前增加连接状态检查与错误提示。
- 新增并统一使用：`online:test`、`online:publish`、`clean:port3000`、`clean:ports`。
- 启动说明明确标注：`start` / `server:dev` / `dev:online` 为常驻进程，不会自动退出。

### 9.4 协作提示词改进建议
- 先给“复现闭环”再给“修复目标”：环境、执行命令、实际现象、预期现象、最近改动。
- 明确约束：是否允许修改脚本、是否允许新增排障脚本、是否只做静态修复不长测。
- 要求固定输出：根因、修改点、回归步骤、未覆盖风险。

### 9.5 Skill 建议
- 暂不建议新建独立 Skill。先在现有流程中固化“联机故障排查清单”（端口占用、WS 握手、脚本差异、前端连接状态机）。
- 当同类问题复发 >= 3 次，再沉淀为专用 Skill（收益更高）。

## 2026-11-26：安卓首版交互改进

- [#45](https://github.com/Aiden-J112/Texas_poker/issues/45) 和 [#52](https://github.com/Aiden-J112/Texas_poker/issues/52)：移除横屏提示，手机触屏使用紧凑布局。双指缩放同一块牌桌与操作区，缩放与旋转不重新挂载牌局。
- [#53](https://github.com/Aiden-J112/Texas_poker/issues/53)：APK 按入口直接显示对应表单。搜房选择结果后连接指定房主并入座，有匹配凭据时恢复原座位。
- [#54](https://github.com/Aiden-J112/Texas_poker/issues/54)：新桌、新增和联机请求缺省的电脑档位统一采用 Talibus+；对手记忆默认关闭。（#57 后该缺省档位改名为 Xhigh，记忆并入 Max，见上方条目。）
- [#55](https://github.com/Aiden-J112/Texas_poker/issues/55)：单机与联机从裁决后的公开行动识别实际筹码投入，从对应座位飞向底池并播放本地音效。联机首次同步只建立基线。2026-11-27 按用户试听结论换成陶瓷材质音色，并按下注额分级：一次投入按大盲倍数选 1–5 击的音效，规则在 `src/app/components/poker/chipSoundTier.ts`（1 BB→1 击、等比切分、20 BB→5 击）；`npm run check:chip-sound` 验证真实页面里 1 大盲跟注落第 1 档、All-in 995 筹码落第 5 档，以及音频不可用时仍能打牌。
- [#56](https://github.com/Aiden-J112/Texas_poker/issues/56)：房主二维码与「复制链接」改为邀请链接 `/?room=<房间号>`，浏览器打开即入座。生成、解析与失败文案在 `src/app/online/invite.ts`（纯函数，`tests/inviteLink.test.ts` 覆盖），读写地址栏在 `src/app/online/inviteLocation.ts`，`share.ts` 只做二维码渲染与剪贴板。入座仍走 `join_room`／`resume_session`，服务端协议与房间校验未改；邀请不携带重连凭据。入座后清掉地址栏参数，刷新按本机会话回原座位；失败时保留房间号并提示「可以手动输入房间号加入，或向房主索取新邀请链接」。`npm run check:invite-join` 覆盖直入、刷新与重复打开回座、房间不存在／已满／已开局三类提示，以及普通房主地址仍手动输号加入。2026-11-28 复审补修「同一设备三个标签页依次打开同一邀请会新占座位」（玩家 ID 2 → 2 → 5），详见 [BUG 记录](迁移后存在的BUG列表.md#同设备多标签页重复入座p22026-11-28-复审修复)。
- [#57](https://github.com/Aiden-J112/Texas_poker/issues/57)：档位改为 Low / Medium / High / Xhigh / Max 五档并把对手记忆并入 Max。`aiProfiles.ts` 的 `BotTier`、`BOT_TIER_ORDER`、`normalizeBotTier`（含旧 ID 与旧 `memorySeats` 别名）、`getSuggestionTier`、`tierUsesModel`、`tierHasSearch` 是唯一档位来源；`memorySeatPolicy.ts` 只剩 `isMemoryTier` 与 `memorySearchContext`。适配器与 Hub 都按档位派生记忆，不再接收逐座位开关。AI 建议新增 Xhigh 只读搜索分支（`AIDecisionService.decideSuggestionAction` 的 `withSearch`），建议面板显示档位与「最多约 6 秒」等待提示。决策记录来源改为实现中立表述，座位不再显示记忆徽标。旧客户端送来的旧 ID 与旧开关在输入侧解析，输出只出新 ID；历史报告与 ADR 正文未回改。决定与代价见 [ADR 0006](adr/0006-bot-tier-rename.md)，新旧名对照见 [术语表](../GLOSSARY.md#档位新旧名对照)。

真机待验：K Pad 与安卓手机横竖屏双指缩放、重置和控制区可达性，APK 搜房间号后的实际入座，单机与联机筹码动作的实际听感。Talibus+ 用 K Pad 多电脑桌分别记录单次电脑行动耗时和轮回到真人的总等待。

## 安卓首版重连与建议补充复验

- [#56](https://github.com/Aiden-J112/Texas_poker/issues/56)：Hub 在客户端确认保存新凭据前保留断线恢复窗口，WebSocket 回归覆盖回执丢失。真机扫码与断外网待 #51。
- [#57](https://github.com/Aiden-J112/Texas_poker/issues/57)：建议收到推理结果后按单调时钟复核截止时间，迟到结果走规则回退。决策档位与 Bot 预算沿用现有约定。
