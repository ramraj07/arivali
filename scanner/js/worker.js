// Holds the burst and runs the fusion off the main thread.
import * as C from './core.js';

let frames = [];
let sharp = [];
let ref = -1;
let result = null;

const handlers = {
  reset() { frames = []; sharp = []; ref = -1; result = null; },

  frame({ buf, w, h }) {
    const f = C.rgbaToFrame(new Uint8ClampedArray(buf), w, h);
    frames.push(f);
    sharp.push(C.sharpness(C.buildPyramid(f.y, w, h, Math.min(w, h) / 2)));
    postMessage({ type: 'frameAck', n: frames.length });
  },

  pick() {
    if (!frames.length) throw new Error('No frames captured');
    ref = 0;
    for (let i = 1; i < frames.length; i++) if (sharp[i] > sharp[ref]) ref = i;
    const f = frames[ref];
    const prev = C.previewRGBA(f);
    postMessage({ type: 'ref', w: f.w, h: f.h, quad: findPage(f), preview: { w: prev.w, h: prev.h, step: prev.step, buf: prev.data.buffer } }, [prev.data.buffer]);
  },

  fuse({ quad, scale, iterations }) {
    result = null;
    result = C.fuseBurst(frames, {
      quad, scale, iterations, refIndex: ref,
      onProgress: (done, total, stage) => postMessage({ type: 'progress', done, total, stage }),
    });
    postMessage({ type: 'fused', W: result.geo.W, H: result.geo.H, scale: result.geo.scale, used: result.stats.used, total: frames.length, frames: result.stats.frames });
  },

  render({ id, which, mode, sharpen }) {
    if (!result) throw new Error('Nothing to show yet');
    const { W, H, scale } = result.geo;
    const single = which === 'single';
    const rgba = C.render(single ? result.single : result.fused, single ? result.singleChroma : result.chroma, W, H, { mode, sharpen, sigma: 0.45 * scale });
    postMessage({ type: 'image', id, which, W, H, buf: rgba.buffer }, [rgba.buffer]);
  },

  detect({ id, buf, w, h }) {
    const rgba = new Uint8ClampedArray(buf);
    const d = new Float32Array(w * h);
    for (let i = 0, p = 0; i < d.length; i++, p += 4) d[i] = rgba[p] * 0.3 + rgba[p + 1] * 0.59 + rgba[p + 2] * 0.11;
    postMessage({ type: 'detected', id, quad: C.detectQuad({ w, h, d }) });
  },
};

// Page outline in full-resolution reference coordinates, or null.
function findPage(f) {
  const pyr = C.buildPyramid(f.y, f.w, f.h, 90);
  const l = pyr.length - 1;
  const q = C.detectQuad(pyr[l]);
  const k = 2 ** l;
  return q && q.map(([x, y]) => [(x + 0.5) * k - 0.5, (y + 0.5) * k - 0.5]);
}

self.onmessage = (e) => {
  try {
    handlers[e.data.type](e.data);
  } catch (err) {
    postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
