import { ANSWERS, DICT } from './words.js';
import {
  VOWELS, CONSONANTS, GRANTHA, AYTHAM, PULLI, SIGNS,
  isConsonant, isVowel, isSign, normalize, splitLetters, parts, compose, vowelLabel,
  score, keyStates, seededOrder, dayNumber,
} from './tamil.js';

const TRIES = 6;
const STORE = 'arivali.tamilwordle';
const $ = (id) => document.getElementById(id);

const dict = {};
for (const n of Object.keys(DICT)) dict[n] = new Set(DICT[n].split(' '));

const order = {};
for (const n of Object.keys(ANSWERS)) order[n] = seededOrder(ANSWERS[n].length, 7919 * Number(n) + 2026);

// ---------- persistence ----------
function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
const saved = load();
const st = {
  len: saved.len || 4,
  mode: saved.mode || 'daily',
  daily: saved.daily || {},       // len -> { day, guesses: [word] }
  practice: saved.practice || {}, // len -> { answer, guesses: [word] }
  stats: saved.stats || {},       // len -> { played, won, streak, best, lastDay, dist: [6] }
  seenHelp: !!saved.seenHelp,
};
function persist() {
  localStorage.setItem(STORE, JSON.stringify({
    len: st.len, mode: st.mode, daily: st.daily, practice: st.practice, stats: st.stats, seenHelp: st.seenHelp,
  }));
}

// ---------- game state ----------
let game;      // { answer: [letters], answerWord, guesses: [[letters]], done, won }
let current = [];
let confirmWord = null;
let revealing = false;

function dailyAnswer(len, day) {
  const list = ANSWERS[len];
  const k = ((day - 1) % list.length + list.length) % list.length;
  return list[order[len][k]];
}

function randomAnswer(len, avoid) {
  const list = ANSWERS[len];
  let w;
  do { w = list[Math.floor(Math.random() * list.length)]; } while (list.length > 1 && w === avoid);
  return w;
}

function startGame() {
  const len = st.len;
  const day = dayNumber();
  let word, guesses;
  if (st.mode === 'daily') {
    word = dailyAnswer(len, day);
    const rec = st.daily[len];
    guesses = rec && rec.day === day ? rec.guesses : [];
    st.daily[len] = { day, guesses };
  } else {
    let rec = st.practice[len];
    if (!rec || !ANSWERS[len].includes(rec.answer)) rec = st.practice[len] = { answer: randomAnswer(len), guesses: [] };
    word = rec.answer;
    guesses = rec.guesses;
  }
  game = { answerWord: word, answer: splitLetters(word), guesses: guesses.map(splitLetters), done: false, won: false };
  const last = game.guesses[game.guesses.length - 1];
  if (last && last.join('') === word) game.done = game.won = true;
  else if (game.guesses.length >= TRIES) game.done = true;
  current = [];
  confirmWord = null;
  persist();
  renderChrome();
  buildBoard();
  renderBoard();
  renderKeys();
  if (game.done) setTimeout(() => showStats(true), 300);
}

function newPractice() {
  const prev = st.practice[st.len] && st.practice[st.len].answer;
  st.practice[st.len] = { answer: randomAnswer(st.len, prev), guesses: [] };
  st.mode = 'practice';
  startGame();
}

// ---------- board ----------
const tiles = [];
function buildBoard() {
  const board = $('board');
  board.innerHTML = '';
  board.style.setProperty('--n', st.len);
  tiles.length = 0;
  for (let r = 0; r < TRIES; r++) {
    const row = document.createElement('div');
    row.className = 'row';
    const rowTiles = [];
    for (let c = 0; c < st.len; c++) {
      const t = document.createElement('div');
      t.className = 'tile';
      row.appendChild(t);
      rowTiles.push(t);
    }
    board.appendChild(row);
    tiles.push(rowTiles);
  }
}

function paintTile(t, letter, res) {
  t.innerHTML = '';
  t.textContent = letter || '';
  t.className = 'tile' + (letter ? ' filled' : '');
  if (!res) return;
  t.classList.add(res.state);
  const p = parts(letter);
  if (res.cons) t.insertAdjacentHTML('beforeend', `<i class="b bc" title="மெய் சரி · consonant right">${p.c + PULLI}</i>`);
  if (res.vowel) t.insertAdjacentHTML('beforeend', `<i class="b bv" title="உயிர் சரி · vowel right">${vowelLabel(p.v)}</i>`);
}

