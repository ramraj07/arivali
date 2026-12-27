// Multi-frame document fusion. No DOM, so it runs in a worker and under node.
//
// A burst of video frames of a flat page differs from frame to frame by a
// homography (hand shake) plus small local wobble (page curl, rolling shutter).
// The pipeline:
//   1. pick the sharpest frame as the reference;
//   2. register every other frame to it to a small fraction of a pixel
//      (coarse-to-fine inverse-compositional Lucas-Kanade on a homography, then
//      a smooth per-tile residual shift);
//   3. drop every pixel of every frame at its true sub-pixel place on a finer,
//      perspective-corrected grid ("shift and add" / drizzle), weighting frames
//      by sharpness and masking areas that changed (glare, shadows, fingers);
//   4. sharpen the merged image: averaging N frames cuts noise by about sqrt(N),
//      which leaves room to undo the lens/pixel blur without amplifying grain.
//
// Frames are { w, h, y, cb, cr, cw, ch }: full-resolution luma and half-resolution
// chroma, all Uint8Array. Only luma is super-resolved; chroma is averaged.

// ---------------------------------------------------------------- 3x3 algebra

export const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function matMul(a, b) {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function matInv(m) {
  const A = m[4] * m[8] - m[5] * m[7];
  const B = m[5] * m[6] - m[3] * m[8];
  const C = m[3] * m[7] - m[4] * m[6];
  const det = m[0] * A + m[1] * B + m[2] * C;
  const d = 1 / det;
  return [
    A * d, (m[2] * m[7] - m[1] * m[8]) * d, (m[1] * m[5] - m[2] * m[4]) * d,
    B * d, (m[0] * m[8] - m[2] * m[6]) * d, (m[2] * m[3] - m[0] * m[5]) * d,
    C * d, (m[1] * m[6] - m[0] * m[7]) * d, (m[0] * m[4] - m[1] * m[3]) * d,
  ];
}

export function applyH(m, x, y) {
  const z = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z];
}

// Solve A x = b (A is n*n, row-major). Returns null if singular. A and b are clobbered.
export function solve(A, b, n) {
  for (let c = 0; c < n; c++) {
    let p = c;
    let best = Math.abs(A[c * n + c]);
    for (let r = c + 1; r < n; r++) {
      const v = Math.abs(A[r * n + c]);
      if (v > best) { best = v; p = r; }
    }
    if (best < 1e-12) return null;
    if (p !== c) {
      for (let k = c; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = t; }
      const t = b[c]; b[c] = b[p]; b[p] = t;
    }
    const piv = A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / piv;
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k];
    x[r] = s / A[r * n + r];
  }
  return x;
}

// Homography taking four src points to four dst points ([[x,y] x4]).
export function homographyFromPoints(src, dst) {
  const A = new Float64Array(64);
  const b = new Float64Array(8);
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [X, Y] = dst[i];
    const r = i * 2;
    A[r * 8 + 0] = x; A[r * 8 + 1] = y; A[r * 8 + 2] = 1; A[r * 8 + 6] = -X * x; A[r * 8 + 7] = -X * y; b[r] = X;
    A[(r + 1) * 8 + 3] = x; A[(r + 1) * 8 + 4] = y; A[(r + 1) * 8 + 5] = 1; A[(r + 1) * 8 + 6] = -Y * x; A[(r + 1) * 8 + 7] = -Y * y; b[r + 1] = Y;
  }
  const h = solve(A, b, 8);
  return h ? [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1] : null;
}

// ---------------------------------------------------------------- frames

export function rgbaToFrame(rgba, w, h) {
  const y = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < y.length; i++, p += 4) {
    y[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29 + 128) >> 8;
  }
  const cw = (w + 1) >> 1;
  const ch = (h + 1) >> 1;
  const cb = new Uint8Array(cw * ch);
  const cr = new Uint8Array(cw * ch);
  for (let j = 0; j < ch; j++) {
    const y0 = j * 2;
    const y1 = Math.min(h - 1, y0 + 1);
    for (let i = 0; i < cw; i++) {
      const x0 = i * 2;
      const x1 = Math.min(w - 1, x0 + 1);
      const a = (y0 * w + x0) * 4, b = (y0 * w + x1) * 4, c = (y1 * w + x0) * 4, d = (y1 * w + x1) * 4;
      const R = (rgba[a] + rgba[b] + rgba[c] + rgba[d]) * 0.25;
      const G = (rgba[a + 1] + rgba[b + 1] + rgba[c + 1] + rgba[d + 1]) * 0.25;
      const B = (rgba[a + 2] + rgba[b + 2] + rgba[c + 2] + rgba[d + 2]) * 0.25;
      cb[j * cw + i] = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B + 0.5;
      cr[j * cw + i] = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B + 0.5;
    }
  }
  return { w, h, y, cb, cr, cw, ch };
}

function down2(src, w, h) {
  const W = w >> 1;
  const H = h >> 1;
  const d = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    let p = j * 2 * w;
    const o = j * W;
    for (let i = 0; i < W; i++, p += 2) {
      d[o + i] = (src[p] + src[p + 1] + src[p + w] + src[p + w + 1]) * 0.25;
    }
  }
  return { w: W, h: H, d };
}

// Level 0 is the luma itself; each next level is a 2x2 box average.
// A level-l pixel x sits at level-0 coordinate (x + 0.5) * 2^l - 0.5.
export function buildPyramid(y, w, h, minSide = 24) {
  const pyr = [{ w, h, d: y }];
  while (Math.min(pyr[pyr.length - 1].w, pyr[pyr.length - 1].h) >= minSide * 2) {
    const t = pyr[pyr.length - 1];
    pyr.push(down2(t.d, t.w, t.h));
  }
  return pyr;
}

// Mean squared gradient at half resolution: falls sharply with motion blur or defocus.
export function sharpness(pyr) {
  const { w, h, d } = pyr[Math.min(1, pyr.length - 1)];
  let s = 0;
  let n = 0;
  for (let j = 1; j < h - 1; j += 2) {
    const o = j * w;
    for (let i = 1; i < w - 1; i += 2) {
      const gx = d[o + i + 1] - d[o + i - 1];
      const gy = d[o + i + w] - d[o + i - w];
      s += gx * gx + gy * gy;
      n++;
    }
  }
  return n ? s / n : 0;
}

function insideQuad(q, x, y) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

// ---------------------------------------------------------------- registration

