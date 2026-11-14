# Talibus+ 搜索复用本地牌局规则

**状态**：已确认（2026-11-14）

Talibus+ 在单机端从当前牌桌的局面开始模拟，复用本项目的下注、行动推进和结算规则，以及现有 Talibus 策略模型。每条模拟分支独立于真实牌局，保留真实局面的公开状态与行动者底牌，重新抽取其他底牌和未来公共牌。

上游 Rust 搜索的 `live` 模式用自己的牌局引擎重放已发生的行动，并将实际下注映射到最接近的预设金额。这可能改变模拟时的跟注额、加注权或边池。复用本地规则需要为模拟提供可独立推进的局面，但能让真人和搜索使用同一套规则。上游代码作为搜索算法的参考。 [上游动作重放](https://github.com/Taliwanmli/Talibus-Deep-CFR-Poker-AI/blob/main/solver/deep_cfr/src/bin/realtime_play.rs#L1317) · [上游下注映射](https://github.com/Taliwanmli/Talibus-Deep-CFR-Poker-AI/blob/main/solver/deep_cfr/src/bin/realtime_play.rs#L1474)
