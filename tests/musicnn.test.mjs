import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { musicnnMel, patches, resample, PATCH, BANDS } from '../docs/js/musicnn.js';

test('mel input matches Essentia TensorflowInputMusiCNN', () => {
  const sr = 16000, x = new Float32Array(sr * 2);
  for (let i = 0; i < x.length; i++) { const t = i / sr; x[i] = 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 1760 * t * (1 + t / 4)) + 0.1 * Math.sin(2 * Math.PI * 5000 * t) * (Math.floor(t * 8) % 2); }
  const ref = JSON.parse(fs.readFileSync(new URL('./fixtures/musicnn-mel.json', import.meta.url)));
  const m = musicnnMel(x);
  for (const [i, row] of ref.frames) {
    for (let b = 0; b < BANDS; b++) assert.ok(Math.abs(m.data[i * BANDS + b] - row[b]) < 1e-3, `frame ${i} band ${b}: ${m.data[i * BANDS + b]} vs ${row[b]}`);
  }
});

test('patches are evenly spaced 187x96 blocks', () => {
  const frames = PATCH * 10 + 5;
  const mel = { data: new Float32Array(frames * BANDS).map((_, i) => Math.floor(i / BANDS)), frames };
  const p = patches(mel, 6);
  assert.equal(p.n, 6);
  assert.equal(p.data.length, 6 * PATCH * BANDS);
  assert.equal(p.data[0], 0);
  assert.equal(p.data[5 * PATCH * BANDS], 9 * PATCH);
});

test('resampler keeps passband and removes aliasing', () => {
  const sr = 44100, x = new Float32Array(sr);
  for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 1000 * i) / sr) + Math.sin((2 * Math.PI * 12000 * i) / sr);
  const y = resample(x, sr, 16000);
  assert.equal(y.length, 16000);
  let peak = 0;
  for (let i = 500; i < 15500; i++) peak = Math.max(peak, Math.abs(y[i]));
  assert.ok(peak > 0.97 && peak < 1.05, `peak ${peak}`);
});