// Pick well-spread high-gradient pixels of the reference at each pyramid level
// and precompute their steepest-descent rows, so aligning a frame costs only a
// sample and a few multiplies per point per iteration.
// Coordinates are normalised (u = (x - cx) / s) to keep the 8x8 system well conditioned.
export function buildTemplate(pyr, quad = null, pointsPerLevel = 24000) {
  const w0 = pyr[0].w;
  const h0 = pyr[0].h;
  const cx = (w0 - 1) / 2;
  const cy = (h0 - 1) / 2;
  const s = Math.max(w0, h0) / 2;
  const levels = [];
  for (let l = 0; l < pyr.length; l++) {
    const { w, h, d } = pyr[l];
    const f = 2 ** l;
    const cell = Math.max(2, Math.floor(Math.sqrt((w * h) / pointsPerLevel)));
    const gw = Math.floor((w - 4) / cell);
    const gh = Math.floor((h - 4) / cell);
    const cap = Math.max(0, gw * gh);
    const u = new Float32Array(cap), v = new Float32Array(cap), T = new Float32Array(cap);
    const gxs = new Float32Array(cap), gys = new Float32Array(cap);
    const px = new Float32Array(cap), py = new Float32Array(cap);
    const sd = new Float32Array(cap * 8);
    let n = 0;
    for (let cj = 0; cj < gh; cj++) {
      for (let ci = 0; ci < gw; ci++) {
        let best = 9; // minimum squared gradient worth tracking
        let bx = -1, by = -1, bgx = 0, bgy = 0;
        const yEnd = 2 + (cj + 1) * cell;
        const xEnd = 2 + (ci + 1) * cell;
        for (let y = 2 + cj * cell; y < yEnd; y++) {
          const o = y * w;
          for (let x = 2 + ci * cell; x < xEnd; x++) {
            const gx = (d[o + x + 1] - d[o + x - 1]) * 0.5;
            const gy = (d[o + x + w] - d[o + x - w]) * 0.5;
            const m = gx * gx + gy * gy;
            if (m > best) { best = m; bx = x; by = y; bgx = gx; bgy = gy; }
          }
        }
        if (bx < 0) continue;
        const x0 = (bx + 0.5) * f - 0.5;
        const y0 = (by + 0.5) * f - 0.5;
        if (quad && !insideQuad(quad, x0, y0)) continue;
        const uu = (x0 - cx) / s;
        const vv = (y0 - cy) / s;
        const gu = bgx * s / f;
        const gv = bgy * s / f;
        u[n] = uu; v[n] = vv; T[n] = d[by * w + bx]; gxs[n] = bgx; gys[n] = bgy; px[n] = bx; py[n] = by;
        const k = n * 8;
        sd[k] = gu * uu; sd[k + 1] = gu * vv; sd[k + 2] = gu;
        sd[k + 3] = gv * uu; sd[k + 4] = gv * vv; sd[k + 5] = gv;
        sd[k + 6] = -uu * (gu * uu + gv * vv); sd[k + 7] = -vv * (gu * uu + gv * vv);
        n++;
      }
    }
    levels.push({ n, u, v, T, gx: gxs, gy: gys, px, py, sd, f });
  }
  return { levels, cx, cy, s, w: w0, h: h0 };
}

const PARAMS_SHIFT = [2, 5];
const PARAMS_AFFINE = [0, 1, 2, 3, 4, 5];
const PARAMS_FULL = [0, 1, 2, 3, 4, 5, 6, 7];

// Sample the frame at the template points under H. Returns the number in bounds.
function samplePoints(L, img, H, tm, out) {
  const { n, u, v, f } = L;
  const { w, h, d } = img;
  const { cx, cy, s } = tm;
  const xmax = w - 1.001;
  const ymax = h - 1.001;
  let m = 0;
  for (let i = 0; i < n; i++) {
    const z = H[6] * u[i] + H[7] * v[i] + H[8];
    const x = ((H[0] * u[i] + H[1] * v[i] + H[2]) / z * s + cx + 0.5) / f - 0.5;
    const y = ((H[3] * u[i] + H[4] * v[i] + H[5]) / z * s + cy + 0.5) / f - 0.5;
    if (!(x >= 0 && y >= 0 && x <= xmax && y <= ymax)) { out[i] = -1; continue; }
    const ix = x | 0, iy = y | 0;
    const fx = x - ix, fy = y - iy;
    const o = iy * w + ix;
    out[i] = (d[o] * (1 - fx) + d[o + 1] * fx) * (1 - fy) + (d[o + w] * (1 - fx) + d[o + w + 1] * fx) * fy;
    m++;
  }
  return m;
}

// Least-squares gain and offset so that a * I + b matches T (exposure drifts between frames).
function gainBias(L, samp) {
  let sI = 0, sT = 0, sII = 0, sIT = 0, m = 0;
  for (let i = 0; i < L.n; i++) {
    const I = samp[i];
    if (I < 0) continue;
    const t = L.T[i];
    sI += I; sT += t; sII += I * I; sIT += I * t; m++;
  }
  const den = m * sII - sI * sI;
  let a = den > 1e-6 ? (m * sIT - sI * sT) / den : 1;
  a = Math.min(2, Math.max(0.5, a));
  return { a, b: (sT - a * sI) / m };
}

// Try whole-pixel shifts at the coarsest level, so a frame that has drifted
// further than Lucas-Kanade can pull in still starts in the right place.
function coarseSearch(L, img, H, tm, range = 4) {
  const samp = new Float32Array(L.n);
  let best = Infinity;
  let bestH = H;
  for (let dy = -range; dy <= range; dy++) {
    for (let dx = -range; dx <= range; dx++) {
      const Ht = H.slice();
      Ht[2] += dx * L.f / tm.s; Ht[5] += dy * L.f / tm.s;
      const m = samplePoints(L, img, Ht, tm, samp);
      if (m < L.n * 0.5) continue;
      const { a, b } = gainBias(L, samp);
      let e = 0;
      for (let i = 0; i < L.n; i++) if (samp[i] >= 0) e += Math.abs(a * samp[i] + b - L.T[i]);
      // a mild preference for the starting point keeps flat scores from wandering
      e = e / m * (1 + 0.01 * Math.hypot(dx, dy));
      if (e < best) { best = e; bestH = Ht; }
    }
  }
  return bestH;
}

