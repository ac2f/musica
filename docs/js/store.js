// IndexedDB: audio feature cache + search history (+ localStorage helpers). Never throws.
import { FEATURE_VERSION } from './features.js';

let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve) => {
      try {
        const req = indexedDB.open('musica', 2);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains('features')) d.createObjectStore('features');
          // search history: light summaries for the list + full runs (all analysed tracks)
          if (!d.objectStoreNames.contains('runmeta')) d.createObjectStore('runmeta', { keyPath: 'id' });
          if (!d.objectStoreNames.contains('runs')) d.createObjectStore('runs', { keyPath: 'id' });
        };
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

// ---------- search history ----------
function req(store, mode, fn) {
  return db().then((d) => new Promise((resolve) => {
    if (!d) return resolve(null);
    try {
      const tx = d.transaction(store, mode);
      const r = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(r && 'result' in r ? r.result : true);
      tx.onerror = tx.onabort = () => resolve(null);
    } catch { resolve(null); }
  }));
}

export const MAX_RUNS = 40;

export async function saveRun(meta, full) {
  await req('runs', 'readwrite', (s) => s.put(full));
  await req('runmeta', 'readwrite', (s) => s.put(meta));
  const all = (await listRuns()) || [];
  for (const old of all.slice(MAX_RUNS)) await deleteRun(old.id);
}

export async function listRuns() {
  const all = await req('runmeta', 'readonly', (s) => s.getAll());
  return (all || []).sort((a, b) => b.at - a.at);
}

export function getRun(id) {
  return req('runs', 'readonly', (s) => s.get(id));
}

export async function deleteRun(id) {
  await req('runs', 'readwrite', (s) => s.delete(id));
  await req('runmeta', 'readwrite', (s) => s.delete(id));
}

// Ask the browser not to evict our data under storage pressure (best effort)
export function persistStorage() {
  try { navigator.storage?.persist?.(); } catch { /* ignore */ }
}
