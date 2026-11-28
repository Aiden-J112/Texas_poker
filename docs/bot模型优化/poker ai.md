# 德州扑克 AI 架构概览（当前实现）

> 更新日期：2026-11-12
> 用途：说明 AI 模块边界、策略档位、决策顺序与联机/单机接线，作为 AI 开发入口。

## 1. 入口与数据流
- 入口：`AIDecisionService.decideAction()`
- 状态映射：`AIStateMapper.mapSnapshot()`
- 决策主控：`AIManager.chooseAction()`
- 策略分布：`StrategyEngine.generateDecision()`
- 动作采样：`ActionSampler.makeDecision()`
- 输出：合法动作 + 加注额 + 建议洞察（风格/局面/策略），最终动作仍由 `GameStateManager` 校验

## 2. 档位体系（用户档位与规则层）

### 2.0 用户可见档位（#57，2026-11-27）

用户档位是五档强度序列，与规则层实现解耦；档位名对用户自解释，界面与协议不再出现旧模型名。

| 档位 | ID | 能力 | 规则层实现 |
| --- | --- | --- | --- |
| Low | `low` | 规则启发式 | `simple` |
| Medium | `medium` | 规则启发式 + 对手范围权益 | `jax` |
| High | `high` | 策略模型 | `jax`（模型回退用） |
| Xhigh | `xhigh` | 模型 + 在线搜索 | `jax`（模型回退用） |
| Max | `max` | 模型 + 在线搜索 + 对手记忆 | `jax`（模型回退用） |

- 默认档位 `xhigh`；非法显式值回退 `low`；强度比较即数组下标比较。
- 对手记忆不再是独立开关，只由 `max` 档位决定（`isMemoryTier`）。
- AI 建议档位 = `clamp(本桌最强档位, medium, xhigh)`，Max 桌按 Xhigh 计算。
- 旧档位 ID 与旧 `memorySeats` 只在输入侧做别名解析，输出只出新 ID。见 [ADR 0006](../../docs/adr/0006-bot-tier-rename.md)。

### 2.1 Profile 注册（规则层）
- 配置入口：`src/app/ai/config/aiProfiles.ts`
- 规则层档位：`AIProfileId = 'simple' | 'jax'`，它命名的是两套具体规则实现，不是用户可见档位
- 内容：`AIConfig + AIStyleProfile + AIStrategyRules`

