// Builds our own Tamil word list with Claude (or GPT): suggest missing everyday words,
// label every candidate, export tamil-words.json. Runs in the browser with the shared keys.
import { ANSWERS, DICT } from './words.js';
import { splitLetters, normalize } from './tamil.js';

/* global ArivaliKeys, ArivaliLLM */ // classic-script globals from ../shared
const STORE = 'arivali.tamilwordle.curate';
const LENS = [3, 4];
const BATCH = 300;
const PARALLEL = 4;
const $ = (id) => document.getElementById(id);

const TOPICS = [
  'family and relatives', 'food and dishes', 'cooking and the kitchen', 'fruits and vegetables',
  'the human body', 'health and illness', 'the house and furniture', 'clothes and jewellery',
  'animals', 'birds, insects and sea creatures', 'plants, trees and flowers', 'weather, sky and seasons',
  'land, water and nature', 'village and farming', 'town, shops and money', 'travel and vehicles',
  'school and learning', 'work and jobs', 'feelings and the mind', 'qualities and adjectives',
  'time, days and numbers', 'festivals, temples and culture', 'music, dance and games', 'tools and everyday objects',
  'colours, shapes and sizes', 'actions as nouns (eating, sleeping, running…)', 'speech, stories and writing', 'common words in films and songs',
];

const SORT_SYSTEM = `You are an expert Tamil lexicographer helping build the word list for a Tamil Wordle game.
You will get Tamil words, one per line. For each word output exactly one line: the word, a tab, then one label:
E = everyday word: an ordinary Tamil speaker in Tamil Nadu or Sri Lanka knows it and uses it; a fair puzzle answer. Common nouns, adjectives, common standalone forms. Not a proper name.
V = a real, correctly spelled Tamil word, but not everyday: formal, literary, regional, or a less common form.
O = obscure: archaic, technical, Sanskrit-only, a proper name, or a rare variant spelling.
X = not a correct standalone Tamil word: misspelling, fragment, or nonsense.
Copy each word exactly as given. Output nothing else: no headings, no explanations.`;

const SUGGEST_SYSTEM = `You are an expert Tamil lexicographer helping build the word list for a Tamil Wordle game.
In this game a "letter" is one Tamil akshara: a vowel (அ), a consonant with or without a vowel sign (க, கா, கி), or a dead consonant (க்). So கடல் has 3 letters (க ட ல்), பச்சை has 3 (ப ச் சை), தண்ணீர் has 4 (த ண் ணீ ர்).
List everyday Tamil words in standard spelling, one per line, no numbering, no translations, nothing else.`;

// ---------- state ----------
function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
const st = Object.assign({ labels: {}, suggested: {}, model: '' }, load());
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(st)); } catch (e) { console.warn(e); }
}

function lenOf(w) {
  const s = splitLetters(w);
  return s ? s.length : 0;
}

function candidates() {
  const set = new Set();
  for (const n of LENS) {
    for (const w of DICT[n].split(' ')) set.add(w);
    for (const w of ANSWERS[n]) set.add(w);
  }
  for (const list of Object.values(st.suggested)) for (const w of list) set.add(w);
  return [...set];
}

// ---------- model ----------
function providers() {
  const keys = ArivaliKeys.get();
  const out = [];
  for (const p of ['anthropic', 'openai']) {
    if (!keys[p]) continue;
    for (const m of ArivaliLLM.MODELS[p]) out.push({ provider: p, model: m.id, label: m.label, key: keys[p] });
  }
  return out;
}

function fillModels() {
  const sel = $('model');
  const list = providers();
  sel.innerHTML = '';
  if (!list.length) {
    sel.innerHTML = '<option>No key saved</option>';
    sel.disabled = true;
    $('runBtn').disabled = true;
    setStatus('Add an Anthropic or OpenAI key on the home page first.');
    return;
  }
  for (const m of list) {
    const o = document.createElement('option');
    o.value = m.model;
    o.textContent = m.label;
    sel.appendChild(o);
  }
  sel.value = list.some((m) => m.model === st.model) ? st.model
    : list.some((m) => m.model === 'claude-sonnet-5-5') ? 'claude-sonnet-5-5' : list[0].model;
  sel.onchange = () => { st.model = sel.value; save(); };
}

let controller = null;
async function ask(system, prompt) {
  const m = providers().find((x) => x.model === $('model').value);
  if (!m) throw new Error('No key for this model');
  for (let attempt = 0; ; attempt++) {
    try {
      const out = await ArivaliLLM.askWithSearch({
        provider: m.provider, model: m.model, key: m.key, effort: 'low', maxSearches: 0,
        system, prompt, signal: controller.signal, cacheKey: 'tamil-wordle-curate',
      });
      return out.text || '';
    } catch (e) {
      if (controller.signal.aborted || attempt >= 4 || (e.status && e.status < 500 && e.status !== 429)) throw e;
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    }
  }
}

