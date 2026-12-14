'use strict';

// Live Commentary: record yourself, transcribe live with ElevenLabs Scribe, and run an
// AI sidebar (Claude or GPT with web search) that comments on what you're saying.

// ---------- Helpers ----------

const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const words = (s) => (s.trim() ? s.trim().split(/\s+/).length : 0);

function fmtTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function fmtBytes(n) {
  if (!n) return '0 KB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtDate(ts) {
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

function renderMarkdown(el, text) {
  if (window.marked && window.DOMPurify) {
    el.innerHTML = DOMPurify.sanitize(marked.parse(text));
    for (const a of el.querySelectorAll('a[href]')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  } else {
    el.textContent = text;
  }
}

function setStatus(text, cls = '') {
  const el = $('#status');
  el.textContent = text;
  el.className = `status ${cls}`;
}

function addUsage(total = { input: 0, cached: 0, output: 0 }, u = {}) {
  return {
    input: total.input + (u.input || 0),
    cached: total.cached + (u.cached || 0),
    output: total.output + (u.output || 0),
  };
}

function fmtK(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function setAiStatus(text) {
  $('#aiStatus').textContent = text || '';
}

let bannerTimer = null;
function banner(html, { sticky = false, cls = '' } = {}) {
  const el = $('#banner');
  clearTimeout(bannerTimer);
  if (!html) { el.classList.add('hidden'); return el; }
  el.innerHTML = `<div class="banner-body">${html}</div><button class="banner-x" aria-label="Dismiss">✕</button>`;
  el.className = `banner ${cls}`;
  $('.banner-x', el).onclick = () => el.classList.add('hidden');
  if (!sticky) bannerTimer = setTimeout(() => el.classList.add('hidden'), 9000);
  return el;
}

// ---------- Settings ----------

const LS_SETTINGS = 'arivali.commentary.settings';
const LS_SEEN_INTRO = 'arivali.commentary.introSeen';
const DEFAULTS = {
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  customModel: '',
  effort: 'low',
  maxSearches: 3,
  interval: 20,
  minWords: 30,
  instructions: '',
  sttModel: 'scribe_v2_realtime',
  language: '',
};

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') }; } catch { return { ...DEFAULTS }; }
}

let settings = loadSettings();

function fillModelSelect(provider, selected) {
  const sel = $('#model');
  sel.innerHTML = '';
  for (const m of [...ArivaliLLM.MODELS[provider], { id: '__custom', label: 'Custom…' }]) {
    sel.add(new Option(m.label, m.id));
  }
  sel.value = [...sel.options].some((o) => o.value === selected) ? selected : sel.options[0].value;
  $('.custom-model').classList.toggle('hidden', sel.value !== '__custom');
}

function writeSettingsUI() {
  for (const el of document.querySelectorAll('[data-s]')) {
    if (el.id === 'model') continue;
    el.value = settings[el.dataset.s] ?? '';
  }
  fillModelSelect(settings.provider, settings.model);
}

function readSettingsUI() {
  const s = { ...settings };
  for (const el of document.querySelectorAll('[data-s]')) {
    s[el.dataset.s] = el.type === 'number' ? Number(el.value) : el.value;
  }
  s.maxSearches = Math.min(10, Math.max(0, s.maxSearches || 0));
  s.interval = Math.max(5, s.interval || DEFAULTS.interval);
  s.minWords = Math.max(1, s.minWords || DEFAULTS.minWords);
  return s;
}

function saveSettings() {
  settings = readSettingsUI();
  try { localStorage.setItem(LS_SETTINGS, JSON.stringify(settings)); } catch { /* ignore */ }
}

function modelId(s = settings) {
  return s.model === '__custom' ? s.customModel.trim() : s.model;
}

function modelLabel(provider, id) {
  return ArivaliLLM.MODELS[provider]?.find((m) => m.id === id)?.label || id;
}

// ---------- Storage (IndexedDB) ----------

const DB_NAME = 'arivali-commentary';
let dbPromise = null;

function db() {
  dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('sessions', { keyPath: 'id' });
      d.createObjectStore('chunks', { keyPath: ['sessionId', 'seq'] });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted'));
  });
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

const store = {
  putSession: (s) => tx(['sessions'], 'readwrite', (t) => { t.objectStore('sessions').put(s); }),
  getSession: (id) => tx(['sessions'], 'readonly', (t) => reqP(t.objectStore('sessions').get(id))),
  listSessions: () => tx(['sessions'], 'readonly', (t) => reqP(t.objectStore('sessions').getAll())),
  putChunk: (sessionId, seq, blob) => tx(['chunks'], 'readwrite', (t) => { t.objectStore('chunks').put({ sessionId, seq, blob }); }),
  async getAudio(s) {
    const range = IDBKeyRange.bound([s.id, 0], [s.id, Number.MAX_SAFE_INTEGER]);
    const chunks = await tx(['chunks'], 'readonly', (t) => reqP(t.objectStore('chunks').getAll(range)));
    if (!chunks.length) return null;
    return new Blob(chunks.map((c) => c.blob), { type: s.mimeType || chunks[0].blob.type });
  },
  deleteSession: (id) => tx(['sessions', 'chunks'], 'readwrite', (t) => {
    t.objectStore('sessions').delete(id);
    t.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
  }),
};

// ---------- Session state & rendering ----------

let session = null; // the session on screen (live or reopened)
let saveTimer = null;

function newSession(rec) {
  return {
    id: uid(),
    title: `Session · ${fmtDate(Date.now())}`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    durationMs: 0,
    mimeType: rec?.mimeType || '',
    audioBytes: 0,
    sttModel: settings.sttModel,
    segments: [],   // { start, end, text } (ms from start of recording)
    comments: [],   // { id, at, provider, model, text, citations, sources, error }
    gaps: [],       // { at, ms } times the app was in the background
    thread: [],     // the commentary conversation sent to the model (see nextUserTurn)
    usage: { input: 0, cached: 0, output: 0 },
  };
}

function scheduleSave(now = false) {
  if (!session) return;
  clearTimeout(saveTimer);
  const doSave = () => {
    session.updatedAt = Date.now();
    store.putSession(session).catch((e) => banner(`Couldn't save the session: ${e.message}`));
  };
  if (now) return doSave();
  saveTimer = setTimeout(doSave, 800);
}

const transcriptEl = $('#transcript');
let stickToBottom = true;
transcriptEl.addEventListener('scroll', () => {
  stickToBottom = transcriptEl.scrollTop + transcriptEl.clientHeight >= transcriptEl.scrollHeight - 24;
});

function scrollTranscript() {
  if (stickToBottom) transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function segmentEl(seg) {
  const p = document.createElement('p');
  p.className = seg.gap ? 'seg gap' : 'seg';
  const t = document.createElement('span');
  t.className = 'ts';
  t.textContent = fmtTime(seg.start);
  t.title = 'Play from here';
  t.onclick = () => seekPlayer(seg.start);
  p.append(t, document.createTextNode(seg.text));
  return p;
}

function addSegmentToUI(seg) {
  $('#segments').append(segmentEl(seg));
  $('#transcriptEmpty').classList.add('hidden');
  scrollTranscript();
}

function commentCard(c) {
  const card = document.createElement('article');
  card.className = 'comment';
  card.dataset.id = c.id;
  card.innerHTML = `
    <div class="c-head"><span class="c-at"></span><span class="c-model"></span></div>
    <div class="c-step hidden"></div>
    <div class="c-body"></div>
    <div class="c-sources"></div>`;
  $('.c-at', card).textContent = fmtTime(c.at);
  $('.c-at', card).onclick = () => seekPlayer(c.at);
  fillCommentCard(card, c);
  return card;
}

function fillCommentCard(card, c) {
  const u = c.usage;
  const tok = u?.input ? ` · ${fmtK(u.input)} in${u.cached ? `, ${fmtK(u.cached)} cached` : ''}` : '';
  $('.c-model', card).textContent = modelLabel(c.provider, c.model) + tok;
  const body = $('.c-body', card);
  if (c.error) {
    card.classList.add('error');
    body.textContent = c.error;
  } else {
    renderMarkdown(body, c.text || '');
  }
  const src = $('.c-sources', card);
  src.innerHTML = '';
  const cited = c.citations || [];
  const others = (c.sources || []).filter((s) => !cited.some((x) => x.url === s.url));
  const chip = (s) => {
    const a = document.createElement('a');
    a.href = s.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.className = 'chip';
    a.title = s.title || s.url;
    a.textContent = hostOf(s.url);
    return a;
  };
  for (const s of cited) src.append(chip(s));
  if (others.length) {
    const d = document.createElement('details');
    d.innerHTML = `<summary>${others.length} more search result${others.length > 1 ? 's' : ''}</summary>`;
    const ul = document.createElement('ul');
    for (const s of others) {
      const li = document.createElement('li');
      const a = chip(s);
      a.className = '';
      a.textContent = s.title || hostOf(s.url);
      li.append(a, document.createTextNode(` · ${hostOf(s.url)}`));
      ul.append(li);
    }
    d.append(ul);
    src.append(d);
  }
}

function addCommentToUI(c) {
  const card = commentCard(c);
  $('#feed').prepend(card);
  $('#feedEmpty').classList.add('hidden');
  $('#feed').scrollTop = 0;
  return card;
}

function renderSession() {
  $('#segments').innerHTML = '';
  $('#partial').textContent = '';
  $('#feed').querySelectorAll('.comment').forEach((n) => n.remove());
  const segs = session?.segments || [];
  const comments = session?.comments || [];
  for (const seg of segs) $('#segments').append(segmentEl(seg));
  for (const c of comments) $('#feed').prepend(commentCard(c));
  $('#transcriptEmpty').classList.toggle('hidden', segs.length > 0);
  $('#feedEmpty').classList.toggle('hidden', comments.length > 0);
  $('#title').textContent = session ? session.title : 'Live Commentary';
  $('#timer').textContent = fmtTime(session?.durationMs || 0);
  stickToBottom = true;
  scrollTranscript();
  updateButtons();
}

let playerUrl = null;
async function loadPlayer() {
  const box = $('#playback');
  const player = $('#player');
  if (playerUrl) { URL.revokeObjectURL(playerUrl); playerUrl = null; }
  player.removeAttribute('src');
  if (!session || recording) { box.classList.add('hidden'); return; }
  const blob = await store.getAudio(session).catch(() => null);
  if (!blob) { box.classList.add('hidden'); return; }
  playerUrl = URL.createObjectURL(blob);
  player.src = playerUrl;
  box.classList.remove('hidden');
}

function seekPlayer(ms) {
  const player = $('#player');
  if (recording || !player.src) return;
  player.currentTime = ms / 1000;
  player.play().catch(() => {});
}

function updateButtons() {
  const btn = $('#recordBtn');
  btn.classList.toggle('on', recording);
  btn.setAttribute('aria-label', recording ? 'Stop recording' : 'Start recording');
  $('#commentBtn').disabled = !recording && !(session?.segments.length);
  $('#exportBtn').disabled = recording || !session;
}

// ---------- Recording ----------

let recording = false;
let rec = null; // live recording resources

function pickMime() {
  if (!window.MediaRecorder) return null;
  const types = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  return types.find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
}

function elapsed() {
  return rec ? performance.now() - rec.t0 : 0;
}

async function startRecording() {
  const keys = ArivaliKeys.get();
  if (!keys.elevenlabs) {
    openSheet('settings');
    banner('Add your <b>ElevenLabs</b> API key to transcribe. Recording needs it to start.', { sticky: true, cls: 'warn' });
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    banner('This browser can\'t record audio here. Open the app over https in Safari or Chrome.', { sticky: true, cls: 'warn' });
    return;
  }
  saveSettings();

  // Create the audio context inside the tap so iOS lets it run.
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  setStatus('Starting…');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    ctx.close();
    setStatus('Ready');
    banner(`Microphone access was refused (${e.name}). Allow the microphone for this site in Settings and try again.`, { sticky: true, cls: 'warn' });
    return;
  }

  const mime = pickMime();
  let recorder = null;
  if (mime !== null) {
    try { recorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 64000 } : undefined); } catch { recorder = new MediaRecorder(stream); }
  }

  session = newSession(recorder);
  rec = {
    t0: performance.now(),
    ctx,
    stream,
    recorder,
    seq: 0,
    chunkWrites: Promise.resolve(),
    scribe: null,
    downsampler: new Downsampler(ctx.sampleRate, 16000),
    pending16: [],
    pendingLen: 0,
    segStart: null,
    covered: 0,
    lastCommentAt: performance.now(),
    hiddenAt: null,
    wakeLock: null,
    tick: null,
  };
  recording = true;
  renderSession();
  await loadPlayer();
  scheduleSave(true);

  // 1. Save the real audio, in 4-second pieces so a crash loses little.
  if (recorder) {
    recorder.ondataavailable = (e) => {
      if (!e.data || !e.data.size || !session) return;
      const r = rec;
      const s = session;
      const seq = r.seq++;
      s.audioBytes += e.data.size;
      if (!s.mimeType) s.mimeType = e.data.type;
      r.chunkWrites = r.chunkWrites.then(() => store.putChunk(s.id, seq, e.data)).catch((err) => banner(`Couldn't save audio: ${err.message}`));
    };
    recorder.start(4000);
  } else {
    banner('This browser can\'t save audio; only the transcript and commentary will be kept.', { cls: 'warn' });
  }

  // 2. Feed 16 kHz PCM to the transcriber.
  try {
    await ctx.audioWorklet.addModule('pcm-worklet.js');
    const src = ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, 'pcm-tap');
    tap.port.onmessage = (e) => onPcm(e.data);
    src.connect(tap);
    // Keep the graph pulling without playing the mic back.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    tap.connect(mute).connect(ctx.destination);
    if (ctx.state !== 'running') await ctx.resume();
  } catch (e) {
    banner(`Couldn't start live audio processing: ${e.message}. Recording continues without a live transcript.`, { sticky: true, cls: 'warn' });
  }

  rec.scribe = new Scribe({
    onPartial: onPartial,
    onCommit: onCommit,
    onError: (msg) => banner(msg, { cls: 'warn' }),
    onState: (st) => { if (recording) setStatus(st === 'open' ? 'Listening' : st, st === 'open' ? 'live' : ''); },
  });
  rec.scribe.connect();

  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (recording) stopRecording('The microphone stopped (screen lock, a call, or another app took it). Everything up to that point is saved.');
    });
  }

  requestWakeLock();
  rec.tick = setInterval(onTick, 500);
  updateButtons();
}

