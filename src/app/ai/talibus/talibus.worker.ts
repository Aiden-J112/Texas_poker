import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import wasmUrl from '../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url';
import glueUrl from '../../../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url';
import { TALIBUS_ACTION_COUNT, TALIBUS_INPUT_SIZE } from './policy';
import type { TalibusWorkerRequest, TalibusWorkerResponse } from './browserRuntime';

const modelUrl = new URL(import.meta.env.BASE_URL + 'talibus/strategy_shared_best_ring.onnx', self.location.origin);
const integrity = 'sha256-s0c/CMDdqWEbq6oU9kay7Fuw0osiX8EPWZpFtHKEKvI=';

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

let session: Promise<InferenceSession> | undefined;

self.onmessage = async ({ data }: MessageEvent<TalibusWorkerRequest>) => {
  try {
    session ??= loadModel();
    const engine = await session;
    const result = await engine.run({
      input: new Tensor('float32', data.features, [1, TALIBUS_INPUT_SIZE]),
      action_mask: new Tensor('float32', data.actionMask, [1, TALIBUS_ACTION_COUNT])
    });
    const output = result.output?.data;
    if (!(output instanceof Float32Array)) throw new Error('Invalid Talibus output tensor');
    const response: TalibusWorkerResponse = { output };
    self.postMessage(response);
  } catch (error) {
    const response: TalibusWorkerResponse = { error: error instanceof Error ? error.message : String(error) };
    self.postMessage(response);
  }
};
