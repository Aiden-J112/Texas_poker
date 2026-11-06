import { createServer } from 'vite';
import { createPokerServer } from '../server/createPokerServer';

// Local-only startup data gives the browser real unequal-stack side pots.
// No test data can be selected through a remote WebSocket message.
const poker = createPokerServer({
  initialChips: [1000, 150, 250, 400, 600, 800],
  stageTransitionDelayMs: 25
});
const frontends: Awaited<ReturnType<typeof createServer>>[] = [];
try {
  await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const address = poker.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local server address');
  process.env.WS_URL = `ws://127.0.0.1:${address.port}/ws`;
  process.env.VITE_WS_URL = process.env.WS_URL;
  for (const [mode, variable] of [['solo', 'SOLO_URL'], ['online', 'ONLINE_URL']]) {
    const frontend = await createServer({ mode, server: { host: '127.0.0.1', port: 0 } });
    frontends.push(frontend);
    await frontend.listen();
    process.env[variable] = frontend.resolvedUrls?.local[0];
  }
  await import('./check-responsive.mjs');
  await import('./check-terminal.mjs');
  await import('./run-review.ts');
} finally {
  await Promise.all(frontends.map(frontend => frontend.close()));
  await poker.close();
}