async function stopRecording(reason) {
  if (!recording || !rec) return;
  recording = false;
  const r = rec;
  const s = session;
  clearInterval(r.tick);
  setStatus('Finishing…');
  s.durationMs = elapsed();
  updateButtons();

  // Flush the recorder; its last piece arrives just before "stop".
  if (r.recorder && r.recorder.state !== 'inactive') {
    await new Promise((res) => {
      r.recorder.addEventListener('stop', res, { once: true });
      try { r.recorder.stop(); } catch { res(); }
    });
  }
  const leftover = $('#partial').textContent.trim();
  const before = s.segments.length;
  flushPcm(true);
  await r.scribe?.finish();
  r.stream.getTracks().forEach((t) => t.stop());
  r.ctx.close().catch(() => {});
  releaseWakeLock();
  $('#level').style.width = '0';

  // Anything said but not finalized by the transcriber becomes a last segment.
  if (leftover && s.segments.length === before) onCommit(leftover);
  $('#partial').textContent = '';

  await r.chunkWrites;
  scheduleSave(true);
  setStatus('Saved');
  if (reason) banner(reason, { sticky: true, cls: 'warn' });

  // One last pass over whatever wasn't commented on yet.
  if (s.segments.length > r.covered) runCommentary({ final: true });
  rec = null;
  await loadPlayer();
  updateButtons();
}

