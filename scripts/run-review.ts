import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { createPokerServer } from '../server/createPokerServer';
import type { LocalGameOptions } from '../src/app/types/localGameOptions';
import { checkReviewScenario } from './check-review.mjs';
import { warmUpFrontends } from './warm-up-frontends.mjs';

const output = process.env.RESPONSIVE_OUTPUT || 'output/playwright/responsive';
const results: unknown[] = [];
const errors: unknown[] = [];
const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'texas-poker-review-'));
await fs.mkdir(output, { recursive: true });
try {
  for (const scenario of ['short-blind-call', 'single-all-in-side-pot']) {
    const options: LocalGameOptions = {
      initialChips: scenario === 'short-blind-call' ? [100, 7] : [1000, 160, 1000],
      stageTransitionDelayMs: 150,
      decideBotAction: (snapshot, _id, actions) => snapshot.state === 'betting' && snapshot.currentBet === 100
        ? { action: 'raise', amount: 50 }
        : { action: actions.includes('check') ? 'check' : 'call' }
    };
    const poker = createPokerServer(options);
    const frontends: Awaited<ReturnType<typeof createServer>>[] = [];
    try {
      await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
      const address = poker.server.address();
      if (!address || typeof address === 'string') throw new Error('Missing local server address');
      process.env.VITE_WS_URL = `ws://127.0.0.1:${address.port}/ws`;
      const urls: Record<string, string> = {};
      for (const mode of ['solo', 'online']) {
        const frontend = await createServer({
          mode,
          cacheDir: path.join(cacheRoot, scenario, mode),
          server: { host: '127.0.0.1', port: 0 },
          // Test-only Vite startup fixture passes LocalGameOptions to the real
          // adapter constructor. Production source/protocol has no debug API.
          plugins: [{
            name: 'local-review-startup', enforce: 'pre',
            transform(code, id) {
              if (!id.replaceAll('\\', '/').endsWith('/SoloPokerGame.tsx')) return;
              const constructor = 'new SimpleGameAdapter({';
              if (code.split(constructor).length !== 2) {
                throw new Error('Expected one solo adapter options object for the browser fixture');
              }
              return code.replace(constructor, `${constructor}
                initialChips: ${JSON.stringify(options.initialChips)},
                stageTransitionDelayMs: ${options.stageTransitionDelayMs},
                decideBotAction: ${options.decideBotAction!.toString()},
              `);
            }
          }]
        });
        frontends.push(frontend);
        await frontend.listen();
        urls[mode] = frontend.resolvedUrls!.local[0];
      }
      // 预热：Vite 按需编译入口模块，本脚本的 page.goto 只有 30 秒上限，
      // 冷启动时会在进入场景前就超时，看不到真正的断言结果。
      await warmUpFrontends([urls.solo, urls.online]);
      await checkReviewScenario({ scenario, urls, output, results, errors });
    } finally {
      await Promise.all(frontends.map(frontend => frontend.close()));
      await poker.close();
    }
  }
} finally {
  await fs.writeFile(`${output}/review-results.json`, JSON.stringify({ results, errors }, null, 2));
  const cacheTarget = path.resolve(cacheRoot);
  if (path.dirname(cacheTarget) !== path.resolve(os.tmpdir()) || !path.basename(cacheTarget).startsWith('texas-poker-review-')) {
    throw new Error('Unexpected review cache cleanup path');
  }
  await fs.rm(cacheTarget, { recursive: true, force: true });
}
