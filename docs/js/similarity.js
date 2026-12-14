// Group-wise, weighted audio similarity.
//  feel  : emotion model outputs (happy/sad/relaxed/aggressive/party + valence/arousal)
//  style : MusiCNN embedding (learned "musical character"), pool-centred cosine
//  others: hand-crafted DSP descriptors, robust z-scored over the pool

export const GROUPS = [
  { id: 'feel', label: 'Duygu', hint: 'Hüzün, neşe, gerginlik, sakinlik', ml: true },
  { id: 'style', label: 'Karakter', hint: 'Yapay zekâ ses parmak izi', ml: true },
  { id: 'timbre', label: 'Tını', hint: 'Enstrüman ve ses rengi' },
  { id: 'texture', label: 'Doku', hint: 'Parlaklık, bas, prodüksiyon' },
  { id: 'rhythm', label: 'Ritim', hint: 'Tempo, groove, vuruş yoğunluğu' },
  { id: 'harmony', label: 'Armoni', hint: 'Majör/minör, akor rengi' },
  { id: 'energy', label: 'Enerji', hint: 'Yükseklik ve dinamik' },
];
const DSP_GROUPS = GROUPS.filter((g) => !g.ml).map((g) => g.id);

export const PRESETS = [
  { id: 'feel', label: 'Aynı his', w: { feel: 2, style: 0.7, timbre: 0.2, texture: 0.2, rhythm: 0.5, harmony: 0.5, energy: 0.6 } },
  { id: 'style', label: 'Aynı tarz', w: { feel: 1, style: 2, timbre: 0.8, texture: 0.6, rhythm: 0.6, harmony: 0.4, energy: 0.4 } },
  { id: 'sound', label: 'Ses rengi', w: { feel: 0.6, style: 1, timbre: 1.6, texture: 1.3, rhythm: 0.4, harmony: 0.3, energy: 0.5 } },
  { id: 'groove', label: 'Groove', w: { feel: 0.8, style: 0.6, timbre: 0.4, texture: 0.4, rhythm: 1.8, harmony: 0.2, energy: 1 } },
];
export const DEFAULT_WEIGHTS = PRESETS[0].w;

const MOOD_KEYS = ['happy', 'sad', 'relaxed', 'aggressive', 'party'];
// distance (RMS over the feel vector) at which feel similarity drops to 1/e
const FEEL_SCALE = 0.25;

export function feelVector(ml) {
  return [...MOOD_KEYS.map((k) => ml.mood[k]), (ml.valence - 5) / 2, (ml.arousal - 5) / 2];
}

export function feelSimilarity(a, b) {
  const x = feelVector(a), y = feelVector(b);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i] - y[i]) ** 2;
  const d = Math.sqrt(s / x.length);
  return Math.exp(-((d / FEEL_SCALE) ** 2));
}

// Human-readable mood tags (Turkish)
export function moodTags(ml) {
  if (!ml) return [];
  const m = ml.mood, t = [];
  if (m.happy > 0.6) t.push('neşeli');
  if (m.sad > 0.6) t.push('hüzünlü');
  if (ml.valence < 4.3 && m.happy < 0.3) t.push('karanlık');
  if (m.aggressive > 0.5) t.push('sert');
  if (m.party > 0.6) t.push('hareketli');
  if (m.relaxed > 0.7 && m.aggressive < 0.3) t.push('sakin');
  if (ml.arousal > 5.8 && !t.includes('hareketli')) t.push('enerjik');
  if (!t.length) t.push(ml.valence >= 5 ? 'aydınlık' : 'düşünceli');
  return t.slice(0, 3);
}

// feature -> group vectors (DSP part; tempo handled separately, octave invariant)
export function vectorize(f) {
  return {
    timbre: [...f.mfccMean, ...f.mfccStd.map((v) => v * 0.7)],
    texture: [f.centroid, f.bandwidth, f.rolloff, Math.log(f.flatness + 1e-6), f.zcr, f.bassRatio, f.highRatio, f.centroidStd],
    rhythm: [f.pulseClarity, f.onsetRate, f.fluxMean, f.fluxStd],
    harmony: [f.modeScore, f.keyClarity, ...f.chromaDft],
    energy: [f.loudness, f.loudnessStd, f.dynRange],
  };
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Robust per-dimension scaling over the pool (median / MAD*1.4826, std fallback)
export function buildScaler(vectors) {
  const scaler = {};
  for (const g of DSP_GROUPS) {
    const dims = vectors[0][g].length;
    scaler[g] = [];
    for (let d = 0; d < dims; d++) {
      const col = vectors.map((v) => v[g][d]).filter(Number.isFinite);
      const med = median(col);
      let s = 1.4826 * median(col.map((v) => Math.abs(v - med)));
      if (!(s > 1e-9)) {
        const m = col.reduce((a, b) => a + b, 0) / col.length;
        s = Math.sqrt(col.reduce((a, b) => a + (b - m) ** 2, 0) / col.length);
      }
      scaler[g].push(s > 1e-9 ? s : 1);
    }
  }
  return scaler;
}

export function tempoDistance(a, b) {
  if (!(a > 0 && b > 0)) return 1;
  const r = Math.log2(a / b);
  return Math.min(Math.abs(r), Math.abs(r - 1), Math.abs(r + 1));
}

const clampZ = (z) => Math.max(-4, Math.min(4, z));

function centredCos(a, b, mu) {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    const p = a[i] - mu[i], q = b[i] - mu[i];
    d += p * q; x += p * p; y += q * q;
  }
  return x && y ? d / Math.sqrt(x * y) : 0;
}

