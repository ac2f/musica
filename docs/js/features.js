// Pure DSP feature extraction. No DOM / Web Audio dependency so it runs in a
// Web Worker and in Node tests alike.
// Input: mono Float32Array at `sr` Hz (22050 expected). Output: plain object.

export const FEATURE_VERSION = 3;

const N = 2048;
const HOP = 512;
const N_MEL = 40;
const N_MFCC = 13; // we keep 1..12

let cache = null;

function setup(sr) {
  if (cache && cache.sr === sr) return cache;
  const half = N / 2;
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // bit reversal + twiddles for radix-2 FFT
  const bits = Math.log2(N);
  const rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(half), sin = new Float64Array(half);
  for (let i = 0; i < half; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / N);
    sin[i] = -Math.sin((2 * Math.PI * i) / N);
  }
  const freqs = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) freqs[k] = (k * sr) / N;

  // Mel filterbank (Slaney-ish, triangular, area-normalised)
  const hz2mel = (f) => 2595 * Math.log10(1 + f / 700);
  const mel2hz = (m) => 700 * (10 ** (m / 2595) - 1);
  const fmin = 30, fmax = Math.min(8000, sr / 2);
  const mPts = [];
  for (let i = 0; i < N_MEL + 2; i++) mPts.push(mel2hz(hz2mel(fmin) + ((hz2mel(fmax) - hz2mel(fmin)) * i) / (N_MEL + 1)));
  const mel = [];
  for (let m = 0; m < N_MEL; m++) {
    const lo = mPts[m], c = mPts[m + 1], hi = mPts[m + 2];
    const k0 = Math.floor((lo * N) / sr), k1 = Math.ceil((hi * N) / sr);
    const w = [];
    const norm = 2 / (hi - lo);
    for (let k = Math.max(1, k0); k <= Math.min(half, k1); k++) {
      const f = freqs[k];
      let v = 0;
      if (f > lo && f <= c) v = (f - lo) / (c - lo);
      else if (f > c && f < hi) v = (hi - f) / (hi - c);
      if (v > 0) w.push([k, v * norm]);
    }
    mel.push(w);
  }
  // DCT-II matrix
  const dct = [];
  for (let c = 0; c < N_MFCC; c++) {
    const row = new Float64Array(N_MEL);
    for (let m = 0; m < N_MEL; m++) row[m] = Math.cos((Math.PI * c * (m + 0.5)) / N_MEL);
    dct.push(row);
  }
  // chroma analysis range (bins) 55 Hz .. 2 kHz
  const kLo = Math.max(2, Math.ceil((55 * N) / sr)), kHi = Math.min(half - 1, Math.floor((2000 * N) / sr));
  cache = { sr, win, rev, cos, sin, freqs, mel, dct, kLo, kHi };
  return cache;
}

function fft(re, im, s) {
  const n = re.length;
  for (let i = 0; i < n; i++) {
    const j = s.rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const halfSize = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < halfSize; j++, k += step) {
        const a = i + j, b = a + halfSize;
        const tr = re[b] * s.cos[k] - im[b] * s.sin[k];
        const ti = re[b] * s.sin[k] + im[b] * s.cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

const mean = (a) => { let s = 0; for (const v of a) s += v; return a.length ? s / a.length : 0; };
const std = (a, m = mean(a)) => { let s = 0; for (const v of a) s += (v - m) ** 2; return a.length ? Math.sqrt(s / a.length) : 0; };
function pct(a, p) {
  if (!a.length) return 0;
  const s = Array.from(a).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))))];
}

// Krumhansl-Kessler key profiles
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

function corr(a, b) {
  const ma = mean(a), mb = mean(b);
  let n = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    n += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? n / Math.sqrt(da * db) : 0;
}

export function estimateKey(chroma) {
  let best = { r: -2, tonic: 0, mode: 'major' }, bestMaj = -2, bestMin = -2;
  for (let t = 0; t < 12; t++) {
    const rot = Array.from({ length: 12 }, (_, i) => chroma[(i + t) % 12]);
    const rM = corr(rot, MAJOR), rm = corr(rot, MINOR);
    bestMaj = Math.max(bestMaj, rM); bestMin = Math.max(bestMin, rm);
    if (rM > best.r) best = { r: rM, tonic: t, mode: 'major' };
    if (rm > best.r) best = { r: rm, tonic: t, mode: 'minor' };
  }
  return { ...best, modeScore: bestMaj - bestMin };
}

