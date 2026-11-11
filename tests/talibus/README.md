# Talibus 上游对照样本

`upstream-6max.json` 固定 Talibus 上游提交 `5c7a30587f33709867c87598a5281359946fcb67` 的六座 2000／10／20 牌桌。座位从小盲开始顺时针排列。测试保存 510 维输入中的非零项、13 槽动作掩码、模型输出及按合法槽归一化的概率。

上游通过 `NlheGame::new_with_deck` 按以下顺序取牌：

```text
As Kd Tc 4s 9h Jh 7c Ad Ks 2c 8s Qd 6d 3h 5h Th 8d 9s 6c 2d
```

第一个行动者按上游最小抽象尺度加注。此后行动序号 1、3 弃牌，序号 7 采用最小抽象下注尺度，其余行动跟注或过牌。序号从零开始。取样覆盖翻前开池及面对开池、翻牌首注及面对下注、转牌和河牌。

生成参考特征与动作时，从固定提交提取 `encode_nlhe_game`、`enumerate_action_space` 及其相关规则，并以 Rust WASI 执行。固定牌序不使用随机洗牌，取样在摊牌之前结束。参考概率来自 ONNX Runtime 1.24.4 CPU，以发布版策略网络运行。本地测试使用 ONNX Runtime Web 的 WASM 后端，对比全部输入、掩码、映射后的加注增量及输出概率，概率容差为 `1e-5`。

```powershell
node --import tsx tests/talibus/parity.test.ts
```
