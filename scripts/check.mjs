import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const bin = (name, relative) => path.join(path.dirname(require.resolve(`${name}/package.json`)), relative);
const steps = [
  ['测试', ['scripts/run-tests.mjs']],
  ['类型检查', [bin('typescript', 'bin/tsc'), '--noEmit']],
  ['前端构建', [bin('vite', 'bin/vite.js'), 'build']],
  ['服务端构建', [bin('tsup', 'dist/cli-default.js'), 'server/index.ts', 'server/talibus.worker.js', '--format', 'esm', '--out-dir', 'dist-server']],
  ['响应式浏览器回归', ['--import', 'tsx', 'scripts/run-responsive.ts']],
];

for (const [name, args] of steps) {
  console.log(`\n[检查] ${name}`);
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    console.error(`[检查失败] ${name}`, result.error?.message ?? `退出码 ${result.status}`);
    process.exit(result.status || 1);
  }
}
console.log('\n全部自动检查通过');
