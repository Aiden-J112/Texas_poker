# ADR 0006：电脑玩家档位改名为强度序列，记忆并入 Max

> 日期：2026-11-27
> 状态：已采纳
> 关联：[#57](https://github.com/Aiden-J112/Texas_poker/issues/57)、[ADR 0001](0001-per-bot-ai-profiles.md)、[ADR 0004](0004-online-talibus-plus-memory.md)

## 背景

档位原先对用户显示为「简单 / Jax / Talibus / Talibus+」，另有一个独立的逐座位「对手记忆」复选框。这套命名暴露的是实现细节：Jax 和 Talibus 是模型与策略实现的名字，不是强度标签。用户在建房或开桌时必须先理解这些名字背后的差异，才能挑到想要的强度；「Talibus+ 加勾选记忆」更是一层需要自行推导的组合语义。

## 决定

### 1. 档位改为五档强度序列

用户可见档位固定为 **Low / Medium / High / Xhigh / Max**，按强度递增，内部 ID 与显示名一一对应（`low` / `medium` / `high` / `xhigh` / `max`）。档位名写作 **Xhigh**，不加连字符。

档位能力对照：

| 档位 | 能力 |
| --- | --- |
| Low | 规则启发式 |
| Medium | 规则启发式 + 对手范围权益 |
| High | 策略模型 |
| Xhigh | 策略模型 + 在线搜索 |
| Max | 策略模型 + 在线搜索 + 对手记忆 |

强度比较就是档位数组的下标比较，界面不需要额外的查表逻辑。

### 2. 对手记忆并入 Max，删除独立开关

「对手记忆」不再是独立配置项，而是 Max 档位的组成部分：

- 删除逐座位「对手记忆」复选框。
- 删除 `memorySeats` 的所有协议输出：`RoomStatePayload` / `RoomJoinedPayload` / `GameStatePayload` / `AdapterState` 都不再携带它，`Room.memorySeats` 字段也一并删除。
- 删除 `normalizeMemorySeatsForProfiles`、`isMemoryEnabledForSeat`、`isMemoryEnabledForSlot` 三个开关函数，改由 `isMemoryTier(tier)` 单点判断。
- 服务端仍然自行推导「该座位是否启用记忆」，不信任客户端。

代价是失去了「Xhigh + 记忆」这种组合。判断是值得的：这个组合对用户没有独立含义，只是同一件事的两种说法；而且它让「最强档位」无法用单一字段表达。

### 3. 内部 ID 一并改名，旧值只在输入侧做别名

不保留 `simple/jax/talibus/talibus-plus` 作为主 ID。如果只改显示名而保留 4 个旧 ID，那么「最强档位」「默认档位」「换档时清记忆」这些判断都会退化成双字段比较，界面简化反而把复杂度推进代码。

兼容策略分两侧：

- **输入侧**解析旧值：旧档位 ID 映射到对应新档位；旧 `memorySeats` 为真且该座位是旧 Talibus+ 时升级成 Max。
- **输出侧**只出新 ID：协议、界面、日志、决策记录、座位徽标全部使用新名。
- **历史不回改**：`docs/bot模型优化/` 下的报告与原始数据、ADR 0001、ADR 0004 正文保留原表述，只在顶部加改名注记。

这样老客户端开的记忆不会静默丢失，也不会为了兼容而在新代码里留下两套并行语义。

### 4. AI 建议档位封顶到 Xhigh，Max 不参与

AI 建议取本桌最强档位，下限 Medium、上限 Xhigh：

- 全 Low 桌 → Medium（建议不能比最低档还弱）。
- Max 桌 → Xhigh（建议链路不带对手记忆，按 Xhigh 计算才与「实际会用的能力」一致）。

建议档位从 Low/Medium 走同步规则决策，High 走模型 argmax，Xhigh 在模型 argmax 之上再做一轮**只读**搜索。搜索建议是异步的：面板先显示等待提示（最多约 6 秒），超时按现有规则回退并标注原因，不阻塞真人出牌，也不写入任何牌桌状态或 Bot 统计。

## 代价与遗留

- 决策记录的「实际来源」改为实现中立表述（规则策略 / 模型策略 / 模型回退 / 安全回退），复盘里不再出现旧模型名。若后续需要在复盘保留技术细节，应放在搜索明细里而不是来源字段。
- 旧 `memorySeats` 仍保留在两个**输入**类型的可选位置（`ClientMessage` 与 `PlayerSetup`），只为把老客户端送来的开关解析成 Max；它不出现在任何响应里。等确认没有旧客户端在线后可以彻底删除。
- `BotProfileId` 旧类型别名已在本 PR 内删除，避免留下两套并行类型名。