function onTick() {
  if (!recording) return;
  const t = elapsed();
  session.durationMs = t;
  $('#timer').textContent = fmtTime(t);
  maybeComment();
}

// ---------- Audio → 16 kHz PCM ----------

// Box-filter + decimate. Cheap, and good enough for speech recognition.
class Downsampler {
  constructor(inRate, outRate) {
    this.step = inRate / outRate;
    this.w = Math.max(1, Math.round(this.step));
    this.buf = new Float32Array(0);
    this.t = 0;
  }

  push(input) {
    const buf = new Float32Array(this.buf.length + input.length);
    buf.set(this.buf);
    buf.set(input, this.buf.length);
    const out = new Float32Array(Math.ceil(buf.length / this.step) + 1);
    let n = 0;
    while (this.t + this.w <= buf.length) {
      const i = Math.floor(this.t);
      let sum = 0;
      for (let k = 0; k < this.w; k++) sum += buf[i + k];
      out[n++] = sum / this.w;
      this.t += this.step;
    }
    const keep = Math.floor(this.t);
    this.buf = buf.slice(keep);
    this.t -= keep;
    return out.subarray(0, n);
  }
}

function onPcm(f32) {
  if (!recording || !rec) return;
  // Level meter.
  let sum = 0;
  for (let i = 0; i < f32.length; i++) sum += f32[i] * f32[i];
  const rms = Math.sqrt(sum / f32.length);
  $('#level').style.width = `${Math.min(100, Math.round(rms * 400))}%`;

  const pcm = rec.downsampler.push(f32);
  rec.pending16.push(pcm);
  rec.pendingLen += pcm.length;
  if (rec.pendingLen >= 3200) flushPcm(false); // ~200 ms per message
}

