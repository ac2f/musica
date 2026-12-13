import { searchTracks, parseLink, resolveLink, spotifySearchUrl, appleSearchUrl, appleMusicLink } from './sources.js';
import { candidatePool } from './candidates.js';
import { featuresFor, initAnalysis } from './audio.js';
import { GROUPS, DEFAULT_WEIGHTS, PRESETS, rank, explain, moodTags } from './similarity.js';
import { keyName } from './features.js';
import { load, save } from './store.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = { feel: 'var(--g0)', style: 'var(--g6)', timbre: 'var(--g1)', texture: 'var(--g2)', rhythm: 'var(--g3)', harmony: 'var(--g4)', energy: 'var(--g5)' };
// ?ml=off|wasm|webgl|cpu (debug / slow devices)
const ML_BACKEND = new URLSearchParams(location.search).get('ml') || 'auto';

const state = {
  seeds: load('seeds', []),
  weights: (() => { const w = load('weights', {}); return w.feel == null ? { ...DEFAULT_WEIGHTS } : { ...DEFAULT_WEIGHTS, ...w }; })(),
  ml: null,
  analysed: [],
  ranked: [],
  favs: load('favs', []),
  apple: load('apple', {}),
  run: null,
  lastSearch: [],
};
const settings = { wide: '1', size: '80', country: 'tr', same: false, ...load('settings', {}) };

// ---------- toast ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------- audio preview ----------
const player = $('#player');
let playingId = null;
function togglePlay(track, btn) {
  if (playingId === track.id && !player.paused) { player.pause(); return; }
  player.src = track.preview;
  player.play().then(() => { playingId = track.id; markPlaying(); }).catch(() => toast('Önizleme oynatılamadı'));
}
function markPlaying() {
  document.querySelectorAll('.cover-btn').forEach((b) => b.classList.toggle('playing', b.dataset.id === playingId && !player.paused));
}
player.addEventListener('pause', () => { markPlaying(); });
player.addEventListener('ended', () => { playingId = null; markPlaying(); });

// lookup for click delegation
const trackIndex = new Map();
const remember = (t) => { trackIndex.set(t.id, t); return t; };

function coverBtn(t) {
  return `<button class="cover-btn${playingId === t.id && !player.paused ? ' playing' : ''}" data-act="play" data-id="${esc(t.id)}" aria-label="${esc(t.title)} önizlemesini çal"><img class="cover" src="${esc(t.cover)}" alt="" loading="lazy"></button>`;
}

// ---------- search ----------
async function onSearch(e) {
  e?.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  const box = $('#search-results');
  box.hidden = false;
  box.innerHTML = '<p class="muted">Aranıyor…</p>';
  try {
    const link = parseLink(q);
    let query = q, note = '';
    if (link) {
      const r = await resolveLink(link, settings.country);
      if (r.track) { addSeed(r.track); box.hidden = true; $('#q').value = ''; return; }
      query = r.query;
      note = r.hint?.artist ? `${r.hint.artist} – ${r.hint.title}` : `Spotify linki: “${r.hint.title}”. Doğru sürümü seç:`;
    }
    const list = await searchTracks(query, 12);
    state.lastSearch = list.map(remember);
    box.innerHTML = (note ? `<p class="muted small">${esc(note)}</p>` : '') + (list.length
      ? list.map((t) => `<div class="track">${coverBtn(t)}<div><div class="t-title">${esc(t.title)}</div><div class="t-artist">${esc(t.artist)} · ${esc(t.album)}</div></div><button class="pill" data-act="seed" data-id="${esc(t.id)}">Seç</button></div>`).join('')
      : '<p class="muted">Sonuç bulunamadı. Sanatçı ve şarkı adını birlikte yazmayı dene.</p>');
  } catch (err) {
    box.innerHTML = `<p class="muted">${esc(err.message || 'Arama başarısız')}</p>`;
  }
}