export function estimateTempo(onset, frameRate) {
  const n = onset.length;
  // local-mean removal + half-wave
  const w = Math.round(frameRate * 0.5);
  const o = new Float64Array(n);
  let acc = 0;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { acc += onset[i]; pre[i + 1] = acc; }
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w), b = Math.min(n, i + w + 1);
    o[i] = Math.max(0, onset[i] - (pre[b] - pre[a]) / (b - a));
  }
  const minLag = Math.floor((60 * frameRate) / 220), maxLag = Math.min(n - 1, Math.ceil((60 * frameRate) / 50));
  let ac0 = 0;
  for (let i = 0; i < n; i++) ac0 += o[i] * o[i];
  if (!ac0) return { bpm: 0, clarity: 0 };
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += o[i] * o[i + lag];
    ac[lag] = s / (n - lag) * n; // unbiased-ish
  }
  let bestLag = minLag, bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * frameRate) / lag;
    // perceptual prior centred at 120 BPM, sigma 1 octave; add harmonic support (2x lag)
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.0) ** 2);
    const harm = 2 * lag <= maxLag + 1 ? 0.5 * ac[2 * lag] : 0;
    const score = (ac[lag] + harm) * prior;
    if (score > bestScore) { bestScore = score; bestLag = lag; }
  }
  // parabolic interpolation
  let lag = bestLag;
  const y0 = ac[bestLag - 1], y1 = ac[bestLag], y2 = ac[bestLag + 1];
  const den = y0 - 2 * y1 + y2;
  if (den < 0) lag = bestLag + (0.5 * (y0 - y2)) / den;
  return { bpm: (60 * frameRate) / lag, clarity: Math.max(0, Math.min(1, ac[bestLag] / ac0)) };
}