function flushPcm(commit) {
  if (!rec || (!rec.pendingLen && !commit)) return;
  const all = new Float32Array(rec.pendingLen);
  let o = 0;
  for (const p of rec.pending16) { all.set(p, o); o += p.length; }
  rec.pending16 = [];
  rec.pendingLen = 0;
  const i16 = new Int16Array(all.length);
  for (let i = 0; i < all.length; i++) {
    const v = Math.max(-1, Math.min(1, all[i]));
    i16[i] = v < 0 ? v * 32768 : v * 32767;
  }
  rec.scribe?.sendPcm(i16, commit);
}

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// ---------- ElevenLabs realtime transcription ----------

class Scribe {
  constructor(handlers) {
    this.h = handlers;
    this.ws = null;
    this.queue = []; // messages waiting for a connection (kept to ~30 s of audio)
    this.closed = false;
    this.retries = 0;
    this.connecting = false;
  }

  async connect() {
    if (this.closed || this.connecting) return;
    this.connecting = true;
    this.h.onState('Connecting…');
    const key = ArivaliKeys.get().elevenlabs;
    try {
      // The API key never goes in the socket URL: mint a single-use token with it instead.
      const res = await fetch('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe', {
        method: 'POST',
        headers: { 'xi-api-key': key },
      });
      if (!res.ok) throw await ArivaliLLM.httpError(res);
      const { token } = await res.json();
      const q = new URLSearchParams({
        model_id: settings.sttModel || 'scribe_v2_realtime',
        token,
        audio_format: 'pcm_16000',
        commit_strategy: 'vad',
      });
      if (settings.language.trim()) q.set('language_code', settings.language.trim());
      const ws = new WebSocket(`wss://api.elevenlabs.io/v1/speech-to-text/realtime?${q}`);
      this.ws = ws;
      ws.onopen = () => {
        this.retries = 0;
        this.connecting = false;
        this.h.onState('open');
        const q2 = this.queue;
        this.queue = [];
        for (const m of q2) ws.send(m);
      };
      ws.onmessage = (e) => this.onMessage(e.data);
      ws.onerror = () => {};
      ws.onclose = (e) => {
        this.connecting = false;
        if (this.ws === ws) this.ws = null;
        if (!this.closed) this.reconnect(e.reason || `connection closed (${e.code})`);
      };
    } catch (e) {
      this.connecting = false;
      const msg = e.status === 401 ? 'ElevenLabs rejected the API key. Check it in settings.' : `Transcription: ${e.message}`;
      if (e.status === 401) {
        this.closed = true;
        this.h.onError(msg);
        this.h.onState('No transcription');
        return;
      }
      this.reconnect(msg);
    }
  }

