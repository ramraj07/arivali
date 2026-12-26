// Burst Scanner UI: camera, burst capture, corner editor, result, pages.
import { buildPdf } from './pdf.js';

const $ = (id) => document.getElementById(id);
const views = ['camView', 'cornerView', 'workView', 'resultView', 'pagesView'];
const show = (id) => views.forEach((v) => { $(v).hidden = v !== id; });

const SETTINGS_KEY = 'arivali.scanner';
const settings = { frames: 12, scale: 1.5, iterations: 3, res: 2160, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
const saveSettings = () => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));

let toastTimer = 0;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------------------------------------------------------- worker

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const waiting = new Map(); // message type -> resolver for the next message of that type
const once = (type) => new Promise((resolve, reject) => waiting.set(type, { resolve, reject }));
let onFrameAck = null;
let onCaptureError = null;
const failAll = (err) => {
  for (const w of waiting.values()) w.reject(err);
  waiting.clear();
  if (onCaptureError) onCaptureError(err);
};
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'frameAck') { if (onFrameAck) onFrameAck(m); return; }
  if (m.type === 'progress') { onProgress(m); return; }
  if (m.type === 'detected') { onDetected(m); return; }
  if (m.type === 'error') { failAll(new Error(m.message)); return; }
  const w = waiting.get(m.type);
  if (w) { waiting.delete(m.type); w.resolve(m); }
};
worker.onerror = (e) => failAll(new Error(e.message || 'The scanner ran out of memory or crashed'));

// ---------------------------------------------------------------- camera

const video = $('video');
let stream = null;
let usingFile = false;
let busy = false;

async function startCamera() {
  stopCamera();
  $('camMsg').hidden = true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    camError('This browser cannot open the camera here. The page must be served over https.');
    return;
  }
  const portrait = settings.res;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: portrait * 16 / 9 }, height: { ideal: portrait }, frameRate: { ideal: 30 } },
    });
  } catch (err) {
    camError(err && err.name === 'NotAllowedError'
      ? 'Camera access was refused. Allow the camera for this site, then try again.'
      : `Could not open the camera (${(err && err.message) || err}).`);
    return;
  }
  usingFile = false;
  $('fileLabel').textContent = 'clip';
  video.srcObject = stream;
  video.loop = false;
  await video.play().catch(() => {});
  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  $('torchBtn').hidden = !caps.torch;
  $('torchBtn').classList.remove('on');
  // Continuous autofocus where the browser lets us ask for it.
  if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
}

function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
}

function camError(text) {
  $('camMsgText').textContent = text;
  $('camMsg').hidden = false;
  $('camInfo').textContent = '';
}

video.addEventListener('loadedmetadata', () => {
  $('liveQuad').setAttribute('viewBox', `0 0 ${video.videoWidth} ${video.videoHeight}`);
  $('camInfo').textContent = `${video.videoWidth}×${video.videoHeight}${usingFile ? ' clip' : ''}`;
});

$('camRetry').onclick = startCamera;

$('torchBtn').onclick = async () => {
  const track = stream && stream.getVideoTracks()[0];
  if (!track) return;
  const on = !$('torchBtn').classList.contains('on');
  try {
    await track.applyConstraints({ advanced: [{ torch: on }] });
    $('torchBtn').classList.toggle('on', on);
  } catch { toast('The light is not available'); }
};

$('fileInput').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  stopCamera();
  usingFile = true;
  $('camMsg').hidden = true;
  $('torchBtn').hidden = true;
  $('fileLabel').textContent = 'camera';
  video.src = URL.createObjectURL(file);
  video.loop = true;
  video.play().catch(() => toast('Could not play that clip'));
};
$('fileBtn').addEventListener('click', (e) => {
  if (!usingFile) return; // let the file picker open
  e.preventDefault();
  URL.revokeObjectURL(video.src);
  video.removeAttribute('src');
  startCamera();
});

