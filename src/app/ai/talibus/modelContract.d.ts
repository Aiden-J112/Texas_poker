import type { InferenceSession, Tensor } from 'onnxruntime-web/wasm';

export const TALIBUS_MODEL_PATH: string;
export const TALIBUS_MODEL_SHA256: string;
export const TALIBUS_INPUT_SIZE: number;
export const TALIBUS_ACTION_COUNT: number;
export function createTalibusModelRunner(
  loadModel: () => Promise<InferenceSession>,
  tensor: typeof Tensor
): (input: { features: Float32Array; actionMask: Float32Array }) => Promise<Float32Array>;