  async reconnect(why) {
    if (this.closed) return;
    this.retries++;
    if (this.retries > 6) {
      this.closed = true;
      this.h.onError(`Live transcription stopped: ${why}. Audio is still being recorded.`);
      this.h.onState('Recording only');
      return;
    }
    if (this.retries > 1) this.h.onError(`Transcription reconnecting (${why})…`);
    await sleep(Math.min(8000, 500 * 2 ** (this.retries - 1)));
    this.connect();
  }

  onMessage(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    switch (m.message_type) {
      case 'session_started':
        break;
      case 'partial_transcript':
        this.h.onPartial(m.text || '');
        break;
      case 'committed_transcript':
        this.h.onCommit(m.text || '');
        break;
      case 'auth_error':
      case 'quota_exceeded':
      case 'unaccepted_terms':
        this.closed = true;
        this.h.onError(`Transcription stopped: ${m.error || m.message_type}`);
        this.h.onState('Recording only');
        break;
      default:
        if (m.error) this.h.onError(`Transcription: ${m.error}`);
    }
  }

  sendPcm(i16, commit = false) {
    if (this.closed && !commit) return;
    const msg = JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: toBase64(new Uint8Array(i16.buffer)),
      commit,
      sample_rate: 16000,
    });
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(msg);
    } else if (!this.closed) {
      this.queue.push(msg);
      if (this.queue.length > 150) this.queue.shift();
    }
  }

  // Ask for a final commit, give it a moment to arrive, then close.
  async finish() {
    const ws = this.ws;
    this.closed = true;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    await new Promise((res) => {
      const done = () => { clearTimeout(timer); res(); };
      const timer = setTimeout(done, 2500);
      ws.addEventListener('message', (e) => {
        if (/committed_transcript/.test(e.data)) done();
      });
      ws.addEventListener('close', done);
    });
    try { ws.close(); } catch { /* ignore */ }
  }
}

function onPartial(text) {
  if (!rec) return;
  if (rec.segStart === null && text.trim()) rec.segStart = elapsed();
  $('#partial').textContent = text;
  $('#transcriptEmpty').classList.toggle('hidden', !!text || session.segments.length > 0);
  scrollTranscript();
}

function onCommit(text) {
  text = text.trim();
  if (!session || !text) return;
  $('#partial').textContent = '';
  const end = rec ? elapsed() : session.durationMs;
  const start = rec?.segStart ?? Math.max(0, end - 2000);
  if (rec) rec.segStart = null;
  const seg = { start: Math.round(start), end: Math.round(end), text };
  session.segments.push(seg);
  addSegmentToUI(seg);
  updateButtons();
  scheduleSave();
}

// ---------- Commentary ----------

let commentInFlight = false;

const SYSTEM_PROMPT = `You are a live commentator riding along while the user thinks out loud. You see a machine transcript of their speech (it can have recognition errors) and add value in a sidebar they glance at while they keep talking.

For the NEW speech only, write 1 to 4 short notes. Start each note on its own line with a bold label:
**Fact-check**: a checkable claim they made. Give a verdict (✅ right, ⚠️ partly, ❌ wrong, ❓ unclear) and the correct fact or figure, with a source link.
**Context**: background, definitions, numbers or recent news that bear on what they said.
**Link**: a genuinely useful page (article, paper, product, docs, map) and one line on why.
**Thought**: a counterpoint, a missing consideration, or a question worth asking.

Rules:
- Use web search to check facts and find links. Only give links that came from your searches; never invent a URL. Write links as Markdown [title](url).
- Be brief: 1 to 3 sentences per note, under 150 words in total. No preamble, headings or sign-off.
- Don't repeat points from your earlier notes.
- Ignore filler, small talk and transcription glitches. If the new speech has nothing worth adding, reply with exactly: NOTHING`;

// The commentary runs as one growing conversation per session: each pass appends the new
// speech as a user turn and the notes as the assistant turn. Earlier turns never change, so
// every request re-reads them from the prompt cache instead of paying for them again.
const THREAD_WORD_LIMIT = 40000;

function threadWords(thread) {
  return thread.reduce((n, m) => n + words(m.content), 0);
}

