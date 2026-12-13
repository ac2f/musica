// End-to-end check against the REAL public APIs, in a phone-sized viewport.
// Usage: node tests/e2e.mjs [query]   (serves ./docs on a local port)
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const root = new URL('../docs/', import.meta.url).pathname;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
  try { const b = await readFile(join(root, p.endsWith('/') ? p + 'index.html' : p)); res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(b); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const port = server.address().port;
const query = process.argv[2] || 'Radiohead Weird Fishes';
const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: 'localhost,127.0.0.1' } : undefined;

const browser = await chromium.launch({ proxy });
const ctx = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
page.on('response', (r) => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url().slice(0, 90)); });
const t0 = Date.now();
try {
  await page.goto(`http://localhost:${port}/`);
  await page.screenshot({ path: `${process.env.SHOT_DIR || '/tmp/claude-0/s/783869302775/scratchpad'}/1-home.png` });
  await page.fill('#q', query);
  await page.click('#search-form button[type=submit]');
  await page.waitForSelector('#search-results [data-act=seed]', { timeout: 20000 });
  await page.locator('#search-results [data-act=seed]').first().click();
  await page.click('#tune summary');
  await page.selectOption('#opt-size', '40');
  await page.click('#go');
  await page.waitForSelector('#results .res', { timeout: 120000 });
  await page.waitForFunction(() => !window.__musica.run, null, { timeout: 240000 });
  const s = await page.evaluate(() => ({
    seed: window.__musica.seeds.map((x) => `${x.artist} – ${x.title} (${Math.round(x.features.bpm)} BPM)`),
    analysed: window.__musica.analysed.length,
    top: window.__musica.ranked.slice(0, 10).map((t) => `${Math.round(t.score * 100)}  ${t.artist} – ${t.title}  [${Math.round(t.features.bpm)} BPM, ${t.via}]`),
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
