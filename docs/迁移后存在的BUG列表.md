# BUG列表

> 文档更新：AI（Codex）
> 日期：2026-03-28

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


