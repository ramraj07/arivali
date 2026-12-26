// Synthetic handheld burst for testing: a page of text-like marks, seen through
// slightly different homographies, blurred, sampled at low resolution, with noise.
import { applyH, matInv } from '../js/core.js';

export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const gauss = (r) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

// High-resolution page: K pixels per low-res pixel. Dark glyph-like 5x7 dot patterns on light paper.
export function makePage(lw, lh, K, seed = 1, dot = 1) {
  const r = rng(seed);
  const W = lw * K, H = lh * K;
  const d = new Float32Array(W * H).fill(215);
  const D = Math.round(dot * K); // one glyph dot in HR pixels
  const cellW = 6 * D, cellH = 10 * D;
  for (let gy = 2; gy * cellH + 8 * D < H - cellH; gy++) {
    let x = 2 * cellW;
    while (x + cellW < W - 2 * cellW) {
      if (r() < 0.16) { x += cellW; continue; } // space
      for (let j = 0; j < 7; j++) {
        for (let i = 0; i < 5; i++) {
          const on = r() < 0.42 || (i === 0 && r() < 0.5);
          if (!on) continue;
          for (let yy = 0; yy < D; yy++) for (let xx = 0; xx < D; xx++) d[(gy * cellH + j * D + yy) * W + x + i * D + xx] = 35;
        }
      }
      x += cellW;
    }
  }
  return { w: W, h: H, d, K };
}

function blur(src, w, h, sigma) {
  const r = Math.ceil(sigma * 3);
  const k = []; let s = 0;
  for (let i = -r; i <= r; i++) { k.push(Math.exp(-i * i / (2 * sigma * sigma))); s += k[k.length - 1]; }
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let i = -r; i <= r; i++) a += k[i + r] * src[y * w + Math.max(0, Math.min(w - 1, x + i))]; tmp[y * w + x] = a / s; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let a = 0; for (let i = -r; i <= r; i++) a += k[i + r] * tmp[Math.max(0, Math.min(h - 1, y + i)) * w + x]; out[y * w + x] = a / s; }
  return out;
}

export function sampleHR(img, x, y) {
  x = Math.max(0, Math.min(img.w - 1.001, x)); y = Math.max(0, Math.min(img.h - 1.001, y));
  const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, o = iy * img.w + ix;
  return (img.d[o] * (1 - fx) + img.d[o + 1] * fx) * (1 - fy) + (img.d[o + img.w] * (1 - fx) + img.d[o + img.w + 1] * fx) * fy;
}

// Random small camera motion: reference pixel -> frame pixel.
export function randomMotion(r, lw, lh, amp = 5) {
  const th = (r() - 0.5) * 0.012, sc = 1 + (r() - 0.5) * 0.01;
  const c = Math.cos(th) * sc, s = Math.sin(th) * sc;
  const cx = lw / 2, cy = lh / 2;
  const tx = (r() - 0.5) * 2 * amp, ty = (r() - 0.5) * 2 * amp;
  const p1 = (r() - 0.5) * 2e-5, p2 = (r() - 0.5) * 2e-5;
  return [c, -s, cx - c * cx + s * cy + tx, s, c, cy - s * cx - c * cy + ty, p1, p2, 1 - p1 * cx - p2 * cy];
}

// opts: n frames, psf sigma (LR px), noise sigma, wobble (px of smooth non-planar warp), blurry: indices given motion blur
export function makeBurst(page, lw, lh, { n = 12, psf = 0.55, noise = 3, amp = 5, seed = 7, wobble = 0, blurry = [], colour = true } = {}) {
  const r = rng(seed);
  const K = page.K;
  const optics = { ...page, d: blur(page.d, page.w, page.h, Math.hypot(psf * K, K / 3.46)) };
  const smeared = blurry.length ? { ...page, d: blur(page.d, page.w, page.h, 2.2 * K) } : null;
  const frames = [], motions = [];
  for (let f = 0; f < n; f++) {
    const H = f === 0 ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : randomMotion(r, lw, lh, amp);
    const Hi = matInv(H);
    const src = blurry.includes(f) ? smeared : optics;
    const y = new Uint8Array(lw * lh);
    const ph = r() * 6.28, wa = f === 0 ? 0 : wobble;
    const gain = f === 0 ? 1 : 1 + (r() - 0.5) * 0.06;
    for (let j = 0; j < lh; j++) {
      for (let i = 0; i < lw; i++) {
        let [qx, qy] = applyH(Hi, i, j);
        qx += wa * Math.sin(qy / lh * 5 + ph); qy += wa * Math.cos(qx / lw * 4 + ph);
        const v = sampleHR(src, (qx + 0.5) * K - 0.5, (qy + 0.5) * K - 0.5) * gain + gauss(r) * noise;
        y[j * lw + i] = Math.max(0, Math.min(255, Math.round(v)));
      }
    }
    const cw = (lw + 1) >> 1, ch = (lh + 1) >> 1;
    frames.push({ w: lw, h: lh, y, cw, ch, cb: new Uint8Array(cw * ch).fill(colour ? 120 : 128), cr: new Uint8Array(cw * ch).fill(colour ? 134 : 128) });
    motions.push(H);
  }
  return { frames, motions };
}

// The true page on an output grid (area-averaged to the output pixel size).
export function truth(page, geo) {
  const K = page.K;
  const soft = { ...page, d: blur(page.d, page.w, page.h, Math.max(0.3, K / geo.scale / 3.46)) };
  const out = new Float32Array(geo.W * geo.H);
  for (let j = 0; j < geo.H; j++) for (let i = 0; i < geo.W; i++) {
    const [qx, qy] = applyH(geo.Q, i, j);
    out[j * geo.W + i] = sampleHR(soft, (qx + 0.5) * K - 0.5, (qy + 0.5) * K - 0.5);
  }
  return out;
}

export function psnr(a, b, W, H, margin = 12) {
  let se = 0, n = 0;
  for (let j = margin; j < H - margin; j++) for (let i = margin; i < W - margin; i++) { const e = a[j * W + i] - b[j * W + i]; se += e * e; n++; }
  return 10 * Math.log10(255 * 255 / (se / n));
}