// ---------- steps ----------
async function suggestAll() {
  const todo = TOPICS.map((t, i) => i).filter((i) => !st.suggested[i]);
  let done = TOPICS.length - todo.length;
  const known = new Set(candidates());
  await pool(todo, async (i) => {
    const text = await ask(SUGGEST_SYSTEM,
      `Topic: ${TOPICS[i]}.\nGive 80 everyday words on this topic that are exactly 3 or 4 letters long, counting letters as described.`);
    const words = [];
    for (const line of text.split('\n')) {
      const w = normalize(line.replace(/^[\s\-*•\d.)]+/, '').split(/[\s(,–-]/)[0] || '');
      if (LENS.includes(lenOf(w)) && !words.includes(w)) words.push(w);
    }
    st.suggested[i] = words;
    const fresh = words.filter((w) => !known.has(w));
    fresh.forEach((w) => known.add(w));
    save();
    done++;
    progress(done / TOPICS.length * 0.08, `Suggesting missing words: ${done}/${TOPICS.length} topics`);
  });
}

async function sortAll() {
  const all = candidates().filter((w) => !st.labels[w]);
  const total = candidates().length;
  const batches = [];
  for (let i = 0; i < all.length; i += BATCH) batches.push(all.slice(i, i + BATCH));
  await pool(batches, async (batch) => {
    const text = await ask(SORT_SYSTEM, batch.join('\n'));
    const want = new Set(batch);
    for (const line of text.split('\n')) {
      const m = line.trim().match(/^(\S+)\s*[\t|:,-]?\s*([EVOX])\b/);
      if (!m) continue;
      const w = normalize(m[1]);
      if (want.has(w)) st.labels[w] = m[2];
    }
    save();
    const labelled = Object.keys(st.labels).length;
    progress(0.08 + 0.92 * labelled / total, `Labelling words: ${labelled.toLocaleString()} of ${total.toLocaleString()}`);
    renderCounts();
  });
}

async function pool(items, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !controller.signal.aborted) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
}

async function run() {
  controller = new AbortController();
  $('runBtn').disabled = true;
  $('stopBtn').hidden = false;
  try {
    await suggestAll();
    // Words a batch skipped get another pass or two.
    for (let pass = 0; pass < 3 && !controller.signal.aborted; pass++) {
      await sortAll();
      if (candidates().every((w) => st.labels[w])) break;
    }
    if (!controller.signal.aborted) finish();
  } catch (e) {
    setStatus(controller.signal.aborted ? 'Paused. Press Build word list to carry on.' : `Stopped: ${e.message}. Press Build word list to carry on.`);
  } finally {
    $('runBtn').disabled = false;
    $('stopBtn').hidden = true;
    renderCounts();
  }
}

// ---------- results ----------
function result() {
  const answers = { 3: [], 4: [] };
  const guesses = { 3: [], 4: [] };
  let unlabelled = 0;
  for (const w of candidates()) {
    const n = lenOf(w);
    const lab = st.labels[w];
    if (!lab) unlabelled++;
    if (lab === 'X') continue;
    guesses[n].push(w);
    if (lab === 'E') answers[n].push(w);
  }
  for (const n of LENS) { answers[n].sort(); guesses[n].sort(); }
  return { answers, guesses, unlabelled };
}

function finish() {
  const r = result();
  progress(1, `Finished. ${r.unlabelled ? r.unlabelled + ' words could not be labelled and are kept as guesses only.' : 'Every word is labelled.'}`);
  $('doneCard').hidden = false;
  $('peek').textContent = LENS.map((n) => `${n} letters (${r.answers[n].length}): ` +
    sample(r.answers[n], 40).join(' ')).join('\n\n');
}

function sample(list, k) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, k);
}

async function exportFile() {
  const r = result();
  const data = {
    kind: 'arivali-tamil-words', version: 1, made: new Date().toISOString(), model: $('model').value,
    answers: r.answers, guesses: r.guesses,
  };
  const file = new File([JSON.stringify(data)], 'tamil-words.json', { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'tamil-words.json' });
      $('exportStatus').textContent = 'Shared.';
      return;
    }
  } catch (e) {
    if (e.name === 'AbortError') return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = 'tamil-words.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $('exportStatus').textContent = 'Downloaded.';
}

// ---------- UI ----------
function setStatus(t) { $('status').textContent = t; }
function progress(f, t) { $('bar').style.width = Math.round(f * 100) + '%'; setStatus(t); }

function renderCounts() {
  const c = { E: 0, V: 0, O: 0, X: 0 };
  for (const l of Object.values(st.labels)) c[l]++;
  const names = { E: 'everyday', V: 'valid', O: 'obscure', X: 'not a word' };
  $('counts').innerHTML = Object.entries(c).map(([k, n]) => `<span class="lab ${k}">${names[k]} ${n.toLocaleString()}</span>`).join(' ');
}

$('runBtn').onclick = run;
$('stopBtn').onclick = () => controller && controller.abort();
$('exportBtn').onclick = exportFile;
$('resetBtn').onclick = () => {
  if (controller) controller.abort();
  st.labels = {};
  st.suggested = {};
  save();
  $('doneCard').hidden = true;
  progress(0, '');
  renderCounts();
};

fillModels();
renderCounts();
{
  const total = candidates().length;
  const labelled = Object.keys(st.labels).length;
  const sugg = Object.keys(st.suggested).length;
  if (sugg === TOPICS.length && labelled >= total) finish();
  else if (labelled || sugg) progress(0.08 * sugg / TOPICS.length + 0.92 * labelled / total, `Saved progress: ${labelled.toLocaleString()} of ${total.toLocaleString()} words labelled. Press Build word list to carry on.`);
  else setStatus(`${total.toLocaleString()} candidate words so far.`);
}
