import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));

async function discover(directory) {
  const entries = await readdir(path.join(root, directory), { withFileTypes: true });
  const files = await Promise.all(entries.map(entry => {
    const relative = path.join(directory, entry.name);
    return entry.isDirectory() ? discover(relative) : relative.endsWith('.test.ts') ? [relative] : [];
  }));
  return files.flat();
}

const files = (await Promise.all([discover('src'), discover('tests')])).flat().sort();
if (files.length === 0) throw new Error('没有发现测试文件');
let failed = 0;
for (const file of files) {
  console.log(`\n[测试] ${file}`);
  const result = spawnSync(process.execPath, ['--import', 'tsx', file], { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    failed += 1;
    console.error(`[失败] ${file}`, result.error?.message ?? `退出码 ${result.status}`);
  }
}
console.log(`\n测试文件：${files.length}；通过：${files.length - failed}；失败：${failed}`);
process.exitCode = failed ? 1 : 0;
