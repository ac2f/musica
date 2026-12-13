// Candidate pool: cast a wide net, then let the audio decide.
// Sources are interleaved so early (partial) results are already diverse.
import { deezer, normTrack } from './sources.js';

const key = (t) => `${t.artist}|${t.title}`.toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^\p{L}\p{N}|]+/gu, '');

function pickTop(list, n) {
  // the biggest hit + random deeper cuts, so we don't only get the obvious songs
  if (list.length <= n) return list;
  const rest = list.slice(1).sort(() => Math.random() - 0.5);
  return [list[0], ...rest].slice(0, n);
}

export async function* candidatePool(seeds, opts = {}) {
  const { wide = true, size = 80, includeSeedArtists = false, perArtist = 2, onStatus = () => {} } = opts;
  const seen = new Set(seeds.map((s) => s.id));
  const seenKey = new Set(seeds.map(key));
  const seedArtists = new Set(seeds.map((s) => s.artistId));
  const perArtistCount = new Map();
  let emitted = 0;

  const accept = (t) => {
    if (!t || seen.has(t.id) || seenKey.has(key(t))) return false;
    if (!includeSeedArtists && seedArtists.has(t.artistId)) return false;
    const c = perArtistCount.get(t.artistId) || 0;
    if (c >= (seedArtists.has(t.artistId) ? 2 : perArtist)) return false;
    seen.add(t.id); seenKey.add(key(t));
    perArtistCount.set(t.artistId, c + 1);
    emitted++;
    return true;
  };

  const safe = async (p) => { try { return await p; } catch { return null; } };

  // 1) gather artist neighbourhoods
  onStatus('Benzer sanatçılar toplanıyor');
  const level1 = [], level2 = [];
  const artistSeen = new Set(seedArtists);
  for (const s of seeds) {
    const rel = await safe(deezer(`/artist/${s.artistId}/related`, { limit: 30 }));
    for (const a of rel?.data || []) if (!artistSeen.has(a.id)) { artistSeen.add(a.id); level1.push({ ...a, via: `${s.artist} ile ilişkili` }); }
  }
  const radioLists = [];
  for (const s of seeds) {
    const r = await safe(deezer(`/artist/${s.artistId}/radio`, { limit: 50 }));
    radioLists.push((r?.data || []).map((t) => normTrack(t, `${s.artist} radyosu`)).filter(Boolean));
  }
  if (includeSeedArtists) {
    for (const s of seeds) {
      const r = await safe(deezer(`/artist/${s.artistId}/top`, { limit: 10 }));
      for (const t of pickTop((r?.data || []).map((x) => normTrack(x, 'Aynı sanatçı')).filter(Boolean), 3)) if (accept(t)) yield t;
    }
  }
  if (wide) {
    onStatus('Keşif ağı genişletiliyor');
    for (const a of level1.slice(0, 8)) {
      const rel = await safe(deezer(`/artist/${a.id}/related`, { limit: 10 }));
      for (const b of rel?.data || []) if (!artistSeen.has(b.id)) { artistSeen.add(b.id); level2.push({ ...b, via: `${a.name} üzerinden` }); }
    }
  }

  // genre charts (wide)
  let genreList = [];
  if (wide) {
    for (const s of seeds) {
      if (!s.albumId) continue;
      const al = await safe(deezer(`/album/${s.albumId}`));
      const gid = al?.genre_id > 0 ? al.genre_id : al?.genres?.data?.[0]?.id;
      if (gid) {
        const ch = await safe(deezer(`/chart/${gid}/tracks`, { limit: 40 }));
        genreList.push(...(ch?.data || []).map((t) => normTrack(t, `${al.genres?.data?.[0]?.name || 'Tür'} listesi`)).filter(Boolean));
      }
    }
    genreList.sort(() => Math.random() - 0.5);
  }

  // human-curated playlists that contain the seed: same vibe, wider range of artists
  onStatus('Şarkıyı içeren çalma listeleri taranıyor');
  const playlistLists = [];
  for (const s of seeds) {
    const found = new Map();
    for (const q of [`${s.artist} ${s.title}`, s.title]) {
      const pl = await safe(deezer('/search/playlist', { q, limit: 15 }));
      for (const p of pl?.data || []) if ((p.nb_tracks || 0) >= 8 && (p.nb_tracks || 0) <= 400) found.set(p.id, p);
    }
    let used = 0;
    for (const p of [...found.values()].slice(0, 10)) {
      if (used >= (wide ? 6 : 3)) break;
      const tr = await safe(deezer(`/playlist/${p.id}/tracks`, { limit: 100 }));
      const raw = tr?.data || [];
      // only trust playlists that really contain the seed (search is by name; the seed's copy may lack a preview)
      const seedKey = key(s);
      if (!raw.some((t) => t.id === s.dzId || key({ artist: t.artist?.name || '', title: t.title_short || t.title || '' }) === seedKey)) continue;
      const items = raw.map((t) => normTrack(t, `“${p.title}” listesi`)).filter(Boolean);
      const others = items.filter((t) => !seedArtists.has(t.artistId));
      if (others.length < 3) continue;
      playlistLists.push(others.sort(() => Math.random() - 0.5).slice(0, 12));
      used++;
    }
  }
  // round-robin across playlists
  const playlist = [];
  for (let i = 0; playlistLists.some((l) => i < l.length); i++) for (const l of playlistLists) if (i < l.length) playlist.push(l[i]);

  // 2) interleave: playlists, level1 artist tops, radio, level2 artist tops, genre chart
  onStatus('Aday şarkılar toplanıyor');
  const radio = radioLists.flat();
  const l2 = level2.sort(() => Math.random() - 0.5);
  let i1 = 0, i2 = 0, ir = 0, ig = 0, ip = 0;
  const topOf = async (a) => {
    const r = await safe(deezer(`/artist/${a.id}/top`, { limit: 8 }));
    return pickTop((r?.data || []).map((t) => normTrack(t, a.via)).filter(Boolean), perArtist);
  };
  while (emitted < size) {
    let progressed = false;
    for (let k = 0; k < 3 && ip < playlist.length; k++, ip++) { progressed = true; if (emitted < size && accept(playlist[ip])) yield playlist[ip]; }
    if (i1 < level1.length) { progressed = true; for (const t of await topOf(level1[i1++])) if (emitted < size && accept(t)) yield t; }
    for (let k = 0; k < 2 && ir < radio.length; k++, ir++) { progressed = true; if (emitted < size && accept(radio[ir])) yield radio[ir]; }
    if (wide && i2 < l2.length) { progressed = true; for (const t of await topOf(l2[i2++])) if (emitted < size && accept(t)) yield t; }
    if (wide && ig < genreList.length) { progressed = true; if (emitted < size && accept(genreList[ig])) yield genreList[ig]; ig++; }
    if (!progressed) break;
  }
}
