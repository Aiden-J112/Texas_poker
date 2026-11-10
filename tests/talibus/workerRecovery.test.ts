import assert from 'node:assert/strict';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { TALIBUS_ACTION_COUNT, TALIBUS_INPUT_SIZE, TALIBUS_MODEL_PATH } from '../../src/app/ai/talibus/modelContract.js';

await mkdir('output', { recursive: true });
const directory = await mkdtemp(join(process.cwd(), 'output/talibus-worker-recovery-'));
let worker: Worker | undefined;
try {
  const server = join(directory, 'server');
  await mkdir(server);
  await copyFile('server/talibus.worker.js', join(server, 'talibus.worker.js'));
  const contractFolder = 'src/app/ai/talibus';
  await mkdir(join(directory, contractFolder), { recursive: true });
  await copyFile(join(contractFolder, 'modelContract.js'), join(directory, contractFolder, 'modelContract.js'));
  worker = new Worker(join(server, 'talibus.worker.js'), { execArgv: [] });
  const input = { features: new Float32Array(TALIBUS_INPUT_SIZE), actionMask: new Float32Array(TALIBUS_ACTION_COUNT).fill(1) };
  const request = async () => {
    const reply = once(worker!, 'message', { signal: AbortSignal.timeout(10000) });
    worker!.postMessage(input);
    return (await reply)[0];
  };
  assert.match((await request()).error, /ENOENT/);
  await mkdir(join(directory, 'public/talibus'), { recursive: true });
  const modelPath = join('public', TALIBUS_MODEL_PATH);
  await copyFile(modelPath, join(directory, modelPath));
  const recovered = await request();
  assert.ok(recovered.output instanceof Float32Array, recovered.error);
  assert.equal(recovered.output.length, 13);
  assert.ok(recovered.output.every(Number.isFinite));
  console.log('PASS the same Talibus Node Worker recovers when a missing model becomes available');
} finally {
  await worker?.terminate();
  await rm(directory, { recursive: true, force: true });
}