// Register a frame to the reference. H maps reference -> frame in normalised
// coordinates; toPixelH() converts. Start from Hinit (the neighbouring frame's result).
export function alignFrame(tm, pyr, Hinit = IDENTITY) {
  let H = Hinit.slice();
  const top = tm.levels.length - 1;
  let a = 1, b = 0, r2 = 0, coverage = 0, searched = false;
  for (let l = top; l >= 0; l--) {
    const L = tm.levels[l];
    if (L.n < 40) continue;
    const img = pyr[l];
    const side = Math.min(img.w, img.h);
    const params = side < 100 ? PARAMS_SHIFT : side < 260 ? PARAMS_AFFINE : PARAMS_FULL;
    const np = params.length;
    if (!searched) { H = coarseSearch(L, img, H, tm); searched = true; }
    const samp = new Float32Array(L.n);
    const maxIter = l === 0 ? 6 : l === 1 ? 10 : 25;
    for (let it = 0; it < maxIter; it++) {
      const m = samplePoints(L, img, H, tm, samp);
      if (m < L.n * 0.3) return { ok: false, H, a, b, r2: 0, coverage: m / L.n };
      ({ a, b } = gainBias(L, samp));
      let sumAbs = 0;
      for (let i = 0; i < L.n; i++) if (samp[i] >= 0) sumAbs += Math.abs(a * samp[i] + b - L.T[i]);
      const k = 1.7 * sumAbs / m + 1e-3;
      const A = new Float64Array(np * np);
      const g = new Float64Array(np);
      const sd = L.sd;
      for (let i = 0; i < L.n; i++) {
        if (samp[i] < 0) continue;
        const e = a * samp[i] + b - L.T[i];
        const ae = Math.abs(e);
        const wgt = ae <= k ? 1 : k / ae;
        const o = i * 8;
        for (let p = 0; p < np; p++) {
          const sp = sd[o + params[p]] * wgt;
          g[p] += sp * e;
          for (let q = p; q < np; q++) A[p * np + q] += sp * sd[o + params[q]];
        }
      }
      for (let p = 0; p < np; p++) {
        for (let q = 0; q < p; q++) A[p * np + q] = A[q * np + p];
        A[p * np + p] *= 1.0001;
      }
      const dp = solve(A, g, np);
      if (!dp) break;
      const D = [1, 0, 0, 0, 1, 0, 0, 0, 1];
      let step = 0;
      for (let p = 0; p < np; p++) {
        D[params[p]] += dp[p];
        step = Math.max(step, Math.abs(dp[p]));
      }
      H = matMul(H, matInv(D));
      for (let i = 0; i < 9; i++) H[i] /= H[8];
      if (step * tm.s / L.f < 0.004) break;
    }
    if (l === 0) {
      const m = samplePoints(L, img, H, tm, samp);
      ({ a, b } = gainBias(L, samp));
      let se = 0, sT = 0, sTT = 0;
      for (let i = 0; i < L.n; i++) {
        if (samp[i] < 0) continue;
        const e = a * samp[i] + b - L.T[i];
        se += e * e; sT += L.T[i]; sTT += L.T[i] * L.T[i];
      }
      const varT = sTT - sT * sT / m;
      r2 = varT > 0 ? 1 - se / varT : 0;
      coverage = m / L.n;
    }
  }
  return { ok: r2 > 0.4 && coverage > 0.5, H, a, b, r2, coverage };
}

// Normalised homography -> pixel homography (reference pixel -> frame pixel).
export function toPixelH(tm, H) {
  const N = [1 / tm.s, 0, -tm.cx / tm.s, 0, 1 / tm.s, -tm.cy / tm.s, 0, 0, 1];
  const Ni = [tm.s, 0, tm.cx, 0, tm.s, tm.cy, 0, 0, 1];
  return matMul(Ni, matMul(H, N));
}

// What the homography leaves behind (page curl, rolling shutter, lens distortion):
// a small shift per tile, damped where there is little texture, then smoothed.
// Returns { gw, gh, tile, dx, dy }: shift to add to the frame position, per tile of the reference.
export function residualFlow(tm, pyr, H, a, b, maxShift = 3) {
  const L = tm.levels[0];
  const img = pyr[0];
  const tile = Math.max(32, Math.round(Math.max(tm.w, tm.h) / 20));
  const gw = Math.ceil(tm.w / tile);
  const gh = Math.ceil(tm.h / tile);
  const nt = gw * gh;
  const dx = new Float32Array(nt), dy = new Float32Array(nt), conf = new Float32Array(nt);
  const Hp = toPixelH(tm, H);
  const { w, h, d } = img;
  const tix = new Int32Array(L.n);
  for (let i = 0; i < L.n; i++) tix[i] = Math.min(gh - 1, (L.py[i] / tile) | 0) * gw + Math.min(gw - 1, (L.px[i] / tile) | 0);
  for (let it = 0; it < 3; it++) {
    const Axx = new Float64Array(nt), Axy = new Float64Array(nt), Ayy = new Float64Array(nt);
    const bx = new Float64Array(nt), by = new Float64Array(nt);
    for (let i = 0; i < L.n; i++) {
      const t = tix[i];
      const z = Hp[6] * L.px[i] + Hp[7] * L.py[i] + Hp[8];
      const x = (Hp[0] * L.px[i] + Hp[1] * L.py[i] + Hp[2]) / z + dx[t];
      const y = (Hp[3] * L.px[i] + Hp[4] * L.py[i] + Hp[5]) / z + dy[t];
      if (!(x >= 0 && y >= 0 && x <= w - 1.001 && y <= h - 1.001)) continue;
      const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, o = iy * w + ix;
      const I = (d[o] * (1 - fx) + d[o + 1] * fx) * (1 - fy) + (d[o + w] * (1 - fx) + d[o + w + 1] * fx) * fy;
      const e = a * I + b - L.T[i];
      const gx = L.gx[i], gy = L.gy[i];
      Axx[t] += gx * gx; Axy[t] += gx * gy; Ayy[t] += gy * gy;
      bx[t] += gx * e; by[t] += gy * e;
    }
    let tr = 0;
    for (let t = 0; t < nt; t++) tr += Axx[t] + Ayy[t];
    const lam = 0.05 * tr / (2 * nt) + 1e-6;
    for (let t = 0; t < nt; t++) {
      const p = Axx[t] + lam, q = Axy[t], r = Ayy[t] + lam;
      const det = p * r - q * q;
      dx[t] = Math.max(-maxShift, Math.min(maxShift, dx[t] - (r * bx[t] - q * by[t]) / det));
      dy[t] = Math.max(-maxShift, Math.min(maxShift, dy[t] - (p * by[t] - q * bx[t]) / det));
      // smaller eigenvalue of the structure tensor: how well both directions are pinned down
      const mean = (Axx[t] + Ayy[t]) / 2;
      const diff = Math.sqrt(Math.max(0, mean * mean - (Axx[t] * Ayy[t] - q * q)));
      conf[t] = mean - diff;
    }
  }
  let cmax = 0;
  for (let t = 0; t < nt; t++) cmax = Math.max(cmax, conf[t]);
  const floor = cmax * 0.02 + 1e-9;
  let sx = dx, sy = dy;
  for (let pass = 0; pass < 2; pass++) {
    const nx = new Float32Array(nt), ny = new Float32Array(nt);
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        let ax = 0, ay = 0, aw = floor;
        for (let jj = Math.max(0, j - 1); jj <= Math.min(gh - 1, j + 1); jj++) {
          for (let ii = Math.max(0, i - 1); ii <= Math.min(gw - 1, i + 1); ii++) {
            const t = jj * gw + ii;
            const c = conf[t] * (ii === i && jj === j ? 2 : 1);
            ax += c * sx[t]; ay += c * sy[t]; aw += c;
          }
        }
        nx[j * gw + i] = ax / aw; ny[j * gw + i] = ay / aw;
      }
    }
    sx = nx; sy = ny;
  }
  const flow = { gw, gh, tile, dx: sx, dy: sy };
  // how well the frame matches the reference once the local shifts are applied
  let se = 0, sT = 0, sTT = 0, m = 0;
  for (let i = 0; i < L.n; i++) {
    const z = Hp[6] * L.px[i] + Hp[7] * L.py[i] + Hp[8];
    const [fx0, fy0] = sampleFlow(flow, L.px[i], L.py[i]);
    const x = (Hp[0] * L.px[i] + Hp[1] * L.py[i] + Hp[2]) / z + fx0;
    const y = (Hp[3] * L.px[i] + Hp[4] * L.py[i] + Hp[5]) / z + fy0;
    if (!(x >= 0 && y >= 0 && x <= w - 1.001 && y <= h - 1.001)) continue;
    const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, o = iy * w + ix;
    const e = a * ((d[o] * (1 - fx) + d[o + 1] * fx) * (1 - fy) + (d[o + w] * (1 - fx) + d[o + w + 1] * fx) * fy) + b - L.T[i];
    se += e * e; sT += L.T[i]; sTT += L.T[i] * L.T[i]; m++;
  }
  const varT = sTT - sT * sT / Math.max(1, m);
  flow.r2 = varT > 0 ? 1 - se / varT : 0;
  return flow;
}