// Returns { total, groups: {id: 0..1} }; ML groups are skipped when either side lacks model output.
export function compare(fa, fb, va, vb, ctx, weights = DEFAULT_WEIGHTS) {
  const { scaler, mu } = ctx;
  const groups = {};
  let tot = 0, wsum = 0;
  const hasML = fa.ml && fb.ml && mu;
  for (const { id, ml } of GROUPS) {
    let sim;
    if (ml) {
      if (!hasML) continue;
      sim = id === 'feel' ? feelSimilarity(fa.ml, fb.ml) : ((centredCos(fa.ml.emb, fb.ml.emb, mu) + 1) / 2) ** 1.5;
    } else {
      const a = va[id], b = vb[id], sc = scaler[id];
      let sq = 0, n = 0;
      for (let d = 0; d < a.length; d++) {
        const z = clampZ((a[d] - b[d]) / sc[d]);
        if (Number.isFinite(z)) { sq += z * z; n++; }
      }
      if (id === 'rhythm') {
        // 8% tempo difference ~ 1 robust std; counted twice (tempo matters)
        const tz = clampZ(tempoDistance(fa.bpm, fb.bpm) / 0.08);
        sq += 2 * tz * tz; n += 2;
      }
      sim = n ? Math.exp(-sq / n / 4) : 0;
    }
    groups[id] = sim;
    const w = Math.max(0, weights[id] ?? 0);
    tot += w * sim; wsum += w;
  }
  let total = wsum ? tot / wsum : 0;
  // emotion gate: a song that feels opposite cannot win on sound alone
  if (groups.feel != null) {
    const strength = Math.min(0.6, 0.3 * Math.max(0, weights.feel ?? 0));
    total *= 1 - strength * (1 - groups.feel);
  }
  return { total, groups };
}

// Rank candidates against one or more seeds. items: [{id, features}]
// opts.taste: (mu) => (ml) => 0..1 personal taste similarity; opts.alpha: its share of the score
export function rank(seeds, candidates, weights, opts = {}) {
  const all = [...seeds, ...candidates];
  if (!seeds.length || !candidates.length) return [];
  const vecs = new Map(all.map((t) => [t.id, vectorize(t.features)]));
  const scaler = buildScaler([...vecs.values()]);
  const withML = all.filter((t) => t.features.ml);
  let mu = null;
  if (withML.length >= 3) {
    const dim = withML[0].features.ml.emb.length;
    mu = new Array(dim).fill(0);
    for (const t of withML) for (let i = 0; i < dim; i++) mu[i] += t.features.ml.emb[i] / withML.length;
  }
  const ctx = { scaler, mu };
  const taste = opts.taste ? opts.taste(mu) : null;
  const alpha = opts.alpha ?? 0.2;
  return candidates
    .map((c) => {
      const per = seeds.map((s) => compare(s.features, c.features, vecs.get(s.id), vecs.get(c.id), ctx, weights));
      const groups = {};
      for (const { id } of GROUPS) {
        const vals = per.map((p) => p.groups[id]).filter((v) => v != null);
        if (vals.length) groups[id] = vals.reduce((a, v) => a + v, 0) / vals.length;
      }
      let score = per.reduce((a, p) => a + p.total, 0) / per.length;
      const t = taste ? taste(c.features.ml) : null;
      if (t != null) score = (1 - alpha) * score + alpha * t;
      return { ...c, score, groups, taste: t };
    })
    .sort((a, b) => b.score - a.score);
}

export function explain(seed, item) {
  const s = seed.features;
  const best = Object.entries(item.groups).sort((a, b) => b[1] - a[1]).slice(0, 2)
    .map(([id]) => GROUPS.find((g) => g.id === id).label.toLocaleLowerCase('tr'));
  return { best, tempo: [Math.round(s.bpm), Math.round(item.features.bpm)] };
}
