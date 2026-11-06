# 项目结构与阶段梳理（AI 维护版）

> 版本：v2.9
> 更新日期：2026-11-06（补充 #2 All-in 回应、#3 短码加注权限与 #5 响应式浏览器验证；旧功能保留原验收日期）
> 目标：在一次对话内让新进入的协作者快速理解“现在做什么、哪里改、要注意什么”。
> 约定：本文件是当前状态与开发注意事项的“单点来源”，提交重要改动后要同步更新。

## 1. 当前在做什么（摘要）
- 2026-11-06 #5：牌桌滚动区与操作信息区按视口重排；共享 CSS 保留顺时针座位映射，手牌、当前行动者和合法操作持续可辨认。AI 建议默认收起，可内部滚动和关闭；结算／长名称／多边池可逐项访问。真实 Chrome 从两种模式大厅操作，375×667 与 667×375 的两人／六人桌行动和结算共 16 项检查通过，其他 5 类视口两模式代表组合共 20 项检查通过；同手旋转保持手牌、余额、行动者及 WebSocket 连接，真实加入、短额 All-in Call、增量上限／All In 载荷及多边池另有回归。安卓／iOS 真机与真人联机尚未验收。
- 2026-11-06 #3：按每玩家最近完成行动的下注额／完整幅度独立计算加注权，短码不降低 `lastRaiseSize`，累计达到门槛才重新开放；翻后首次不足 BB 下注及下一街重置已覆盖。两页 Controls 接入权威合法动作，修正增量上限、All-in 载荷和不足额 Call 实际投入；simple／jax 的建议动作及显示动作集同步合法集。规则引擎、单机公开入口和真实 WebSocket 回归通过；真实页面点击验证随 #5，真机验收未执行。
- 2026-11-06 #2：修复仅剩一名有筹码玩家仍欠跟注时提前推进；单机／联机等待其跟注或弃牌，无需回应时自动补牌。阶段等待拒绝重复动作，无有筹码对手时禁止加注。本票引擎、单机适配器和真实 localhost WebSocket 回归通过；手机／真人联机验收仍待执行，操作区合法按钮随 #3 合并验收。
- 主线目标：稳定下注规则与回合推进，保证行为与德州扑克规则一致。
- 当前重点：已有 simple／jax 档位的体验核对、AI 调优与回归（规则一致性、下注尺度、合法动作兜底）。
- 2026-11-05 流程初始化完成：GitHub Issues、五个默认 triage 标签、`docs/agents/` 配置、根目录术语表及 ADR 目录已建立；原开发规则已适配本项目。新任务与旧 BUG／历史资料的维护边界见 [文档索引](README.md)。尚未拆票或开始 APK 开发。
- 已完成：联机权威服务器 + 大厅接入，前端以 WebSocket 推送状态为准。
- 近期新增：联机测试/联机发布一键命令与端口清理脚本（见第 5 节）。
- 近期修复：联机结算后卡死（结算层残留）与非自己玩家手牌背面显示。
- 修复：结算弹层残留导致新手牌看似“开局即结算”（单机/联机）。
- 修复：再次开局时筹码被重置、赢家未保留上局底池（单机/联机）。
- 修复：联机大厅长期“连接中”、无法创建/加入房间。
- 修复：Showdown 单一牌力赢家误报 `Split Pot`（区分争夺底池赢家与返还筹码）。
- 新增：单机 AI 建议面板支持三层解释信息（风格参数/局面信号/策略输出），建议引擎跟随当前 Bot 档位（simple/jax）。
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
- AI 策略与采样：`src/app/ai/engine/strategyEngine.ts`, `actionSampler.ts`
- 类型定义：`src/app/types/gameTypes.ts`
- 联机部署：`docs/联机对战部署指南.md`
- 测试：`src/app/__tests__/GameStateManager.test.ts`
- #2 回归：`npx tsx src/app/__tests__/GameStateManager.allIn.test.ts`、`npx tsx src/app/__tests__/SimpleGameAdapter.allIn.test.ts`、`npx tsx tests/allIn.ws.test.ts`。2026-11-06 通过足额／不足额跟注、未跟注返还、弃牌、无人可行动、多人继续下注、重复／非法输入与联机手牌隐私；另通过 `npx tsc --noEmit`、前端构建、服务端构建（实际使用根目录已装工具的 Node CLI 等价执行）。
- #3 回归：`npx tsx src/app/__tests__/GameStateManager.raiseRights.test.ts`（12 场景）、`npx tsx tests/raiseRights.adapter.test.ts`（5 场景，含 simple／jax）和 `npx tsx tests/raiseRights.ws.test.ts`（4 场景）。2026-11-06 通过短码越权加注拒绝且余额不变、未行动者完整加注重开、累计 189／190 边界、翻后首注 6 时最小完整总额 16、独立玩家基准、下一街边池和非法数值不改状态；合并 #2 后其三组回归也通过，类型检查和前／后端构建通过。本机 WebSocket 在沙箱内被 EACCES 拒绝，授权的隔离外重跑通过。
- #5 回归：`npm run check:responsive` 一次启动本地单机／联机 Vite 与真实 WebSocket 服务；本地构造差异筹码，无生产调试端点。`scripts/check-responsive.mjs` 检查视口边界、中心点击命中、主要目标至少 44×44、真实动作与结算；`output/playwright/responsive/` 保存 36 张矩阵截图、4 张长边池／短 Call 截图和 `results.json`。2026-11-06 7 类 CSS 视口共 18 桌配置、另 4 个边界桌通过，控制台和运行时错误为零；类型检查及前／后端构建通过。截图本地留存，不把生成产物全量提交。真实移动浏览器工具栏／安全区及触控硬件未验收。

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
- AI 架构概览：`docs/poker ai.md`
- AI 路线与阶段：`docs/AI优化套餐计划.md`
- 联机部署：`docs/联机对战部署指南.md`
- BUG 记录：`docs/迁移后存在的BUG列表.md`
- 历史归档：`docs/旧日志/`、`docs/迁移计划/`

## 7. 下一步计划（短列表）

2026-11-05 补充：用户确定先完善下面这些游戏内容，再细化安卓 APK＋局域网＋浏览器加入架构。详见 [迁移规划](android-apk/texas-poker-apk-lan-plan-2026-11-05.md) 与 [术语表](../GLOSSARY.md)。规划已迁入本项目；工程技能初始化已完成，APK 架构尚未定稿、未发布工单、未开始 APK 实现。后续先验证关键技术，再按 to-tickets 拆可验收任务。原有功能记录未在此次文档治理中重新测试。

1. Bot AI 规则对齐与下注尺度调优。
2. 回归既有 simple／jax 档位选择及单机 `botProfileId`、联机 `botProfile` 配置链路，再明确是否需要进一步的难度设计；`aiConfig` 保留兼容用途。本轮已静态核对 UI、适配层和服务端接线，未运行对局验证。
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
