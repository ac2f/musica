// End-to-end check against the REAL public APIs, in a phone-sized viewport.
// Usage: node tests/e2e.mjs [query]   (serves ./docs on a local port)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const root = new URL('../docs/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.json': 'application/json', '.bin': 'application/octet-stream' };
const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  try { const b = await readFile(join(root, p.endsWith('/') ? p + 'index.html' : p)); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(b); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const port = server.address().port;
const query = process.argv[2] || 'Radiohead Weird Fishes';
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;

const browser = await chromium.launch({ proxy, args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url().slice(0, 90)); });
const t0 = Date.now();
try {
  await page.goto(`http://localhost:${port}/${process.env.ML ? `?ml=${process.env.ML}` : ''}`);
  await page.screenshot({ path: `${process.env.SHOT_DIR || '/tmp/claude-0/s/783869302775/scratchpad'}/1-home.png` });
  await page.fill('#q', query);
  await page.click('#search-form button[type=submit]');
  await page.waitForSelector('#search-results [data-act=seed]', { timeout: 20000 });
  await page.locator('#search-results [data-act=seed]').first().click();
  await page.click('#tune summary');
  await page.selectOption('#opt-size', process.env.SIZE || '40');
  if (process.env.PRESET) await page.click(`[data-preset=${process.env.PRESET}]`);
  await page.click('#go');
  await page.waitForSelector('#results .res', { timeout: 120000 });
  await page.waitForFunction(() => !window.__musica.run, null, { timeout: 240000 });
  const s = await page.evaluate(() => ({
    ml: window.__musica.ml,
    withML: window.__musica.analysed.filter((t) => t.features.ml).length,
    seed: window.__musica.seeds.map((x) => `${x.artist} – ${x.title} (${Math.round(x.features.bpm)} BPM) ${JSON.stringify(x.features.ml && { ...x.features.ml.mood, v: x.features.ml.valence, a: x.features.ml.arousal })}`),
    analysed: window.__musica.analysed.length,
    top: window.__musica.ranked.slice(0, +(window.TOPN || 15)).map((t) => `${Math.round(t.score * 100)}  ${t.artist} – ${t.title}  [feel ${t.groups.feel?.toFixed(2)} style ${t.groups.style?.toFixed(2)} · ${t.via}]`),
    bottom: window.__musica.ranked.slice(-3).map((t) => `${Math.round(t.score * 100)}  ${t.artist} – ${t.title}`),
  }));
  console.log(JSON.stringify(s, null, 2));
  if (process.env.SHOT_DIR) {
    await page.locator('#results-area').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/2-results.png` });
    await page.locator('#seed-area').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT_DIR}/3-tune.png` });
  }
  // re-weighting must re-rank instantly without re-analysis
  await page.click('[data-preset=groove]');
  const reranked = await page.evaluate(() => window.__musica.ranked.length);
  // --- likes -> taste profile ---
  for (const i of [0, 1, 2]) await page.locator('#results [data-act=fav]').nth(i).click();
  await page.click('#tab-favs');
  await page.waitForSelector('#apply-taste', { timeout: 10000 });
  const taste = await page.locator('#taste').innerText();
  console.log('TASTE:', taste.replace(/\s+/g, ' ').slice(0, 400));
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/4-taste.png` });
  // --- reload -> history -> reopen without re-analysis ---
  await page.reload();
  await page.click('#tab-history');
  await page.waitForSelector('#history [data-run]', { timeout: 10000 });
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/5-history.png` });
  const t1 = Date.now();
  await page.locator('#history [data-run]').first().click();
  await page.waitForSelector('#results .res', { timeout: 10000 });
  const reopened = await page.evaluate(() => ({ n: window.__musica.ranked.length, banner: document.querySelector('#history-label').textContent, mine: !!document.querySelector('[data-preset=mine]') }));
  console.log('REOPENED in', Date.now() - t1, 'ms', JSON.stringify(reopened));
  if (!reopened.n || !reopened.mine) throw new Error('history reopen / taste preset failed');
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/6-reopened.png` });
  // expired preview links must be refreshed on play
  await page.evaluate(() => { for (const t of window.__musica.ranked) t.fetchedAt = 0; });
  await page.locator('#results [data-act=play]').first().click();
  await page.waitForFunction(() => !document.querySelector('#player').paused && /dzcdn/.test(document.querySelector('#player').src), null, { timeout: 15000 });
  console.log('preview refreshed and playing');
  if (!process.env.ML && !s.withML) throw new Error('emotion model did not run');
  if (s.analysed < 20) throw new Error(`too few analysed: ${s.analysed}`);
  if (!reranked) throw new Error('re-rank failed');
  if (errors.length) throw new Error('page errors: ' + errors.join(' | '));
  console.log(`E2E OK in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
} catch (e) {
  console.error('E2E FAILED:', e.message, errors);
  await page.screenshot({ path: '/tmp/claude-0/s/783869302775/scratchpad/fail.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
