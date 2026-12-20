// UI glue: menus, HUD, toolbar, input and the main loop.
import { Game } from './game.js';
import { Renderer, drawTowerIcon } from './render.js';
import { TOWERS, TOWER_ORDER, CREEPS, MODES, UPGRADE_TIME, waveSpec, traitLabel } from './data.js';

const $ = (id) => document.getElementById(id);
const BEST_KEY = 'arivali.ssd.best';
const SAVE_KEY = 'arivali.ssd.save';
const SAVE_EVERY = 2000; // ms of real time between autosaves
const STEP = 1 / 60;

const canvas = $('cv');
const stage = $('stage');
const renderer = new Renderer(canvas);

let game = null;
let mode = null;
let speed = 1;
let paused = true;
let last = 0;
let acc = 0;
let panelSig = '';
let previewSig = '';
const ui = { buildType: null, selected: null, ghost: null };

// ---------- menu ----------

function loadBest() {
  try { return JSON.parse(localStorage.getItem(BEST_KEY)) || {}; } catch { return {}; }
}
function saveBest(m, g) {
  const best = loadBest();
  const prev = best[m.id] || {};
  const won = g.state === 'won';
  const rec = { wave: Math.max(prev.wave || 0, g.wave), won: prev.won || won };
  if (won && m.timed) rec.time = Math.min(prev.time || Infinity, g.time);
  best[m.id] = rec;
  localStorage.setItem(BEST_KEY, JSON.stringify(best));
}

function buildMenu() {
  const best = loadBest();
  const root = $('modes');
  root.innerHTML = '';
  const s = loadSave();
  if (s) {
    const m = MODES.find((x) => x.id === s.mode);
    const b = document.createElement('button');
    b.className = 'mode resume primary';
    b.innerHTML = `<b>Resume ${m.name}</b><span>Wave ${s.wave} of ${m.waves} · ${s.lives} integrity · ${Math.floor(s.credits)} credits</span>`;
    b.addEventListener('click', () => resumeSaved(s));
    root.append(b);
  }
  const groups = [...new Set(MODES.map((m) => m.group))];
  for (const grp of groups) {
    const h = document.createElement('h3');
    h.textContent = grp;
    root.append(h);
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const m of MODES.filter((x) => x.group === grp)) {
      const b = document.createElement('button');
      b.className = 'mode';
      const rec = best[m.id];
      let recTxt = '';
      if (rec) recTxt = rec.won ? `Cleared${rec.time ? ' in ' + fmtTime(rec.time) : ''}` : `Best: wave ${rec.wave}`;
      b.innerHTML = `<b>${m.name}</b><span>${m.desc}</span><span>${m.waves} waves</span>${recTxt ? `<em>${recTxt}</em>` : ''}`;
      b.addEventListener('click', () => startGame(m));
      grid.append(b);
    }
    root.append(grid);
  }
}

function fmtTime(s) {
  s = Math.floor(s);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------- game setup ----------

function gridSize() {
  const w = stage.clientWidth, h = stage.clientHeight;
  const aspect = w / Math.max(1, h);
  if (aspect >= 1) return [Math.max(18, Math.min(26, Math.round(14 * aspect))), 14];
  return [14, Math.max(18, Math.min(24, Math.round(14 / aspect)))];
}

// ---------- save / resume ----------

function loadSave() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (s && s.v === 1 && MODES.some((m) => m.id === s.mode)) return s;
  } catch { /* corrupt save: ignore */ }
  return null;
}
let lastSave = 0;
function saveGame() {
  lastSave = performance.now();
  if (!game || game.state !== 'playing') return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ ...game.serialize(), speed }));
  } catch { /* storage full or blocked: keep playing */ }
}
function clearSave() { localStorage.removeItem(SAVE_KEY); }

function resumeSaved(s) {
  startGame(MODES.find((m) => m.id === s.mode), s);
}

function startGame(m, saved = null) {
  mode = m;
  $('menu').classList.add('hidden');
  $('endScreen').classList.add('hidden');
  $('pauseMenu').classList.add('hidden');
  if (saved) {
    game = Game.restore(m, saved);
  } else {
    const [cols, rows] = gridSize();
    game = new Game(m, cols, rows);
  }
  game.on('end', onEnd);
  game.on('wave', (spec) => toast(`Wave ${spec.wave}: ${traitLabel(spec)}`));
  game.on('leak', () => flashLives());
  ui.buildType = null; ui.selected = null; ui.ghost = null;
  speed = saved?.speed || 1; $('speedBtn').textContent = speed + '×';
  panelSig = previewSig = '';
  buildToolbar();
  resize();
  acc = 0;
  last = performance.now();
  game.on('change', saveGame);
  if (saved) {
    paused = true;
    $('pauseMenu').classList.remove('hidden');
  } else {
    paused = false;
    saveGame();
    toast('Build a maze, then press Start');
  }
}

