Original prompt: 就按照三个纯真人来进行测试吧，你的测试方案没有问题。告诉我测试结果如何，如果有问题的话顺便生成问题原因分析和解决方案


2026-03-13: 测试准备完成：npm run build 成功；server:build 成功。
联机测试（3 真人）：Alice 创建房间，Bots=0；Bob/Carol 加入；房主开始游戏；Alice 折牌、Bob 折牌后 Carol 获胜（Fold Win），锅 ，Carol 芯片 。
Playwright 脚本运行失败：缺少 chromium_headless_shell，需执行 npx playwright install（可能需要管理员权限且下载耗时）。
自动化点击：Playwright 普通 click 被 pointer-events 拦截，改用 page.evaluate 触发按钮 click。


2026-03-16: 修复单人/联机结算弹层在非 showndown 阶段未清理导致新手牌被遮挡的问题（清空 winnerIds/handResults 逻辑改为 stage!=showdown 时清理）。

2026-03-16: 更新 docs/迁移后存在的BUG列表.md 与 docs/项目结构与阶段梳理_AI.md 记录弃牌后结算弹层残留问题修复。

2026-03-16: 测试尝试：npm run dev:solo 启动失败（vite/esbuild spawn EPERM）。Playwright 客户端需要浏览器二进制，npx playwright install 多次超时/权限问题，暂未跑通自动化。

2026-03-16: 单机模式新增 AI 建议面板（玩家回合显示动作/金额/置信度/理由），SimpleGameAdapter 暴露 humanSuggestion。
2026-03-16: AIManager 理由文案改为中文说明，包含手牌强度/胜率/牌面潜力。
2026-03-16: 测试未运行（dev:solo/Playwright 需要环境支持，当前未执行）。

2026-03-16: AI 建议面板精简为仅显示动作（若加注则显示加注额）与置信度，移除理由与本次投入显示。

2026-03-17: 联机启动稳定性修复：
- 新增 `scripts/kill-ports.ps1`，用于清理 3000/5173 监听进程；接入 `prestart`、`preserver:dev`、`predev:online`。
- 新增 `npm run online:test`（`scripts/online-test.ps1`）一键同时启动 server/client，并统一退出清理。
- 将 `dev:solo`/`dev:online` 改为 `vite --mode ...`，新增 `.env.solo`、`.env.online`，避免终端差异导致环境变量失效。
- `IntegratedPokerGame` 在 DEV 下增加兜底 WS 地址：`ws://<hostname>:3000/ws`，避免未注入 `VITE_WS_URL` 时一直“连接中”。

2026-03-17: 联机大厅“持续连接中”修复：
- `IntegratedPokerGame` 补回 WebSocket 建连生命周期（onopen/onmessage/onerror/onclose）和服务端消息分发。
- 恢复联机操作函数：`startGame`、`handleFold/check/call/raise`，并保持下注动画逻辑。
- 创建/加入房间前增加连接状态守卫（未连上时直接提示，避免无响应）。
- `.env.online` 去掉固定 `VITE_WS_URL=ws://localhost:3000/ws`，改为由前端按当前主机名推导，支持本机与局域网访问。

2026-03-20: 修复 showdown 误判“Split Pot”问题（单机 + 联机）：
- 新增 `src/app/utils/showdownUtils.ts`，将“真实争夺赢家（eligible>1）”与“返还金额”区分。
- `SoloPokerGame` / `IntegratedPokerGame` 不再以 `payout>0` 判定 Split Pot；仅同一争夺底池平手才显示 Split Pot。
- 新增文案：多池不同赢家时显示 `Win Different Pots`，避免误导为平分。
- `SimpleGameAdapter` / `server/index.ts`：`showdownWinnerId` 改为基于争夺底池赢家；`handResults.isWinner` 同步改为争夺赢家集合。
- 更新规则文档 `docs/德州扑克流程与行为逻辑规范.md` 第 6 节，补充分池判定语义与未跟注返还说明。
- 新增回归测试：`src/app/__tests__/ShowdownUtils.test.ts`。

验证：
- `npx tsc --noEmit` 通过。
- `npx tsx "src/app/__tests__/ShowdownUtils.test.ts"` 通过（首次沙箱内运行遇到 EPERM，提权后通过）。
- `npm run build` 通过。
- `npm run server:build` 通过。

后续建议：
- 进行一次手工对局回归（复现“AA55 vs AA44 + all-in”）确认 UI 文案与玩家高亮符合预期。

2026-03-20: AI 建议面板增强：新增 insights 全链路（风格/局面/策略），建议模型改为跟随 Bot 策略档位（simple/jax），并在 Solo 面板展示分布与规则开关。
2026-03-20: 已执行 npm run build，编译通过。

2026-03-20: 使用  技能同步文档，已更新 docs/入口记忆.md、docs/项目结构与阶段梳理_AI.md、docs/poker ai.md（修正建议引擎跟随 botProfile，补充建议面板三层解释信息）。
