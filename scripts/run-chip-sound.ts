import { createServer } from 'vite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { warmUpFrontends } from './warm-up-frontends.mjs';

/**
 * #55 筹码音分级的浏览器验证入口：`npm run check:chip-sound`。
 *
 * 只起一个 solo 模式的 Vite 实例（单机即可覆盖"投入 → 选档 → 播放"的完整链路，
 * 联机与单机共用同一套 ChipFlights / chipSound），然后把地址交给 check-chip-sound-tier.mjs。
 */
const frontends: Awaited<ReturnType<typeof createServer>>[] = [];
const cacheRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'texas-poker-chip-sound-'));
try {
  const frontend = await createServer({
    mode: 'solo',
    cacheDir: path.join(cacheRoot, 'solo'),
    server: { host: '127.0.0.1', port: 0 }
  });
  frontends.push(frontend);
  await frontend.listen();
  process.env.SOLO_URL = frontend.resolvedUrls?.local[0];
  await warmUpFrontends([process.env.SOLO_URL]);
  await import('./check-chip-sound-tier.mjs');
} finally {
  await Promise.all(frontends.map(frontend => frontend.close()));
  const cacheTarget = path.resolve(cacheRoot);
  if (path.dirname(cacheTarget) !== path.resolve(os.tmpdir()) || !path.basename(cacheTarget).startsWith('texas-poker-chip-sound-')) {
    throw new Error('Unexpected browser cache cleanup path');
  }
  await fs.rm(cacheTarget, { recursive: true, force: true });
}
