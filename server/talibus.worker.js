import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';

const modelName = 'talibus/strategy_shared_best_ring.onnx';
const sha256 = 'b3473f08c0dda9611babaa14f646b2ec5bb0d28b225fc10f599a45b472842af2';
env.wasm.numThreads = 1;

async function loadModel() {
  let model;
  try {
    model = await readFile(new URL(`../dist/${modelName}`, import.meta.url));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    model = await readFile(new URL(`../public/${modelName}`, import.meta.url));
  }
  if (createHash('sha256').update(model).digest('hex') !== sha256) {
    throw new Error('Talibus model SHA-256 mismatch');
  }
  return InferenceSession.create(model, { executionProviders: ['wasm'] });
}

let session;
parentPort.on('message', async ({ features, actionMask }) => {
  try {
    session ??= loadModel();
    const engine = await session;
    const result = await engine.run({
      input: new Tensor('float32', features, [1, features.length]),
      action_mask: new Tensor('float32', actionMask, [1, actionMask.length])
    });
    const output = result.output?.data;
    if (!(output instanceof Float32Array)) throw new Error('Invalid Talibus output tensor');
    parentPort.postMessage({ output });
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