function renderBoard() {
  for (let r = 0; r < TRIES; r++) {
    const g = game.guesses[r];
    const res = g ? score(g, game.answer) : null;
    for (let c = 0; c < st.len; c++) {
      if (g) paintTile(tiles[r][c], g[c], res[c]);
      else if (r === game.guesses.length && !game.done) paintTile(tiles[r][c], current[c]);
      else paintTile(tiles[r][c], '');
    }
  }
}

function renderCurrentRow() {
  const r = game.guesses.length;
  if (r >= TRIES) return;
  for (let c = 0; c < st.len; c++) paintTile(tiles[r][c], current[c]);
}

function revealRow(r, done) {
  revealing = true;
  const g = game.guesses[r];
  const res = score(g, game.answer);
  tiles[r].forEach((t, c) => {
    setTimeout(() => {
      t.classList.add('flip');
      setTimeout(() => paintTile(t, g[c], res[c]), 180);
      setTimeout(() => t.classList.remove('flip'), 360);
    }, c * 260);
  });
  setTimeout(() => { revealing = false; renderKeys(); done(); }, st.len * 260 + 380);
}

function shakeRow() {
  const r = game.guesses.length;
  const row = tiles[r] && tiles[r][0].parentElement;
  if (!row) return;
  row.classList.remove('shake');
  void row.offsetWidth;
  row.classList.add('shake');
}

let toastTimer;
function toast(msg, ms = 1800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- keyboard ----------
const SIGN_ORDER = [PULLI, ...Object.keys(SIGNS)]; // ் ா ி ீ ு ூ ெ ே ை ொ ோ ௌ
const keyEls = { sign: [] };

function key(label, cls, onTap, data) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'key ' + (cls || '');
  b.textContent = label;
  if (data) b.dataset.k = data;
  b.addEventListener('click', (e) => { e.preventDefault(); onTap(); b.blur(); });
  return b;
}

function buildKeyboard() {
  const kb = $('keyboard');
  kb.innerHTML = '';
  const row = (cls) => { const r = document.createElement('div'); r.className = 'krow ' + (cls || ''); kb.appendChild(r); return r; };

  // Vowel signs: two rows of six, relabelled with the consonant being typed.
  const s1 = row('signs');
  const s2 = row('signs signs2');
  SIGN_ORDER.forEach((v, i) => {
    const b = key('', 'sign', () => tapSign(v), 'v:' + v);
    keyEls.sign.push({ b, v });
    (i < 6 ? s1 : s2).appendChild(b);
  });

  const vow = row();
  VOWELS.forEach((v) => vow.appendChild(key(v, 'vowel', () => tapLetter(v), 'v:' + v)));

  const c1 = row();
  CONSONANTS.slice(0, 9).forEach((c) => c1.appendChild(key(c, 'cons', () => tapLetter(c), 'c:' + c)));
  const c2 = row();
  CONSONANTS.slice(9).forEach((c) => c2.appendChild(key(c, 'cons', () => tapLetter(c), 'c:' + c)));

  const last = row();
  last.appendChild(key('↵', 'wide enter', submit));
  [...GRANTHA, AYTHAM].forEach((c) => last.appendChild(key(c, 'cons grantha', () => tapLetter(c), 'c:' + c)));
  last.appendChild(key('⌫', 'wide back', backspace));
}

function renderSignRow() {
  const last = current[current.length - 1];
  const c = last && parts(last).c;
  const active = last && parts(last).v;
  for (const { b, v } of keyEls.sign) {
    b.textContent = c ? compose(c, v) : '◌' + (v === PULLI ? PULLI : SIGNS[v]);
    b.disabled = !c || game.done;
    b.classList.toggle('on', !!c && active === v);
  }
}

function renderKeys() {
  const states = keyStates(game.guesses, game.answer);
  document.querySelectorAll('#keyboard .key[data-k]').forEach((b) => {
    b.classList.remove('correct', 'present', 'absent');
    const s = states[b.dataset.k];
    if (s) b.classList.add(s);
  });
  renderSignRow();
}