### 2.2 规则层定位
- `simple`：保留原基线行为，用作对照和低强度练习，对应用户档位 Low。
- `jax`：个人风格规则（紧凶、翻前范围控制、3BB 专项响应、翻后混合与出路门槛）。权益估计结合本手公开下注线路，见 [Jax 对手范围与权益](#10-jax-对手范围与权益)。用户档位 Medium 用它出决策，High 及以上用它做模型回退。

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
  - `botDecisionService`：每桌只保留一个实例，行动前切换到当前电脑玩家的槽位档位；High 及以上档位用 `jax` 规则作为模型回退
  - `suggestionDecisionService`：取本桌最强档位并封顶到 Xhigh、下限 Medium（全 Low 桌返回 Medium 建议）
- `configurePlayers` 扩展：`botProfiles: BotTier[]`，按槽位保存五档之一（保留 `aiConfig` 兼容）
- `SoloPokerGame` 大厅按 Bot 槽位逐个提供档位下拉和「全部设为」，默认 Xhigh；AI 建议窗口支持三层解释信息：
  - 风格参数：攻击性/诈唬率/半诈唬率/松动度/下注尺度（显示自适应值与偏移量）
  - 局面信号：权益/底池赔率/SPR/牌面湿度/手牌分类
  - 策略输出：合法动作概率分布 + 策略规则开关
- AI 建议的档位与等待态：Low/Medium 同步出规则建议；High 异步等模型 argmax；Xhigh 在模型之上再做只读搜索，面板先显示「最多约 6 秒」等待提示，超时回退并标注原因。这个 6 秒是**推理与搜索共用的总预算**，推理慢则搜索段相应缩短；出牌侧的 6 秒仍只约束搜索段。

### 5.2 联机（server + IntegratedPokerGame）
- `create_room` / `configure_room` 使用 `botProfiles` 数组逐槽位指定五档之一；协议缺失或长度不足时按默认 Xhigh 补齐，非法显式值回退 Low，旧字段 `botProfile` 忽略。
- `room_joined` / `room_state` / `game_state` 回传 `botProfiles`，电脑玩家的 `players[].botProfile` 供座位标签使用。协议不再有 `memorySeats`，记忆由 Max 档位表达；旧客户端送来的旧 ID 与旧开关在输入侧解析。
- 有对局后档位与座位、参与名单一起锁定；修改请求返回明确错误，后续手牌沿用原档位。详见 [Talibus 联机策略](#9-talibus-联机策略)。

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
- 联机接线：`server/createPokerServer.ts`；Node 推理：`server/talibusRuntime.ts`

## 8. Talibus 单机策略

运行 `npm run dev:solo`，打开终端给出的本机地址。在单机设置选择 6 座、5 个电脑玩家，用「全部设为」选择 Talibus，点击 **Start Game**。起始筹码为 1000、盲注为 5／10。结算后可点 **下一手**，当前行动者下方显示本桌模型动作和回退次数。建议面板同样使用 Talibus，加载中不阻塞出牌，并展示动作分布、所选动作概率与具体加注尺度；回退时标注原因并改用 Jax 建议。混合档位时仅 Talibus 槽位调用模型，建议按最强档位计算。安装依赖后，启动和推理均使用本机资源。

- 规则引擎只记录成功提交的公开行动，按实际顺序保存街、行动者、实际投入及该街总投入，下一手重新记录。决策服务只读取行动者底牌、公共牌、公开座位与行动历史。编码保留上游最近 24 个行动槽。
- 浏览器 Worker 执行 ONNX Runtime Web 1.22.0 的单线程 WASM 推理。服务依据引擎的合法动作、筹码上限和上游下注尺度构建动作掩码。重复的下注总额沿用上游槽位规则，非预设历史尺度映射至最近的抽象尺度，实际金额仍进入状态特征。返回的加注总额换算为 `raiseSize` 增量。
- 缺少资源、当前局面无法编码、推理超过 3000 毫秒或输出无有效动作时转用 Jax。若 Jax 计算失败或提议被引擎拒绝，适配器尝试按过牌、跟注、弃牌的顺序执行安全动作。诊断区分模型、Jax 和安全动作，记录实际提交的动作并保留原回退原因。换桌或重置会取消本次推理，过期结果不会提交。
- 浏览器和 Node Worker 共用模型路径、哈希、张量形状及会话缓存。成功加载的会话供后续推理复用。加载失败清除待用会话，下一次有效请求可重新加载。
- 模型固定至上游提交 `5c7a30587f33709867c87598a5281359946fcb67`，采用 MIT 许可证。模型 SHA-256 为 `b3473f08c0dda9611babaa14f646b2ec5bb0d28b225fc10f599a45b472842af2`，浏览器加载和自动测试均验证。上游 CFR 信息集查询使用分桶文件，模型的 510 维张量直接编码牌面和状态，模型单独推理无需这些文件。[上游发布说明](https://github.com/Taliwanmli/Talibus-Deep-CFR-Poker-AI/blob/5c7a30587f33709867c87598a5281359946fcb67/docs/model_release.md)

### 2026-11-09 工程验收

- `node --import tsx tests/talibus/parity.test.ts` 对照 8 个固定决策，覆盖翻前、翻牌、转牌和河牌。510 个输入值和 13 槽掩码完全一致，真实 WASM 推理与独立上游 CPU 参考概率的误差小于 `1e-5`。参考局面与生成过程见 [上游对照样本](../../tests/talibus/README.md)。
- `npm run check:talibus` 构建并启动单机预览。在 Windows 版 Chrome 156、375×667 视口封锁外部请求，六座、100 BB 起始筹码连续完成三手。累计模型决策 29 次，回退 0 次。另模拟模型文件返回 HTTP 404，单机实际提交 Jax 回退动作并显示原因。开发入口可运行同样的浏览器检查，命令为 `node scripts/check-talibus.mjs --dev`。
- 单机生产预览的一次样本中，首次模型动作耗时 761 毫秒，后续 28 次的 P50 为 5.9 毫秒、P95 为 26 毫秒。页面 JS 堆从 3.66 MB 变为 11.77 MB，单独的 Worker 和 WASM 内存未计入该值。Node 24.19.0 的不等筹码测试进程在加载前与五组对局后的 RSS 分别约为 106 MB 和 216 MB，包含整个测试进程。
- 模型文件 16,854,867 字节，浏览器 WASM 11,210,254 字节，WASM 加载模块 20,856 字节，Worker 约 49 KB，总计约 28.13 MB（构建后原始文件大小）。
- `node --import tsx tests/talibus/tables.test.ts` 用真实模型验证 2、3、4、5、6 座不等筹码牌桌各一手。各桌分别完成 4、5、6、7、11 次真实模型决策，均未回退，结算后总筹码守恒。三座样例含 7 筹码短盲。替身测试另覆盖缺少模型、超时、无有效动作、非预设尺度、短码 All-in 再加注限制、替换未公开对手底牌、过期结果。
- 这些结果验证单机接入与规则兼容。联机验证见下一节，真人牌力对比与安卓真机运行成本仍待验收。

## 9. Talibus 联机策略

运行 `npm run online:test` 或 `npm run online:publish`。房主创建房间后，在「Bot 策略」选择 Talibus。建议首次体验使用 6 座、1000 筹码、5／10 盲注。可邀请一位访客并配置 4 个电脑玩家，也可配置 5 个电脑玩家独自开桌。大厅和开手后的牌桌均显示档位。

- 权威服务器使用第 8 节的模型、公开行动编码、动作映射和 Jax 回退。发送给策略的快照只保留当前电脑玩家的底牌；原有 WebSocket 手牌可见性继续由服务器控制。房间关闭、手牌推进或玩家离桌时，待处理结果取消或作废，离桌后按新局面重新决策。
- 每个 Node 服务进程使用一个按需启动的 Worker，运行单线程 ONNX Runtime Web 1.22.0 WASM。Worker 只从本地读取模型并核对 SHA-256，先查构建的 `dist/talibus/`，缺失时查源码的 `public/talibus/`。模型推理与权威 WebSocket 循环分离。`createTalibusServerRuntime()` 提供 `infer` 和异步 `close()`，调用方结束后须等待 `close()`。
- 全部房间共用一个运行中的推理和最多八个等待位置。一次决策的 3000 毫秒预算包括排队和冷启动。超时取消排队任务，或终止正在推理的 Worker 后再处理其他任务。局面不支持、模型加载失败或队列已满、超时及无有效输出时回退到 Jax。
- 服务端每次实际提交动作后输出一条 `[Talibus]` JSON 日志。`source` 区分 `talibus`、`jax-fallback` 和 `safe-fallback`，`reason` 区分 `unsupported-state`、`model-unavailable`（含队列已满）、`timeout`、`invalid-output`、`engine-rejected` 和 `decision-error`。日志含房间号、手牌编号、电脑玩家编号、实际动作、加注增量和耗时。
- 浏览器和 Node 复用单线程 WASM 及同一模型接口，可共用版本和对照样本。两端各自负责本地资源定位与完整性校验。Node 共用 Worker 可少加载多份模型，房间并发时会产生排队。为每个房间启动 Worker 可减少排队，但会增加模型内存和冷启动次数。Node 原生运行时会引入另一套部署二进制及独立的模型验证。浏览器主线程推理会与界面操作竞争执行时间。
- 公开状态可编码的 2–6 座可推理。第 8 节用真模型验证了五种不等筹码桌型；联机真模型的连续验证为六座 100 BB 起始桌。其它桌型及非预设下注的兼容性不代表已完成牌力对比。

### 2026-11-10 工程验收

- `node --import tsx tests/talibus.ws.test.ts` 使用两个真实 WebSocket 客户端和四个电脑玩家连续完成三手。27 次实际模型动作，回退 0 次（0%）。所有更新中两端筹码总额守恒，下注期间未公开的对手底牌按接收者过滤。
- `node --import tsx tests/talibusTurn.ws.test.ts` 使用可控推理回复验证重复开手拒绝、离桌后同一行动者重新决策、关房后复用同一房间号及超时后的迟到结果丢弃、短码 All-in 加注限制、81／20 主边池结算、跨手保留筹码和零筹码留座。缺省简单档、显式简单／Jax 及配置在下一手生效也通过。另用本地 Worker 的十个并发请求核对运行中／排队取消、饱和拒绝和后续恢复。
- Windows 上 Node 24.19.0 样本的首次模型动作耗时 224.5 毫秒，含 Worker 启动、校验、模型加载与推理。后续 26 次 P50 为 1.8 毫秒、P95 为 2.6 毫秒。Node 整个测试进程 RSS 约从 103 MB 增至 233 MB，含 WebSocket 服务、测试客户端和 Worker。模型 16,854,867 字节，Node WASM 11,210,254 字节，Node 加载模块 48,273 字节，构建后的 Worker 1,512 字节。
- `npm run build` 与 `npm run server:build` 后启动 `node dist-server/index.js`，真实 WebSocket 六座开手提交实际模型动作，首次 220.4 毫秒；同一进程的本机 HTTP 提供构建后的模型。Chrome 使用联机生产前端，房主配置和访客接收 Talibus，双方开手后均显示该档位。真人联机及安卓真机仍待验收。
- `npm run check` 通过 34 个测试文件、类型检查、前后端构建和 35 个 Chrome 回归场景。单独对 Node 服务入口执行严格类型检查也通过。

## 10. Jax 对手范围与权益

[#15](https://github.com/Aiden-J112/Texas_poker/issues/15) 让现有 `jax` 档位在单机、联机及 Talibus 回退时共用 `AIDecisionService` 的加权权益。同一份估计进入策略规则和决策解释。自动对照可以用 `AIDecisionService.fromProfile('jax', playerId, { jaxEquity: 'legacy' })` 选择升级前的均匀权益和随机流程。

- `opponentRange.ts` 将本手公开行动转换为似然权重。翻前结合庄家位、开池、跟注、再加注和实际投入。翻后只用行动发生时已经发出的公共牌，结合过牌、跟注、主动下注、加注、相对底池尺度以及成牌和听牌更新权重。低概率的诈唬和异常线路仍可抽到。这组启发式权重参考 Pip 的更新思路。[Pip 权重范围说明](https://github.com/playpip/pip-web/blob/main/docs/poker-engine.md)
- `jaxEquity.ts` 排除行动者底牌与已知公共牌。对手范围按权重抽样并轮换抽样起点，手牌和待发公共牌在每个样本内去重。每次最多 192 个样本，最多处理 96 条公开行动，每个对手每个样本最多尝试 12 次加权抽牌。缺少可用历史或抽牌冲突耗尽预算时，在剩余牌中均匀抽样。可从 `insights.context.rangeEquity` 查看采样来源、回退原因、样本数、跟注额和耗时。
- 权益按行动者能争夺的筹码计算。底池金额用实际总投入和权威合法动作允许的跟注额分层，跟注额受剩余筹码限制。有剩余筹码的对手按其可覆盖额度参与各层估计。弃牌投入留在底池中。多人离桌使已匹配层失去合格玩家时，沿用下方最近一个仍有合格玩家的层。未跟注返还层从争夺额中剔除，平分按各层并列赢家人数折算。联机结算与策略对照脚本共用比牌派彩与余数分配。
- 单机把增强 Jax 的电脑回合分配给独立的定时任务，联机在连续电脑回合之间把控制权交还事件循环。单次采样预算维持不变。单机重置或销毁、联机离桌或关房会使已排队的旧行动作废。

### 验证记录（2026-11-10）

- `src/app/__tests__/AIDecisionService.jaxRange.test.ts` 固定底牌、公共牌和随机种子，改变早街公开下注线路后，权益从 29.2% 变为 16.1%，行动分布随之变化。覆盖未公开手牌替换、缺失及超长历史、已知牌冲突、多人抽样冲突回退、短码跟注和三层底池平分。独立固定轨迹对照增强前版本，简单档位和旧版 Jax 的 72 次动作、金额、权益和行动概率逐项一致。
- `node --import tsx tests/jaxRange.game.test.ts` 在 Windows、Node 24.19.0、Core i9-12900H 测试六座单机与双客户端本机 WebSocket，各完成连续三手，每桌总筹码保持 6,000。单机有 24 次估计，其中 18 次使用加权范围，估计耗时 P50／P95 为 9.7／20.3 ms。联机有 23 次估计，其中 17 次使用加权范围，耗时为 12.3／19.9 ms。两桌均有 6 次因暂无对手行动证据采用均匀估计，冲突回退为 0。耗时只覆盖权益估计，牌力对照和真人体验随 #16 验证。

## 11. 电脑玩家自动对照

`npm run benchmark:bots` 用同一批牌序与平衡轮换对照旧版 Jax、Talibus 和增强版 Jax，单列不等筹码连续开手与淘汰。结果、重放方法和真人开桌步骤见 [电脑玩家自动对照与单机试玩](电脑玩家自动对照与单机试玩_2026-11-10.md)。
