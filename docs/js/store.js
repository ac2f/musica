// Tiny IndexedDB cache for audio features (+ localStorage helpers). Never throws.
import { FEATURE_VERSION } from './features.js';

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve) => {
      try {
        const req = indexedDB.open('musica', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('features');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }
  return dbp;
}

export async function getFeatures(id) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const r = d.transaction('features').objectStore('features').get(`${FEATURE_VERSION}:${id}`);
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

export async function putFeatures(id, f) {
  const d = await db();
  if (!d) return;
  try { d.transaction('features', 'readwrite').objectStore('features').put(f, `${FEATURE_VERSION}:${id}`); } catch { /* ignore */ }
}

export function load(k, fallback) {
  try { const v = localStorage.getItem(`musica:${k}`); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
export function save(k, v) {
  try { localStorage.setItem(`musica:${k}`, JSON.stringify(v)); } catch { /* ignore */ }
}