// ---------- input ----------
function editable() { return game && !game.done && !revealing; }

function tapLetter(ch) {
  if (!editable()) return;
  confirmWord = null;
  if (current.length >= st.len) { shakeRow(); return; }
  current.push(ch);
  renderCurrentRow();
  renderSignRow();
}

function tapSign(v) {
  if (!editable()) return;
  confirmWord = null;
  const last = current[current.length - 1];
  const c = last && parts(last).c;
  if (!c) return;
  current[current.length - 1] = compose(c, parts(last).v === v ? 'அ' : v);
  renderCurrentRow();
  renderSignRow();
}

function backspace() {
  if (!editable()) return;
  confirmWord = null;
  const last = current[current.length - 1];
  if (!last) return;
  if (last.length > 1) current[current.length - 1] = last[0];
  else current.pop();
  renderCurrentRow();
  renderSignRow();
}

function submit() {
  if (!editable()) return;
  if (current.length < st.len) { shakeRow(); toast('எழுத்துகள் போதவில்லை · not enough letters'); return; }
  const word = current.join('');
  if (!dict[st.len].has(word) && confirmWord !== word) {
    confirmWord = word;
    shakeRow();
    toast('அகராதியில் இல்லை · not in word list. ↵ again to use it', 3000);
    return;
  }
  confirmWord = null;
  const r = game.guesses.length;
  game.guesses.push(current);
  const rec = st.mode === 'daily' ? st.daily[st.len] : st.practice[st.len];
  rec.guesses = game.guesses.map((g) => g.join(''));
  current = [];
  const won = word === game.answerWord;
  if (won || game.guesses.length >= TRIES) {
    game.done = true;
    game.won = won;
    if (st.mode === 'daily') recordStats(won, game.guesses.length);
  }
  persist();
  renderSignRow();
  revealRow(r, () => {
    if (!game.done) return;
    if (won) toast(['அருமை!', 'சூப்பர்!', 'நன்று!', 'சிறப்பு!', 'அப்பாடா!', 'தப்பித்தோம்!'][game.guesses.length - 1]);
    else toast(game.answerWord, 3000);
    setTimeout(() => showStats(true), 1200);
  });
}

// Physical keyboards: Tamil layouts send Tamil characters; Enter and Backspace work too.
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (!document.querySelector('.overlay:not([hidden])')) {
    if (e.key === 'Enter') { e.preventDefault(); submit(); return; }
    if (e.key === 'Backspace') { e.preventDefault(); backspace(); return; }
  } else if (e.key === 'Escape') { closeOverlays(); return; }
  if (!e.key || e.key.length > 3) return;
  for (const ch of normalize(e.key)) {
    if (isConsonant(ch) || isVowel(ch) || ch === AYTHAM) tapLetter(ch);
    else if (isSign(ch)) tapSign(ch === PULLI ? PULLI : Object.keys(SIGNS).find((v) => SIGNS[v] === ch));
  }
});

// ---------- stats & share ----------
function statsFor(len) {
  return st.stats[len] || (st.stats[len] = { played: 0, won: 0, streak: 0, best: 0, lastDay: 0, dist: [0, 0, 0, 0, 0, 0] });
}

function recordStats(won, tries) {
  const s = statsFor(st.len);
  const day = dayNumber();
  if (s.lastDay === day) return;
  s.played++;
  if (won) {
    s.won++;
    s.dist[tries - 1]++;
    s.streak = s.lastWinDay === day - 1 ? s.streak + 1 : 1;
    s.lastWinDay = day;
    s.best = Math.max(s.best, s.streak);
  } else {
    s.streak = 0;
  }
  s.lastDay = day;
}

function shareText() {
  const rows = game.guesses.map((g) => score(g, game.answer).map((t) =>
    t.state === 'correct' ? '🟩' : t.state === 'present' ? '🟨' : t.cons || t.vowel ? '🟦' : '⬜').join(''));
  const head = st.mode === 'daily'
    ? `சொல்லாடல் #${dayNumber()} (${st.len} எழுத்து) ${game.won ? game.guesses.length : 'X'}/${TRIES}`
    : `சொல்லாடல் பயிற்சி (${st.len} எழுத்து) ${game.won ? game.guesses.length : 'X'}/${TRIES}`;
  return head + '\n\n' + rows.join('\n');
}

