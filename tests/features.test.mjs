import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFeatures, estimateKey, keyName } from '../docs/js/features.js';

const SR = 22050;
function clickTrack(bpm, secs = 20) {
  const x = new Float32Array(SR * secs);
  const period = (60 / bpm) * SR;
  for (let t = 0; t < x.length; t += period) {
    const s = Math.round(t);
    for (let i = 0; i < 400 && s + i < x.length; i++) x[s + i] += Math.sin(i * 0.3) * Math.exp(-i / 60) * 0.8 + (Math.random() - 0.5) * 0.2 * Math.exp(-i / 40);
  }
  for (let i = 0; i < x.length; i++) x[i] += 0.02 * Math.sin((2 * Math.PI * 220 * i) / SR);
  return x;
}
function chord(freqs, secs = 10) {
  const x = new Float32Array(SR * secs);
  for (let i = 0; i < x.length; i++) for (const f of freqs) for (let h = 1; h <= 3; h++) x[i] += (0.2 / h) * Math.sin((2 * Math.PI * f * h * i) / SR);
  return x;
}

for (const bpm of [90, 120, 140]) {
  test(`tempo ${bpm} BPM`, () => {
    const f = extractFeatures(clickTrack(bpm), SR);
    const ratio = f.bpm / bpm;
    const ok = [0.5, 1, 2].some((k) => Math.abs(ratio / k - 1) < 0.04);
    assert.ok(ok, `estimated ${f.bpm}`);
    assert.ok(Math.abs(ratio - 1) < 0.04, `octave error: ${f.bpm}`);
  });
}

function concat(...parts) { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; }

test('A major I-IV-V-I progression -> A major key', () => {
  const f = extractFeatures(concat(chord([220, 277.18, 329.63], 3), chord([293.66, 369.99, 440], 3), chord([329.63, 415.3, 493.88], 3), chord([220, 277.18, 329.63], 3)), SR);
  assert.equal(keyName(f), 'A majör');
});

test('A minor chord -> A minor key', () => {
  const f = extractFeatures(chord([220, 261.63, 329.63]), SR);
  assert.equal(keyName(f), 'A minör');
});

test('key profile is transposition-invariant', () => {
  const c = [1, 0, 0.5, 0, 0.8, 0.6, 0, 0.9, 0, 0.5, 0, 0.3];
  const k1 = estimateKey(c);
  const k2 = estimateKey(c.map((_, i) => c[(i + 10) % 12]));
  assert.equal((k1.tonic + 12 - k2.tonic) % 12, 10);
  assert.equal(k1.mode, k2.mode);
});

test('brighter noise has higher centroid', () => {
  const a = new Float32Array(SR * 5), b = new Float32Array(SR * 5);
  let lp = 0;
  for (let i = 0; i < a.length; i++) { const n = Math.random() - 0.5; lp = lp * 0.95 + n * 0.05; a[i] = lp * 4; b[i] = n * 0.3; }
  assert.ok(extractFeatures(b, SR).centroid > extractFeatures(a, SR).centroid * 2);
});

test('rejects too-short audio', () => {
  assert.throws(() => extractFeatures(new Float32Array(1000), SR));
});

test('harmonic colour is transposition-invariant', () => {
  const a = extractFeatures(chord([220, 261.63, 329.63]), SR);
  const b = extractFeatures(chord([220 * 2 ** (3 / 12), 261.63 * 2 ** (3 / 12), 329.63 * 2 ** (3 / 12)]), SR);
  a.chromaDft.forEach((v, i) => assert.ok(Math.abs(v - b.chromaDft[i]) < 0.03, `dim ${i}: ${v} vs ${b.chromaDft[i]}`));
});