function sampleFlow(flow, x, y) {
  const { gw, gh, tile, dx, dy } = flow;
  if (gw < 2 || gh < 2) return [dx[0], dy[0]];
  let gx = x / tile - 0.5;
  let gy = y / tile - 0.5;
  gx = Math.max(0, Math.min(gw - 1.001, gx));
  gy = Math.max(0, Math.min(gh - 1.001, gy));
  const ix = gx | 0, iy = gy | 0, fx = gx - ix, fy = gy - iy, o = iy * gw + ix;
  return [
    (dx[o] * (1 - fx) + dx[o + 1] * fx) * (1 - fy) + (dx[o + gw] * (1 - fx) + dx[o + gw + 1] * fx) * fy,
    (dy[o] * (1 - fx) + dy[o + 1] * fx) * (1 - fy) + (dy[o + gw] * (1 - fx) + dy[o + gw + 1] * fx) * fy,
  ];
}

// Where the registered frame still disagrees with the reference at 1/8 scale,
// something really changed (moving glare, a shadow, a finger): weight it down.
// Sub-pixel differences, which carry the extra detail, vanish at this scale.
export function consistencyMap(refPyr, pyr, Hp, a, b, tau = 10) {
  const l = Math.min(3, refPyr.length - 1);
  const R = refPyr[l];
  const F = pyr[l];
  const f = 2 ** l;
  const raw = new Float32Array(R.w * R.h);
  for (let j = 0; j < R.h; j++) {
    for (let i = 0; i < R.w; i++) {
      const [x0, y0] = applyH(Hp, (i + 0.5) * f - 0.5, (j + 0.5) * f - 0.5);
      const x = (x0 + 0.5) / f - 0.5;
      const y = (y0 + 0.5) / f - 0.5;
      let wgt = 1;
      if (x >= 0 && y >= 0 && x <= F.w - 1.001 && y <= F.h - 1.001) {
        const ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, o = iy * F.w + ix;
        const I = (F.d[o] * (1 - fx) + F.d[o + 1] * fx) * (1 - fy) + (F.d[o + F.w] * (1 - fx) + F.d[o + F.w + 1] * fx) * fy;
        const q = (a * I + b - R.d[j * R.w + i]) / tau;
        const q2 = q * q;
        wgt = 1 / (1 + q2 * q2);
      }
      raw[j * R.w + i] = wgt;
    }
  }
  // spread low weights a little so the edges of a changed area go too
  const out = new Float32Array(raw.length);
  for (let j = 0; j < R.h; j++) {
    for (let i = 0; i < R.w; i++) {
      let m = 1;
      for (let jj = Math.max(0, j - 1); jj <= Math.min(R.h - 1, j + 1); jj++) {
        for (let ii = Math.max(0, i - 1); ii <= Math.min(R.w - 1, i + 1); ii++) m = Math.min(m, raw[jj * R.w + ii]);
      }
      out[j * R.w + i] = m;
    }
  }
  return { w: R.w, h: R.h, f, d: out };
}

// ---------------------------------------------------------------- output grid

// quad: [tl, tr, br, bl] in reference pixel coordinates. The output is the page,
// perspective-corrected, at `scale` output pixels per reference pixel.
export function makeGeometry(quad, scale, maxPixels = 10e6) {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const wq = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  const hq = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  let sc = scale;
  if (wq * hq * sc * sc > maxPixels) sc = Math.sqrt(maxPixels / (wq * hq));
  const W = Math.max(8, Math.round(wq * sc));
  const H = Math.max(8, Math.round(hq * sc));
  // Output pixel centres sit at (i + 0.5, j + 0.5) of a W x H rectangle.
  const Qc = homographyFromPoints([[0, 0], [W, 0], [W, H], [0, H]], quad);
  const Q = matMul(Qc, [1, 0, 0.5, 0, 1, 0.5, 0, 0, 1]); // output pixel index -> reference pixel
  return { W, H, scale: sc, Q, Qinv: matInv(Q) };
}

export function createAccumulator(geo) {
  const CW = (geo.W + 1) >> 1;
  const CH = (geo.H + 1) >> 1;
  return {
    W: geo.W, H: geo.H, CW, CH,
    sum: new Float32Array(geo.W * geo.H),
    wt: new Float32Array(geo.W * geo.H),
    cb: new Float32Array(CW * CH),
    cr: new Float32Array(CW * CH),
    cwt: new Float32Array(CW * CH),
    frames: 0,
  };
}

// Where each pixel of a registered frame lands on the output grid, and how much
// to trust it. Computed exactly on a 16-pixel lattice of the frame and linearly
// interpolated inside each cell (a homography is as good as affine over 16 pixels).
// Hp: reference pixel -> frame pixel. flow, cmap optional. weight: per-frame weight.
export function frameMap(frame, geo, Hp, { flow = null, cmap = null, weight = 1 } = {}) {
  const { w, h } = frame;
  const Hinv = matInv(Hp);
  const G = 16;
  const nx = Math.ceil((w - 1) / G) + 1;
  const ny = Math.ceil((h - 1) / G) + 1;
  const ox = new Float32Array(nx * ny), oy = new Float32Array(nx * ny), ow = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const px = i * G, py = j * G;
      let [qx, qy] = applyH(Hinv, px, py);
      if (flow) {
        const [fx, fy] = sampleFlow(flow, qx, qy);
        [qx, qy] = applyH(Hinv, px - fx, py - fy);
      }
      const [x, yy] = applyH(geo.Qinv, qx, qy);
      const k = j * nx + i;
      ox[k] = x; oy[k] = yy;
      let c = weight;
      if (cmap) {
        const cx = Math.max(0, Math.min(cmap.w - 1, Math.round((qx + 0.5) / cmap.f - 0.5)));
        const cy = Math.max(0, Math.min(cmap.h - 1, Math.round((qy + 0.5) / cmap.f - 0.5)));
        c *= cmap.d[cy * cmap.w + cx];
      }
      ow[k] = c;
    }
  }
  return { G, nx, ny, ox, oy, ow };
}

// Visit every frame pixel that lands on the output: fn-free inner loops are
// written out in the two users below for speed; this documents the walk.
//   for each lattice cell touching the output:
//     for each pixel in it: (X, Y, Wt) by bilinear interpolation of the cell's corners

