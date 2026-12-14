// Download a 30 s preview, decode it on the phone, hand mono PCM to the analysis worker.
import { getFeatures, putFeatures } from './store.js';
import { refreshPreview } from './sources.js';

const STALE_MS = 12 * 60 * 1000;

let decodeCtx = null;

function ctx() {
  if (!decodeCtx) {
    const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    decodeCtx = new C(1, 44100, 44100);
  }
  return decodeCtx;
}

function decode(buf) {
  const c = ctx();
  return new Promise((resolve, reject) => {
    const p = c.decodeAudioData(buf, resolve, (e) => reject(e || new Error('Ses çözülemedi')));
    if (p && p.then) p.then(resolve, reject);
  });
}

function toMono(ab) {
  const n = ab.length, ch = ab.numberOfChannels;
  if (ch === 1) return new Float32Array(ab.getChannelData(0));
  const mono = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = ab.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / ch;
  }
  return mono;
}

// ---------- analysis workers (DSP + MusiCNN emotion model) ----------
// One worker per ~3 cores (max 2): each holds its own copy of the model.
const POOL = (navigator.hardwareConcurrency || 2) >= 6 ? 2 : 1;
const workers = [];
let seq = 0;
const pending = new Map();
let readyPromise = null;
let onStatus = () => {};
let mlOk = false;
const queue = [];

function spawn() {
  const w = new Worker(new URL('./analysis-worker.js', import.meta.url));
  w.busy = true; // until its model is ready
  w.onmessage = (e) => {
    const d = e.data;
    if (d.status) { onStatus(d.status); return; }
    if (d.ready) { w.busy = false; w.readyResolve?.(d.ready); pump(); return; }
    const p = pending.get(d.id);
    pending.delete(d.id);
    w.busy = false;
    pump();
    if (p) d.error ? p.reject(new Error(d.error)) : p.resolve(d.features);
  };
  w.onerror = (e) => {
    e.preventDefault();
    w.busy = false;
    for (const [id, p] of pending) if (p.worker === w) { p.reject(new Error('Analiz motoru hata verdi')); pending.delete(id); }
    pump();
  };
  return w;
}

function pump() {
  while (queue.length) {
    const w = workers.find((x) => !x.busy);
    if (!w) return;
    const job = queue.shift();
    w.busy = true;
    pending.get(job.id).worker = w;
    w.postMessage({ id: job.id, pcm: job.pcm, sr: job.sr }, [job.pcm.buffer]);
  }
}

// Load the model(s) once; resolves to { ok, backend, error } of the first worker
export function initAnalysis({ backend = 'auto', status } = {}) {
  if (status) onStatus = status;
  if (!readyPromise) {
    const readies = [];
    for (let i = 0; i < POOL; i++) {
      const w = spawn();
      workers.push(w);
      readies.push(new Promise((resolve) => { w.readyResolve = resolve; }));
      w.postMessage({ init: { backend } });
    }
    readyPromise = readies[0].then((r) => { mlOk = !!r.ok; return { ...r, workers: POOL }; });
  }
  return readyPromise;
}

async function analyse(pcm, sr) {
  await initAnalysis();
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    queue.push({ id, pcm, sr });
    pump();
  });
}

export async function featuresFor(track, { signal } = {}) {
  const cached = await getFeatures(track.id);
  if (cached && (cached.ml || !mlOk)) return cached;
  if (track.dzId && !(Date.now() - (track.fetchedAt || 0) < STALE_MS)) await refreshPreview(track);
  const res = await fetch(track.preview, { signal });
  if (!res.ok) throw new Error(`Önizleme indirilemedi (${res.status})`);
  const buf = await res.arrayBuffer();
  const ab = await decode(buf);
  const f = await analyse(toMono(ab), ab.sampleRate);
  putFeatures(track.id, f);
  return f;
}

// run tasks with limited concurrency
export async function runPool(items, limit, fn) {
  let i = 0;
  const next = async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } };
  await Promise.all(Array.from({ length: limit }, next));
}
