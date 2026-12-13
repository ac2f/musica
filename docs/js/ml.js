// MusiCNN embedding + emotion heads with TensorFlow.js.
// `tf` is passed in (global UMD build in the worker, npm package in Node tests).
import { musicnnMel, patches, PATCH, BANDS } from './musicnn.js';

export const ML_VERSION = 1;
const MOODS = [
  // [key, folder, index of the positive class]
  ['happy', 'mood_happy-msd-musicnn-1-tfjs', 0],
  ['sad', 'mood_sad-msd-musicnn-1-tfjs', 1],
  ['relaxed', 'mood_relaxed-msd-musicnn-1-tfjs', 1],
  ['aggressive', 'mood_aggressive-msd-musicnn-1-tfjs', 0],
  ['party', 'mood_party-msd-musicnn-1-tfjs', 1],
];
const VA = ['deam-musicnn-msd-1-tfjs', 'emomusic-musicnn-msd-1-tfjs'];
// pre-ReLU embedding: the converted graph fuses BiasAdd+ReLU, so we take the
// layer input and apply the dense layer ourselves (model files stay unmodified)
const PRE_DENSE = 'model/batch_normalization_9/batchnorm/add_1';

export async function loadModels(tf, base, loader = (url) => tf.loadGraphModel(url)) {
  const net = await loader(`${base}msd-musicnn-1/model.json`);
  const heads = {};
  for (const [k, dir] of MOODS) heads[k] = await loader(`${base}heads/${dir}/model.json`);
  const va = [];
  for (const dir of VA) va.push(await loader(`${base}heads/${dir}/model.json`));
  return { tf, net, heads, va, kernel: net.weights['dense/kernel'][0], bias: net.weights['dense/bias'][0] };
}

// x: mono Float32Array at 16 kHz. Returns { emb: number[200], mood: {...}, valence, arousal } (1..9 scale)
export async function analyseML(m, x16, maxPatches = 6) {
  const { tf } = m;
  const mel = musicnnMel(x16);
  const p = patches(mel, maxPatches);
  if (!p.n) throw new Error('Ses model için çok kısa');
  const emb = tf.tidy(() => {
    const input = tf.tensor3d(p.data, [p.n, PATCH, BANDS]);
    const h = m.net.execute({ 'model/Placeholder': input, 'model/Placeholder_1': tf.tensor([false], [1], 'bool') }, PRE_DENSE);
    return tf.add(tf.matMul(h, m.kernel), m.bias);
  });
  try {
    const mood = {};
    for (const [k, , idx] of MOODS) {
      const t = tf.tidy(() => m.heads[k].execute(emb).mean(0));
      mood[k] = round((await t.data())[idx]);
      t.dispose();
    }
    const vas = [];
    for (const h of m.va) {
      const t = tf.tidy(() => h.execute(emb.expandDims(1)).mean(0));
      vas.push(await t.data());
      t.dispose();
    }
    const meanEmb = tf.tidy(() => emb.mean(0));
    const e = Array.from(await meanEmb.data(), round);
    meanEmb.dispose();
    return {
      v: ML_VERSION,
      emb: e,
      mood,
      valence: round((vas[0][0] + vas[1][0]) / 2),
      arousal: round((vas[0][1] + vas[1][1]) / 2),
    };
  } finally {
    emb.dispose();
  }
}

const round = (v) => Math.round(v * 1e4) / 1e4;
