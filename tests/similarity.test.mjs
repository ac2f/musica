import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFeatures } from '../docs/js/features.js';
import { rank, tempoDistance } from '../docs/js/similarity.js';
import { parseLink } from '../docs/js/sources.js';

const SR = 22050;
function tone(f0, bpm, bright, secs = 12, seed = 1) {
  let r = seed;
  const rnd = () => ((r = (r * 16807) % 2147483647) / 2147483647) - 0.5;
  const x = new Float32Array(SR * secs), period = (60 / bpm) * SR;
  for (let i = 0; i < x.length; i++) {
    let v = 0;
    for (let h = 1; h <= 8; h++) v += Math.sin((2 * Math.PI * f0 * h * i) / SR) * (bright ** (h - 1)) / h;
    const ph = (i % period) / period;
    x[i] = 0.2 * v * (0.4 + 0.6 * Math.exp(-ph * 6)) + 0.05 * rnd() * Math.exp(-ph * 30);
  }
  return x;
}

test('tempo distance is octave invariant', () => {
  assert.ok(tempoDistance(70, 140) < 1e-9);
  assert.ok(tempoDistance(120, 124) < 0.06);
  assert.ok(tempoDistance(90, 128) > 0.3);
});

test('closest-sounding candidate ranks first', () => {
  const mk = (id, ...a) => ({ id, features: extractFeatures(tone(...a), SR) });
  const seed = mk('seed', 220, 100, 0.5, 12, 1);
  const cands = [
    mk('twin', 233, 102, 0.52, 12, 7), // nearly the same sound, other key
    mk('bright-fast', 220, 160, 0.95, 12, 3),
    mk('dark-slow', 110, 70, 0.1, 12, 4),
    mk('mid', 330, 130, 0.8, 12, 5),
  ];
  const r = rank([seed], cands);
  assert.equal(r[0].id, 'twin', r.map((x) => `${x.id}:${x.score.toFixed(2)}`).join(' '));
  assert.ok(r[0].score > r[r.length - 1].score);
});

test('parses shared links', () => {
  assert.deepEqual(parseLink('Listen https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh?si=abc'), { kind: 'spotify', id: '4iV5W9uYEdYUVa79Axb7Rh', url: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh' });
  assert.equal(parseLink('https://open.spotify.com/intl-tr/track/4iV5W9uYEdYUVa79Axb7Rh').kind, 'spotify');
  assert.deepEqual(parseLink('https://music.apple.com/tr/album/weird-fishes-arpeggi/1109714933?i=1109715168'), { kind: 'apple', id: '1109715168' });
  assert.deepEqual(parseLink('https://music.apple.com/tr/song/weird-fishes/1109715168'), { kind: 'apple', id: '1109715168' });
  assert.deepEqual(parseLink('https://www.deezer.com/tr/track/138546809'), { kind: 'deezer', id: '138546809' });
  assert.equal(parseLink('radiohead'), null);
});
