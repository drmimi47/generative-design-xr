import { search } from './search.js';

/**
 * searchAsync(args) -> Promise<result>
 * Same input and output as search(), computed in a Web Worker. Falls back to
 * the main thread if workers are unavailable.
 */
let worker; // undefined: not started, false: unavailable
let seq = 0;
const pending = new Map();

function getWorker() {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.error) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
    worker.onerror = (e) => {
      console.warn('[search] worker failed, searching on the main thread:', e.message);
      worker = false;
      for (const p of pending.values()) p.fallback();
      pending.clear();
    };
  } catch {
    worker = false;
  }
  return worker;
}

export function searchAsync(args) {
  const w = getWorker();
  if (!w) return new Promise((resolve) => setTimeout(() => resolve(search(args)), 0));
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const fallback = () => {
      try { resolve(search(args)); } catch (err) { reject(err); }
    };
    pending.set(id, { resolve, reject, fallback });
    w.postMessage({ id, args });
  });
}
