import type { TalibusInference, TalibusModelInput } from './policy';

export type TalibusWorkerRequest = { id: number } & TalibusModelInput;
export type TalibusWorkerResponse =
  | { id: number; output: Float32Array }
  | { id: number; error: string };

interface PendingRequest {
  resolve: (output: Float32Array) => void;
  reject: (reason: unknown) => void;
  detach: () => void;
}

export function createTalibusBrowserRuntime() {
  let worker: Worker | null = null;
  let nextRequestId = 1;
  const pending = new Map<number, PendingRequest>();

  function failAll(error: Error): void {
    const requests = [...pending.values()];
    pending.clear();
    requests.forEach(request => {
      request.detach();
      request.reject(error);
    });
  }

  function dispose(): void {
    const active = worker;
    worker = null;
    active?.terminate();
    failAll(new Error('Talibus runtime disposed'));
  }

  function ensureWorker(): Worker {
    if (worker) return worker;
    const active = new Worker(new URL('./talibus.worker.ts', import.meta.url), { type: 'module' });
    worker = active;
    active.addEventListener('message', ({ data }: MessageEvent<TalibusWorkerResponse>) => {
      // Responses carry the request id so suggestions and bot decisions cannot consume each other.
      const request = pending.get(data.id);
      if (!request) return;
      pending.delete(data.id);
      request.detach();
      if ('output' in data) request.resolve(data.output);
      else request.reject(new Error(data.error));
    });
    active.addEventListener('error', (event: ErrorEvent) => {
      if (worker !== active) return;
      worker = null;
      active.terminate();
      failAll(new Error(event.message));
    });
    return active;
  }

  const infer: TalibusInference = (input, signal) => {
    signal.throwIfAborted();
    const active = ensureWorker();
    const id = nextRequestId++;
    return new Promise<Float32Array>((resolve, reject) => {
      const abort = () => {
        if (!pending.delete(id)) return;
        detach();
        // Keep the worker and its loaded model alive: the late response is ignored by id,
        // so an abandoned suggestion never forces the next decision to cold-load again.
        reject(signal.reason);
      };
      const detach = () => signal.removeEventListener('abort', abort);
      pending.set(id, { resolve, reject, detach });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      active.postMessage({ id, ...input } satisfies TalibusWorkerRequest);
    });
  };

  return { infer, dispose };
}
