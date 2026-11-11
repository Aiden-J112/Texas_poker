import { Worker } from 'node:worker_threads';
import type { TalibusInference, TalibusModelInput } from '../src/app/ai/talibus/policy';

type Reply = { output: Float32Array } | { error: string };
type Job = {
  input: TalibusModelInput;
  resolve: (output: Float32Array) => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
  stop?: (reason: unknown) => void;
};

const MAX_WAITING = 8;

/** One worker per server, shared by every room. The caller supplies the decision deadline via its signal. */
export function createTalibusServerRuntime() {
  const queue: Job[] = [];
  let worker: Worker | undefined;
  let active: Job | undefined;
  let running: Promise<void> | undefined;
  let closed = false;

  const startWorker = () => {
    const started = new Worker(new URL('./talibus.worker.js', import.meta.url), { execArgv: [] });
    // A failure can also happen while no decision is awaiting a reply.
    started.on('error', () => {});
    started.once('exit', () => {
      if (worker === started) worker = undefined;
    });
    return started;
  };

  const run = async (job: Job) => {
    let responded = false;
    try {
      const current = worker ??= startWorker();
      const reply = await new Promise<Reply>((resolve, reject) => {
        const exit = (code: number) => reject(new Error(`Talibus worker exited (${code})`));
        current.once('message', resolve);
        current.once('error', reject);
        current.once('exit', exit);
        job.stop = reject;
        const cleanup = job.cleanup;
        job.cleanup = () => {
          cleanup();
          current.off('message', resolve);
          current.off('error', reject);
          current.off('exit', exit);
        };
        current.postMessage(job.input);
      });
      responded = true;
      if ('error' in reply) throw new Error(reply.error);
      job.resolve(reply.output);
    } catch (error) {
      job.reject(error);
    } finally {
      // Finish terminating a canceled/failed worker before accepting the next job.
      if (!responded && worker) {
        await worker.terminate();
        worker = undefined;
      }
      job.cleanup();
    }
  };

  function drain(): void {
    if (closed || running || queue.length === 0) return;
    const job = queue.shift()!;
    active = job;
    running = run(job).finally(() => {
      active = undefined;
      running = undefined;
      drain();
    });
  }

  const infer: TalibusInference = async (input, signal) => {
    signal.throwIfAborted();
    if (closed) throw new Error('Talibus worker is closed');
    if (queue.length >= MAX_WAITING) throw new Error('Talibus worker queue is full');
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (job.stop) {
          job.stop(signal.reason);
        } else {
          const index = queue.indexOf(job);
          if (index !== -1) queue.splice(index, 1);
          job.cleanup();
          reject(signal.reason);
        }
      };
      const job: Job = { input, resolve, reject, cleanup: () => signal.removeEventListener('abort', abort) };
      signal.addEventListener('abort', abort, { once: true });
      queue.push(job);
      drain();
    });
  };

  const close = async () => {
    closed = true;
    const error = new Error('Talibus worker is closed');
    for (const job of queue.splice(0)) {
      job.cleanup();
      job.reject(error);
    }
    active?.stop?.(error);
    await running;
    if (worker) {
      await worker.terminate();
      worker = undefined;
    }
  };

  return { infer, close };
}
