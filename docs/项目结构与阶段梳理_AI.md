# 项目结构与阶段梳理（AI 维护版，2026-03-12）

> 版本：v2.0
> 更新日期：2026-03-12
> 目标：在一次对话内让新进入的协作者快速理解“现在做什么、哪里改、要注意什么”。
> 约定：本文件是当前状态与开发注意事项的“单点来源”，提交重要改动后要同步更新。

## 1. 当前在做什么（摘要）
- 主线目标：稳定下注规则与回合推进，保证行为与德州扑克规则一致。
- 当前重点：
  - 加注最小金额与参数语义不一致（已在 `docs/德州扑克流程与行为逻辑规范.md` 标注为偏差）。
  - 需要统一 `raise` 的参数语义（增量 `raiseSize` vs 总额 `totalTo`），并同步 UI 与 AI。
- 最新进展：
  - 已新增开局人数与机器人设置面板（2-6 人）。
  - 支持自动填充机器人或手动选择机器人数量；空位仅作 UI 占位，预留未来联机真人加入。
  - `SimpleGameAdapter` 支持 `configurePlayers` 动态初始化人类与机器人玩家，并保持当前设置用于“再玩一局”。
  - 修复小盲翻前无法加注的问题，最小加注校验与 `lastRaiseSize` 更新已对齐规则。
  - 翻前加注面板新增 `3BB` 快捷按钮，AI 在翻前加注时优先采用 `3BB` 尺度（若满足最小加注）。
- 下一步计划：
  - 调整 Bot AI 决策（行动概率/下注尺度/最小加注规则对齐）。
  - 加入 AI 难度选择，并接入 `configurePlayers` 的 `aiConfig` 参数。

## 2. 项目结构速览（关键文件）
- UI 主入口：`src/app/App.tsx` -> `IntegratedPokerGame`
- UI 主界面：`src/app/components/poker/IntegratedPokerGame.tsx`
- 控制面板：`src/app/components/poker/Controls.tsx`
- 核心规则与状态机：`src/app/services/GameStateManager.ts`
- 适配层（状态 -> UI）：`src/app/adapters/SimpleGameAdapter.ts`
- AI 入口：`src/app/ai/engine/AIDecisionService.ts`
- AI 采样/策略：`src/app/ai/engine/actionSampler.ts`, `strategyEngine.ts`
- 类型定义：`src/app/types/gameTypes.ts`
- 测试：`src/app/__tests__/GameStateManager.test.ts`

## 3. 数据流与回合推进（实际运行路径）
1. UI 点击开始 -> `SimpleGameAdapter.startGame()`
2. `GameStateManager.startGame()` 初始化新手牌：
   - 轮转庄家、盲注、发手牌、设置 `currentBet = bigBlind`
3. `SimpleGameAdapter` 监听状态快照并渲染 UI
4. 玩家动作 -> `SimpleGameAdapter.playerAction()` -> `GameStateManager` 执行动作
5. 每次动作后：
   - 若仅剩 1 人在局 -> 进入 showdown
   - 若下注轮完成 -> 进入下个街
   - 否则切换到下一位玩家

## 4. 下注与加注语义（项目约定）
- `callAmount = currentBet - player.chipsInPot`
- `raise` 必须明确参数语义：
  - 推荐：`raiseSize`（补齐后的增量）
  - 若 UI/AI 使用 `totalTo`（总下注额），必须转换：`raiseSize = totalTo - callAmount`
- 最小加注规则：
  - 需要维护 `lastRaiseSize`
  - 最小总下注额：`minRaiseTotal = currentBet + lastRaiseSize`
  - 不足最小加注的 All-in 不重新开放行动

## 5. 当前已确认的问题与注意事项
- 加注规则已统一为 `raiseSize` 增量语义：
  - 最小加注总额：`minRaiseTotal = currentBet + lastRaiseSize`
  - 校验必须基于“总下注额”（对小盲等已投入盲注同样有效）
  - UI/AI 不再使用 `currentBet * 2` 作为最小值
- 行动合法性必须严格使用 `validActions`：
  - `amountToCall > 0` 才能 Call
  - `amountToCall = 0` 才能 Check
- All-in 玩家：
  - 不再进入行动队列
  - 不阻塞下注轮结束

## 6. Bot AI 相关（将要调整）
- 入口：`AIDecisionService.decideAction()`
- 当前最小加注：部分逻辑仍使用 `currentBet * 2`
- 调整方向：
  - 对齐 `lastRaiseSize` 与 `minRaiseTotal`
  - 下注尺度改为更稳定的 `pot` 或 `bb` 比例
  - 合法动作校验与 fallback 路径保持保守（尽量 check/call）

## 7. 测试与验证要点
- `GameStateManager` 关键路径：
  - 盲注、call/check/raise
  - 加注后重置 `hasActed`
  - 回合结束判定（含 All-in）
- 新增或修改下注规则时，必须补充：
  - “首轮加注”与“非首轮加注”最小值用例
  - `raiseSize` 与 `totalTo` 转换用例

## 8. 即将开展的功能清单
1. Bot AI 调优
   - 规则对齐 + 行为更接近真实玩家
2. AI 难度选择
   - UI：开始游戏前选择难度
   - 逻辑：通过 configurePlayers 传入 iConfig
## 9. 维护约定（重要）
- 改动规则或动作语义时：先改 `docs/德州扑克流程与行为逻辑规范.md`，再改代码。
- 每次合并关键逻辑后：必须更新本文件的“当前在做什么”与“已确认问题”。




