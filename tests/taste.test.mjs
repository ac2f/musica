import test from 'node:test';
import assert from 'node:assert/strict';
import { learnWeights, moodProfile, tasteScorer, baselineOf, MIN_LIKES } from '../docs/js/taste.js';
import { rank } from '../docs/js/similarity.js';
import { extractFeatures } from '../docs/js/features.js';

const groupsOf = (o) => ({ feel: 0.5, style: 0.5, timbre: 0.5, texture: 0.5, rhythm: 0.5, harmony: 0.5, energy: 0.5, ...o });

test('needs a few likes before learning', () => {
  const like = { likeCtx: { groups: groupsOf({ feel: 0.9 }), base: groupsOf({}) } };
  assert.equal(learnWeights(Array(MIN_LIKES - 1).fill(like)), null);
});

test('likes that match on feel but not timbre -> feel up, timbre down', () => {
  const likes = Array.from({ length: 8 }, (_, i) => ({
    id: `l${i}`,
    likeCtx: { groups: groupsOf({ feel: 0.85 + (i % 3) * 0.03, timbre: 0.4, rhythm: 0.52 }), base: groupsOf({ feel: 0.45, timbre: 0.55 }) },
  }));
  const p = learnWeights(likes);
  assert.ok(p, 'profile expected');
  assert.ok(p.weights.feel > 1.8, `feel ${p.weights.feel}`);
  assert.ok(p.weights.timbre < 0.6, `timbre ${p.weights.timbre}`);
  assert.deepEqual(p.top[0], 'feel');
  assert.ok(p.low.includes('timbre'));
  assert.equal(p.method, 'context');
});

test('baseline averages group similarities', () => {
  const b = baselineOf([{ groups: { feel: 0.2, style: 0.4 } }, { groups: { feel: 0.6 } }]);
  assert.ok(Math.abs(b.feel - 0.4) < 1e-9);
  assert.ok(Math.abs(b.style - 0.4) < 1e-9);
});

const ml = (happy, sad, v, emb) => ({ mood: { happy, sad, relaxed: 1 - happy, aggressive: 0.05, party: happy / 2 }, valence: v, arousal: v, emb });
const E = (k) => Array.from({ length: 200 }, (_, i) => Math.sin(i * k));

test('mood profile and taste scorer prefer songs that feel like the likes', () => {
  const likes = [0.1, 0.12, 0.08].map((h, i) => ({ features: { ml: ml(h, 0.8, 4, E(1 + i * 0.01)) } }));
  const prof = moodProfile(likes);
  assert.ok(prof.mood.sad > 0.7 && prof.valence < 4.5);
  const score = tasteScorer(likes, null);
  assert.ok(score(ml(0.1, 0.8, 4, E(1))) > score(ml(0.95, 0.05, 6.5, E(3))) + 0.3);
});

test('rank applies the personal taste boost', () => {
  const SR = 22050;
  const tone = (f, bpm) => { const x = new Float32Array(SR * 8), per = (60 / bpm) * SR; for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * f * i) / SR) * (0.5 + 0.5 * Math.exp(-((i % per) / per) * 6)); return x; };
  const base = extractFeatures(tone(220, 100), SR);
  const seed = { id: 's', features: { ...base, ml: ml(0.5, 0.5, 5, E(2)) } };
  const a = { id: 'a', features: { ...base, ml: ml(0.1, 0.8, 4, E(1)) } };
  const b = { id: 'b', features: { ...base, ml: ml(0.9, 0.1, 6, E(3)) } };
  const fill = [5, 6, 7].map((k) => ({ id: `f${k}`, features: { ...extractFeatures(tone(150 + k * 30, 80 + k * 10), SR), ml: ml(0.5, 0.5, 5, E(k)) } }));
  const likes = [{ features: { ml: ml(0.1, 0.8, 4, E(1)) } }, { features: { ml: ml(0.12, 0.75, 4.1, E(1.01)) } }];
  const plain = rank([seed], [a, b, ...fill]);
  const personal = rank([seed], [a, b, ...fill], undefined, { taste: (mu) => tasteScorer(likes, mu), alpha: 0.3 });
  const gap = (r) => r.find((x) => x.id === 'a').score - r.find((x) => x.id === 'b').score;
  assert.ok(gap(personal) > gap(plain) + 0.05, `${gap(plain)} -> ${gap(personal)}`);
  assert.ok(personal.find((x) => x.id === 'a').taste > 0.9);
});
