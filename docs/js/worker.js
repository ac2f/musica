import { extractFeatures } from './features.js';

self.onmessage = (e) => {
  const { id, pcm, sr } = e.data;
  try {
    self.postMessage({ id, features: extractFeatures(pcm, sr) });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
