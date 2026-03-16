# 项目结构与阶段梳理（AI 维护版，2026-03-16）

> 版本：v2.4
> 更新日期：2026-03-16
> 目标：在一次对话内让新进入的协作者快速理解“现在做什么、哪里改、要注意什么”。
> 约定：本文件是当前状态与开发注意事项的“单点来源”，提交重要改动后要同步更新。

## 1. 当前在做什么（摘要）
- 主线目标：稳定下注规则与回合推进，保证行为与德州扑克规则一致。
- 当前重点：AI 调优与难度选择（规则一致性、下注尺度、合法动作兜底）。
- 已完成：联机权威服务器 + 大厅接入，前端以 WebSocket 推送状态为准。
- 近期新增：单机模式入口与开发脚本；联机开发与联机发布指令已区分（见第 5 节）。
- 近期修复：联机结算后卡死（结算层残留）与非自己玩家手牌背面显示。
- 修复：结算弹层残留导致新手牌看似“开局即结算”（单机/联机）。

## 2. 项目结构速览（关键文件）
- UI 主入口：`src/app/App.tsx` -> `IntegratedPokerGame`
- UI 主界面：`src/app/components/poker/IntegratedPokerGame.tsx`
- 单机入口：`src/app/components/poker/SoloPokerGame.tsx`
- 控制面板：`src/app/components/poker/Controls.tsx`
- 联机服务器入口：`server/index.ts`
- 核心规则与状态机：`src/app/services/GameStateManager.ts`
- 适配层（离线参考）：`src/app/adapters/SimpleGameAdapter.ts`
- AI 入口：`src/app/ai/engine/AIDecisionService.ts`
- AI 策略与采样：`src/app/ai/engine/strategyEngine.ts`, `actionSampler.ts`
- 类型定义：`src/app/types/gameTypes.ts`
- 联机部署：`docs/联机对战部署指南.md`
- 测试：`src/app/__tests__/GameStateManager.test.ts`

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
### 5.1 联机发布（局域网/公网）
- `npm run build`
- `npm run server:build`
- `npm run start`

### 5.2 联机开发（热更新）
- 先启动服务端：`npm run server:dev`
- 再启动前端：`npm run dev:online`
- `dev:online` 会设置 `VITE_WS_URL=ws://localhost:3000/ws`

### 5.3 单机开发（本地自玩）
- `npm run dev:solo`（仅前端，使用 `SimpleGameAdapter`）
- 由 `VITE_GAME_MODE=solo` 进入单机模式

### 5.4 真人三人测试流程
 1. 启动服务器后，三名真人用浏览器访问同一地址。
 2. 分别输入昵称，加入同一房间。
 3. 房主设置人数与机器人数量，开始游戏。
 4. 完成一轮完整流程：翻前 -> 翻牌 -> 转牌 -> 河牌 -> 结算。
 5. 至少覆盖一次加注、一次弃牌、一次全下场景。

### 5.5 验收点
- 只有当前玩家可操作，非当前玩家按钮禁用。
- 加注最小值正确，All-in 不重新开放行动。
- 结算在剩余 1 人时提前触发，不再继续发牌。

## 6. 文档索引与去重（减少重复写入）
- 总览与阶段：`docs/项目结构与阶段梳理_AI.md`
- 规则单一事实来源：`docs/德州扑克流程与行为逻辑规范.md`
- AI 架构概览：`docs/poker ai.md`
- AI 路线与阶段：`docs/AI优化套餐计划.md`
- 联机部署：`docs/联机对战部署指南.md`
- BUG 记录：`docs/迁移后存在的BUG列表.md`
- 历史归档：`docs/旧日志/`、`docs/迁移计划/`

## 7. 下一步计划（短列表）
1. Bot AI 规则对齐与下注尺度调优。
2. AI 难度选择接入 `configurePlayers.aiConfig`。
3. 联机真人回归测试与跨设备稳定性验证。
4. 低优先优化：UI 渲染性能与动画体验。

## 8. 维护约定（重要）
- 改动规则或动作语义时：先改 `docs/德州扑克流程与行为逻辑规范.md`，再改代码。
- 每次合并关键逻辑后：必须更新本文件的“当前在做什么”。





