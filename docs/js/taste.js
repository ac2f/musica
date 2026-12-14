// Learning the listener's taste from liked (♥) songs.
//
// 1) Which similarity dimensions matter to you?
//    When you like a result, we store how similar it was to the searched song in every
//    group (feel, style, timbre, ...) and the average of the same groups over all
//    candidates of that search. A group whose similarity is consistently higher for
//    liked songs than for the rest of the pool ("lift") is one you care about.
//    Likes without that context (older saves) fall back to cohesion: how alike the
//    liked songs are among themselves in each group, versus random pool pairs.
//
// 2) What do your liked songs feel like? Average emotion profile -> mood tags,
//    and a "taste similarity" used to gently boost matching candidates in searches.
import { GROUPS, DEFAULT_WEIGHTS, vectorize, buildScaler, compare, feelSimilarity } from './similarity.js';

export const MIN_LIKES = 3;
const GROUP_IDS = GROUPS.map((g) => g.id);

const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);

// Average group similarities of a ranked list (stored with each like as its baseline)
export function baselineOf(ranked) {
  const base = {};
  for (const id of GROUP_IDS) {
    const vals = ranked.map((t) => t.groups?.[id]).filter((v) => v != null);
    if (vals.length) base[id] = mean(vals);
  }
  return base;
}

function contextLifts(likes) {
  const lifts = {}, counts = {};
  for (const l of likes) {
    const c = l.likeCtx;
    if (!c?.groups || !c?.base) continue;
    for (const id of GROUP_IDS) {
      if (c.groups[id] == null || c.base[id] == null) continue;
      lifts[id] = (lifts[id] || 0) + (c.groups[id] - c.base[id]);
      counts[id] = (counts[id] || 0) + 1;
    }
  }
  for (const id in lifts) lifts[id] /= counts[id];
  return { lifts, n: Math.max(0, ...Object.values(counts)) };
}

function pairwise(items, ctx) {
  const sums = {}, counts = {};
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const r = compare(items[i].features, items[j].features, ctx.vecs.get(items[i].id), ctx.vecs.get(items[j].id), ctx);
      for (const [id, v] of Object.entries(r.groups)) { sums[id] = (sums[id] || 0) + v; counts[id] = (counts[id] || 0) + 1; }
    }
  }
  const out = {};
  for (const id in sums) out[id] = sums[id] / counts[id];
  return out;
}

function makeCtx(items) {
  const vecs = new Map(items.map((t) => [t.id, vectorize(t.features)]));
  const scaler = buildScaler([...vecs.values()]);
  const withML = items.filter((t) => t.features.ml);
  let mu = null;
  if (withML.length >= 3) {
    const dim = withML[0].features.ml.emb.length;
    mu = new Array(dim).fill(0);
    for (const t of withML) for (let i = 0; i < dim; i++) mu[i] += t.features.ml.emb[i] / withML.length;
  }
  return { vecs, scaler, mu };
}

function cohesionLifts(likes, pool) {
  const L = likes.filter((t) => t.features).slice(0, 25);
  const ids = new Set(L.map((t) => t.id));
  const P = pool.filter((t) => t.features && !ids.has(t.id));
  if (L.length < MIN_LIKES || P.length < 8) return { lifts: {}, n: 0 };
  // deterministic sample of the pool, same size as the likes
  const step = Math.max(1, Math.floor(P.length / L.length));
  const S = P.filter((_, i) => i % step === 0).slice(0, L.length);
  const ctx = makeCtx([...L, ...P]);
  const inLikes = pairwise(L, ctx), inPool = pairwise(S, ctx);
  const lifts = {};
  for (const id of GROUP_IDS) if (inLikes[id] != null && inPool[id] != null) lifts[id] = inLikes[id] - inPool[id];
  return { lifts, n: L.length };
}

// Returns null when there is not enough data, otherwise
// { weights (for searching: learned, blended with defaults while few likes), importance (learned 0.1..2),
//   confidence, lifts, n, method: 'context'|'cohesion'|'mixed', top: [ids], low: [ids] }
export function learnWeights(likes, pool = []) {
  const withCtx = likes.filter((l) => l.likeCtx?.groups);
  const a = withCtx.length >= MIN_LIKES ? contextLifts(withCtx) : { lifts: {}, n: 0 };
  const b = likes.length - withCtx.length >= 2 || !a.n ? cohesionLifts(likes, pool) : { lifts: {}, n: 0 };
  if (!a.n && !b.n) return null;
  const lifts = {};
  for (const id of GROUP_IDS) {
    const parts = [];
    if (a.lifts[id] != null) parts.push([a.lifts[id], a.n]);
    // cohesion differences are naturally smaller; scale them to a comparable range
    if (b.lifts[id] != null) parts.push([b.lifts[id] * 1.5, b.n]);
    const w = parts.reduce((s, [, n]) => s + n, 0);
    if (w) lifts[id] = parts.reduce((s, [v, n]) => s + v * n, 0) / w;
  }
  const ids = Object.keys(lifts);
  if (!ids.length) return null;
  // map lift -> weight: neutral 1.0, +0.15 lift ~ 2.0, -0.15 ~ 0.2; confidence grows with likes
  const conf = Math.min(1, (a.n + b.n) / 10);
  const weights = { ...DEFAULT_WEIGHTS };
  const importance = {};
  for (const id of ids) {
    const learned = Math.max(0.1, Math.min(2, 1 + lifts[id] / 0.15));
    importance[id] = Math.round(learned * 10) / 10;
    weights[id] = Math.round((conf * learned + (1 - conf) * DEFAULT_WEIGHTS[id]) * 10) / 10;
  }
  const sorted = ids.sort((x, y) => lifts[y] - lifts[x]);
  return {
    weights,
    importance,
    confidence: conf,
    lifts,
    n: a.n + b.n,
    method: a.n && b.n ? 'mixed' : a.n ? 'context' : 'cohesion',
    top: sorted.filter((id) => lifts[id] > 0.02).slice(0, 2),
    low: sorted.filter((id) => lifts[id] < -0.02).slice(-2).reverse(),
  };
}

// Average emotion of liked songs, in the same shape as features.ml (for moodTags)
export function moodProfile(likes) {
  const ml = likes.map((l) => l.features?.ml).filter(Boolean);
  if (ml.length < 2) return null;
  const keys = Object.keys(ml[0].mood);
  const mood = {};
  for (const k of keys) mood[k] = mean(ml.map((m) => m.mood[k]));
  return { mood, valence: mean(ml.map((m) => m.valence)), arousal: mean(ml.map((m) => m.arousal)), n: ml.length };
}

// Taste similarity of a candidate: mean of its 3 closest likes (feel 60%, style 40%)
export function tasteScorer(likes, mu) {
  const L = likes.map((l) => l.features?.ml).filter(Boolean);
  if (L.length < 2) return null;
  const cos = (a, b) => {
    let d = 0, x = 0, y = 0;
    for (let i = 0; i < a.length; i++) {
      const p = a[i] - (mu ? mu[i] : 0), q = b[i] - (mu ? mu[i] : 0);
      d += p * q; x += p * p; y += q * q;
    }
    return x && y ? d / Math.sqrt(x * y) : 0;
  };
  return (ml) => {
    if (!ml) return null;
    const sims = L.map((l) => 0.6 * feelSimilarity(ml, l) + 0.4 * (cos(ml.emb, l.emb) + 1) / 2).sort((p, q) => q - p);
    return mean(sims.slice(0, 3));
  };
}