function nextUserTurn(fromIdx, toIdx, extra) {
  const segs = session.segments;
  const fresh = [segs.slice(fromIdx, toIdx).map((x) => x.text).join(' '), extra].filter(Boolean).join(' ');
  const turn = `<new_speech>\n${fresh}\n</new_speech>`;
  if (session.thread.length) return turn;

  // First turn of a (possibly restarted) conversation: bring along earlier context.
  let earlier = segs.slice(0, fromIdx).filter((x) => !x.gap).map((x) => x.text).join(' ');
  const ew = earlier.split(/\s+/);
  if (ew.length > 3000) earlier = '…' + ew.slice(-3000).join(' ');
  const notes = session.comments.filter((c) => !c.error).slice(-12)
    .map((c) => '- ' + c.text.replace(/\s+/g, ' ').slice(0, 220)).join('\n');
  return [
    earlier ? `<earlier_transcript>\n${earlier}\n</earlier_transcript>` : '',
    notes ? `<your_earlier_notes>\n${notes}\n</your_earlier_notes>` : '',
    turn,
  ].filter(Boolean).join('\n\n');
}

// Stable for the whole session (date fixed at the start) so the cached prefix holds.
function systemPrompt(s) {
  const extra = settings.instructions.trim();
  return `${SYSTEM_PROMPT}\n\nToday is ${new Date(s.createdAt).toDateString()}.${extra ? `\n\nThe user's own instructions:\n${extra}` : ''}`;
}

function maybeComment() {
  if (!recording || commentInFlight || !rec) return;
  const pending = session.segments.slice(rec.covered).map((s) => s.text).join(' ');
  const since = (performance.now() - rec.lastCommentAt) / 1000;
  if (words(pending) >= settings.minWords && since >= settings.interval) runCommentary();
}

async function runCommentary({ manual = false, final = false } = {}) {
  if (commentInFlight || !session) return;
  const s = session;
  const r = rec;
  const provider = settings.provider;
  const model = modelId();
  const key = ArivaliKeys.get()[provider];
  if (!key) {
    setAiStatus(`Add an ${ArivaliLLM.PROVIDER_LABEL[provider]} key in settings for commentary`);
    if (manual) openSheet('settings');
    return;
  }
  if (!model) { setAiStatus('Pick a model in settings'); return; }

  const covered = r ? r.covered : (s.commentedUpTo || 0);
  const upTo = s.segments.length;
  const partial = manual && recording ? $('#partial').textContent.trim() : '';
  const fresh = s.segments.slice(covered, upTo).map((x) => x.text).join(' ') + partial;
  if (!fresh.trim()) {
    if (manual) setAiStatus('Nothing new to comment on yet');
    return;
  }

  commentInFlight = true;
  if (r) r.lastCommentAt = performance.now();
  const c = {
    id: uid(),
    at: Math.round(r ? elapsed() : s.durationMs),
    provider,
    model,
    text: '',
    citations: [],
    sources: [],
  };
  const card = addCommentToUI(c);
  card.classList.add('pending');
  const step = $('.c-step', card);
  step.classList.remove('hidden');
  step.textContent = 'Thinking…';
  setAiStatus(final ? 'Final pass…' : 'Thinking…');

  try {
    s.thread ||= [];
    // Keep the conversation bounded on very long sessions by starting a fresh one.
    if (threadWords(s.thread) > THREAD_WORD_LIMIT) s.thread = [];
    const userTurn = { role: 'user', content: nextUserTurn(covered, upTo, partial) };
    const out = await ArivaliLLM.askWithSearch({
      provider,
      model,
      key,
      effort: settings.effort,
      maxSearches: settings.maxSearches,
      system: systemPrompt(s),
      messages: [...s.thread, userTurn],
      cacheKey: `arivali-commentary-${s.id}`,
      onStatus: (t) => { step.textContent = t; setAiStatus(t); },
      onText: (t) => {
        step.classList.add('hidden');
        if (/^\s*NOTHING\s*$/.test(t) || 'NOTHING'.startsWith(t.trim())) return;
        renderMarkdown($('.c-body', card), t);
      },
    });
    if (r) r.covered = upTo;
    s.commentedUpTo = upTo;
    const text = out.text.trim();
    s.thread.push(userTurn, { role: 'assistant', content: text || 'NOTHING' });
    s.usage = addUsage(s.usage, out.usage);
    scheduleSave();
    if (!text || /^NOTHING\.?$/i.test(text)) {
      card.remove();
      if (!s.comments.length) $('#feedEmpty').classList.remove('hidden');
      setAiStatus('Nothing to add on that part');
    } else {
      Object.assign(c, { text, model: out.model || model, citations: out.citations, sources: out.sources, usage: out.usage });
      s.comments.push(c);
      fillCommentCard(card, c);
      setAiStatus('');
      scheduleSave();
    }
  } catch (e) {
    c.error = `Commentary failed: ${e.message}`;
    fillCommentCard(card, c);
    setAiStatus('Last request failed');
    if (e.status === 401) setAiStatus(`${ArivaliLLM.PROVIDER_LABEL[provider]} rejected the API key`);
  } finally {
    card.classList.remove('pending');
    step.classList.add('hidden');
    commentInFlight = false;
    updateButtons();
  }
}

// ---------- Wake lock & interruptions ----------

