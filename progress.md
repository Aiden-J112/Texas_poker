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
