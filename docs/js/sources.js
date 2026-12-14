// Keyless public music data sources usable straight from a phone browser.
//  - Deezer API: no CORS headers, but JSONP is supported (output=jsonp)
//  - Deezer preview CDN: CORS enabled (MP3, 30 s)
//  - iTunes Search API: CORS enabled (Apple Music links, AAC previews)
//  - Spotify oEmbed: CORS enabled (title of a shared Spotify link)

const DZ = 'https://api.deezer.com';
let jsonpSeq = 0;
let lastCall = 0;
const MIN_GAP = 120; // ms -> <= ~8 req/s, Deezer allows 50 / 5 s

async function throttle() {
  const now = Date.now();
  const wait = Math.max(0, lastCall + MIN_GAP - now);
  lastCall = now + wait;
  if (wait) await new Promise((r) => setTimeout(r, wait));
}

export async function deezer(path, params = {}, { retries = 2 } = {}) {
  await throttle();
  const cb = `__dz${Date.now().toString(36)}${jsonpSeq++}`;
  const q = new URLSearchParams({ ...params, output: 'jsonp', callback: cb });
  const url = `${DZ}${path}${path.includes('?') ? '&' : '?'}${q}`;
  const data = await new Promise((resolve, reject) => {
    const el = document.createElement('script');
    const timer = setTimeout(() => done(new Error('Deezer zaman aşımı')), 12000);
    function done(err, val) {
      clearTimeout(timer);
      delete window[cb];
      el.remove();
      err ? reject(err) : resolve(val);
    }
    window[cb] = (val) => done(null, val);
    el.onerror = () => done(new Error('Deezer bağlantı hatası'));
    el.src = url;
    document.head.appendChild(el);
  });
  if (data && data.error) {
    if (retries > 0 && (data.error.code === 4 || /quota/i.test(data.error.message || ''))) {
      await new Promise((r) => setTimeout(r, 1500));
      return deezer(path, params, { retries: retries - 1 });
    }
    throw new Error(`Deezer: ${data.error.message || 'hata'}`);
  }
  return data;
}

export function normTrack(t, via = '') {
  if (!t || !t.id || !t.preview) return null;
  return {
    id: `dz:${t.id}`,
    dzId: t.id,
    title: t.title_short || t.title,
    fullTitle: t.title,
    artist: t.artist?.name || '',
    artistId: t.artist?.id,
    album: t.album?.title || '',
    albumId: t.album?.id,
    cover: t.album?.cover_medium || t.album?.cover || '',
    preview: t.preview,
    duration: t.duration,
    rank: t.rank || 0,
    isrc: t.isrc,
    link: t.link,
    via,
    fetchedAt: Date.now(), // Deezer preview URLs expire after ~15 minutes
  };
}

export async function searchTracks(q, limit = 15) {
  const r = await deezer('/search', { q, limit });
  return (r.data || []).map((t) => normTrack(t, 'search')).filter(Boolean);
}

export async function trackById(id) {
  return normTrack(await deezer(`/track/${id}`), 'link');
}

// ---------- iTunes / Apple Music ----------
let itunesNext = 0;
const ITUNES_GAP = 3200; // public limit is ~20 req/min

export async function itunes(path, params) {
  const now = Date.now();
  const wait = Math.max(0, itunesNext - now);
  itunesNext = now + wait + ITUNES_GAP;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  const res = await fetch(`https://itunes.apple.com/${path}?${new URLSearchParams(params)}`);
  if (!res.ok) throw new Error(`iTunes ${res.status}`);
  return res.json();
}

const simple = (s) => (s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/\(.*?\)|\[.*?\]|- .*remaster.*$/g, '').replace(/[^a-z0-9ğüşıöç]+/g, ' ').trim();

export async function appleMusicLink(track, country) {
  const r = await itunes('search', { term: `${track.artist} ${track.title}`, entity: 'song', limit: 5, country });
  const a = simple(track.artist), t = simple(track.title);
  const hit = (r.results || []).find((x) => simple(x.artistName).includes(a.split(' ')[0]) && simple(x.trackName).startsWith(t.slice(0, 12)))
    || (r.results || [])[0];
  return hit?.trackViewUrl || null;
}

export function appleSearchUrl(track, country) {
  return `https://music.apple.com/${country}/search?term=${encodeURIComponent(`${track.artist} ${track.title}`)}`;
}

export function spotifySearchUrl(track) {
  return `https://open.spotify.com/search/${encodeURIComponent(`${track.artist} ${track.title}`)}`;
}

// ---------- shared link parsing ----------
export function parseLink(text) {
  const s = (text || '').trim();
  let m = s.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/([A-Za-z0-9]{22})/) || s.match(/spotify:track:([A-Za-z0-9]{22})/);
  if (m) return { kind: 'spotify', id: m[1], url: `https://open.spotify.com/track/${m[1]}` };
  m = s.match(/music\.apple\.com\/[^\s]*?[?&]i=(\d+)/) || s.match(/music\.apple\.com\/[a-z]{2}\/song\/[^\s/]*\/?(\d+)/);
  if (m) return { kind: 'apple', id: m[1] };
  m = s.match(/deezer\.com\/(?:[a-z]{2}\/)?track\/(\d+)/);
  if (m) return { kind: 'deezer', id: m[1] };
  m = s.match(/(?:link\.deezer\.com|deezer\.page\.link)\/\S+/);
  if (m) return { kind: 'deezer-short' };
  return null;
}

// Resolve a shared link to a search query (Deezer search) or a direct track.
export async function resolveLink(link, country) {
  if (link.kind === 'deezer') return { track: await trackById(link.id) };
  if (link.kind === 'apple') {
    const r = await itunes('lookup', { id: link.id, country });
    const x = (r.results || [])[0];
    if (!x) throw new Error('Apple Music şarkısı bulunamadı');
    return { query: `${x.artistName} ${x.trackName}`, hint: { artist: x.artistName, title: x.trackName } };
  }
  if (link.kind === 'spotify') {
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(link.url)}`);
    if (!res.ok) throw new Error('Spotify linki okunamadı');
    const j = await res.json();
    return { query: j.title, hint: { title: j.title }, thumb: j.thumbnail_url };
  }
  throw new Error('Bu link türü desteklenmiyor; şarkı adını yazarak arayın');
}

// Fresh preview URL for a stored track (Deezer signs preview links for ~15 minutes)
export async function refreshPreview(track) {
  if (!track.dzId) return track.preview;
  const fresh = await trackById(track.dzId);
  if (fresh?.preview) { track.preview = fresh.preview; track.fetchedAt = Date.now(); }
  return track.preview;
}