async function requestWakeLock() {
  if (!rec || !('wakeLock' in navigator)) return;
  try {
    rec.wakeLock = await navigator.wakeLock.request('screen');
  } catch { /* not allowed right now */ }
}

function releaseWakeLock() {
  try { rec?.wakeLock?.release(); } catch { /* ignore */ }
}

document.addEventListener('visibilitychange', async () => {
  if (!recording || !rec) return;
  if (document.visibilityState === 'hidden') {
    rec.hiddenAt = elapsed();
    return;
  }
  // Back in front: re-arm the wake lock and the audio graph.
  requestWakeLock();
  if (rec.ctx.state !== 'running') rec.ctx.resume().catch(() => {});
  if (rec.hiddenAt !== null) {
    const gapMs = elapsed() - rec.hiddenAt;
    if (gapMs > 1500) {
      session.gaps.push({ at: Math.round(rec.hiddenAt), ms: Math.round(gapMs) });
      const seg = { start: Math.round(rec.hiddenAt), end: Math.round(elapsed()), text: `[app was in the background for ${fmtTime(gapMs)}; iOS may not have recorded this part]`, gap: true };
      session.segments.push(seg);
      addSegmentToUI(seg);
      scheduleSave();
    }
    rec.hiddenAt = null;
  }
  const live = rec.stream.getAudioTracks().some((t) => t.readyState === 'live');
  if (!live) stopRecording('Recording stopped while the app was in the background. Everything before that is saved.');
});

// ---------- Sessions sheet ----------

async function renderSessionList() {
  const list = $('#sessionList');
  list.innerHTML = '<li class="hint">Loading…</li>';
  let all = [];
  try { all = await store.listSessions(); } catch (e) { list.innerHTML = `<li class="hint">Storage unavailable: ${e.message}</li>`; return; }
  all.sort((a, b) => b.createdAt - a.createdAt);
  list.innerHTML = '';
  if (!all.length) list.innerHTML = '<li class="hint">No sessions yet.</li>';
  for (const s of all) {
    const li = document.createElement('li');
    if (session?.id === s.id) li.classList.add('active');
    li.innerHTML = `<div class="s-main"><b></b><span class="hint"></span></div>
      <div class="s-actions"><button data-a="rename" title="Rename">✎</button><button data-a="delete" title="Delete">🗑</button></div>`;
    $('b', li).textContent = s.title;
    const cachePct = s.usage?.input ? ` · ${Math.round((100 * s.usage.cached) / s.usage.input)}% of prompt cached` : '';
    $('.hint', li).textContent = `${fmtTime(s.durationMs)} · ${s.segments.length} lines · ${s.comments.length} notes · ${fmtBytes(s.audioBytes)}${cachePct}`;
    $('.s-main', li).onclick = () => openSession(s.id);
    $('[data-a=rename]', li).onclick = async () => {
      const t = prompt('Session name', s.title);
      if (!t?.trim()) return;
      s.title = t.trim();
      await store.putSession(s);
      if (session?.id === s.id) { session.title = s.title; $('#title').textContent = s.title; }
      renderSessionList();
    };
    $('[data-a=delete]', li).onclick = async () => {
      if (recording && session?.id === s.id) return;
      if (!confirm(`Delete "${s.title}" and its audio? This can't be undone.`)) return;
      await store.deleteSession(s.id);
      if (session?.id === s.id) { session = null; renderSession(); loadPlayer(); }
      renderSessionList();
    };
    list.append(li);
  }
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    $('#storageInfo').textContent = `Using ${fmtBytes(est.usage)} of local storage on this device.`;
  }
}

async function openSession(id) {
  if (recording) { banner('Stop recording before opening another session.'); return; }
  session = await store.getSession(id);
  closeSheets();
  renderSession();
  await loadPlayer();
  setStatus('Saved');
}

// ---------- Export ----------

function audioExt(mime) {
  if (/mp4|aac|m4a/.test(mime)) return 'm4a';
  if (/webm/.test(mime)) return 'webm';
  if (/ogg/.test(mime)) return 'ogg';
  return 'audio';
}

function safeName(s) {
  return s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'session';
}

function transcriptMarkdown(s) {
  const lines = [`# ${s.title}`, '', `Recorded ${new Date(s.createdAt).toLocaleString()} · ${fmtTime(s.durationMs)}`, '', '## Transcript', ''];
  for (const seg of s.segments) lines.push(`**[${fmtTime(seg.start)}]** ${seg.text}`, '');
  return lines.join('\n');
}

function commentaryMarkdown(s) {
  const lines = [`# Commentary · ${s.title}`, ''];
  for (const c of s.comments) {
    lines.push(`## [${fmtTime(c.at)}] ${modelLabel(c.provider, c.model)}`, '', c.text, '');
    if (c.citations?.length) {
      lines.push('Sources:', ...c.citations.map((x) => `- [${x.title || hostOf(x.url)}](${x.url})`), '');
    }
    const more = (c.sources || []).filter((x) => !c.citations?.some((y) => y.url === x.url));
    if (more.length) lines.push('Other search results:', ...more.map((x) => `- [${x.title || hostOf(x.url)}](${x.url})`), '');
  }
  return lines.join('\n');
}

