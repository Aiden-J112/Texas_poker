import { createServer } from 'vite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPokerServer } from '../server/createPokerServer';
import { warmUpFrontends } from './warm-up-frontends.mjs';

/**
 * #43 浏览器层验证入口：`npm run check:mode-entry`。
 *
 * 起一个真实联机服务 + 两个 Vite 实例（solo / online 两种构建模式），
 * 把地址交给 `check-mode-entry.mjs`，由它注入 Capacitor 全局来模拟安卓 APK。
 * 这样「浏览器端行为不变」是在真实协议与真实页面按钮上验证的。
 */
const poker = createPokerServer();
const frontends: Awaited<ReturnType<typeof createServer>>[] = [];
const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'texas-poker-mode-entry-'));
try {
  await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const address = poker.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local server address');
  process.env.WS_URL = `ws://127.0.0.1:${address.port}/ws`;
  process.env.VITE_WS_URL = process.env.WS_URL;
  for (const [mode, variable] of [['solo', 'SOLO_URL'], ['online', 'ONLINE_URL']]) {
    const frontend = await createServer({
      mode,
      cacheDir: path.join(cacheRoot, mode),
      server: { host: '127.0.0.1', port: 0 }
    });
    frontends.push(frontend);
    await frontend.listen();
    process.env[variable] = frontend.resolvedUrls?.local[0];
  }
  // 预热：Vite 按需编译入口模块，首个 page.goto 冷启动常超过默认导航超时。
  await warmUpFrontends([process.env.SOLO_URL, process.env.ONLINE_URL]);
  await import('./check-mode-entry.mjs');
} finally {
  await Promise.all(frontends.map(frontend => frontend.close()));
  await poker.close();
  const cacheTarget = path.resolve(cacheRoot);
  if (path.dirname(cacheTarget) !== path.resolve(os.tmpdir()) || !path.basename(cacheTarget).startsWith('texas-poker-mode-entry-')) {
    throw new Error('Unexpected browser cache cleanup path');
  }
  await fs.rm(cacheTarget, { recursive: true, force: true });
}
