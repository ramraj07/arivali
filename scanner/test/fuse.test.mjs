// Run: node scanner/test/fuse.test.mjs
// Simulates a handheld burst of a text-like page and checks that the frames are
// registered to a small fraction of a pixel and that the merged page is closer
// to the truth than the best single frame, however that frame is sharpened.
import assert from 'node:assert/strict';
import * as C from '../js/core.js';
import { buildPdf } from '../js/pdf.js';
import { makePage, makeBurst, truth, psnr } from './sim.mjs';

const lw = 300, lh = 400, K = 4;
const page = makePage(lw, lh, K, 3, 1.25);
const BLURRY = 5;
// the page wobbles by 0.3 px on top of the camera motion, as a slightly curled sheet would
const { frames } = makeBurst(page, lw, lh, { n: 12, noise: 4, wobble: 0.3, blurry: [BLURRY] });
const quad = [[18, 18], [lw - 19, 22], [lw - 23, lh - 19], [20, lh - 21]];

// geometry helpers
const Hq = C.homographyFromPoints([[0, 0], [1, 0], [1, 1], [0, 1]], quad);
quad.forEach((p, i) => { const q = C.applyH(Hq, [0, 1, 1, 0][i], [0, 0, 1, 1][i]); assert.ok(Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6); });
const I = C.matMul(Hq, C.matInv(Hq));
[1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => assert.ok(Math.abs(I[i] / I[8] - v) < 1e-9));

// registration: the recovered motion matches the simulated one at the page corners
{
  const { frames: flat, motions } = makeBurst(page, lw, lh, { n: 8, noise: 4, seed: 21 });
  const tm = C.buildTemplate(C.buildPyramid(flat[0].y, lw, lh), quad);
  let worst = 0;
  for (let i = 1; i < flat.length; i++) {
    const r = C.alignFrame(tm, C.buildPyramid(flat[i].y, lw, lh));
    assert.ok(r.ok, `frame ${i} registers`);
    const Hp = C.toPixelH(tm, r.H);
    for (const [x, y] of quad) {
      const a = C.applyH(Hp, x, y), b = C.applyH(motions[i], x, y);
      worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
  }
  console.log(`registration: worst corner error ${worst.toFixed(3)} px`);
  assert.ok(worst < 0.15, `corner error ${worst}`);
}

// fusion beats the best a single frame can do
{
  let ticks = 0;
  // frame 0 is the reference: the simulated truth is laid out in its coordinates
  const res = C.fuseBurst(frames, { quad, scale: 1.5, iterations: 4, refIndex: 0, onProgress: () => ticks++ });
  const { W, H } = res.geo;
  const gt = truth(page, res.geo);
  // give each its best final sharpening, as the app's slider would
  const best = (img) => {
    let b = 0;
    for (const sigma of [0, 0.6, 0.9, 1.2, 1.5]) for (const k of sigma ? [0.5, 1, 1.5] : [0]) b = Math.max(b, psnr(C.deblur(img, W, H, sigma, k), gt, W, H));
    return b;
  };
  const bestSingle = best(res.single);
  const fused = best(res.fused);
  console.log(`fusion: single frame at its best ${bestSingle.toFixed(2)} dB, burst ${fused.toFixed(2)} dB (${res.stats.used} of ${frames.length} frames)`);
  assert.ok(fused > bestSingle + 0.7, 'burst is clearly closer to the truth than one frame');
  assert.ok(res.stats.frames[BLURRY].weight < 0.3, 'the motion-blurred frame is weighted down');
  assert.ok(res.stats.used >= frames.length - 2);
  assert.ok(ticks > frames.length);
  const rgba = C.render(res.fused, res.chroma, W, H, { mode: 'document', sharpen: 0.5, sigma: 0.7 });
  assert.equal(rgba.length, W * H * 4);
  let white = 0, dark = 0;
  for (let p = 0; p < rgba.length; p += 4) { if (rgba[p + 1] > 240) white++; else if (rgba[p + 1] < 90) dark++; }
  assert.ok(white > W * H * 0.15, 'paper comes out white');
  assert.ok(dark > W * H * 0.1, 'ink stays dark');
}

// a frame of something else entirely must be rejected, not merged
{
  const other = makeBurst(makePage(lw, lh, K, 99, 1.25), lw, lh, { n: 1, noise: 4 }).frames[0];
  const res = C.fuseBurst([frames[0], other, frames[1]], { quad, scale: 1, iterations: 0, refIndex: 0 });
  assert.equal(res.stats.frames[1].weight, 0);
  assert.equal(res.stats.used, 2);
}

// the same frame delivered twice (video stutter) is ignored and must not drag the others down
{
  const res = C.fuseBurst([frames[0], frames[0], frames[1], frames[2], frames[3]], { quad, scale: 1, iterations: 0, refIndex: 0 });
  assert.ok(res.stats.frames[1].duplicate);
  assert.equal(res.stats.used, 4);
}

// page finding: a bright tilted page with ink on a dark desk
{
  const w = 160, h = 200;
  const d = new Float32Array(w * h);
  const corners = [[22, 30], [131, 21], [142, 172], [14, 165]];
  const toUnit = C.homographyFromPoints(corners, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [u, v] = C.applyH(toUnit, x, y);
    const inside = u >= 0 && v >= 0 && u <= 1 && v <= 1;
    const ink = inside && u > 0.1 && u < 0.9 && Math.floor(v * 30) % 2 === 1 && v > 0.04 && v < 0.9;
    d[y * w + x] = inside ? (ink ? 60 : 200 + 20 * u) : 50 + 15 * Math.sin(x / 7);
  }
  const q = C.detectQuad({ w, h, d });
  assert.ok(q, 'page found');
  q.forEach((p, i) => assert.ok(Math.hypot(p[0] - corners[i][0], p[1] - corners[i][1]) < 3, `corner ${i} at ${p}`));
  assert.equal(C.detectQuad({ w, h, d: new Float32Array(w * h).fill(120) }), null);
}

// PDF: right number of pages and a consistent cross-reference table
{
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const blob = buildPdf([{ jpeg, w: 100, h: 150 }, { jpeg, w: 200, h: 100 }]);
  const text = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.equal((text.match(/\/Type \/Page /g) || []).length, 2);
  const xref = +text.match(/startxref\n(\d+)/)[1];
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const first = +text.slice(xref).split('\n')[3].slice(0, 10);
  assert.equal(text.slice(first, first + 7), '1 0 obj');
}

console.log('scanner: all checks passed');