// Live page outline: a small frame goes to the worker a few times a second.
const small = document.createElement('canvas');
const smallCtx = small.getContext('2d', { willReadFrequently: true });
let detectPending = false;
let detectScale = 1;
function onDetected(m) {
  detectPending = false;
  const pts = m.quad && !busy && !$('camView').hidden ? m.quad.map(([x, y]) => `${(x + 0.5) * detectScale},${(y + 0.5) * detectScale}`).join(' ') : '';
  $('liveQuad').firstElementChild.setAttribute('points', pts);
}
setInterval(() => {
  if (detectPending || busy || $('camView').hidden || !video.videoWidth || video.readyState < 2) return;
  const w = 160;
  const h = Math.round(w * video.videoHeight / video.videoWidth);
  small.width = w; small.height = h;
  smallCtx.drawImage(video, 0, 0, w, h);
  const img = smallCtx.getImageData(0, 0, w, h);
  detectScale = video.videoWidth / w;
  detectPending = true;
  worker.postMessage({ type: 'detect', buf: img.data.buffer, w, h }, [img.data.buffer]);
}, 300);

// ---------------------------------------------------------------- burst capture

const grab = document.createElement('canvas');
const grabCtx = grab.getContext('2d', { willReadFrequently: true });
const nextFrame = () => new Promise((resolve) => {
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => resolve());
  else setTimeout(resolve, 40);
});

let ref = null; // { w, h, quad, preview }
let quad = null; // corners in full-resolution reference coordinates

async function capture() {
  if (busy || !video.videoWidth || video.readyState < 2) return;
  busy = true;
  $('shutter').disabled = true;
  $('camHint').hidden = true;
  $('liveQuad').firstElementChild.setAttribute('points', '');
  const w = video.videoWidth, h = video.videoHeight;
  grab.width = w; grab.height = h;
  const N = settings.frames;
  let sent = 0, acked = 0;
  $('burstCount').textContent = `0/${N}`;
  $('burstRing').hidden = false;
  worker.postMessage({ type: 'reset' });
  const allAcked = new Promise((resolve, reject) => {
    onFrameAck = () => { acked++; if (acked >= N) resolve(); };
    onCaptureError = reject;
  });
  allAcked.catch(() => {});
  let failed = null;
  allAcked.catch((err) => { failed = err; });
  try {
    while (sent < N) {
      await nextFrame();
      if (failed) throw failed;
      if (sent - acked >= 2) continue; // the worker is behind: skip this frame rather than queue 4K buffers
      grabCtx.drawImage(video, 0, 0, w, h);
      const img = grabCtx.getImageData(0, 0, w, h);
      worker.postMessage({ type: 'frame', buf: img.data.buffer, w, h }, [img.data.buffer]);
      sent++;
      $('burstCount').textContent = `${sent}/${N}`;
    }
    await allAcked;
    const picked = once('ref');
    worker.postMessage({ type: 'pick' });
    const m = await picked;
    ref = { w: m.w, h: m.h, preview: new ImageData(new Uint8ClampedArray(m.preview.buf), m.preview.w, m.preview.h), step: m.preview.step };
    quad = m.quad || wholeFrame();
    openCorners(!m.quad);
  } catch (err) {
    toast(`Scan failed: ${err.message}`);
    backToCamera();
  } finally {
    onFrameAck = null;
    onCaptureError = null;
    $('burstRing').hidden = true;
    $('shutter').disabled = false;
    busy = false;
  }
}
$('shutter').onclick = capture;

function wholeFrame() {
  const mx = ref.w * 0.03, my = ref.h * 0.03;
  return [[mx, my], [ref.w - 1 - mx, my], [ref.w - 1 - mx, ref.h - 1 - my], [mx, ref.h - 1 - my]];
}

function backToCamera() {
  worker.postMessage({ type: 'reset' });
  ref = null; images.single = images.fused = null;
  $('camHint').hidden = pages.length > 0;
  show('camView');
  if (!usingFile && !stream) startCamera();
  else video.play().catch(() => {});
}

// ---------------------------------------------------------------- corner editor