function onEnd(result) {
  clearSave();
  saveBest(mode, game);
  const won = result === 'won';
  $('endTitle').textContent = won ? 'Sector secured' : 'Sector lost';
  let txt = won
    ? `All ${game.maxWaves} waves repelled with ${game.lives} integrity left.`
    : `The station fell on wave ${game.wave} of ${game.maxWaves}.`;
  txt += ` ${game.kills} kills.`;
  if (mode.timed) txt += ` Time ${fmtTime(game.time)}.`;
  $('endText').textContent = txt;
  setTimeout(() => $('endScreen').classList.remove('hidden'), 600);
}

function resize() {
  if (!game) return;
  renderer.resize(game, stage.clientWidth, stage.clientHeight);
}
new ResizeObserver(() => resize()).observe(stage);

// ---------- toolbar & panel ----------

function buildToolbar() {
  const bar = $('toolbar');
  bar.innerHTML = '';
  TOWER_ORDER.forEach((type, k) => {
    const def = TOWERS[type];
    const b = document.createElement('button');
    b.dataset.type = type;
    b.title = `${def.name} (${k + 1})`;
    b.innerHTML = `<canvas></canvas><span class="nm">${def.name.replace(/^(Basic|Rapid|Area|Impact|Cryo|Flak) /, '$1<br>')}</span><span class="cost">${def.levels[0].cost}</span>`;
    if (!game.allowed.includes(type)) b.classList.add('locked');
    b.addEventListener('click', () => chooseType(type));
    bar.append(b);
    requestAnimationFrame(() => drawTowerIcon(b.querySelector('canvas'), type));
  });
}

function chooseType(type) {
  if (!game || !game.allowed.includes(type)) return;
  ui.selected = null;
  ui.ghost = null;
  ui.buildType = ui.buildType === type ? null : type;
}

function updateToolbar() {
  for (const b of $('toolbar').children) {
    const t = b.dataset.type;
    b.classList.toggle('on', ui.buildType === t);
    b.classList.toggle('poor', game.credits < TOWERS[t].levels[0].cost);
  }
}

function statLine(def, s) {
  const parts = [`Dmg <b>${fmtNum(s.dmg)}</b>`, `Range <b>${s.range}</b>`, `Rate <b>${s.rate}/s</b>`];
  if (s.splash) parts.push(`Splash <b>${s.splash}</b>`);
  if (s.stun) parts.push(`Stun <b>${Math.round(s.stun * 100)}%</b>`);
  if (s.slow) parts.push(`Slow <b>${Math.round((1 - s.slow) * 100)}%</b>`);
  if (s.dot) parts.push(`Burn <b>${s.dot}/s</b>`);
  if (s.multi > 1) parts.push(`Targets <b>${s.multi}</b>`);
  parts.push(def.ground && def.air ? 'Ground+Air' : def.air ? 'Air only' : 'Ground only');
  return parts.join(' · ');
}
function fmtNum(n) { return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n)); }

