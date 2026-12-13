// Download a 30 s preview, decode it on the phone, hand mono 22.05 kHz PCM to a worker.
import { getFeatures, putFeatures } from './store.js';

const TARGET_SR = 22050;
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

function toMono22k(ab) {
  const n = ab.length, ch = ab.numberOfChannels;
  const mono = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = ab.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / ch;
  }
  if (ab.sampleRate === TARGET_SR) return mono;
  const ratio = ab.sampleRate / TARGET_SR;
  const out = new Float32Array(Math.floor(n / ratio));
  if (ratio === 2) {
    for (let i = 0; i < out.length; i++) {
      const j = 2 * i;
      out[i] = 0.25 * (mono[j - 1] || 0) + 0.5 * mono[j] + 0.25 * (mono[j + 1] || 0);
    }
  } else {
    for (let i = 0; i < out.length; i++) {
      const x = i * ratio, j = Math.floor(x), fr = x - j;
      out[i] = mono[j] * (1 - fr) + (mono[j + 1] || 0) * fr;
    }
  }
  return out;
}

// ---------- worker pool ----------
const workers = [];
const queue = [];
let seq = 0;
const pending = new Map();

function spawn() {
  const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  w.busy = false;
  w.onmessage = (e) => {
    const { id, features, error } = e.data;
    const p = pending.get(id);
    pending.delete(id);
    w.busy = false;
    pump();
    if (p) error ? p.reject(new Error(error)) : p.resolve(features);
  };
  w.onerror = (e) => { e.preventDefault(); };
  return w;
}

function pump() {
  while (queue.length) {
    const w = workers.find((x) => !x.busy);
    if (!w) return;
    const job = queue.shift();
    w.busy = true;
    w.postMessage({ id: job.id, pcm: job.pcm, sr: TARGET_SR }, [job.pcm.buffer]);
  }
}

function analyse(pcm) {
  if (!workers.length) {
    const n = Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) - 2));
    for (let i = 0; i < n; i++) workers.push(spawn());
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    queue.push({ id, pcm });
    pump();
  });
}

export async function featuresFor(track, { signal } = {}) {
  const cached = await getFeatures(track.id);
  if (cached) return cached;
  const res = await fetch(track.preview, { signal });
  if (!res.ok) throw new Error(`Önizleme indirilemedi (${res.status})`);
  const buf = await res.arrayBuffer();
  const ab = await decode(buf);
  const f = await analyse(toMono22k(ab));
  putFeatures(track.id, f);
  return f;
}

// run tasks with limited concurrency
export async function runPool(items, limit, fn) {
  let i = 0;
  const next = async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } };
  await Promise.all(Array.from({ length: limit }, next));
}