const cc = $('cornerCanvas');
const cctx = cc.getContext('2d');
let prevBitmap = null; // preview drawn once to an offscreen canvas
let drag = null; // { i, dx, dy }

function openCorners(notFound) {
  show('cornerView');
  video.pause();
  prevBitmap = document.createElement('canvas');
  prevBitmap.width = ref.preview.width; prevBitmap.height = ref.preview.height;
  prevBitmap.getContext('2d').putImageData(ref.preview, 0, 0);
  layoutCorners();
  if (notFound) toast('Could not find the page edges. Drag the corners to them.');
}

function layoutCorners() {
  if (!ref) return;
  const stage = cc.parentElement.getBoundingClientRect();
  const k = Math.min(stage.width / ref.w, stage.height / ref.h);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cc.style.width = `${ref.w * k}px`;
  cc.style.height = `${ref.h * k}px`;
  cc.width = Math.round(ref.w * k * dpr);
  cc.height = Math.round(ref.h * k * dpr);
  drawCorners();
}

function drawCorners() {
  const s = cc.width / ref.w; // canvas pixels per reference pixel
  cctx.setTransform(1, 0, 0, 1, 0, 0);
  cctx.drawImage(prevBitmap, 0, 0, cc.width, cc.height);
  cctx.fillStyle = 'rgba(0,0,0,0.45)';
  cctx.beginPath();
  cctx.rect(0, 0, cc.width, cc.height);
  quad.forEach(([x, y], i) => (i ? cctx.lineTo(x * s, y * s) : cctx.moveTo(x * s, y * s)));
  cctx.closePath();
  cctx.fill('evenodd');
  cctx.strokeStyle = '#e07a52';
  cctx.lineWidth = 2 * (cc.width / cc.clientWidth);
  cctx.beginPath();
  quad.forEach(([x, y], i) => (i ? cctx.lineTo(x * s, y * s) : cctx.moveTo(x * s, y * s)));
  cctx.closePath();
  cctx.stroke();
  const r = 11 * (cc.width / cc.clientWidth);
  quad.forEach(([x, y], i) => {
    cctx.beginPath();
    cctx.arc(x * s, y * s, r, 0, Math.PI * 2);
    cctx.fillStyle = drag && drag.i === i ? '#e07a52' : 'rgba(255,255,255,0.9)';
    cctx.fill();
    cctx.stroke();
  });
  if (drag) {
    // loupe: the area under the dragged corner, magnified, in the corner of the canvas away from the finger
    const [x, y] = quad[drag.i];
    const R = Math.min(cc.width, cc.height) * 0.19;
    const lx = x * s < cc.width / 2 ? cc.width - R - 8 : R + 8;
    const ly = R + 8;
    const zoom = 2.5;
    const ps = prevBitmap.width / ref.w; // preview pixels per reference pixel
    const half = R / (s * zoom); // reference pixels shown from centre to edge
    cctx.save();
    cctx.beginPath();
    cctx.arc(lx, ly, R, 0, Math.PI * 2);
    cctx.clip();
    cctx.fillStyle = '#000';
    cctx.fillRect(lx - R, ly - R, 2 * R, 2 * R);
    cctx.drawImage(prevBitmap, (x - half) * ps, (y - half) * ps, 2 * half * ps, 2 * half * ps, lx - R, ly - R, 2 * R, 2 * R);
    cctx.strokeStyle = '#e07a52';
    cctx.beginPath();
    cctx.moveTo(lx - R, ly); cctx.lineTo(lx + R, ly); cctx.moveTo(lx, ly - R); cctx.lineTo(lx, ly + R);
    cctx.stroke();
    cctx.restore();
    cctx.beginPath();
    cctx.arc(lx, ly, R, 0, Math.PI * 2);
    cctx.stroke();
  }
}

