import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import { createTalibusModelRunner, TALIBUS_MODEL_PATH, TALIBUS_MODEL_SHA256 } from '../src/app/ai/talibus/modelContract.js';

env.wasm.numThreads = 1;

async function loadModel() {
  let model;
  try {
    model = await readFile(new URL(`../dist/${TALIBUS_MODEL_PATH}`, import.meta.url));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    model = await readFile(new URL(`../public/${TALIBUS_MODEL_PATH}`, import.meta.url));
  }
  if (createHash('sha256').update(model).digest('hex') !== TALIBUS_MODEL_SHA256) {
    throw new Error('Talibus model SHA-256 mismatch');
  }
  return InferenceSession.create(model, { executionProviders: ['wasm'] });
}

const runModel = createTalibusModelRunner(loadModel, Tensor);
parentPort.on('message', async input => {
  try {
    parentPort.postMessage({ output: await runModel(input) });
  } catch (error) {
    parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