// Shift-and-add: drop each sample of a registered frame at its sub-pixel place,
// shared between the 2x2 output pixels around it.
export function splatFrame(acc, frame, geo, map, { a = 1, b = 0 } = {}) {
  const { W, H, sum, wt } = acc;
  const { w, h, y } = frame;
  const { G, nx, ny, ox, oy, ow } = map;
  const inv = 1 / G;
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      const x00 = ox[k], x10 = ox[k + 1], x01 = ox[k + nx], x11 = ox[k + nx + 1];
      const y00 = oy[k], y10 = oy[k + 1], y01 = oy[k + nx], y11 = oy[k + nx + 1];
      if (Math.max(x00, x10, x01, x11) < -1 || Math.min(x00, x10, x01, x11) > W) continue;
      if (Math.max(y00, y10, y01, y11) < -1 || Math.min(y00, y10, y01, y11) > H) continue;
      const w00 = ow[k], w10 = ow[k + 1], w01 = ow[k + nx], w11 = ow[k + nx + 1];
      const pxEnd = Math.min(w, (i + 1) * G);
      const pyEnd = Math.min(h, (j + 1) * G);
      for (let py = j * G; py < pyEnd; py++) {
        const t = (py - j * G) * inv;
        let X = x00 + (x01 - x00) * t, Y = y00 + (y01 - y00) * t, Wt = w00 + (w01 - w00) * t;
        const dX = (x10 + (x11 - x10) * t - X) * inv;
        const dY = (y10 + (y11 - y10) * t - Y) * inv;
        const dW = (w10 + (w11 - w10) * t - Wt) * inv;
        let p = py * w + i * G;
        for (let px = i * G; px < pxEnd; px++, p++, X += dX, Y += dY, Wt += dW) {
          if (!(X >= 0 && Y >= 0 && X < W - 1 && Y < H - 1)) continue;
          const val = a * y[p] + b;
          const ix = X | 0, iy = Y | 0;
          const fx = X - ix, fy = Y - iy;
          const o = iy * W + ix;
          const a00 = Wt * (1 - fx) * (1 - fy), a10 = Wt * fx * (1 - fy), a01 = Wt * (1 - fx) * fy, a11 = Wt * fx * fy;
          sum[o] += a00 * val; wt[o] += a00;
          sum[o + 1] += a10 * val; wt[o + 1] += a10;
          sum[o + W] += a01 * val; wt[o + W] += a01;
          sum[o + W + 1] += a11 * val; wt[o + W + 1] += a11;
        }
      }
    }
  }
  acc.frames++;
}

// One frame's share of a back-projection step. For every frame pixel: predict it
// from the current estimate x (blurring over a tent of radius R output pixels,
// standing in for lens + pixel blur), and spread the prediction error back over
// the same footprint into grad. norm collects the footprint weights.
export function backProject(x, W, H, frame, map, R, grad, norm, { a = 1, b = 0, clip = 60 } = {}) {
  const { w, h, y } = frame;
  const { G, nx, ny, ox, oy, ow } = map;
  const inv = 1 / G;
  const iR = 1 / R;
  const wx = new Float32Array(Math.ceil(2 * R) + 2), wy = new Float32Array(wx.length);
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      const x00 = ox[k], x10 = ox[k + 1], x01 = ox[k + nx], x11 = ox[k + nx + 1];
      const y00 = oy[k], y10 = oy[k + 1], y01 = oy[k + nx], y11 = oy[k + nx + 1];
      if (Math.max(x00, x10, x01, x11) < -1 || Math.min(x00, x10, x01, x11) > W) continue;
      if (Math.max(y00, y10, y01, y11) < -1 || Math.min(y00, y10, y01, y11) > H) continue;
      const w00 = ow[k], w10 = ow[k + 1], w01 = ow[k + nx], w11 = ow[k + nx + 1];
      const pxEnd = Math.min(w, (i + 1) * G);
      const pyEnd = Math.min(h, (j + 1) * G);
      for (let py = j * G; py < pyEnd; py++) {
        const t = (py - j * G) * inv;
        let X = x00 + (x01 - x00) * t, Y = y00 + (y01 - y00) * t, Wt = w00 + (w01 - w00) * t;
        const dX = (x10 + (x11 - x10) * t - X) * inv;
        const dY = (y10 + (y11 - y10) * t - Y) * inv;
        const dW = (w10 + (w11 - w10) * t - Wt) * inv;
        let p = py * w + i * G;
        for (let px = i * G; px < pxEnd; px++, p++, X += dX, Y += dY, Wt += dW) {
          if (!(X >= R && Y >= R && X < W - 1 - R && Y < H - 1 - R) || Wt < 1e-4) continue;
          const xa = Math.ceil(X - R), xb = Math.floor(X + R);
          const ya = Math.ceil(Y - R), yb = Math.floor(Y + R);
          const cx = xb - xa + 1, cy = yb - ya + 1;
          let sx = 0, sy = 0;
          for (let q = 0; q < cx; q++) { const d = xa + q - X; const v = 1 - (d < 0 ? -d : d) * iR; wx[q] = v; sx += v; }
          for (let q = 0; q < cy; q++) { const d = ya + q - Y; const v = 1 - (d < 0 ? -d : d) * iR; wy[q] = v; sy += v; }
          const ns = 1 / (sx * sy);
          let sim = 0;
          for (let r = 0; r < cy; r++) {
            const o = (ya + r) * W + xa;
            let row = 0;
            for (let q = 0; q < cx; q++) row += wx[q] * x[o + q];
            sim += wy[r] * row;
          }
          let e = a * y[p] + b - sim * ns;
          if (e > clip) e = clip; else if (e < -clip) e = -clip;
          const we = Wt * ns * e, wn = Wt * ns;
          for (let r = 0; r < cy; r++) {
            const o = (ya + r) * W + xa;
            const c = wy[r];
            for (let q = 0; q < cx; q++) { const f = c * wx[q]; grad[o + q] += we * f; norm[o + q] += wn * f; }
          }
        }
      }
    }
  }
}

// Chroma: plain weighted average on a half-resolution grid.
export function addChroma(acc, frame, geo, Hp, weight = 1) {
  const { CW, CH, cb, cr, cwt } = acc;
  const M = matMul(Hp, geo.Q);
  const xm = frame.cw - 1.001, ym = frame.ch - 1.001;
  for (let j = 0; j < CH; j++) {
    const oyc = j * 2 + 0.5;
    for (let i = 0; i < CW; i++) {
      const oxc = i * 2 + 0.5;
      const z = M[6] * oxc + M[7] * oyc + M[8];
      let x = ((M[0] * oxc + M[1] * oyc + M[2]) / z + 0.5) * 0.5 - 0.5;
      let yy = ((M[3] * oxc + M[4] * oyc + M[5]) / z + 0.5) * 0.5 - 0.5;
      if (x < -1 || yy < -1 || x > xm + 1 || yy > ym + 1) continue;
      x = Math.max(0, Math.min(xm, x)); yy = Math.max(0, Math.min(ym, yy));
      const ix = x | 0, iy = yy | 0, fx = x - ix, fy = yy - iy, o = iy * frame.cw + ix;
      const k = j * CW + i;
      cb[k] += weight * ((frame.cb[o] * (1 - fx) + frame.cb[o + 1] * fx) * (1 - fy) + (frame.cb[o + frame.cw] * (1 - fx) + frame.cb[o + frame.cw + 1] * fx) * fy);
      cr[k] += weight * ((frame.cr[o] * (1 - fx) + frame.cr[o + 1] * fx) * (1 - fy) + (frame.cr[o + frame.cw] * (1 - fx) + frame.cr[o + frame.cw + 1] * fx) * fy);
      cwt[k] += weight;
    }
  }
}

