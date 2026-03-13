Original prompt: 就按照三个纯真人来进行测试吧，你的测试方案没有问题。告诉我测试结果如何，如果有问题的话顺便生成问题原因分析和解决方案


2026-03-13: 测试准备完成：npm run build 成功；server:build 成功。
联机测试（3 真人）：Alice 创建房间，Bots=0；Bob/Carol 加入；房主开始游戏；Alice 折牌、Bob 折牌后 Carol 获胜（Fold Win），锅 ，Carol 芯片 。
Playwright 脚本运行失败：缺少 chromium_headless_shell，需执行 npx playwright install（可能需要管理员权限且下载耗时）。
自动化点击：Playwright 普通 click 被 pointer-events 拦截，改用 page.evaluate 触发按钮 click。