const toRef = (e) => {
  const b = cc.getBoundingClientRect();
  return [(e.clientX - b.left) * ref.w / b.width, (e.clientY - b.top) * ref.h / b.height];
};
cc.addEventListener('pointerdown', (e) => {
  const [x, y] = toRef(e);
  let best = 0, bd = Infinity;
  quad.forEach(([qx, qy], i) => { const d = Math.hypot(qx - x, qy - y); if (d < bd) { bd = d; best = i; } });
  // keep the finger's offset from the corner, so the corner is not hidden under it
  drag = { i: best, dx: quad[best][0] - x, dy: quad[best][1] - y };
  cc.setPointerCapture(e.pointerId);
  drawCorners();
});
cc.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const [x, y] = toRef(e);
  quad[drag.i] = [Math.max(0, Math.min(ref.w - 1, x + drag.dx)), Math.max(0, Math.min(ref.h - 1, y + drag.dy))];
  drawCorners();
});
const endDrag = () => { if (drag) { drag = null; drawCorners(); } };
cc.addEventListener('pointerup', endDrag);
cc.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => { if (!$('cornerView').hidden) layoutCorners(); if (!$('resultView').hidden) applyZoom(); });

$('retakeBtn').onclick = backToCamera;
$('wholeBtn').onclick = () => { quad = wholeFrame(); drawCorners(); };

function convex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1) return false;
    if (sign && Math.sign(cr) !== sign) return false;
    sign = Math.sign(cr);
  }
  return true;
}

// ---------------------------------------------------------------- fusion

const STAGES = { align: 'Lining up the frames', merge: 'Merging', refine: 'Recovering detail' };
function onProgress(m) {
  $('workBar').style.width = `${Math.round(100 * m.done / m.total)}%`;
  $('workText').textContent = `${STAGES[m.stage] || 'Working'}…`;
}

let fusedInfo = null;
$('enhanceBtn').onclick = async () => {
  if (!convex(quad)) { toast('The corners must form a four-sided outline without crossing.'); return; }
  show('workView');
  $('workBar').style.width = '0%';
  $('workText').textContent = 'Lining up the frames…';
  $('workSub').textContent = `${settings.frames} frames · ${ref.w}×${ref.h}`;
  // The app expects corners in the order top-left, top-right, bottom-right, bottom-left.
  const done = once('fused');
  worker.postMessage({ type: 'fuse', quad: orderCorners(quad), scale: settings.scale, iterations: settings.iterations });
  try {
    fusedInfo = await done;
  } catch (err) {
    toast(`Could not merge the frames: ${err.message}`, 4000);
    show('cornerView');
    return;
  }
  images.single = images.fused = null;
  which = 'fused';
  syncSegs();
  $('resultInfo').textContent = `${fusedInfo.used} of ${fusedInfo.total} frames · ${fusedInfo.W}×${fusedInfo.H}`;
  show('resultView');
  await refreshResult(true);
};

function orderCorners(q) {
  // rotate so the corner nearest the top-left comes first; keep the winding the user gave
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const ang = q.map((p) => Math.atan2(p[1] - cy, p[0] - cx));
  const idx = [0, 1, 2, 3].sort((a, b) => ang[a] - ang[b]); // clockwise on screen, starting near the left
  const pts = idx.map((i) => q[i]);
  let first = 0, best = Infinity;
  pts.forEach((p, i) => { const d = p[0] + p[1]; if (d < best) { best = d; first = i; } });
  return [0, 1, 2, 3].map((k) => pts[(first + k) % 4]);
}

// ---------------------------------------------------------------- result

const rc = $('resultCanvas');
const rctx = rc.getContext('2d');
const images = { single: null, fused: null }; // { key, data: ImageData }
let which = 'fused';
let mode = 'document';
let zoom = 'fit';
let renderSeq = 0;

function syncSegs() {
  clearReady();
  document.querySelectorAll('#whichSeg button').forEach((b) => b.classList.toggle('on', b.dataset.which === which));
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  document.querySelectorAll('#zoomSeg button').forEach((b) => b.classList.toggle('on', b.dataset.zoom === String(zoom)));
}