function cubic(t) {
  // Catmull-Rom weights for the four taps around a sample at fraction t
  const t2 = t * t, t3 = t2 * t;
  return [-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1, -1.5 * t3 + 2 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2];
}

// One frame alone on the output grid (bicubic): the baseline a normal scan gives,
// and the fallback for output pixels no sample landed on.
export function warpSingle(frame, geo, Hp = IDENTITY) {
  const { W, H } = geo;
  const { w, h, y } = frame;
  const out = new Float32Array(W * H);
  const M = matMul(Hp, geo.Q);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const z = M[6] * i + M[7] * j + M[8];
      const x = Math.max(1, Math.min(w - 2.001, (M[0] * i + M[1] * j + M[2]) / z));
      const yy = Math.max(1, Math.min(h - 2.001, (M[3] * i + M[4] * j + M[5]) / z));
      const ix = x | 0, iy = yy | 0;
      const cx = cubic(x - ix), cy = cubic(yy - iy);
      let v = 0;
      for (let r = 0; r < 4; r++) {
        const o = (iy - 1 + r) * w + ix - 1;
        v += cy[r] * (cx[0] * y[o] + cx[1] * y[o + 1] + cx[2] * y[o + 2] + cx[3] * y[o + 3]);
      }
      out[j * W + i] = v;
    }
  }
  return out;
}

export function singleChroma(frame, geo) {
  const acc = createAccumulator({ W: geo.W, H: 1 });
  acc.CH = (geo.H + 1) >> 1;
  acc.cb = new Float32Array(acc.CW * acc.CH); acc.cr = new Float32Array(acc.CW * acc.CH); acc.cwt = new Float32Array(acc.CW * acc.CH);
  addChroma(acc, frame, geo, IDENTITY);
  return finishChroma(acc);
}

export function finishChroma(acc) {
  const n = acc.CW * acc.CH;
  const cb = new Float32Array(n), cr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (acc.cwt[i] > 0) { cb[i] = acc.cb[i] / acc.cwt[i]; cr[i] = acc.cr[i] / acc.cwt[i]; } else { cb[i] = 128; cr[i] = 128; }
  }
  return { w: acc.CW, h: acc.CH, cb, cr };
}

// Merged luma. `base` (the single-frame warp) fills pixels that got little or no
// weight, and acts as a faint prior elsewhere.
export function finishLuma(acc, base, prior = 0.03) {
  const n = acc.W * acc.H;
  let tot = 0;
  for (let i = 0; i < n; i++) tot += acc.wt[i];
  const eps = Math.max(1e-6, prior * tot / n);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (acc.sum[i] + eps * base[i]) / (acc.wt[i] + eps);
  return out;
}

// ---------------------------------------------------------------- finishing

function blurH(src, dst, w, h, kern, r) {
  for (let j = 0; j < h; j++) {
    const o = j * w;
    for (let i = 0; i < w; i++) {
      let s = 0;
      if (i >= r && i < w - r) {
        for (let k = -r; k <= r; k++) s += kern[k + r] * src[o + i + k];
      } else {
        for (let k = -r; k <= r; k++) s += kern[k + r] * src[o + Math.max(0, Math.min(w - 1, i + k))];
      }
      dst[o + i] = s;
    }
  }
}

function blurV(src, dst, w, h, kern, r) {
  for (let j = 0; j < h; j++) {
    const o = j * w;
    if (j >= r && j < h - r) {
      for (let i = 0; i < w; i++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += kern[k + r] * src[o + i + k * w];
        dst[o + i] = s;
      }
    } else {
      for (let i = 0; i < w; i++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += kern[k + r] * src[Math.max(0, Math.min(h - 1, j + k)) * w + i];
        dst[o + i] = s;
      }
    }
  }
}

export function gaussianBlur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const kern = new Float32Array(2 * r + 1);
  let s = 0;
  for (let k = -r; k <= r; k++) { kern[k + r] = Math.exp(-k * k / (2 * sigma * sigma)); s += kern[k + r]; }
  for (let k = 0; k < kern.length; k++) kern[k] /= s;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  blurH(src, tmp, w, h, kern, r);
  blurV(tmp, out, w, h, kern, r);
  return out;
}

// Undo a Gaussian blur of the given sigma by a few Van Cittert steps:
// x <- x + strength * (y - blur(x)). strength 0 returns the input.
export function deblur(y, w, h, sigma, strength = 1, iterations = 3) {
  if (!(strength > 0) || !(sigma > 0)) return y;
  let x = y;
  for (let it = 0; it < iterations; it++) {
    const bl = gaussianBlur(x, w, h, sigma);
    const nx = new Float32Array(w * h);
    for (let i = 0; i < nx.length; i++) nx[i] = x[i] + strength * (y[i] - bl[i]);
    x = nx;
  }
  return x;
}

// Paper brightness across the page: a high percentile per block, smoothed.
function paperLevel(y, w, h) {
  const B = Math.max(8, Math.round(Math.max(w, h) / 48));
  const gw = Math.ceil(w / B), gh = Math.ceil(h / B);
  let g = new Float32Array(gw * gh);
  const hist = new Uint32Array(256);
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      hist.fill(0);
      let n = 0;
      const yEnd = Math.min(h, (j + 1) * B), xEnd = Math.min(w, (i + 1) * B);
      for (let yy = j * B; yy < yEnd; yy += 2) {
        for (let xx = i * B; xx < xEnd; xx += 2) {
          const v = y[yy * w + xx];
          hist[v < 0 ? 0 : v > 255 ? 255 : v | 0]++;
          n++;
        }
      }
      let c = 0, v = 255;
      const target = n * 0.2; // 80th percentile
      for (; v > 0; v--) { c += hist[v]; if (c >= target) break; }
      g[j * gw + i] = Math.max(24, v);
    }
  }
  for (let pass = 0; pass < 2; pass++) {
    const n2 = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        // a block full of ink reads dark; let brighter neighbours pull it up
        let s = 0, c = 0, mx = 0;
        for (let jj = Math.max(0, j - 1); jj <= Math.min(gh - 1, j + 1); jj++) {
          for (let ii = Math.max(0, i - 1); ii <= Math.min(gw - 1, i + 1); ii++) { const v = g[jj * gw + ii]; s += v; c++; if (v > mx) mx = v; }
        }
        n2[j * gw + i] = 0.5 * (s / c) + 0.5 * mx;
      }
    }
    g = n2;
  }
  return { B, gw, gh, g };
}