// ---------- seeds ----------
function addSeed(t) {
  if (state.seeds.some((s) => s.id === t.id)) { toast('Bu şarkı zaten seçili'); return; }
  if (state.seeds.length >= 3) state.seeds.shift();
  const { features, score, groups, ...clean } = t;
  state.seeds.push(clean);
  save('seeds', state.seeds);
  $('#search-results').hidden = true;
  renderSeeds();
  $('#seed-area').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderSeeds() {
  const has = state.seeds.length > 0;
  $('#seed-area').hidden = !has;
  $('#empty').hidden = has || state.ranked.length > 0;
  $('#seeds').innerHTML = state.seeds.map((s) => {
    remember(s);
    const f = s.features;
    const tags = f?.ml ? ` · ${esc(moodTags(f.ml).join(', '))}` : '';
    const meta = f ? `${Math.round(f.bpm)} BPM · ${esc(keyName(f))}${tags}` : esc(s.album);
    return `<div class="track seed">${coverBtn(s)}<div><div class="t-title">${esc(s.title)}</div><div class="t-artist">${esc(s.artist)}</div><div class="meta">${meta}</div></div><button class="x" data-act="unseed" data-id="${esc(s.id)}" aria-label="Kaldır">×</button></div>`;
  }).join('');
}

// ---------- tuning UI ----------
function renderTune() {
  $('#presets').innerHTML = PRESETS.map((p) => `<button data-preset="${p.id}" aria-pressed="${GROUPS.every((g) => Math.abs((p.w[g.id] ?? 0) - state.weights[g.id]) < 1e-6)}">${p.label}</button>`).join('');
  $('#sliders').innerHTML = GROUPS.map((g) => `<label class="slider"><b><span class="dot" style="background:${COLORS[g.id]}"></span><span>${g.label}<small>${g.hint}</small></span></b><input type="range" min="0" max="2" step="0.1" id="w-${g.id}" value="${state.weights[g.id]}"><output id="o-${g.id}">${state.weights[g.id].toFixed(1)}</output></label>`).join('');
  $('#opt-wide').value = settings.wide;
  $('#opt-size').value = settings.size;
  $('#opt-country').value = settings.country;
  $('#opt-same').checked = settings.same;
}
function refreshPresetState() {
  document.querySelectorAll('#presets button').forEach((b) => {
    const p = PRESETS.find((x) => x.id === b.dataset.preset);
    b.setAttribute('aria-pressed', String(GROUPS.every((g) => Math.abs((p.w[g.id] ?? 0) - state.weights[g.id]) < 1e-6)));
  });
}

// ---------- analysis run ----------
async function discover() {
  if (state.run) { state.run.abort(); }
  if (!state.seeds.length) return;
  const ctrl = new AbortController();
  state.run = ctrl;
  state.analysed = [];
  state.ranked = [];
  const size = +settings.size;
  $('#go').disabled = true;
  $('#progress').hidden = false;
  $('#results-area').hidden = true;
  $('#empty').hidden = true;
  setProgress(0, 'Analiz motoru hazırlanıyor');
  const info = await initAnalysis({ backend: ML_BACKEND, status: (st) => { if (st === 'model') setProgress(0, 'Duygu modeli yükleniyor (ilk seferde ~6 MB, sonra önbellekte)'); } });
  state.ml = info;
  if (!info.ok && ML_BACKEND !== 'off') toast('Duygu modeli bu cihazda açılamadı; yalnızca ses ölçümleriyle sıralanıyor');
  setProgress(0, 'Başlangıç şarkıları analiz ediliyor');

  try {
    for (const s of state.seeds) {
      if (!s.features) s.features = await featuresFor(s, { signal: ctrl.signal });
    }
    save('seeds', state.seeds);
    renderSeeds();
  } catch (err) {
    if (!ctrl.signal.aborted) toast(`Başlangıç şarkısı analiz edilemedi: ${err.message}`);
    finishRun(ctrl);
    return;
  }

  let found = 0, done = 0, failed = 0, finished = false;
  const queue = [];
  const waiters = [];
  const push = (t) => { queue.push(t); found++; waiters.splice(0).forEach((w) => w()); };
  const take = async () => {
    while (!queue.length) {
      if (finished || ctrl.signal.aborted) return null;
      await new Promise((r) => waiters.push(r));
    }
    return queue.shift();
  };

  const producer = (async () => {
    try {
      const gen = candidatePool(state.seeds, {
        wide: settings.wide === '1', size, includeSeedArtists: settings.same,
        onStatus: (m) => setProgress(done / size, m),
      });
      for await (const t of gen) {
        if (ctrl.signal.aborted) break;
        push(remember(t));
      }
    } catch (err) {
      toast(`Aday listesi alınamadı: ${err.message}`);
    } finally {
      finished = true;
      waiters.splice(0).forEach((w) => w());
    }
  })();

  const worker = async () => {
    for (;;) {
      const t = await take();
      if (!t) return;
      try {
        t.features = await featuresFor(t, { signal: ctrl.signal });
        state.analysed.push(t);
      } catch {
        failed++;
      }
      done++;
      if (ctrl.signal.aborted) return;
      setProgress(done / Math.max(size, found), `${state.analysed.length} şarkı analiz edildi · ${found} aday bulundu`);
      scheduleRank();
    }
  };
  await Promise.all([producer, ...Array.from({ length: 4 }, worker)]);
  if (state.run === ctrl) {
    rerank();
    setProgress(1, `Bitti: ${state.analysed.length} şarkı sesine göre karşılaştırıldı${failed ? ` (${failed} önizleme açılamadı)` : ''}`);
  }
  finishRun(ctrl);
}

function finishRun(ctrl) {
  if (state.run !== ctrl) return;
  state.run = null;
  $('#go').disabled = false;
  $('#stop').hidden = true;
  if (!state.ranked.length) $('#progress').hidden = !state.analysed.length;
}

function setProgress(frac, msg) {
  $('#stop').hidden = !state.run;
  $('#bar').style.width = `${Math.round(Math.min(1, frac) * 100)}%`;
  if (msg) $('#status').textContent = msg;
}

let rankTimer = null;
function scheduleRank() {
  if (rankTimer) return;
  rankTimer = setTimeout(() => { rankTimer = null; rerank(); }, 450);
}

function rerank() {
  const seeds = state.seeds.filter((s) => s.features);
  if (!seeds.length || state.analysed.length < 6) return;
  state.ranked = rank(seeds, state.analysed, state.weights).slice(0, 60);
  renderResults();
  appleResolver();
}

// ---------- results ----------
function actions(t) {
  const fav = state.favs.some((f) => f.id === t.id);
  const am = state.apple[t.id] || appleSearchUrl(t, settings.country);
  return `<div class="acts">
    <a class="act sp" href="${esc(spotifySearchUrl(t))}" target="_blank" rel="noopener">Spotify</a>
    <a class="act am" data-am="${esc(t.id)}" href="${esc(am)}" target="_blank" rel="noopener">Apple Music</a>
    <button class="act" data-act="seed" data-id="${esc(t.id)}" title="Bunu başlangıç şarkısı yap">＋ Tohum</button>
    <button class="act${fav ? ' on' : ''}" data-act="fav" data-id="${esc(t.id)}" aria-pressed="${fav}" aria-label="Kaydet">♥</button>
  </div>`;
}

function resultRow(t, seed) {
  const f = t.features;
  let why = '';
  if (seed && t.groups) {
    const ex = explain(seed, t);
    const mood = f.ml ? `His: ${esc(moodTags(f.ml).join(', '))} · ` : '';
    why = `<div class="why">${mood}en çok ${esc(ex.best.join(' ve '))} benziyor · ${Math.round(f.bpm)} BPM (seçilen: ${ex.tempo[0]}) · ${esc(keyName(f))} · <span title="Aday kaynağı">${esc(t.via)}</span></div>`;
  } else if (f) {
    const mood = f.ml ? `His: ${esc(moodTags(f.ml).join(', '))} · ` : '';
    why = `<div class="why">${mood}${Math.round(f.bpm)} BPM · ${esc(keyName(f))}</div>`;
  }
  const bars = t.groups ? `<div class="gbars">${GROUPS.filter((g) => t.groups[g.id] != null).map((g) => `<div class="gbar">${g.label}<i><b style="width:${Math.round(t.groups[g.id] * 100)}%;background:${COLORS[g.id]}"></b></i></div>`).join('')}</div>` : '';
  const score = t.score != null ? `<div class="score">${Math.round(t.score * 100)}<small>benzerlik</small></div>` : '<div></div>';
  return `<li class="res">${coverBtn(t)}<div><div class="t-title">${esc(t.title)}</div><div class="t-artist">${esc(t.artist)}</div></div>${score}${bars}${why}${actions(t)}</li>`;
}

function renderResults() {
  $('#results-area').hidden = !state.ranked.length;
  const seed = state.seeds[0];
  $('#results-title').textContent = state.seeds.length > 1 ? 'Seçilen şarkıların karışımına en yakın olanlar' : `“${seed?.title}” ile en yakın hissi verenler`;
  $('#results').innerHTML = state.ranked.map((t) => resultRow(t, seed)).join('');
}

function renderFavs() {
  $('#fav-count').textContent = state.favs.length ? `(${state.favs.length})` : '';
  $('#favs-empty').hidden = state.favs.length > 0;
  $('#favs').innerHTML = state.favs.map((t) => resultRow(remember(t))).join('');
}

// Upgrade Apple Music search links to direct track links (iTunes: ~20 req/min)
let resolving = false;
async function appleResolver() {
  if (resolving) return;
  resolving = true;
  try {
    for (;;) {
      const next = [...state.ranked.slice(0, 15), ...state.favs].find((t) => !(t.id in state.apple));
      if (!next) break;
      try {
        const url = await appleMusicLink(next, settings.country);
        state.apple[next.id] = url || appleSearchUrl(next, settings.country);
      } catch {
        // rate-limited or offline: keep the search link for now, retry in a minute
        setTimeout(appleResolver, 60000);
        break;
      }
      save('apple', state.apple);
      document.querySelectorAll(`a[data-am="${CSS.escape(next.id)}"]`).forEach((a) => { a.href = state.apple[next.id]; });
    }
  } finally {
    resolving = false;
  }
}

function listText(list) {
  return list.map((t, i) => `${i + 1}. ${t.artist} – ${t.title}${t.score != null ? ` (%${Math.round(t.score * 100)})` : ''}\n   ${spotifySearchUrl(t)}`).join('\n');
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Liste panoya kopyalandı'); } catch { toast('Kopyalanamadı'); }
}

// ---------- events ----------
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act],[data-preset]');
  if (!el) return;
  if (el.dataset.preset) {
    const p = PRESETS.find((x) => x.id === el.dataset.preset);
    state.weights = { ...p.w };
    save('weights', state.weights);
    renderTune();
    rerank();
    return;
  }
  const t = trackIndex.get(el.dataset.id) || state.favs.find((f) => f.id === el.dataset.id);
  if (!t) return;
  switch (el.dataset.act) {
    case 'play': togglePlay(t, el); break;
    case 'seed': addSeed(t); toast(`“${t.title}” başlangıç şarkısı oldu. Yeniden keşfetmek için düğmeye bas.`); break;
    case 'unseed':
      state.seeds = state.seeds.filter((s) => s.id !== t.id);
      save('seeds', state.seeds);
      renderSeeds();
      break;
    case 'fav': {
      const i = state.favs.findIndex((f) => f.id === t.id);
      if (i >= 0) state.favs.splice(i, 1); else state.favs.unshift({ ...t });
      save('favs', state.favs);
      document.querySelectorAll(`[data-act="fav"][data-id="${CSS.escape(t.id)}"]`).forEach((b) => { b.classList.toggle('on', i < 0); b.setAttribute('aria-pressed', String(i < 0)); });
      renderFavs();
      if (i < 0) appleResolver();
      break;
    }
  }
});