// One render at a time: the worker answers in order, and each answer is a large buffer.
let renderChain = Promise.resolve();
function getImage(w) {
  const p = renderChain.then(async () => {
    const key = `${mode}|${$('sharpen').value}`;
    if (images[w] && images[w].key === key) return images[w].data;
    const got = once('image');
    worker.postMessage({ type: 'render', id: ++renderSeq, which: w, mode, sharpen: +$('sharpen').value });
    const m = await got;
    const data = new ImageData(new Uint8ClampedArray(m.buf), m.W, m.H);
    images[w] = { key, data };
    return data;
  });
  renderChain = p.catch(() => {});
  return p;
}

let refreshing = false, refreshAgain = false;
async function refreshResult(resetZoom = false) {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    do {
      refreshAgain = false;
      const data = await getImage(which);
      if (data) {
        if (rc.width !== data.width || rc.height !== data.height) { rc.width = data.width; rc.height = data.height; }
        rctx.putImageData(data, 0, 0);
        if (resetZoom) { zoom = 'fit'; syncSegs(); }
        applyZoom();
      }
    } while (refreshAgain);
  } catch (err) {
    toast(err.message);
  } finally {
    refreshing = false;
  }
}

function applyZoom(focus) {
  if (!rc.width) return;
  const sc = $('resultScroller');
  const fit = Math.min(sc.clientWidth / rc.width, sc.clientHeight / rc.height);
  const old = rc.clientWidth / rc.width || fit;
  const z = zoom === 'fit' ? fit : fit * zoom; // zoom steps are multiples of the fitted size
  // keep the same image point under the centre of the view (or under the tap)
  const fx = focus ? focus[0] : sc.clientWidth / 2, fy = focus ? focus[1] : sc.clientHeight / 2;
  const ix = (sc.scrollLeft + fx - rc.offsetLeft) / old, iy = (sc.scrollTop + fy - rc.offsetTop) / old;
  rc.style.width = `${rc.width * z}px`;
  rc.style.height = `${rc.height * z}px`;
  rc.style.marginTop = `${Math.max(0, (sc.clientHeight - rc.height * z) / 2)}px`;
  sc.scrollLeft = ix * z + rc.offsetLeft - fx;
  sc.scrollTop = iy * z + rc.offsetTop - fy;
}

$('whichSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; which = b.dataset.which; syncSegs(); refreshResult(); };
$('modeSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; mode = b.dataset.mode; syncSegs(); refreshResult(); };
$('zoomSeg').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; zoom = b.dataset.zoom === 'fit' ? 'fit' : +b.dataset.zoom; syncSegs(); applyZoom(); };
$('sharpen').onchange = () => { clearReady(); refreshResult(); };
let lastTap = 0;
$('resultScroller').addEventListener('click', (e) => {
  const now = Date.now();
  if (now - lastTap < 320) {
    const b = $('resultScroller').getBoundingClientRect();
    zoom = zoom === 'fit' ? 3 : 'fit';
    syncSegs();
    applyZoom([e.clientX - b.left, e.clientY - b.top]);
    lastTap = 0;
  } else lastTap = now;
});

$('backBtn').onclick = () => { show('cornerView'); layoutCorners(); };
$('discardBtn').onclick = backToCamera;

const toJpeg = (canvas, q = 0.92) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));

async function currentPage() {
  const data = await getImage('fused');
  const c = document.createElement('canvas');
  c.width = data.width; c.height = data.height;
  c.getContext('2d').putImageData(data, 0, 0);
  const blob = await toJpeg(c);
  const t = document.createElement('canvas');
  t.width = 260; t.height = Math.round(260 * c.height / c.width);
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
  return { blob, w: c.width, h: c.height, thumb: t.toDataURL('image/jpeg', 0.8) };
}

