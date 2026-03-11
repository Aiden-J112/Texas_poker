# 德州扑克 AI 架构设计

## 1. 整体架构概览

当前德州扑克 AI 系统采用模块化、分层架构设计，主要由以下核心模块组成：

```
poker_ai/
├── PokerAI.ts           # AI 管理器（核心入口）
├── config.ts            # 配置系统
├── game/
│   ├── game_state.ts    # 游戏状态管理
│   ├── strategy_engine.ts # 策略引擎
│   └── action_sampler.ts # 动作采样器
├── hand_evaluation/
│   ├── equity_calculator.ts # 胜率计算器
│   └── hand_evaluator.ts    # 手牌评估器
├── board_analysis/
│   └── board_analyzer.ts    # 牌面分析器
├── strategy/
│   ├── abstractions.ts      # 抽象状态
│   ├── buckets.ts           # 手牌桶分类
│   └── style_profile.ts     # AI 风格配置
└── utils/
    ├── monte_carlo.ts       # 蒙特卡洛模拟
    └── pot_odds.ts          # 底池赔率计算
```

## 2. 核心组件

### 2.1 AIManager（PokerAI.ts）

**职责**：作为 AI 系统的核心入口，整合所有模块，协调各组件工作。

**主要功能**：
- 选择 AI 动作
- 计算决策置信度
- 生成决策理由
- 管理 AI 配置
- 支持难度设置

**关键方法**：
- `chooseAction(player, gameState)`: 为 AI 玩家选择动作
- `getDifficulty()`: 获取当前 AI 难度
- `setDifficulty(difficulty)`: 设置 AI 难度

### 2.2 EquityCalculator（hand_evaluation/equity_calculator.ts）

**职责**：实现完整的 Monte Carlo 胜率计算器，支持多对手和无重复牌的真实 deck 模拟。

**主要功能**：
- 构建排除已知牌的真实牌堆
- 模拟多对手场景
- 计算胜率、平局率、输掉率和 equity
- 提供 pot odds 计算

**关键方法**：
- `calculateEquity(holeCards, communityCards, opponents)`: 计算手牌胜率
- `buildDeckExcluding(excluded)`: 构建排除已知牌的牌堆
- `drawRandomCards(deck, count)`: 从牌堆中抽取随机牌

### 2.3 StrategyEngine（game/strategy_engine.ts）

**职责**：基于抽象状态和风格配置生成策略决策。

**主要功能**：
- 构建抽象状态
- 计算策略分布
- 生成动作决策
- 整合风格配置

**关键方法**：
- `generateDecision(player, gameState)`: 生成策略决策
- `computeStrategyDistribution(state, validActions)`: 计算策略分布
- `sampleAction(distribution, callAmount, gameState)`: 采样动作

### 2.4 ActionSampler（game/action_sampler.ts）

**职责**：根据概率分布采样动作，增加随机性，避免机械决策。

**主要功能**：
- 生成动作概率分布
- 采样动作
- 计算动作金额

**关键方法**：
- `makeDecision(player, callAmount, minRaise, validActions)`: 生成最终决策
- `sampleAction(probabilities)`: 从概率分布中采样动作

### 2.5 GameStateManager（game/game_state.ts）

**职责**：管理游戏状态，提供状态更新和查询方法。

**主要功能**：
- 保存和管理游戏状态
- 提供状态查询方法
- 更新游戏状态
- 计算有效动作

**关键方法**：
- `getState()`: 获取当前游戏状态
- `updateState(newState)`: 更新游戏状态
- `getValidActions(player)`: 获取有效动作

## 3. 抽象层设计

### 3.1 AbstractState（strategy/abstractions.ts）

**职责**：定义包含关键信息的抽象状态，为策略引擎提供高层级决策依据。

**核心属性**：
- `equity`: 手牌胜率
- `potOdds`: 底池赔率
- `spr`: 堆栈与底池比
- `stage`: 游戏阶段
- `position`: 玩家位置

**关键函数**：
- `buildAbstractState(player, gameState, callAmount, equityCalculator)`: 构建抽象状态

### 3.2 手牌桶分类（strategy/buckets.ts）

**职责**：基于 equity 对牌力进行分类，为策略引擎提供简洁的牌力评估。

**分类**：
- `strong`: 强牌（equity > 0.7）
- `medium`: 中等牌（0.4 < equity ≤ 0.7）
- `weak`: 弱牌（equity ≤ 0.4）

**关键函数**：
- `getHandBucket(equity)`: 根据 equity 获取手牌桶

## 4. 风格层设计

### 4.1 AIStyleProfile（strategy/style_profile.ts）

**职责**：定义 AI 风格配置，为不同风格的 AI 提供统一接口。

**核心属性**：
- `aggression`: 攻击性指数（强牌下注频率）
- `bluffRate`: 诈唬率（弱牌诈唬频率）
- `semiBluffRate`: 半诈唬率（中等牌半诈唬频率）
- `looseFactor`: 松散因子（容忍 -EV call 的程度）
- `betSizing`: 下注尺寸（底池比例）

**预定义风格**：
- `TightAggressive`: 紧凶风格
- `LooseAggressive`: 松凶风格

## 5. 配置系统

### 5.1 AIConfig（config.ts）

**职责**：定义 AI 配置参数，支持不同难度的 AI。