async function share() {
  const text = shareText();
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ text });
    else { await navigator.clipboard.writeText(text); toast('நகலெடுக்கப்பட்டது · copied'); }
  } catch { /* cancelled */ }
}

function showStats(fromGame) {
  const res = $('result');
  res.innerHTML = '';
  if (game.done) {
    const w = game.answerWord;
    res.innerHTML = `
      <p class="muted">${game.won ? 'வென்றீர்கள்! · You got it' : 'விடை · The word was'}</p>
      <div class="answer">${game.answer.map((l) => `<span>${l}</span>`).join('')}</div>
      <p><a target="_blank" rel="noopener" href="https://ta.wiktionary.org/wiki/${encodeURIComponent(w)}">பொருள் · meaning on Wiktionary ↗</a></p>
      <div class="actions">
        <button class="primary" id="shareBtn">பகிர் · Share</button>
        <button id="againBtn">${st.mode === 'daily' ? 'பயிற்சி · Practice' : 'அடுத்தது · Next word'}</button>
      </div>`;
    $('shareBtn').onclick = share;
    $('againBtn').onclick = () => { closeOverlays(); newPractice(); };
  } else if (fromGame) {
    return;
  }
  const s = statsFor(st.len);
  $('statsLen').textContent = `(${st.len} எழுத்து)`;
  $('statNums').innerHTML = [
    [s.played, 'ஆடியது', 'played'],
    [s.played ? Math.round((100 * s.won) / s.played) : 0, 'வெற்றி %', 'win %'],
    [s.streak, 'தொடர்', 'streak'],
    [s.best, 'அதிகம்', 'best'],
  ].map(([n, ta, en]) => `<div><b>${n}</b><span>${ta}<br><small>${en}</small></span></div>`).join('');
  const max = Math.max(1, ...s.dist);
  const mine = st.mode === 'daily' && game.won ? game.guesses.length - 1 : -1;
  $('dist').innerHTML = s.dist.map((n, i) =>
    `<div class="bar"><span>${i + 1}</span><i class="${i === mine ? 'me' : ''}" style="width:${Math.max(8, (100 * n) / max)}%">${n}</i></div>`).join('');
  const now = new Date();
  const mid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const mins = Math.ceil((mid - now) / 60000);
  $('nextIn').textContent = `அடுத்த சொல் ${Math.floor(mins / 60)} மணி ${mins % 60} நிமிடத்தில் · next daily word in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  $('statsDlg').hidden = false;
}

function closeOverlays() { document.querySelectorAll('.overlay').forEach((o) => { o.hidden = true; }); }

// ---------- chrome ----------
function renderChrome() {
  $('dayNo').textContent = '#' + dayNumber();
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === st.mode));
  document.querySelectorAll('#lenSeg button').forEach((b) => b.classList.toggle('on', Number(b.dataset.len) === st.len));
  $('newBtn').hidden = st.mode !== 'practice';
}

document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => {
  if (revealing) return;
  st.mode = b.dataset.mode;
  startGame();
}));
document.querySelectorAll('#lenSeg button').forEach((b) => b.addEventListener('click', () => {
  if (revealing) return;
  st.len = Number(b.dataset.len);
  startGame();
}));
$('helpBtn').onclick = () => { $('helpDlg').hidden = false; };
$('statsBtn').onclick = () => showStats(false);
$('newBtn').onclick = () => { if (!revealing) newPractice(); };
document.querySelectorAll('.overlay').forEach((o) => o.addEventListener('click', (e) => {
  if (e.target === o || e.target.closest('[data-close]')) o.hidden = true;
}));

// Refresh the daily word if the app is left open past midnight.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && st.mode === 'daily' && st.daily[st.len] && st.daily[st.len].day !== dayNumber() && !revealing) startGame();
});

buildKeyboard();
startGame();
if (!st.seenHelp) {
  $('helpDlg').hidden = false;
  st.seenHelp = true;
  persist();
}
