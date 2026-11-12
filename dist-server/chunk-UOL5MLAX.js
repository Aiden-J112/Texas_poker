// src/app/ai/talibus/modelContract.js
var TALIBUS_MODEL_PATH = "talibus/strategy_shared_best_ring.onnx";
var TALIBUS_MODEL_SHA256 = "b3473f08c0dda9611babaa14f646b2ec5bb0d28b225fc10f599a45b472842af2";
var TALIBUS_INPUT_SIZE = 510;
var TALIBUS_ACTION_COUNT = 13;
function createTalibusModelRunner(loadModel, Tensor) {
  let session;
  return async ({ features, actionMask }) => {
    session ?? (session = loadModel().catch((error) => {
      session = void 0;
      throw error;
    }));
    const engine = await session;
    const result = await engine.run({
      input: new Tensor("float32", features, [1, TALIBUS_INPUT_SIZE]),
      action_mask: new Tensor("float32", actionMask, [1, TALIBUS_ACTION_COUNT])
    });
    const output = result.output?.data;
    if (!(output instanceof Float32Array)) throw new Error("Invalid Talibus output tensor");
    return output;
  };
}

export {
  TALIBUS_MODEL_PATH,
  TALIBUS_MODEL_SHA256,
  TALIBUS_INPUT_SIZE,
  TALIBUS_ACTION_COUNT,
  createTalibusModelRunner
};
