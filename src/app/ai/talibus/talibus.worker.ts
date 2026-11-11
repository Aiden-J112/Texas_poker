import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from '../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url';
import glueUrl from '../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url';
import { createTalibusModelRunner, TALIBUS_MODEL_PATH, TALIBUS_MODEL_SHA256 } from './modelContract.js';
import type { TalibusWorkerRequest, TalibusWorkerResponse } from './browserRuntime';

const modelUrl = new URL(import.meta.env.BASE_URL + TALIBUS_MODEL_PATH, self.location.origin);
const hashBytes = TALIBUS_MODEL_SHA256.match(/../g)!.map(byte => parseInt(byte, 16));
const integrity = `sha256-${btoa(String.fromCharCode(...hashBytes))}`;

env.wasm.numThreads = 1;
env.wasm.wasmPaths = {
  wasm: new URL(wasmUrl, self.location.href).href,
  mjs: new URL(glueUrl, self.location.href).href
};

async function loadModel() {
  const response = await fetch(modelUrl, { integrity });
  if (!response.ok) throw new Error('Talibus model file could not be loaded');
  return InferenceSession.create(await response.arrayBuffer(), { executionProviders: ['wasm'] });
}

const runModel = createTalibusModelRunner(loadModel, Tensor);

let queue: Promise<void> = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<TalibusWorkerRequest>) => {
  // Suggestions and bot decisions may arrive together; keep session.run calls serial
  // and correlate each response with its request id.
  queue = queue.then(async () => {
    try {
      const response: TalibusWorkerResponse = { id: data.id, output: await runModel(data) };
      self.postMessage(response);
    } catch (error) {
      const response: TalibusWorkerResponse = { id: data.id, error: error instanceof Error ? error.message : String(error) };
      self.postMessage(response);
    }
  }).catch(() => {
    // Keep the serial queue usable even if posting a response fails.
  });
};
