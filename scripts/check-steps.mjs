import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

export const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const bin = (name, relative) => path.join(path.dirname(require.resolve(`${name}/package.json`)), relative);

// 快线：CI 与本地共用这一份定义，避免两处各写一套导致检查范围分叉。
export const fastSteps = [
  ['测试', ['scripts/run-tests.mjs']],
  ['类型检查', [bin('typescript', 'bin/tsc'), '--noEmit']],
  ['前端构建', [bin('vite', 'bin/vite.js'), 'build']],
  ['服务端构建', [bin('tsup', 'dist/cli-default.js'), 'server/index.ts', 'server/talibus.worker.js', '--format', 'esm', '--out-dir', 'dist-server']],
];

// 浏览器回归需要可用的 Chrome/Chromium，首版 CI 不含，见 docs/开发与审查流程复盘_2026-11-19.md。
export const browserSteps = [
  ['响应式浏览器回归', ['--import', 'tsx', 'scripts/run-responsive.ts']],
  // 横屏 / 顶部裁切与「不提示旋转」（Issue #45）。改 poker-layout.css 时这一步才是真正的验收面。
  ['横屏与顶部裁切', ['--import', 'tsx', 'scripts/run-landscape.ts']],
  // 浏览器经房主网页加入与刷新后重连（Issue #41 的可自动化部分）。
  ['浏览器加入与重连', ['--import', 'tsx', 'scripts/check-browser-join.ts']],
  // 房主邀请链接/二维码的浏览器直入、刷新回座与失败提示（Issue #56）。
  ['邀请链接直入', ['--import', 'tsx', 'scripts/check-invite-join.ts']],
  // APK 模式入口与浏览器行为不变（Issue #43）。
  ['APK 模式入口', ['--import', 'tsx', 'scripts/run-mode-entry.ts']],
];

export function runSteps(steps) {
  for (const [name, args] of steps) {
    console.log(`\n[检查] ${name}`);
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
    if (result.error || result.status !== 0) {
      console.error(`[检查失败] ${name}`, result.error?.message ?? `退出码 ${result.status}`);
      process.exit(result.status || 1);
    }
  }
}