function renderPanel() {
  const p = $('panel');
  const t = ui.selected;
  const credits = Math.floor(game.credits);
  let sig;
  if (t) sig = `t${t.id}:${game.started}:${t.level}:${!!t.upgrading}:${t.targeting}:${credits >= (game.upgradeCost(t) ?? Infinity)}`;
  else if (ui.buildType) sig = `b${ui.buildType}:${ui.ghost?.pending ? 1 : 0}`;
  else sig = 'none';
  if (sig === panelSig) return;
  panelSig = sig;

  if (t) {
    const def = TOWERS[t.type];
    const final = t.level === def.levels.length - 1;
    const s = def.levels[t.level];
    const cost = game.upgradeCost(t);
    const name = final ? def.finalName : def.name;
    const next = cost != null ? def.levels[t.level + 1] : null;
    p.innerHTML = `
      <div class="top">
        <div class="name">${name} <small>Lv ${t.level + 1}${t.upgrading ? ' · upgrading…' : ''} · ${t.kills} kills</small></div>
        <div class="acts">
          ${cost != null ? `<button id="upBtn" class="primary" ${t.upgrading || credits < cost ? 'disabled' : ''}>Upgrade ${cost}</button>` : ''}
          <button id="tgtBtn" title="Targeting (T)">Aim: ${t.targeting}</button>
          <button id="sellBtn" class="danger">Sell ${game.sellValue(t)}</button>
        </div>
      </div>
      <div class="stats">${statLine(def, s)}</div>
      ${next ? `<div class="stats">Next: ${t.level + 1 === def.levels.length - 1 ? `<b>${def.finalName}</b>. ${def.finalBlurb} ` : ''}Dmg ${fmtNum(next.dmg)}, range ${next.range}. Offline ${UPGRADE_TIME[t.level + 1]}s.</div>` : `<div class="stats">${def.finalBlurb}</div>`}`;
    $('upBtn')?.addEventListener('click', doUpgrade);
    $('tgtBtn').addEventListener('click', cycleTarget);
    $('sellBtn').addEventListener('click', doSell);
  } else if (ui.buildType) {
    const def = TOWERS[ui.buildType];
    p.innerHTML = `
      <div class="top">
        <div class="name">${def.name} <small>${def.levels[0].cost} credits</small></div>
        <div class="acts"><span class="hint">${ui.ghost?.pending ? 'Tap again to build' : 'Tap a square'}</span></div>
      </div>
      <div class="stats">${def.blurb}</div>
      <div class="stats">${statLine(def, def.levels[0])}</div>`;
  } else {
    p.innerHTML = `<div class="hint">Pick a platform below, then tap a square twice to build. Tap a platform to upgrade or sell it.</div>`;
  }
}

function doUpgrade() {
  if (!ui.selected) return;
  const r = game.upgrade(ui.selected);
  if (!r.ok) toast(r.reason, true);
  panelSig = '';
}
function doSell() {
  if (!ui.selected) return;
  const v = game.sellValue(ui.selected);
  game.sell(ui.selected);
  toast(`Sold for ${v}`);
  ui.selected = null;
}
function cycleTarget() {
  const t = ui.selected;
  if (!t) return;
  const order = ['first', 'strong', 'near'];
  t.targeting = order[(order.indexOf(t.targeting) + 1) % order.length];
  panelSig = '';
}

// ---------- HUD ----------

const hudCache = {};
function setText(id, v) {
  if (hudCache[id] === v) return;
  hudCache[id] = v;
  $(id).textContent = v;
}

function updateHud() {
  setText('lives', String(game.lives));
  setText('credits', String(Math.floor(game.credits)));
  setText('wave', `${game.wave}/${game.maxWaves}${mode.timed ? ' · ' + fmtTime(game.time) : ''}`);
  const nb = $('nextBtn');
  let label;
  if (!game.started) label = 'Start';
  else if (game.wave >= game.maxWaves) label = 'Last wave';
  else label = `Next ${Math.ceil(game.timer)}s`;
  if (nb.textContent !== label) nb.textContent = label;
  nb.disabled = game.wave >= game.maxWaves || game.state !== 'playing';

  const sig = `${game.wave}`;
  if (sig !== previewSig) {
    previewSig = sig;
    const pv = $('preview');
    pv.innerHTML = '';
    const from = Math.max(1, game.wave);
    for (let w = from; w <= Math.min(game.maxWaves, from + 9); w++) {
      const spec = waveSpec(mode, w);
      const chip = document.createElement('span');
      chip.className = 'chip' + (w === game.wave ? ' now' : '') + (spec.boss ? ' boss' : '');
      const col = spec.boss ? CREEPS.boss.color : CREEPS[spec.type].color;
      chip.innerHTML = `<i style="background:${col}"></i>${w} ${traitLabel(spec)}`;
      chip.title = spec.boss ? CREEPS.boss.desc : CREEPS[spec.type].desc;
      chip.addEventListener('click', () => toast(`${traitLabel(spec)}: ${chip.title}`));
      pv.append(chip);
    }
  }
}

function flashLives() {
  const el = document.querySelector('#hud .lives');
  el.animate([{ color: '#f87171', transform: 'scale(1.25)' }, { color: '', transform: 'scale(1)' }], { duration: 400 });
}