// Safari only opens the share sheet straight from a tap. If preparing the files
// took too long for that, keep them and ask for a second tap.
const readyToShare = {};
const clearReady = () => { for (const k of Object.keys(readyToShare)) delete readyToShare[k]; };
async function shareFiles(files, title, slot) {
  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files, title });
    } catch (err) {
      if (err.name === 'NotAllowedError') { readyToShare[slot] = files; toast('Ready. Tap again to share.'); }
      else if (err.name !== 'AbortError') toast('Sharing failed');
    }
    return;
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

async function shareVia(slot, title, make) {
  const ready = readyToShare[slot];
  delete readyToShare[slot];
  await shareFiles(ready || await make(), title, slot);
}
$('shareBtn').onclick = () => shareVia('page', 'Scan', async () => {
  const p = await currentPage();
  return [new File([p.blob], `scan-${stamp()}.jpg`, { type: 'image/jpeg' })];
});

// ---------------------------------------------------------------- pages

const pages = []; // { blob, w, h, thumb }
function updatePagesCount() { $('pagesCount').textContent = pages.length; }

$('keepBtn').onclick = async () => {
  $('keepBtn').disabled = true;
  try {
    pages.push(await currentPage());
    updatePagesCount();
    toast(`Page ${pages.length} kept`);
    backToCamera();
  } finally { $('keepBtn').disabled = false; }
};

function openPages() {
  clearReady();
  const g = $('pagesGrid');
  g.textContent = '';
  if (!pages.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = 'No pages yet. Scan one and tap Keep page.';
    g.appendChild(d);
  }
  pages.forEach((p, i) => {
    const card = document.createElement('div');
    card.className = 'page-card';
    const img = document.createElement('img');
    img.src = p.thumb; img.alt = `Page ${i + 1}`;
    const n = document.createElement('span');
    n.textContent = i + 1;
    const del = document.createElement('button');
    del.textContent = '✕'; del.title = 'Remove page'; del.setAttribute('aria-label', `Remove page ${i + 1}`);
    del.onclick = () => { pages.splice(i, 1); updatePagesCount(); openPages(); };
    card.append(img, n, del);
    g.appendChild(card);
  });
  $('pagesInfo').textContent = `${pages.length} page${pages.length === 1 ? '' : 's'} · kept until you close this app`;
  for (const id of ['clearPages', 'shareImages', 'sharePdf']) $(id).disabled = !pages.length;
  show('pagesView');
}
$('pagesBtn').onclick = openPages;
$('pagesBack').onclick = () => { show('camView'); $('camHint').hidden = pages.length > 0; };
$('clearPages').onclick = () => { if (confirm('Remove all pages?')) { pages.length = 0; updatePagesCount(); openPages(); } };
$('shareImages').onclick = () => shareVia('images', 'Scans', async () => pages.map((p, i) => new File([p.blob], `scan-${stamp()}-${i + 1}.jpg`, { type: 'image/jpeg' })));
$('sharePdf').onclick = () => shareVia('pdf', 'Scan', async () => {
  const parts = await Promise.all(pages.map(async (p) => ({ jpeg: new Uint8Array(await p.blob.arrayBuffer()), w: p.w, h: p.h })));
  return [new File([buildPdf(parts)], `scan-${stamp()}.pdf`, { type: 'application/pdf' })];
});

// ---------------------------------------------------------------- settings

const fields = { setFrames: 'frames', setScale: 'scale', setIter: 'iterations', setRes: 'res' };
$('settingsBtn').onclick = () => {
  for (const [id, key] of Object.entries(fields)) $(id).value = String(settings[key]);
  $('settings').showModal();
};
$('settingsClose').onclick = () => {
  const oldRes = settings.res;
  for (const [id, key] of Object.entries(fields)) settings[key] = +$(id).value;
  saveSettings();
  $('settings').close();
  if (settings.res !== oldRes && !usingFile) startCamera();
};

// ---------------------------------------------------------------- start

document.addEventListener('visibilitychange', () => {
  // iOS stops the camera when the app goes to the background; reopen it on return
  if (document.visibilityState === 'visible' && !$('camView').hidden && !usingFile) {
    const track = stream && stream.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') startCamera();
  }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
updatePagesCount();
startCamera();
