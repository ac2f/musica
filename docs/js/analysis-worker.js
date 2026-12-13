// Classic worker (importScripts for the TensorFlow.js UMD builds, dynamic import for our modules).
// In:  { id, pcm: Float32Array (mono), sr }  |  { init: { backend } }
// Out: { id, features } | { id, error } | { status }
importScripts('../vendor/tf.es2017.min.js', '../vendor/tf-backend-wasm.es2017.min.js');

const root = new URL('../', self.location.href).href;
let mods = null;
let ml = null; // Promise<models|null>
let mlInfo = { ok: false, backend: null, error: null };
let prefer = 'auto';

async function modules() {
  if (!mods) {
    mods = Promise.all([import('./features.js'), import('./musicnn.js'), import('./ml.js')])
      .then(([features, musicnn, mlmod]) => ({ features, musicnn, mlmod }));
  }
  return mods;
}

async function pickBackend() {
  const tf = self.tf;
  tf.wasm.setWasmPaths(`${root}vendor/`);
  const order = prefer === 'auto' ? ['wasm', 'webgl', 'cpu'] : [prefer, 'wasm', 'cpu'];
  for (const b of order) {
    if (b === 'webgl' && typeof OffscreenCanvas === 'undefined') continue;
    try {
      if (await tf.setBackend(b)) { await tf.ready(); return b; }
      console.warn(`[musica] ${b} backend unavailable`);
    } catch (e) { console.warn(`[musica] ${b} backend failed:`, e && e.message ? e.message : e); }
  }
  throw new Error('TensorFlow arka ucu başlatılamadı');
}

function initML() {
  if (!ml) {
    ml = (async () => {
      if (prefer === 'off') return null;
      const { mlmod } = await modules();
      const backend = await pickBackend();
      postMessage({ status: 'model' });
      const models = await mlmod.loadModels(self.tf, `${root}models/`);
      mlInfo = { ok: true, backend, error: null };
      return models;
    })().catch((e) => {
      mlInfo = { ok: false, backend: null, error: String(e && e.message ? e.message : e) };
      return null;
    });
  }
  return ml;
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.init) {
    prefer = msg.init.backend || 'auto';
    await initML();
    postMessage({ ready: mlInfo });
    return;
  }
  const { id, pcm, sr } = msg;
  try {
    const { features, musicnn, mlmod } = await modules();
    const t0 = performance.now();
    const x22 = musicnn.resample(pcm, sr, 22050);
    const f = features.extractFeatures(x22, 22050);
    const t1 = performance.now();
    const models = await initML();
    if (models) {
      try {
        const x16 = musicnn.resample(pcm, sr, musicnn.MUSICNN_SR);
        f.ml = await mlmod.analyseML(models, x16);
        f.ml.ms = Math.round(performance.now() - t1);
        f.ml.backend = mlInfo.backend;
      } catch (err) {
        f.mlError = String(err && err.message ? err.message : err);
      }
    }
    f.dspMs = Math.round(t1 - t0);
    postMessage({ id, features: f });
  } catch (err) {
    postMessage({ id, error: String(err && err.message ? err.message : err) });
  }
};
