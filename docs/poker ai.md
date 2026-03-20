# 德州扑克 AI 架构概览（当前实现）

> 更新日期：2026-03-20  
> 用途：说明 AI 模块边界、策略档位、决策顺序与联机/单机接线，作为 AI 开发入口。

## 1. 入口与数据流
- 入口：`AIDecisionService.decideAction()`
- 状态映射：`AIStateMapper.mapSnapshot()`
- 决策主控：`AIManager.chooseAction()`
- 策略分布：`StrategyEngine.generateDecision()`
- 动作采样：`ActionSampler.makeDecision()`
- 输出：合法动作 + 加注额 + 建议洞察（风格/局面/策略），最终动作仍由 `GameStateManager` 校验

## 2. 档位体系（simple / jax）
### 2.1 Profile 注册
- 配置入口：`src/app/ai/config/aiProfiles.ts`
- 档位：`AIProfileId = 'simple' | 'jax'`
- 内容：`AIConfig + AIStyleProfile + AIStrategyRules`

### 2.2 档位定位
- `simple`：保留原基线行为，用作对照和低强度练习。
- `jax`：个人风格档位（紧凶、翻前范围控制、3BB 专项响应、翻后混合与出路门槛）。

## 3. 决策引擎（Jax 规则）
### 3.1 决策顺序（StrategyEngine）
1. 基础分布（equity vs potOdds + hand bucket）
2. 翻前位置硬过滤（premium / medium / speculative / trash）
3. 面对 3BB 开局专项响应
4. 翻后 `medium/draw` 混合策略（50/50）
5. 出路门槛（Outs Gate）失败时提高弃牌下限
6. 归一化并裁剪到合法动作集合

### 3.2 出路优先 + 复杂牌面校正
- 模块：`src/app/ai/strategy/outsAnalyzer.ts`
- 支持桶：`4 / 6 / 8 / 9 / 11 / 12 / 15`
- 命中率：
  - turn：`outs / unseen`
  - flop：`1 - C(unseen-outs,2)/C(unseen,2)`
- 复杂牌面判定：
  - `activePlayers >= 3`
  - 牌面成对/三条（脏出路风险）
  - 多重听牌且不在预设桶
- 复杂校正：
  - `corrected = hitRate + clamp(equity - hitRate, -0.12, +0.12)`
  - 仅在复杂牌面启用，保持“出路优先”的主导逻辑

### 3.3 下注尺度
- 采样器：`src/app/ai/engine/actionSampler.ts`
- 翻前保持 3BB 开池目标。
- `jax` 翻后主动下注/加注强制下限：`>= 0.5 * pot`（同时受最小加注与筹码上限约束）。

## 4. 胜率评估
- 模块：`src/app/ai/evaluation/equityCalculator.ts`
- Monte Carlo 对局比较改为 `pokersolver` 求解并比较 winners，替代旧的简化牌力比较。
- 目的：提高 `equity` 的可信度，减少“回报率计算风格偏差”。

## 5. 单机/联机接线
### 5.1 单机（SimpleGameAdapter + SoloPokerGame）
- `SimpleGameAdapter` 拆分两套服务：
  - `botDecisionService`：按 `botProfileId`（simple/jax）
  - `suggestionDecisionService`：与 `botDecisionService` 同档位（simple/jax 同步）
- `configurePlayers` 扩展：`botProfileId`（保留 `aiConfig` 兼容）
- `SoloPokerGame` 新增 Bot 策略下拉（简单/Jax），AI 建议窗口支持三层解释信息：
  - 风格参数：攻击性/诈唬率/半诈唬率/松动度/下注尺度（显示自适应值与偏移量）
  - 局面信号：权益/底池赔率/SPR/牌面湿度/手牌分类
  - 策略输出：合法动作概率分布 + 策略规则开关

### 5.2 联机（server + IntegratedPokerGame）
- 协议扩展：
  - `create_room` / `configure_room` 支持 `botProfile`
  - `room_state` / `game_state` 回传 `botProfile`
- 房主可在联机房间切换 Bot 档位（简单/Jax），`start_game` 时按房间配置初始化 AI。

## 6. 测试入口（本次新增）
- `src/app/__tests__/OutsAnalyzer.test.ts`
- `src/app/__tests__/StrategyEngine.jax.test.ts`
- `src/app/__tests__/SimpleGameAdapter.profile.test.ts`
- `src/app/__tests__/ActionSampler.test.ts`（补 Jax 半池下限用例）

## 7. 代码入口索引
- 服务入口：`src/app/ai/engine/AIDecisionService.ts`
- 管理器：`src/app/ai/engine/AIManager.ts`
- 策略引擎：`src/app/ai/engine/strategyEngine.ts`
- 动作采样：`src/app/ai/engine/actionSampler.ts`
- 出路分析：`src/app/ai/strategy/outsAnalyzer.ts`
- 档位配置：`src/app/ai/config/aiProfiles.ts`
- 单机接线：`src/app/adapters/SimpleGameAdapter.ts`
- 联机接线：`server/index.ts`
