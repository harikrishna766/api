/**
 * bcrypt on worker threads.
 *
 * bcryptjs is plain JavaScript: on the main thread every hash (~0.5 s at 12 rounds) blocks the whole server, and
 * hashes can't run in parallel. Here they run on a small pool of worker threads instead, so requests keep being
 * served while hashing, and bulk work (e.g. hundreds of logins from an Excel upload) uses several CPU cores.
 */
import os from 'os';
import { Worker } from 'worker_threads';

// Inline CommonJS so it works the same under ts-node and from dist/. bcryptjs is resolved from the app's folder.
const WORKER_SOURCE = `
const { parentPort } = require('worker_threads');
const bcrypt = require(require.resolve('bcryptjs', { paths: [process.cwd(), ${JSON.stringify(__dirname)}] }));
parentPort.on('message', ({ id, op, a, b }) => {
  try {
    const result = op === 'hash' ? bcrypt.hashSync(a, b) : bcrypt.compareSync(a, b);
    parentPort.postMessage({ id, result });
  } catch (error) {
    parentPort.postMessage({ id, error: error && error.message ? error.message : String(error) });
  }
});
`;

type Job =
  | { op: 'hash'; a: string; b: number }
  | { op: 'compare'; a: string; b: string };

interface Pending {
  worker: Worker;
  resolve: (value: string | boolean) => void;
  reject: (error: Error) => void;
}

/** Leave a core for the main thread; at most 4 so a big upload can't starve everything else. */
const POOL_SIZE = Math.max(1, Math.min(4, os.cpus().length - 1));

let workers: Worker[] = [];
let nextWorker = 0;
let nextId = 0;
const pending = new Map<number, Pending>();
/** Jobs in flight per worker: a busy worker keeps the process alive, an idle one doesn't. */
const busy = new Map<Worker, number>();

const track = (worker: Worker, delta: number) => {
  const count = (busy.get(worker) ?? 0) + delta;
  busy.set(worker, count);
  if (count > 0) worker.ref();
  else worker.unref();
};

const startWorker = (): Worker => {
  const worker = new Worker(WORKER_SOURCE, { eval: true });
  worker.on('message', ({ id, result, error }: { id: number; result?: string | boolean; error?: string }) => {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    track(worker, -1);
    if (error !== undefined) job.reject(new Error(error));
    else job.resolve(result as string | boolean);
  });
  worker.on('error', (error) => {
    // A crashed worker fails every job still waiting and is replaced on the next call.
    for (const [id, job] of pending) {
      if (job.worker !== worker) continue;
      job.reject(error);
      pending.delete(id);
    }
    busy.delete(worker);
    workers = workers.filter((w) => w !== worker);
  });
  // Idle workers must not keep the process alive (scripts such as migrate should still exit).
  worker.unref();
  return worker;
};

const run = (job: Job): Promise<string | boolean> => {
  while (workers.length < POOL_SIZE) workers.push(startWorker());
  const worker = workers[nextWorker % workers.length];
  nextWorker += 1;
  const id = (nextId += 1);
  return new Promise((resolve, reject) => {
    pending.set(id, { worker, resolve, reject });
    track(worker, 1);
    worker.postMessage({ id, ...job });
  });
};

export const passwordHasher = {
  hash: (plain: string, rounds: number): Promise<string> => run({ op: 'hash', a: plain, b: rounds }) as Promise<string>,
  compare: (plain: string, hash: string): Promise<boolean> => run({ op: 'compare', a: plain, b: hash }) as Promise<boolean>,
};
