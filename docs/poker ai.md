# 德州扑克 AI 架构概览（当前实现）

> 更新日期：2026-11-09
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

## 8. Talibus 单机策略

运行 `npm run dev:solo`，打开终端给出的本机地址。在单机设置选择 6 座、5 个电脑玩家、Talibus，点击 **Start Game**。起始筹码为 1000、盲注为 5／10。结算后可点 **下一手**，当前行动者下方显示本桌模型动作和 Jax 回退次数。建议面板的策略档位显示 Jax。安装依赖后，启动和推理均使用本机资源。

- 规则引擎只记录成功提交的公开行动，按实际顺序保存街、行动者、实际投入及该街总投入，下一手重新记录。决策服务只读取行动者底牌、公共牌、公开座位与行动历史。编码保留上游最近 24 个行动槽。
- 浏览器 Worker 执行 ONNX Runtime Web 1.22.0 的单线程 WASM 推理。服务依据引擎的合法动作、筹码上限和上游下注尺度构建动作掩码。重复的下注总额沿用上游槽位规则，非预设历史尺度映射至最近的抽象尺度，实际金额仍进入状态特征。返回的加注总额换算为 `raiseSize` 增量。
- 缺少资源、当前局面无法编码、推理超过 3000 毫秒或输出无有效动作时转用 Jax。换桌或重置会取消本次推理，过期结果不会提交。短额跟注、加注权限、结算和派彩由规则引擎执行。
- 模型固定至上游提交 `5c7a30587f33709867c87598a5281359946fcb67`，采用 MIT 许可证。模型 SHA-256 为 `b3473f08c0dda9611babaa14f646b2ec5bb0d28b225fc10f599a45b472842af2`，浏览器加载和自动测试均验证。上游 CFR 信息集查询使用分桶文件，模型的 510 维张量直接编码牌面和状态，模型单独推理无需这些文件。[上游发布说明](https://github.com/Taliwanmli/Talibus-Deep-CFR-Poker-AI/blob/5c7a30587f33709867c87598a5281359946fcb67/docs/model_release.md)

### 2026-11-09 工程验收

- `node --import tsx tests/talibus/parity.test.ts` 对照 8 个固定决策，覆盖翻前、翻牌、转牌和河牌。510 个输入值和 13 槽掩码完全一致，真实 WASM 推理与独立上游 CPU 参考概率的误差小于 `1e-5`。参考局面与生成过程见 [上游对照样本](../tests/talibus/README.md)。
- `npm run check:talibus` 构建并启动单机预览。在 Windows 版 Chrome 156、375×667 视口封锁外部请求，六座、100 BB 起始筹码连续完成三手。累计模型决策 29 次，回退 0 次。另模拟模型文件返回 HTTP 404，单机实际提交 Jax 回退动作并显示原因。开发入口可运行同样的浏览器检查，命令为 `node scripts/check-talibus.mjs --dev`。
- 单机生产预览的一次样本中，首次模型动作耗时 761 毫秒，后续 28 次的 P50 为 5.9 毫秒、P95 为 26 毫秒。页面 JS 堆从 3.66 MB 变为 11.77 MB，单独的 Worker 和 WASM 内存未计入该值。Node 24.19.0 的不等筹码测试进程在加载前与五组对局后的 RSS 分别约为 106 MB 和 216 MB，包含整个测试进程。
- 模型文件 16,854,867 字节，浏览器 WASM 11,210,254 字节，WASM 加载模块 20,856 字节，Worker 约 49 KB，总计约 28.13 MB（构建后原始文件大小）。
- `node --import tsx tests/talibus/tables.test.ts` 用真实模型验证 2、3、4、5、6 座不等筹码牌桌各一手。各桌分别完成 4、5、6、7、11 次真实模型决策，均未回退，结算后总筹码守恒。三座样例含 7 筹码短盲。替身测试另覆盖缺少模型、超时、无有效动作、非预设尺度、短码 All-in 再加注限制、替换未公开对手底牌、过期结果。
- 这些结果验证工程接入与规则兼容。真人牌力对比、联机 Talibus 和安卓真机运行成本在后续验收范围。