// Luma + chroma -> RGBA.
// mode: 'photo' (as captured), 'document' (even out lighting, whiten paper, keep colour), 'gray'.
export function render(yIn, chroma, W, H, { mode = 'document', sharpen = 1, sigma = 1 } = {}) {
  const y = deblur(yIn, W, H, sigma, sharpen);
  const out = new Uint8ClampedArray(W * H * 4);
  const flat = mode !== 'photo';
  const pl = flat ? paperLevel(y, W, H) : null;
  const lo = 0.12, hi = 0.9;
  for (let j = 0; j < H; j++) {
    let gy = 0, iy = 0, fy = 0;
    if (flat) {
      gy = Math.max(0, Math.min(pl.gh - 1.001, (j + 0.5) / pl.B - 0.5));
      iy = gy | 0; fy = gy - iy;
      if (pl.gh < 2) { iy = 0; fy = 0; }
    }
    const cj = Math.min(chroma.h - 1, j >> 1);
    for (let i = 0; i < W; i++) {
      let v = y[j * W + i];
      let gain = 1;
      if (flat) {
        let gx = Math.max(0, Math.min(pl.gw - 1.001, (i + 0.5) / pl.B - 0.5));
        let ix = gx | 0;
        let fx = gx - ix;
        if (pl.gw < 2) { ix = 0; fx = 0; }
        const o = iy * pl.gw + ix;
        const r1 = pl.gw < 2 ? o : o + 1;
        const d0 = pl.gh < 2 ? o : o + pl.gw;
        const d1 = pl.gh < 2 ? r1 : r1 + pl.gw;
        const bg = (pl.g[o] * (1 - fx) + pl.g[r1] * fx) * (1 - fy) + (pl.g[d0] * (1 - fx) + pl.g[d1] * fx) * fy;
        let t = (v / bg - lo) / (hi - lo);
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const nv = 255 * t * t * (3 - 2 * t) * 0.35 + 255 * t * 0.65;
        gain = v > 1 ? nv / v : 1;
        v = nv;
      }
      const p = (j * W + i) * 4;
      if (mode === 'gray') {
        out[p] = out[p + 1] = out[p + 2] = v;
      } else {
        const ci = Math.min(chroma.w - 1, i >> 1);
        const g2 = Math.min(gain, 2.5);
        const cb = (chroma.cb[cj * chroma.w + ci] - 128) * g2;
        const cr = (chroma.cr[cj * chroma.w + ci] - 128) * g2;
        out[p] = v + 1.402 * cr;
        out[p + 1] = v - 0.344136 * cb - 0.714136 * cr;
        out[p + 2] = v + 1.772 * cb;
      }
      out[p + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- page finding

// Find the page as the largest bright blob in a small grey image and fit a
// quadrilateral to it. Returns [tl, tr, br, bl] in that image's pixel
// coordinates, or null when nothing page-like stands out.
export function detectQuad(img) {
  const { w, h, d } = img;
  const n = w * h;
  const hist = new Float64Array(256);
  for (let i = 0; i < n; i++) hist[Math.max(0, Math.min(255, d[i] | 0))]++;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let wB = 0, sB = 0, best = -1, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sB += t * hist[t];
    const mB = sB / wB, mF = (sumAll - sB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  const label = new Int32Array(n);
  const stack = new Int32Array(n);
  let bestId = 0, bestSize = 0, id = 0;
  for (let s = 0; s < n; s++) {
    if (label[s] || d[s] <= thr) continue;
    id++;
    let sp = 0, size = 0;
    stack[sp++] = s; label[s] = id;
    while (sp) {
      const p = stack[--sp];
      size++;
      const x = p % w;
      if (x > 0 && !label[p - 1] && d[p - 1] > thr) { label[p - 1] = id; stack[sp++] = p - 1; }
      if (x < w - 1 && !label[p + 1] && d[p + 1] > thr) { label[p + 1] = id; stack[sp++] = p + 1; }
      if (p >= w && !label[p - w] && d[p - w] > thr) { label[p - w] = id; stack[sp++] = p - w; }
      if (p < n - w && !label[p + w] && d[p + w] > thr) { label[p + w] = id; stack[sp++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
  }
  if (bestSize < n * 0.1 || bestSize > n * 0.97) return null;
  // Flood the outside from the image border; whatever it cannot reach is the
  // blob with its holes (the ink) filled in, so only the outer outline remains.
  const outside = new Uint8Array(n);
  let sp = 0;
  const push = (p) => { if (!outside[p] && label[p] !== bestId) { outside[p] = 1; stack[sp++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push(n - w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) {
    const p = stack[--sp];
    const x = p % w;
    if (x > 0) push(p - 1);
    if (x < w - 1) push(p + 1);
    if (p >= w) push(p - w);
    if (p < n - w) push(p + w);
  }
  const bxs = [], bys = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (outside[p]) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || outside[p - 1] || outside[p + 1] || outside[p - w] || outside[p + w]) {
        bxs.push(x); bys.push(y);
      }
    }
  }
  const ext = (fn) => {
    let bi = 0, bv = -Infinity;
    for (let i = 0; i < bxs.length; i++) { const v = fn(bxs[i], bys[i]); if (v > bv) { bv = v; bi = i; } }
    return [bxs[bi], bys[bi]];
  };
  const corners = [ext((x, y) => -x - y), ext((x, y) => x - y), ext((x, y) => x + y), ext((x, y) => y - x)];
  // fit a line to the boundary points along each side, then intersect neighbours
  const diag = Math.hypot(w, h);
  const lines = [];
  for (let s = 0; s < 4; s++) {
    const a = corners[s], b = corners[(s + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < diag * 0.08) return null;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, m = 0;
    for (let i = 0; i < bxs.length; i++) {
      const rx = bxs[i] - a[0], ry = bys[i] - a[1];
      const t = (rx * ux + ry * uy) / len;
      const dd = Math.abs(rx * uy - ry * ux);
      if (t < 0.12 || t > 0.88 || dd > diag * 0.03) continue;
      sx += bxs[i]; sy += bys[i]; sxx += bxs[i] * bxs[i]; sxy += bxs[i] * bys[i]; syy += bys[i] * bys[i]; m++;
    }
    if (m < 6) { lines.push({ px: a[0], py: a[1], dx: ux, dy: uy }); continue; }
    const mx = sx / m, my = sy / m;
    const cxx = sxx / m - mx * mx, cxy = sxy / m - mx * my, cyy = syy / m - my * my;
    const ang = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    lines.push({ px: mx, py: my, dx: Math.cos(ang), dy: Math.sin(ang) });
  }
  const quad = [];
  for (let s = 0; s < 4; s++) {
    const l1 = lines[(s + 3) % 4], l2 = lines[s];
    const det = l1.dx * l2.dy - l1.dy * l2.dx;
    if (Math.abs(det) < 1e-6) return null;
    const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / det;
    const x = l1.px + t * l1.dx, y = l1.py + t * l1.dy;
    if (Math.hypot(x - corners[s][0], y - corners[s][1]) > diag * 0.08) quad.push(corners[s]);
    else quad.push([Math.max(0, Math.min(w - 1, x)), Math.max(0, Math.min(h - 1, y))]);
  }
  // must be convex and wound clockwise (tl, tr, br, bl in image coordinates)
  for (let s = 0; s < 4; s++) {
    const a = quad[s], b = quad[(s + 1) % 4], c = quad[(s + 2) % 4];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) <= 0) return null;
  }
  return quad;
}

// Half-size-or-smaller colour preview of a frame for the corner editor.
export function previewRGBA(frame, maxSide = 1400) {
  let step = 1;
  while (Math.max(frame.w, frame.h) / step > maxSide) step *= 2;
  const W = Math.floor(frame.w / step), H = Math.floor(frame.h / step);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = i * step, y = j * step;
      const Y = frame.y[y * frame.w + x];
      const c = (y >> 1) * frame.cw + (x >> 1);
      const cb = frame.cb[c] - 128, cr = frame.cr[c] - 128;
      const p = (j * W + i) * 4;
      out[p] = Y + 1.402 * cr; out[p + 1] = Y - 0.344136 * cb - 0.714136 * cr; out[p + 2] = Y + 1.772 * cb; out[p + 3] = 255;
    }
  }
  return { w: W, h: H, step, data: out };
}

// ---------------------------------------------------------------- whole pipeline

// frames: array of frames (all the same size). quad in reference pixel coordinates.
// iterations: back-projection steps after the first merge (0 = shift-and-add only).
// Returns { geo, fused, single, chroma, singleChroma, stats }.
export function fuseBurst(frames, { quad, scale = 1.5, maxPixels = 10e6, refIndex = -1, useFlow = true, iterations = 3, psf = 0.75, onProgress = null } = {}) {
  const N = frames.length;
  const sharp = frames.map((f) => sharpness(buildPyramid(f.y, f.w, f.h, Math.min(f.w, f.h) / 2)));
  let ref = refIndex;
  if (ref < 0) { ref = 0; for (let i = 1; i < N; i++) if (sharp[i] > sharp[ref]) ref = i; }
  const refFrame = frames[ref];
  const q = quad || [[0, 0], [refFrame.w - 1, 0], [refFrame.w - 1, refFrame.h - 1], [0, refFrame.h - 1]];
  const refPyr = buildPyramid(refFrame.y, refFrame.w, refFrame.h);
  const tm = buildTemplate(refPyr, q);
  const geo = makeGeometry(q, scale, maxPixels);
  const acc = createAccumulator(geo);
  const stats = { ref, used: 0, skipped: 0, frames: [] };
  const total = N + 1 + iterations;
  let done = 0;
  const tick = (stage) => { done++; if (onProgress) onProgress(done, total, stage); };
  // work outwards from the reference so each frame starts from its neighbour's alignment
  const order = [];
  for (let k = 1; k < N; k++) { if (ref - k >= 0) order.push(ref - k); if (ref + k < N) order.push(ref + k); }
  const Hn = new Array(N).fill(null);
  Hn[ref] = IDENTITY;
  const cand = [];
  tick('align');
  for (const i of order) {
    const f = frames[i];
    const rel = sharp[i] / sharp[ref];
    const info = { sharp: sharp[i], weight: 0 };
    stats.frames[i] = info;
    const near = i < ref ? Hn[i + 1] : Hn[i - 1];
    if (rel >= 0.4) {
      const pyr = buildPyramid(f.y, f.w, f.h);
      let res = alignFrame(tm, pyr, near || IDENTITY);
      if (!res.ok && near && near !== IDENTITY) res = alignFrame(tm, pyr, IDENTITY);
      info.r2 = res.r2;
      if (res.ok) {
        Hn[i] = res.H;
        const Hp = toPixelH(tm, res.H);
        const flow = useFlow ? residualFlow(tm, pyr, res.H, res.a, res.b) : null;
        const cmap = consistencyMap(refPyr, pyr, Hp, res.a, res.b);
        info.r2 = flow ? Math.max(res.r2, flow.r2) : res.r2;
        cand.push({ i, frame: f, Hp, flow, cmap, a: res.a, b: res.b, miss: 1 - info.r2, info });
        const c = applyH(Hp, tm.cx, tm.cy);
        info.shift = [c[0] - tm.cx, c[1] - tm.cy];
      }
    }
    tick('align');
  }
  // A frame that matches the reference almost exactly is the same video frame
  // delivered twice: it adds nothing and would count the reference's noise again.
  for (const c of cand) c.dup = c.miss < 0.003 && Math.hypot(c.info.shift[0], c.info.shift[1]) < 0.02;
  // How much worse a frame matches the reference at its edges than a typical good
  // frame does says how blurred it is: weight those frames down hard.
  const misses = cand.filter((c) => !c.dup).map((c) => c.miss).sort((x, y) => x - y);
  const floor = misses.length ? misses[Math.floor((misses.length - 1) * 0.3)] : 0;
  const used = [{ frame: refFrame, map: frameMap(refFrame, geo, IDENTITY), a: 1, b: 0 }];
  splatFrame(acc, refFrame, geo, used[0].map);
  addChroma(acc, refFrame, geo, IDENTITY, 1);
  stats.frames[ref] = { ref: true, weight: 1, sharp: sharp[ref] };
  for (const c of cand) {
    const excess = Math.max(0, c.miss - floor) / Math.max(0.02, floor);
    const weight = c.dup ? 0 : Math.exp(-excess * excess * 2);
    c.info.weight = weight;
    if (c.dup) c.info.duplicate = true;
    if (weight < 0.05) continue;
    const map = frameMap(c.frame, geo, c.Hp, { flow: c.flow, cmap: c.cmap, weight });
    splatFrame(acc, c.frame, geo, map, c);
    addChroma(acc, c.frame, geo, c.Hp, weight);
    used.push({ frame: c.frame, map, a: c.a, b: c.b });
  }
  stats.used = used.length;
  stats.skipped = N - used.length;
  const single = warpSingle(refFrame, geo);
  let fused = finishLuma(acc, single);
  tick('merge');
  const n = geo.W * geo.H;
  const R = Math.max(1, psf * geo.scale * 1.6);
  for (let it = 0; it < iterations; it++) {
    const grad = new Float32Array(n), norm = new Float32Array(n);
    for (const u of used) backProject(fused, geo.W, geo.H, u.frame, u.map, R, grad, norm, u);
    let tot = 0;
    for (let i = 0; i < n; i++) tot += norm[i];
    const eps = 0.05 * tot / n + 1e-6;
    for (let i = 0; i < n; i++) fused[i] += grad[i] / (norm[i] + eps);
    tick('refine');
  }
  stats.psfRadius = R;
  return { geo, fused, single, chroma: finishChroma(acc), singleChroma: singleChroma(refFrame, geo), stats };
}