export function extractFeatures(samples, sr = 22050) {
  const s = setup(sr);
  const half = N / 2;
  const nFrames = Math.max(0, Math.floor((samples.length - N) / HOP) + 1);
  if (nFrames < 20) throw new Error('Ses çok kısa');
  const re = new Float64Array(N), im = new Float64Array(N);
  const mag = new Float64Array(half + 1);
  const mfccFrames = [];
  const cen = [], bw = [], roll = [], flat = [], zcr = [], rmsDb = [], bass = [], high = [];
  const flux = new Float64Array(nFrames);
  const chroma = new Float64Array(12);
  let prevLogMel = null;
  const loudest = (() => { let m = 0; for (let i = 0; i < samples.length; i++) m = Math.max(m, Math.abs(samples[i])); return m; })();
  const silence = loudest * 0.01;

  for (let f = 0; f < nFrames; f++) {
    const off = f * HOP;
    let e = 0, z = 0;
    for (let i = 0; i < N; i++) {
      const x = samples[off + i];
      e += x * x;
      if (i && (x >= 0) !== (samples[off + i - 1] >= 0)) z++;
      re[i] = x * s.win[i];
      im[i] = 0;
    }
    const rms = Math.sqrt(e / N);
    fft(re, im, s);
    let sumMag = 0, sumP = 0, sumF = 0, logSum = 0, nb = 0, pBass = 0, pHigh = 0;
    for (let k = 0; k <= half; k++) {
      const m = Math.hypot(re[k], im[k]);
      mag[k] = m;
      const p = m * m;
      const fr = s.freqs[k];
      sumMag += m; sumF += fr * m; sumP += p;
      if (fr < 150) pBass += p;
      if (fr > 4000) pHigh += p;
      if (fr >= 50 && fr <= 8000) { logSum += Math.log(p + 1e-12); nb++; }
    }
    // log-mel
    const logMel = new Float64Array(N_MEL);
    for (let m = 0; m < N_MEL; m++) {
      let v = 0;
      for (const [k, w] of s.mel[m]) v += w * mag[k] * mag[k];
      logMel[m] = 10 * Math.log10(v + 1e-10);
    }
    if (prevLogMel) {
      let fl = 0;
      for (let m = 0; m < N_MEL; m++) fl += Math.max(0, logMel[m] - prevLogMel[m]);
      flux[f] = fl / N_MEL;
    }
    prevLogMel = logMel;
    rmsDb.push(20 * Math.log10(rms + 1e-9));
    if (rms < silence) continue; // skip silent frames for spectral stats

    const c = sumMag ? sumF / sumMag : 0;
    cen.push(c);
    let b = 0;
    for (let k = 0; k <= half; k++) b += mag[k] * (s.freqs[k] - c) ** 2;
    bw.push(sumMag ? Math.sqrt(b / sumMag) : 0);
    let cum = 0, r = 0;
    for (let k = 0; k <= half; k++) { cum += mag[k] * mag[k]; if (cum >= 0.85 * sumP) { r = s.freqs[k]; break; } }
    roll.push(r);
    let arith = 0;
    for (let k = 0; k <= half; k++) { const fr = s.freqs[k]; if (fr >= 50 && fr <= 8000) arith += mag[k] * mag[k]; }
    flat.push(nb && arith ? Math.exp(logSum / nb) / (arith / nb) : 0);
    zcr.push(z / N);
    bass.push(sumP ? pBass / sumP : 0);
    high.push(sumP ? pHigh / sumP : 0);

    const mf = new Float64Array(N_MFCC);
    for (let ci = 0; ci < N_MFCC; ci++) {
      let v = 0;
      const row = s.dct[ci];
      for (let m = 0; m < N_MEL; m++) v += row[m] * logMel[m];
      mf[ci] = v / N_MEL;
    }
    mfccFrames.push(mf);

    const ch = new Float64Array(12);
    let mx = 0;
    // spectral peaks with parabolic interpolation -> exact pitch class
    let peakMax = 0;
    for (let k = s.kLo; k <= s.kHi; k++) peakMax = Math.max(peakMax, mag[k]);
    const thr = peakMax * 0.05;
    for (let k = s.kLo; k <= s.kHi; k++) {
      const b = mag[k];
      if (b < thr || b < mag[k - 1] || b < mag[k + 1]) continue;
      const la = Math.log(mag[k - 1] + 1e-12), lb = Math.log(b + 1e-12), lc = Math.log(mag[k + 1] + 1e-12);
      const d = la - 2 * lb + lc;
      const p = d < 0 ? (0.5 * (la - lc)) / d : 0;
      const freq = ((k + p) * sr) / N;
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      ch[pc] += b;
    }
    for (let i = 0; i < 12; i++) mx = Math.max(mx, ch[i]);
    if (mx) for (let i = 0; i < 12; i++) chroma[i] += ch[i] / mx;
  }
  if (mfccFrames.length < 10) throw new Error('Ses analiz edilemeyecek kadar sessiz');

  const mfccMean = [], mfccStd = [];
  for (let ci = 1; ci < N_MFCC; ci++) {
    const col = mfccFrames.map((r) => r[ci]);
    const m = mean(col);
    mfccMean.push(m);
    mfccStd.push(std(col, m));
  }
  const chromaSum = chroma.reduce((a, b) => a + b, 0) || 1;
  const chromaN = Array.from(chroma, (v) => v / chromaSum);
  const key = estimateKey(chromaN);
  // transposition-invariant harmonic colour: |DFT| of the chroma vector (k = 1..6)
  const chromaDft = [];
  for (let k = 1; k <= 6; k++) {
    let r = 0, i2 = 0;
    for (let n = 0; n < 12; n++) { r += chromaN[n] * Math.cos((2 * Math.PI * k * n) / 12); i2 -= chromaN[n] * Math.sin((2 * Math.PI * k * n) / 12); }
    chromaDft.push(Math.hypot(r, i2));
  }

  const frameRate = sr / HOP;
  const tempo = estimateTempo(flux, frameRate);
  // onset density: peaks above adaptive threshold
  const fm = mean(flux), fs = std(flux, fm);
  let peaks = 0;
  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] > fm + 0.7 * fs && flux[i] >= flux[i - 1] && flux[i] > flux[i + 1]) peaks++;
  }
  const loud = rmsDb.filter((v) => v > -80);
  const loudMean = mean(loud);

  return {
    v: FEATURE_VERSION,
    duration: samples.length / sr,
    mfccMean,
    mfccStd,
    centroid: mean(cen),
    centroidStd: std(cen),
    bandwidth: mean(bw),
    rolloff: mean(roll),
    flatness: mean(flat),
    zcr: mean(zcr),
    bassRatio: mean(bass),
    highRatio: mean(high),
    bpm: tempo.bpm,
    pulseClarity: tempo.clarity,
    onsetRate: peaks / (samples.length / sr),
    fluxMean: fm,
    fluxStd: fs,
    chroma: chromaN,
    chromaDft,
    keyTonic: key.tonic,
    keyMode: key.mode,
    keyClarity: key.r,
    modeScore: key.modeScore,
    loudness: loudMean,
    loudnessStd: std(loud, loudMean),
    dynRange: pct(loud, 95) - pct(loud, 10),
  };
}

export function keyName(f) {
  return `${NOTE_NAMES[f.keyTonic]} ${f.keyMode === 'major' ? 'majör' : 'minör'}`;
}
