# 德州扑克 AI 架构概览（当前实现）

> 更新日期：2026-03-15
> 用途：说明当前 AI 的模块边界与数据流，作为阅读代码入口。

## 1. 入口与数据流
- 入口：`AIDecisionService.decideAction()`
- 状态映射：`AIStateMapper.mapSnapshot()`
- 决策核心：`AIManager.chooseAction()`
- 输出：合法动作 + 下注金额（由服务端校验）

## 2. 主要模块
- `AIDecisionService`：AI 行为的统一入口与兜底。
- `AIManager`：组合评估与策略输出，负责最终动作。
- `StrategyEngine`：基于抽象状态生成动作分布。
- `ActionSampler`：按分布采样动作与下注尺度。
- `EquityCalculator` / `HandEvaluator` / `BoardAnalyzer`：胜率与牌面评估。
- `AIConfig` / `AIStyleProfile`：难度与风格参数。

## 3. 当前实现要点
- AI 仅可见自身手牌与公共牌，其他玩家手牌不可见。
- `ActionSampler` 与 `StrategyEngine` 仍有部分路径尚未完全统一。
- 部分下注尺度存在旧逻辑残留，需要对齐 `raiseSize` 与 `minRaiseTotal`。

## 4. 近期调优方向
- 统一 `raiseSize` 语义与最小加注校验。
- 下注尺度改为 `pot` / `bb` 比例。
- 将难度配置接入 `configurePlayers.aiConfig`。
- 以保守合法动作兜底（优先 check/call）。

## 5. 代码入口索引
- 入口：`src/app/ai/engine/AIDecisionService.ts`
- 状态映射：`src/app/ai/engine/AIStateMapper.ts`
- 策略与采样：`src/app/ai/engine/strategyEngine.ts`, `src/app/ai/engine/actionSampler.ts`
- 配置：`src/app/ai/config/AIConfig.ts`