let toastTimer = 0;
function toast(msg, bad = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

// ---------- input ----------

function cellFromEvent(e) {
  const rect = canvas.getBoundingClientRect();
  return renderer.toCell(e.clientX - rect.left, e.clientY - rect.top);
}

function setGhost(c, r, pending) {
  if (!ui.buildType || !game.grid.inside(c, r) || game.towerAt(c, r)) { ui.ghost = null; return; }
  const chk = game.checkPlace(ui.buildType, c, r);
  ui.ghost = { c, r, type: ui.buildType, ok: chk.ok, reason: chk.reason, pending };
}

let down = null;
canvas.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, type: e.pointerType };
});
canvas.addEventListener('pointermove', (e) => {
  if (!game || e.pointerType !== 'mouse' || !ui.buildType) return;
  const [c, r] = cellFromEvent(e);
  if (!ui.ghost || ui.ghost.c !== c || ui.ghost.r !== r) setGhost(c, r, false);
});
canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && ui.ghost && !ui.ghost.pending) ui.ghost = null; });
canvas.addEventListener('pointerup', (e) => {
  if (!game || !down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  down = null;
  if (moved > 12) return;
  const [c, r] = cellFromEvent(e);
  tapCell(c, r, e.pointerType === 'mouse');
});

function tapCell(c, r, mouse) {
  if (game.state !== 'playing') return;
  const t = game.towerAt(c, r);
  if (t) {
    ui.selected = ui.selected === t ? null : t;
    ui.buildType = null;
    ui.ghost = null;
    return;
  }
  ui.selected = null;
  if (!ui.buildType) return;
  if (!game.grid.inside(c, r)) { ui.ghost = null; return; }
  const confirm = mouse || (ui.ghost && ui.ghost.pending && ui.ghost.c === c && ui.ghost.r === r);
  if (!confirm) {
    setGhost(c, r, true);
    if (ui.ghost && !ui.ghost.ok) toast(ui.ghost.reason, true);
    return;
  }
  const res = game.build(ui.buildType, c, r);
  if (!res.ok) { toast(res.reason, true); setGhost(c, r, !mouse); return; }
  ui.ghost = null;
  if (mouse) setGhost(c, r, false);
}

$('nextBtn').addEventListener('click', callWave);
function callWave() {
  if (!game || paused) return;
  const bonus = game.callWave();
  if (bonus > 0) toast(`Early call bonus +${bonus}`);
}
$('speedBtn').addEventListener('click', cycleSpeed);
function cycleSpeed() {
  speed = speed === 1 ? 2 : speed === 2 ? 3 : 1;
  $('speedBtn').textContent = speed + '×';
}
$('pauseBtn').addEventListener('click', () => setPaused(true));
$('resumeBtn').addEventListener('click', () => setPaused(false));
$('restartBtn').addEventListener('click', () => startGame(mode));
$('quitBtn').addEventListener('click', toMenu);
$('againBtn').addEventListener('click', () => startGame(mode));
$('menuBtn').addEventListener('click', toMenu);

function setPaused(p) {
  if (!game || game.state !== 'playing') return;
  paused = p;
  $('pauseMenu').classList.toggle('hidden', !p);
  last = performance.now();
  saveGame();
}
function toMenu() {
  saveGame();
  paused = true;
  game = null;
  $('pauseMenu').classList.add('hidden');
  $('endScreen').classList.add('hidden');
  buildMenu();
  $('menu').classList.remove('hidden');
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (game && !paused) setPaused(true); else saveGame();
});
window.addEventListener('pagehide', saveGame);

window.addEventListener('keydown', (e) => {
  if (!game || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k >= '1' && k <= '6') chooseType(TOWER_ORDER[+k - 1]);
  else if (k === 'escape') { ui.buildType = null; ui.selected = null; ui.ghost = null; }
  else if (k === 'p' || k === ' ') { e.preventDefault(); setPaused(!paused); }
  else if (paused) return;
  else if (k === 'u') doUpgrade();
  else if (k === 's') doSell();
  else if (k === 't') cycleTarget();
  else if (k === 'n') callWave();
  else if (k === 'f') cycleSpeed();
});

// ---------- loop ----------

function frame(now) {
  requestAnimationFrame(frame);
  if (!game) return;
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused && game.state === 'playing') {
    acc += dt * speed;
    while (acc >= STEP) { game.step(STEP); acc -= STEP; }
    if (now - lastSave > SAVE_EVERY) saveGame();
  }
  if (ui.selected && !game.towers.includes(ui.selected)) ui.selected = null;
  renderer.draw(game, ui, now / 1000);
  updateHud();
  updateToolbar();
  renderPanel();
}

buildMenu();
requestAnimationFrame(frame);
{
  // Coming back after a refresh: restore the game, paused.
  const s = loadSave();
  if (s) resumeSaved(s);
}

// Test hook.
window.SSD = {
  get game() { return game; }, ui, startGame, MODES, tapCell, saveGame,
  run(seconds) { for (let t = 0; t < seconds; t += STEP) game.step(STEP); },
};