function combinedMarkdown(s) {
  // Transcript with each note placed where it was made.
  const items = [
    ...s.segments.map((x) => ({ t: x.end ?? x.start, md: `**[${fmtTime(x.start)}]** ${x.text}` })),
    ...s.comments.map((c) => ({ t: c.at + 0.5, md: `> 💬 **Commentary at ${fmtTime(c.at)}**\n>\n${c.text.split('\n').map((l) => `> ${l}`).join('\n')}` })),
  ].sort((a, b) => a.t - b.t);
  return [`# ${s.title}`, '', `Recorded ${new Date(s.createdAt).toLocaleString()} · ${fmtTime(s.durationMs)}`, '', ...items.flatMap((i) => [i.md, ''])].join('\n');
}

async function exportSession() {
  if (!session || recording) return;
  const s = session;
  setStatus('Preparing export…');
  try {
    const base = `${safeName(s.title)}`;
    const audio = await store.getAudio(s);
    const files = [
      { name: `${base}/session.md`, data: combinedMarkdown(s) },
      { name: `${base}/transcript.md`, data: transcriptMarkdown(s) },
      { name: `${base}/commentary.md`, data: commentaryMarkdown(s) },
      { name: `${base}/session.json`, data: JSON.stringify(s, null, 2) },
    ];
    if (audio) files.unshift({ name: `${base}/audio.${audioExt(audio.type)}`, data: audio });
    const zip = await MiniZip.build(files, new Date(s.createdAt));
    const file = new File([zip], `${base}.zip`, { type: 'application/zip' });
    setStatus('Saved');
    await deliver(file);
  } catch (e) {
    setStatus('Saved');
    banner(`Export failed: ${e.message}`, { sticky: true, cls: 'warn' });
  }
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// On phones the share sheet ("Save to Files", AirDrop…) works better than a download.
async function deliver(file) {
  const mobile = matchMedia('(pointer: coarse)').matches;
  if (mobile && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (e.name === 'NotAllowedError') {
        // Building the zip took too long for the original tap; ask for another tap.
        const el = banner(`Export ready (${fmtBytes(file.size)}). <button id="shareNow" class="primary">Share / Save</button> <button id="dlNow">Download</button>`, { sticky: true });
        $('#shareNow', el).onclick = () => { el.classList.add('hidden'); navigator.share({ files: [file], title: file.name }).catch(() => {}); };
        $('#dlNow', el).onclick = () => { el.classList.add('hidden'); download(file); };
        return;
      }
    }
  }
  download(file);
}

// ---------- Sheets ----------

function openSheet(id) {
  closeSheets();
  $(`#${id}`).classList.add('open');
  if (id === 'sessions') renderSessionList();
}

function closeSheets() {
  for (const el of document.querySelectorAll('.sheet.open')) el.classList.remove('open');
  saveSettings();
}

// ---------- Wiring ----------

function init() {
  writeSettingsUI();
  ArivaliKeys.bindInputs($('#settings'));

  $('#provider').addEventListener('change', () => {
    fillModelSelect($('#provider').value, ArivaliLLM.MODELS[$('#provider').value][0].id);
    saveSettings();
  });
  $('#model').addEventListener('change', () => {
    $('.custom-model').classList.toggle('hidden', $('#model').value !== '__custom');
    saveSettings();
  });
  for (const el of document.querySelectorAll('[data-s]')) el.addEventListener('change', saveSettings);

  $('#settingsBtn').onclick = () => openSheet('settings');
  $('#sessionsBtn').onclick = () => openSheet('sessions');
  for (const b of document.querySelectorAll('[data-close]')) b.onclick = closeSheets;

  $('#recordBtn').onclick = () => (recording ? stopRecording() : startRecording());
  $('#commentBtn').onclick = () => runCommentary({ manual: true });
  $('#exportBtn').onclick = exportSession;
  $('#title').onclick = async () => {
    if (!session) return;
    const t = prompt('Session name', session.title);
    if (!t?.trim()) return;
    session.title = t.trim();
    $('#title').textContent = session.title;
    scheduleSave(true);
  };

  window.addEventListener('beforeunload', (e) => {
    if (recording) { e.preventDefault(); e.returnValue = ''; }
  });

  // Ask the browser not to evict our recordings under storage pressure.
  navigator.storage?.persist?.().catch(() => {});

  if (!localStorage.getItem(LS_SEEN_INTRO)) {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    banner(`<b>Heads up on iPhone:</b> keep the screen on and this app in front while recording; iOS cuts the microphone off when the screen locks or you switch apps. ${standalone ? '' : 'Tip: Share → <i>Add to Home Screen</i> to install it.'} ${ArivaliKeys.get().elevenlabs ? '' : 'Add your keys in ⚙︎ to start.'}`, { sticky: true });
    localStorage.setItem(LS_SEEN_INTRO, '1');
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  updateButtons();
}

init();
