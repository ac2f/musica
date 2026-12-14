import { searchTracks, parseLink, resolveLink, spotifySearchUrl, appleSearchUrl, appleMusicLink, refreshPreview } from './sources.js';
import { candidatePool } from './candidates.js';
import { featuresFor, initAnalysis } from './audio.js';
import { GROUPS, DEFAULT_WEIGHTS, PRESETS, rank, explain, moodTags } from './similarity.js';
import { keyName } from './features.js';
import { load, save, saveRun, listRuns, getRun, deleteRun, persistStorage } from './store.js';
import { learnWeights, moodProfile, tasteScorer, baselineOf, MIN_LIKES } from './taste.js';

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
  rankedAll: [],
  runId: null, // id of the search shown (new or from history)
  viewing: null, // history summary when an old search is open
  profile: null, // learned taste (weights) from likes
  pool: [], // reference tracks for taste learning when no search is open
};
const settings = { wide: '1', size: '80', country: 'tr', same: false, personal: true, ...load('settings', {}) };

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
const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
const STALE_MS = 12 * 60 * 1000;
async function togglePlay(track) {
  if (playingId === track.id && !player.paused) { player.pause(); return; }
  playingId = track.id;
  const stale = track.dzId && !(Date.now() - (track.fetchedAt || 0) < STALE_MS);
  try {
    if (stale) {
      // keep the gesture's permission to play (iOS) while we fetch a fresh signed link
      player.src = SILENT;
      player.play().catch(() => {});
      await refreshPreview(track);
      if (playingId !== track.id) return;
    }
    player.src = track.preview;
    await player.play();
    markPlaying();
  } catch {
    if (playingId === track.id) { playingId = null; toast('Önizleme oynatılamadı'); }
  }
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
  const { score, groups, taste, likeCtx, ...clean } = t;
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
function presets() {
  return state.profile ? [...PRESETS, { id: 'mine', label: 'Benim zevkim', w: state.profile.weights }] : PRESETS;
}
function renderTune() {
  $('#presets').innerHTML = presets().map((p) => `<button data-preset="${p.id}" aria-pressed="${GROUPS.every((g) => Math.abs((p.w[g.id] ?? 0) - state.weights[g.id]) < 1e-6)}">${p.label}</button>`).join('');
  $('#sliders').innerHTML = GROUPS.map((g) => `<label class="slider"><b><span class="dot" style="background:${COLORS[g.id]}"></span><span>${g.label}<small>${g.hint}</small></span></b><input type="range" min="0" max="2" step="0.1" id="w-${g.id}" value="${state.weights[g.id]}"><output id="o-${g.id}">${state.weights[g.id].toFixed(1)}</output></label>`).join('');
  $('#opt-wide').value = settings.wide;
  $('#opt-size').value = settings.size;
  $('#opt-country').value = settings.country;
  $('#opt-same').checked = settings.same;
  $('#opt-personal').checked = settings.personal;
  $('#opt-personal').disabled = !state.profile;
  $('#opt-personal').parentElement.title = state.profile ? '' : `En az ${MIN_LIKES} şarkıyı beğenince açılır`;
}
function refreshPresetState() {
  document.querySelectorAll('#presets button').forEach((b) => {
    const p = presets().find((x) => x.id === b.dataset.preset);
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
  state.rankedAll = [];
  state.runId = Date.now();
  state.viewing = null;
  $('#history-banner').hidden = true;
  persistStorage();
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
      if (state.analysed.length % 15 === 0) persistRun(true);
    }
  };
  await Promise.all([producer, ...Array.from({ length: 4 }, worker)]);
  if (state.run === ctrl) {
    rerank();
    setProgress(1, `Bitti: ${state.analysed.length} şarkı karşılaştırıldı ve geçmişe kaydedildi${failed ? ` (${failed} önizleme açılamadı)` : ''}`);
  }
  finishRun(ctrl);
  persistRun(false);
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
  const opts = settings.personal && state.profile && state.favs.length >= 2 ? { taste: (mu) => tasteScorer(state.favs, mu), alpha: 0.2 } : {};
  state.rankedAll = rank(seeds, state.analysed, state.weights, opts);
  state.ranked = state.rankedAll.slice(0, 60);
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
    const hit = t.taste != null && t.taste > 0.75 ? '<span class="tastehit">♥ zevkine yakın</span> · ' : '';
    why = `<div class="why">${hit}${mood}en çok ${esc(ex.best.join(' ve '))} benziyor · ${Math.round(f.bpm)} BPM (seçilen: ${ex.tempo[0]}) · ${esc(keyName(f))} · <span title="Aday kaynağı">${esc(t.via)}</span></div>`;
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
  $('#favs-empty').textContent = state.favs.length ? '' : 'Henüz beğendiğin şarkı yok. Sonuçlardaki ♥ düğmesiyle kaydet; Musica beğenilerinden zevkini öğrenir.';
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
    const p = presets().find((x) => x.id === el.dataset.preset);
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
      if (i >= 0) state.favs.splice(i, 1);
      else {
        const fav = { ...t, likedAt: Date.now() };
        delete fav.score; delete fav.taste; delete fav.groups;
        if (t.groups && state.rankedAll.length >= 10 && state.rankedAll.some((r) => r.id === t.id)) {
          fav.likeCtx = { groups: t.groups, base: baselineOf(state.rankedAll), runId: state.runId, seed: state.seeds.map((x) => x.title).join(' + ') };
        }
        state.favs.unshift(fav);
      }
      save('favs', state.favs);
      updateProfile();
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
$('#opt-personal').addEventListener('change', (e) => { settings.personal = e.target.checked; save('settings', settings); rerank(); });
$('#search-form').addEventListener('submit', onSearch);
$('#go').addEventListener('click', discover);
$('#stop').addEventListener('click', () => { state.run?.abort(); setProgress(1, `Durduruldu: ${state.analysed.length} şarkı analiz edildi ve geçmişe kaydedildi`); persistRun(false); });
$('#copy-results').addEventListener('click', () => copy(listText(state.ranked)));
$('#copy-favs').addEventListener('click', () => copy(listText(state.favs)));
$('#paste').addEventListener('click', async () => {
  try { $('#q').value = await navigator.clipboard.readText(); onSearch(); } catch { $('#q').focus(); toast('Linki arama kutusuna yapıştır'); }
});

function showTab(which) {
  for (const v of ['discover', 'history', 'favs']) {
    $(`#view-${v}`).hidden = v !== which;
    $(`#tab-${v}`).setAttribute('aria-selected', String(v === which));
  }
  if (which === 'favs') { renderFavs(); renderTaste(); }
  if (which === 'history') renderHistory();
  window.scrollTo(0, 0);
}
$('#tab-discover').addEventListener('click', () => showTab('discover'));
$('#tab-history').addEventListener('click', () => showTab('history'));
$('#tab-favs').addEventListener('click', () => showTab('favs'));
$('#history-back').addEventListener('click', () => showTab('history'));

// ---------- search history ----------
const slim = (t) => {
  const { score, groups, taste, likeCtx, ...rest } = t;
  return rest;
};
let saving = Promise.resolve();
function persistRun(partial) {
  if (state.viewing || !state.runId || state.analysed.length < 6) return;
  const seeds = state.seeds.filter((s) => s.features);
  const meta = {
    id: state.runId,
    at: state.runId,
    seeds: seeds.map((x) => ({ title: x.title, artist: x.artist, cover: x.cover })),
    count: state.analysed.length,
    top: state.ranked.slice(0, 3).map((t) => `${t.artist} – ${t.title}`),
    partial,
  };
  const full = { id: state.runId, at: state.runId, seeds: seeds.map(slim), tracks: state.analysed.map(slim), weights: state.weights, settings: { ...settings } };
  saving = saving.then(() => saveRun(meta, full)).catch(() => {});
  return saving;
}

const fmtDate = (ms) => new Date(ms).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

async function renderHistory() {
  const runs = await listRuns();
  $('#history-empty').hidden = runs.length > 0;
  $('#history').innerHTML = runs.map((r) => `<li class="run">
    <button class="run-main" data-run="${r.id}" aria-label="Aramayı aç">
      <span class="run-covers">${r.seeds.slice(0, 3).map((s) => `<img src="${esc(s.cover)}" alt="" loading="lazy">`).join('')}</span>
      <span class="run-body">
        <span class="run-title">${esc(r.seeds.map((s) => s.title).join(' + '))}</span>
        <span class="run-meta">${esc(r.seeds.map((s) => s.artist).join(', '))} · ${esc(fmtDate(r.at))} · ${r.count} şarkı${r.partial ? ' (yarım kaldı)' : ''}</span>
        <span class="run-top">${r.top.length ? `En üstte: ${esc(r.top.join(' · '))}` : ''}</span>
      </span>
    </button>
    <button class="x" data-delrun="${r.id}" aria-label="Aramayı sil">×</button>
  </li>`).join('');
}

async function openRun(id) {
  if (state.run) { toast('Önce süren aramayı durdur'); return; }
  const run = await getRun(id);
  if (!run) { toast('Bu arama bulunamadı'); renderHistory(); return; }
  state.seeds = run.seeds;
  save('seeds', state.seeds);
  state.analysed = run.tracks.map(remember);
  state.runId = run.id;
  state.viewing = { id: run.id, at: run.at };
  $('#history-label').textContent = `Geçmiş arama · ${fmtDate(run.at)} · ${run.tracks.length} şarkı`;
  $('#history-banner').hidden = false;
  $('#progress').hidden = true;
  $('#search-results').hidden = true;
  showTab('discover');
  renderSeeds();
  rerank();
  if (!state.ranked.length) toast('Bu aramada yeterli sonuç yok');
}

document.addEventListener('click', async (e) => {
  const open = e.target.closest('[data-run]');
  if (open) { openRun(+open.dataset.run); return; }
  const del = e.target.closest('[data-delrun]');
  if (del) {
    await deleteRun(+del.dataset.delrun);
    if (state.viewing?.id === +del.dataset.delrun) { state.viewing = null; $('#history-banner').hidden = true; }
    renderHistory();
    toast('Arama silindi');
  }
});

// ---------- taste profile ----------
async function tastePool() {
  if (state.analysed.length >= 10) return state.analysed;
  if (!state.pool.length) {
    const [last] = await listRuns();
    const run = last ? await getRun(last.id) : null;
    state.pool = run?.tracks || [];
  }
  return state.pool;
}

async function updateProfile() {
  const before = JSON.stringify(state.profile?.weights || null);
  state.profile = learnWeights(state.favs, await tastePool());
  renderTune();
  if (!$('#view-favs').hidden) renderTaste();
  if (settings.personal && JSON.stringify(state.profile?.weights || null) !== before) rerank();
}

function renderTaste() {
  const box = $('#taste');
  const p = state.profile;
  const mood = moodProfile(state.favs);
  if (!p) {
    const need = Math.max(0, MIN_LIKES - state.favs.length);
    box.innerHTML = `<h2>Zevk profilin</h2><p class="muted">${need ? `${need} şarkı daha beğenince` : 'Biraz daha beğeni toplanınca'} Musica, beğendiğin şarkıların arattığın şarkıya hangi açıdan benzediğini öğrenip aramalarını buna göre ayarlar.</p>`;
    return;
  }
  const label = (id) => GROUPS.find((g) => g.id === id).label.toLocaleLowerCase('tr');
  const top = p.top.map(label), low = p.low.map(label);
  const sentence = top.length
    ? `Beğendiğin şarkılar en çok <b>${esc(top.join(' ve '))}</b> bakımından öne çıkıyor${low.length ? `; <b>${esc(low.join(' ve '))}</b> senin için daha az belirleyici görünüyor` : ''}.`
    : 'Beğenilerin henüz belirgin bir yöne işaret etmiyor; dengeli ağırlıklar öneriliyor.';
  const shown = GROUPS.filter((g) => p.lifts[g.id] != null);
  box.innerHTML = `<h2>Zevk profilin</h2>
    <p>${sentence}</p>
    ${mood ? `<div class="tags">${moodTags(mood).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}<span class="tag">valans ${mood.valence.toFixed(1)} · enerji ${mood.arousal.toFixed(1)}</span></div>` : ''}
    <p class="muted small">Senin için önemi (1,0 = ortalama):</p>
    <div class="tbars">${shown.map((g) => `<div class="tbar"><span>${g.label}</span><i><b style="width:${Math.round((p.importance[g.id] / 2) * 100)}%;background:${COLORS[g.id]}"></b></i><output>${p.importance[g.id].toFixed(1)}</output></div>`).join('')}</div>
    <p class="muted small">${p.n} beğeniden öğrenildi (güven %${Math.round(p.confidence * 100)}; beğeni arttıkça artar). Arama ağırlıkları “Benim zevkim” ayarı olarak keşif ekranında hazır${settings.personal ? '; ayrıca aramalarda beğenilerinin hissine yakın şarkılar biraz öne çıkarılıyor' : ''}.</p>
    <button class="primary" id="apply-taste">Bu ağırlıklarla keşfet</button>`;
  $('#apply-taste').onclick = () => {
    state.weights = { ...p.weights };
    save('weights', state.weights);
    renderTune();
    showTab('discover');
    rerank();
    toast('“Benim zevkim” ağırlıkları uygulandı');
  };
}

// ---------- boot ----------
renderTune();
renderSeeds();
renderFavs();
updateProfile();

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
