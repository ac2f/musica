// MusiCNN input features, bit-compatible with Essentia's TensorflowInputMusiCNN
// (verified against essentia.js: identical within float precision).
// 16 kHz mono, 512-sample Hann frames, hop 256, 96 Slaney mel bands (0-8 kHz,
// unit_tri), power spectrum, log10(1 + 10000 * x).

export const MUSICNN_SR = 16000;
export const PATCH = 187; // frames per model input (~3 s)
export const BANDS = 96;
const N = 512, HOP = 256;

let tables = null;
function setup() {
  if (tables) return tables;
  const hz2mel = (f) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
  const mel2hz = (m) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));
  const lo = hz2mel(0), hi = hz2mel(8000);
  const edges = Array.from({ length: BANDS + 2 }, (_, i) => mel2hz(lo + ((hi - lo) * i) / (BANDS + 1)));
  const filters = [];
  for (let b = 0; b < BANDS; b++) {
    const l = edges[b], c = edges[b + 1], r = edges[b + 2], scale = 2 / (r - l);
    const ks = [], ws = [];
    for (let k = 0; k <= N / 2; k++) {
      const f = (k * MUSICNN_SR) / N;
      if (f > l && f < r) { ks.push(k); ws.push(scale * (f <= c ? (f - l) / (c - l) : (r - f) / (r - c))); }
    }
    filters.push([Int32Array.from(ks), Float64Array.from(ws)]);
  }
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 9; b++) r |= ((i >> b) & 1) << (8 - b); rev[i] = r; }
  const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / N); sin[i] = -Math.sin((2 * Math.PI * i) / N); }
  tables = { filters, win, rev, cos, sin };
  return tables;
}

// Returns Float32Array [frames * 96] and the frame count.
export function musicnnMel(x) {
  const { filters, win, rev, cos, sin } = setup();
  // Essentia frames are centred: frame f starts at f*HOP - HOP (zero-padded at the start)
  const frames = Math.max(0, Math.floor((x.length - HOP) / HOP));
  const out = new Float32Array(frames * BANDS);
  const re = new Float64Array(N), im = new Float64Array(N), p = new Float64Array(N / 2 + 1);
  for (let f = 0; f < frames; f++) {
    const s = f * HOP - HOP;
    for (let i = 0; i < N; i++) { const j = rev[i], k = s + i; re[j] = k >= 0 && k < x.length ? x[k] * win[i] : 0; im[j] = 0; }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * cos[k] - im[b] * sin[k], ti = re[b] * sin[k] + im[b] * cos[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
    }
    for (let k = 0; k <= N / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
    for (let b = 0; b < BANDS; b++) {
      const [ks, ws] = filters[b];
      let v = 0;
      for (let i = 0; i < ks.length; i++) v += ws[i] * p[ks[i]];
      out[f * BANDS + b] = Math.log10(1 + 10000 * v);
    }
  }
  return { data: out, frames };
}

// Pick up to `max` evenly spaced, non-overlapping patches -> Float32Array [n*187*96]
export function patches(mel, max = 6) {
  const total = Math.floor(mel.frames / PATCH);
  const n = Math.min(max, total);
  if (!n) return { data: new Float32Array(0), n: 0 };
  const out = new Float32Array(n * PATCH * BANDS);
  for (let i = 0; i < n; i++) {
    const idx = n === 1 ? Math.floor((total - 1) / 2) : Math.round((i * (total - 1)) / (n - 1));
    out.set(mel.data.subarray(idx * PATCH * BANDS, (idx + 1) * PATCH * BANDS), i * PATCH * BANDS);
  }
  return { data: out, n };
}

// Band-limited (windowed-sinc, Blackman) resampler with a precomputed polyphase table.
const PHASES = 512;
const kernelCache = new Map();
function kernel(ratio) {
  const key = ratio.toFixed(6);
  if (kernelCache.has(key)) return kernelCache.get(key);
  const cutoff = Math.min(1, 1 / ratio) * 0.95; // relative to input Nyquist
  const half = Math.ceil(12 * Math.max(1, ratio));
  const taps = 2 * half;
  const table = new Float32Array((PHASES + 1) * taps);
  for (let q = 0; q <= PHASES; q++) {
    const frac = q / PHASES;
    let norm = 0;
    for (let j = 0; j < taps; j++) {
      const d = frac + half - 1 - j; // t - k, k = c - half + 1 + j
      const s = Math.abs(d) < 1e-9 ? 1 : Math.sin(Math.PI * cutoff * d) / (Math.PI * cutoff * d);
      const w = Math.abs(d) >= half ? 0 : 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half);
      table[q * taps + j] = s * w;
      norm += s * w;
    }
    for (let j = 0; j < taps; j++) table[q * taps + j] /= norm;
  }
  const k = { half, taps, table };
  kernelCache.set(key, k);
  return k;
}

export function resample(x, srIn, srOut) {
  if (srIn === srOut) return x;
  const ratio = srIn / srOut;
  const { half, taps, table } = kernel(ratio);
  const outLen = Math.floor(x.length / ratio);
  const y = new Float32Array(outLen);
  const last = x.length - 1;
  for (let n = 0; n < outLen; n++) {
    const t = n * ratio, c = Math.floor(t);
    const off = Math.round((t - c) * PHASES) * taps;
    const k0 = c - half + 1;
    let acc = 0;
    if (k0 >= 0 && k0 + taps - 1 <= last) {
      for (let j = 0; j < taps; j++) acc += x[k0 + j] * table[off + j];
    } else {
      for (let j = 0; j < taps; j++) { const k = k0 + j; if (k >= 0 && k <= last) acc += x[k] * table[off + j]; }
    }
    y[n] = acc;
  }
  return y;
}
