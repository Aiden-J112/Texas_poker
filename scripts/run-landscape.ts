import { createServer } from 'vite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPokerServer } from '../server/createPokerServer';

// 横屏 / 顶部裁切的独立入口：`npm run check:landscape`。
//
// 它与 run-responsive.ts 用同一套「真实 Vite + 真实联机服务」接缝，只是把
// K Pad 与手机横屏的视口单独成组，便于在改动 poker-layout.css 后快速回归，
// 不必重跑整套 32 个场景。
const poker = createPokerServer({ stageTransitionDelayMs: 25 });
const frontends: Awaited<ReturnType<typeof createServer>>[] = [];
const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'texas-poker-landscape-'));
try {
  await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const address = poker.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local server address');
  process.env.WS_URL = `ws://127.0.0.1:${address.port}/ws`;
  // Deliberately no VITE_WS_URL: the APK has no same-origin /ws either. The fake
  // LanHost below supplies the host address, so the page must start with no target
  // and wait for the (fake) native host — the same path a real K Pad takes.
  delete process.env.VITE_WS_URL;
  for (const [mode, variable] of [['solo', 'SOLO_URL'], ['online', 'ONLINE_URL']]) {
    const frontend = await createServer({
      mode, cacheDir: path.join(cacheRoot, mode),
      server: { host: '127.0.0.1', port: 0 }
    });
    frontends.push(frontend);
    await frontend.listen();
    process.env[variable] = frontend.resolvedUrls?.local[0];
  }
  // 预热：首个场景的 page.goto 会等 Vite 现编译入口与依赖，冷启动常超过默认导航超时。
  // 这里先把两个前端各请求一次，让后面的场景从热状态开始，避免第一个视口稳定超时。
  for (const variable of ['SOLO_URL', 'ONLINE_URL']) {
    const url = process.env[variable];
    if (!url) continue;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Frontend warm-up failed for ${variable}: ${response.status}`);
    await response.text();
  }
  await import(process.env.LANDSCAPE_SCENARIO || './check-landscape.mjs');
} finally {
  await Promise.all(frontends.map(frontend => frontend.close()));
  await poker.close();
  const cacheTarget = path.resolve(cacheRoot);
  if (path.dirname(cacheTarget) !== path.resolve(os.tmpdir()) || !path.basename(cacheTarget).startsWith('texas-poker-landscape-')) {
    throw new Error('Unexpected browser cache cleanup path');
  }
  await fs.rm(cacheTarget, { recursive: true, force: true });
}
