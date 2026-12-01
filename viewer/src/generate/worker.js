import { search } from './search.js';

// Runs the generative search off the main thread, so the room keeps rendering
// at full rate while ~1,300 options are scored.
self.onmessage = (e) => {
  const { id, args } = e.data;
  try {
    self.postMessage({ id, result: search(args) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.stack || err) });
  }
};
