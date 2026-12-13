// Group-wise, weighted, pool-normalised audio similarity.

export const GROUPS = [
  { id: 'timbre', label: 'Tını', hint: 'Enstrüman ve ses rengi' },
  { id: 'texture', label: 'Doku', hint: 'Parlaklık, bas, prodüksiyon' },
  { id: 'rhythm', label: 'Ritim', hint: 'Tempo, groove, vuruş yoğunluğu' },
  { id: 'harmony', label: 'Armoni', hint: 'Majör/minör, akor rengi' },
  { id: 'energy', label: 'Enerji', hint: 'Yükseklik ve dinamik' },
];

export const DEFAULT_WEIGHTS = { timbre: 1, texture: 0.8, rhythm: 0.9, harmony: 0.6, energy: 0.6 };

// feature -> [group, values[]] (tempo handled separately, octave invariant)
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
  for (const g of GROUPS.map((x) => x.id)) {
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

// Returns { total, groups: {id: 0..1} }
export function compare(fa, fb, va, vb, scaler, weights = DEFAULT_WEIGHTS) {
  const groups = {};
  let tot = 0, wsum = 0;
  for (const { id } of GROUPS) {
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
    const sim = n ? Math.exp(-sq / n / 4) : 0;
    groups[id] = sim;
    const w = Math.max(0, weights[id] ?? 0);
    tot += w * sim; wsum += w;
  }
  return { total: wsum ? tot / wsum : 0, groups };
}

// Rank candidates against one or more seeds. items: [{id, features}]
export function rank(seeds, candidates, weights) {
  const all = [...seeds, ...candidates];
  if (!seeds.length || !candidates.length) return [];
  const vecs = new Map(all.map((t) => [t.id, vectorize(t.features)]));
  const scaler = buildScaler([...vecs.values()]);
  return candidates
    .map((c) => {
      const per = seeds.map((s) => compare(s.features, c.features, vecs.get(s.id), vecs.get(c.id), scaler, weights));
      const groups = {};
      for (const { id } of GROUPS) groups[id] = per.reduce((a, p) => a + p.groups[id], 0) / per.length;
      return { ...c, score: per.reduce((a, p) => a + p.total, 0) / per.length, groups };
    })
    .sort((a, b) => b.score - a.score);
}

export function explain(seed, item) {
  const f = item.features, s = seed.features;
  const best = Object.entries(item.groups).sort((a, b) => b[1] - a[1]).slice(0, 2)
    .map(([id]) => GROUPS.find((g) => g.id === id).label.toLocaleLowerCase('tr'));
  return { best, tempo: [Math.round(s.bpm), Math.round(f.bpm)] };
}