$('#sliders').addEventListener('input', (e) => {
  const id = e.target.id?.replace('w-', '');
  if (!GROUPS.some((g) => g.id === id)) return;
  state.weights[id] = +e.target.value;
  $(`#o-${id}`).textContent = state.weights[id].toFixed(1);
  save('weights', state.weights);
  refreshPresetState();
  scheduleRank();
});
for (const [sel, k] of [['#opt-wide', 'wide'], ['#opt-size', 'size'], ['#opt-country', 'country']]) {
  $(sel).addEventListener('change', (e) => { settings[k] = e.target.value; save('settings', settings); if (k === 'country') { state.apple = {}; save('apple', {}); } });
}
$('#opt-same').addEventListener('change', (e) => { settings.same = e.target.checked; save('settings', settings); });
$('#search-form').addEventListener('submit', onSearch);
$('#go').addEventListener('click', discover);
$('#stop').addEventListener('click', () => { state.run?.abort(); setProgress(1, `Durduruldu: ${state.analysed.length} şarkı analiz edildi`); });
$('#copy-results').addEventListener('click', () => copy(listText(state.ranked)));
$('#copy-favs').addEventListener('click', () => copy(listText(state.favs)));
$('#paste').addEventListener('click', async () => {
  try { $('#q').value = await navigator.clipboard.readText(); onSearch(); } catch { $('#q').focus(); toast('Linki arama kutusuna yapıştır'); }
});

function showTab(which) {
  const favs = which === 'favs';
  $('#view-discover').hidden = favs;
  $('#view-favs').hidden = !favs;
  $('#tab-discover').setAttribute('aria-selected', String(!favs));
  $('#tab-favs').setAttribute('aria-selected', String(favs));
  if (favs) renderFavs();
}
$('#tab-discover').addEventListener('click', () => showTab('discover'));
$('#tab-favs').addEventListener('click', () => showTab('favs'));

// ---------- boot ----------
renderTune();
renderSeeds();
renderFavs();

// Android share target / deep link: ?text=...&url=...
const params = new URLSearchParams(location.search);
const shared = [params.get('url'), params.get('text'), params.get('title'), params.get('q')].filter(Boolean).join(' ');
if (shared) {
  const link = parseLink(shared);
  $('#q').value = link ? (shared.match(/https?:\/\/\S+/)?.[0] || shared) : shared;
  history.replaceState(null, '', location.pathname);
  onSearch();
}

const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (isIOS && !standalone) $('#install-hint').textContent = ' Ana ekrana eklemek için Safari’de Paylaş → Ana Ekrana Ekle.';

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
window.__musica = state; // for debugging / e2e tests