**配置类别**：
- AI 风格参数（aggression, bluffRate, tightness）
- 游戏配置参数（minBet, bigBlind, smallBlind）
- 策略参数（callThreshold, raiseThreshold, foldThreshold）
- 模拟参数（monteCarloSamples）

**预定义配置**：
- `defaultConfig`: 默认配置（初级 AI）
- `mediumConfig`: 中级 AI 配置
- `advancedConfig`: 高级 AI 配置

## 6. 工作流程

### 6.1 AI 决策流程

1. **状态分析**：AIManager 接收玩家状态和游戏状态
2. **牌面分析**：BoardAnalyzer 分析公共牌
3. **手牌评估**：HandEvaluator 评估手牌强度
4. **胜率计算**：EquityCalculator 计算手牌胜率
5. **抽象状态构建**：构建包含关键信息的抽象状态
6. **策略生成**：StrategyEngine 根据抽象状态和风格生成策略
7. **动作采样**：ActionSampler 采样最终动作
8. **决策整合**：整合决策结果，计算置信度，生成决策理由
9. **返回决策**：返回最终的 AI 决策

### 6.2 风格应用流程

1. **风格选择**：创建 StrategyEngine 时指定 AI 风格
2. **参数应用**：策略引擎根据风格参数调整决策行为
3. **概率调整**：根据风格调整各动作的概率分布
4. **下注调整**：根据风格调整下注尺寸

### 6.3 当前实现的打牌逻辑（代码现状）

以下总结基于 `src/app/ai` 现有实现：

1. **入口流程**：`SimpleGameAdapter.runBotAction` → `AIDecisionService.decideAction` → `AIStateMapper.mapSnapshot` → `AIManager.chooseAction`。
2. **信息可见性**：AI 仅保留自身手牌，其它玩家（含人类玩家）手牌在 AI 视图中为空；公共牌完全可见。
3. **关键评估**：
   - `BoardAnalyzer` 计算牌面湿润度、听牌潜力与 `potential`。
   - `HandEvaluator` 给出简化版的手牌强度 `strength`（当前为占位逻辑）。
   - `EquityCalculator` 用 Monte Carlo 估算胜率（对手数 = `activePlayers - 1`）。
4. **抽象状态**：`buildAbstractState` 生成 `equity / potOdds / SPR / stage / position / boardTexture / 听牌标记`。
   - `stage` 映射：`betting -> preflop`。
   - `position` 目前仅以 `BTN` 视为 `IP`，其余为 `OOP`。
5. **动作集合**：策略层只会生成 `call/fold` 或 `check`，并在可下注时追加 `bet`；不直接生成 `raise`。
6. **策略分布**：
   - 若 `equity <= potOdds`：按 `looseFactor` 分配 `fold/call`。
   - 否则按牌力桶（`nuts/strongMade/mediumMade/draw/weak/air`）与风格参数（`aggression/bluffRate/semiBluffRate/looseFactor`）生成概率分布。
7. **动作采样**：按概率加权随机选择动作。
8. **下注尺寸**：`bet` 金额 = `floor(pot * betSizing)`。
9. **动作归一化**：`AIDecisionService` 把 `bet/raise` 归一成合法 `raise` 区间（`minRaise..maxRaise`），并在不合法时回退为 `call/check/fold`。
10. **置信度与理由**：以 `handStrength / winRate / boardPotential` 的均值作为置信度；理由文本基于这些指标生成。
11. **注意**：`ActionSampler` 目前未参与最终决策，`AIManager` 实际使用 `StrategyEngine` 的动作结果作为最终动作来源。

## 7. 技术亮点

1. **真实 deck 模拟**：EquityCalculator 会构建排除已知牌的完整牌堆，确保模拟过程中不会出现重复的牌，更接近真实游戏。

2. **抽象状态设计**：通过构建包含关键信息的抽象状态，简化了策略引擎的决策过程，提高了代码的可维护性。

3. **风格系统**：实现了基于配置的风格系统，支持不同风格的 AI，为游戏增加了多样性。

4. **概率策略**：策略引擎使用概率分布来生成决策，而不是确定性规则，使得 AI 行为更加自然。

5. **模块化设计**：各个组件职责明确，接口清晰，便于扩展和维护。

6. **配置灵活**：支持通过配置文件调整 AI 行为，便于测试不同策略和难度。

7. **性能优化**：EquityCalculator 使用 Monte Carlo 模拟，在保证准确性的同时，通过合理的模拟次数平衡了性能。

## 8. 未来扩展方向

1. **对手建模**：添加对手建模功能，根据对手历史行为调整策略。

2. **自适应学习**：实现自适应学习能力，让 AI 能够从游戏中学习。

3. **更多风格**：添加更多的 AI 风格，例如 Passive、Manipulative 等。

4. **高级策略**：实现更复杂的策略，例如位置优势、牌面纹理分析等。

5. **多桌支持**：扩展系统以支持多桌游戏。

6. **可视化工具**：添加 AI 决策过程的可视化工具，便于调试和理解。

7. **性能优化**：进一步优化模拟算法，提高 AI 决策速度。

## 9. 总结

当前德州扑克 AI 系统采用模块化、分层架构设计，实现了真实 deck 模拟、抽象状态构建、风格系统和概率策略等核心功能。系统支持不同风格和难度的 AI，能够根据游戏状态生成合理的决策。

通过抽象层和风格层的设计，系统具有良好的可扩展性和可维护性，为未来的功能扩展和性能优化奠定了坚实的基础。
