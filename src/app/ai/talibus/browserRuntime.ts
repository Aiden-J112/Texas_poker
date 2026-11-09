import type { TalibusInference, TalibusModelInput } from './policy';

export type TalibusWorkerRequest = TalibusModelInput;
export type TalibusWorkerResponse = { output: Float32Array } | { error: string };

export function createTalibusBrowserRuntime() {
  let worker: Worker | null = null;

  function dispose(): void {
    worker?.terminate();
    worker = null;
  }

  const infer: TalibusInference = (input, signal) => {
    signal.throwIfAborted();
    const active = worker ??= new Worker(new URL('./talibus.worker.ts', import.meta.url), { type: 'module' });
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        active.removeEventListener('message', receive);
        active.removeEventListener('error', fail);
        signal.removeEventListener('abort', abort);
      };
      const receive = ({ data }: MessageEvent<TalibusWorkerResponse>) => {
        cleanup();
        if ('output' in data) resolve(data.output);
        else reject(new Error(data.error));
      };
      const fail = (event: ErrorEvent) => {
        cleanup();
        dispose();
        reject(new Error(event.message));
      };
      const abort = () => {
        cleanup();
        dispose();
        reject(signal.reason);
      };

      active.addEventListener('message', receive, { once: true });
      active.addEventListener('error', fail, { once: true });
      signal.addEventListener('abort', abort, { once: true });
      // Keep these tiny tensors in the caller as well, for independent diagnostics.
      active.postMessage(input);
    });
  };

  return { infer, dispose };
}
