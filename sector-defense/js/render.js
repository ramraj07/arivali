// Canvas drawing for the sector, platforms, enemies and effects.
import { TOWERS, CREEPS } from './data.js';
import { ENTRY, EXIT, TOWER, ROCK } from './grid.js';

const TAU = Math.PI * 2;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.bg = document.createElement('canvas');
    this.cell = 20;
    this.ox = 0;
    this.oy = 0;
  }

  resize(game, cssW, cssH) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.dpr = dpr;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    const { cols, rows } = game.grid;
    // Half a cell of margin on every side leaves room for the rifts and station modules.
    this.cell = Math.floor(Math.min(cssW / (cols + 1), cssH / (rows + 1)) * dpr) / dpr;
    this.ox = Math.round(((cssW - this.cell * cols) / 2) * dpr) / dpr;
    this.oy = Math.round(((cssH - this.cell * rows) / 2) * dpr) / dpr;
    this.cssW = cssW;
    this.cssH = cssH;
    this.drawBackground(game);
  }

  // Screen (CSS px relative to canvas) -> grid cell.
  toCell(px, py) {
    return [Math.floor((px - this.ox) / this.cell), Math.floor((py - this.oy) / this.cell)];
  }

  drawBackground(game) {
    const { bg, dpr, cell } = this;
    const W = this.canvas.width, H = this.canvas.height;
    bg.width = W; bg.height = H;
    const g = bg.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = this.cssW, h = this.cssH;
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#070a17');
    grad.addColorStop(1, '#0d0820');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // nebulae
    for (let i = 0; i < 5; i++) {
      const x = rnd() * w, y = rnd() * h, r = (0.25 + rnd() * 0.35) * Math.max(w, h);
      const ng = g.createRadialGradient(x, y, 0, x, y, r);
      const hue = [265, 200, 320, 230, 180][i];
      ng.addColorStop(0, `hsla(${hue},70%,45%,0.13)`);
      ng.addColorStop(1, `hsla(${hue},70%,45%,0)`);
      g.fillStyle = ng;
      g.fillRect(0, 0, w, h);
    }
    // stars
    for (let i = 0; i < (w * h) / 900; i++) {
      const s = rnd();
      g.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.6})`;
      g.fillRect(rnd() * w, rnd() * h, s > 0.95 ? 1.8 : 1, s > 0.95 ? 1.8 : 1);
    }
    // drifting debris (decorative, behind the grid)
    for (let i = 0; i < 14; i++) {
      drawRock(g, rnd() * w, rnd() * h, cell * (0.15 + rnd() * 0.3), rnd, 'rgba(120,110,140,0.25)');
    }

    const { ox, oy } = this;
    const { cols, rows, zone, cells } = game.grid;
    // field
    g.fillStyle = 'rgba(20,30,60,0.35)';
    g.fillRect(ox, oy, cols * cell, rows * cell);
    g.strokeStyle = 'rgba(120,160,255,0.08)';
    g.lineWidth = 1;
    g.beginPath();
    for (let c = 0; c <= cols; c++) { g.moveTo(ox + c * cell + 0.5, oy); g.lineTo(ox + c * cell + 0.5, oy + rows * cell); }
    for (let r = 0; r <= rows; r++) { g.moveTo(ox, oy + r * cell + 0.5); g.lineTo(ox + cols * cell, oy + r * cell + 0.5); }
    g.stroke();
    g.strokeStyle = 'rgba(120,160,255,0.3)';
    g.strokeRect(ox + 0.5, oy + 0.5, cols * cell - 1, rows * cell - 1);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c, x = ox + c * cell, y = oy + r * cell;
        if (zone[i] === ENTRY) { g.fillStyle = 'rgba(190,80,255,0.16)'; g.fillRect(x, y, cell, cell); }
        if (zone[i] === EXIT) { g.fillStyle = 'rgba(60,220,255,0.14)'; g.fillRect(x, y, cell, cell); }
        if (cells[i] === ROCK) drawRock(g, x + cell / 2, y + cell / 2, cell * 0.44, rnd, '#5b5368');
      }
    }
    // station modules beyond each exit lane
    for (const grp of game.grid.groups) {
      const first = grp.exit[0], last = grp.exit[grp.exit.length - 1];
      const c0 = first % cols, r0 = (first / cols) | 0, r1 = (last / cols) | 0, c1 = last % cols;
      g.save();
      if (grp.side === 'left') {
        const x = ox + cols * cell, y = oy + r0 * cell, hh = (r1 - r0 + 1) * cell;
        drawStation(g, x + 2, y, Math.max(6, Math.min(cell * 0.8, w - x - 2)), hh, true);
      } else {
        const x = ox + c0 * cell, y = oy + rows * cell, ww = (c1 - c0 + 1) * cell;
        drawStation(g, x, y + 2, ww, Math.max(6, Math.min(cell * 0.8, h - y - 2)), false);
      }
      g.restore();
    }
    // Cells claimed by towers are drawn live, rocks are static.
    void TOWER;
  }

  draw(game, ui, now) {
    const { ctx, dpr, cell, ox, oy } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const X = (x) => ox + x * cell, Y = (y) => oy + y * cell;

    // rifts at each entry
    for (const grp of game.grid.groups) this.drawRift(game, grp, now);

    // path preview
    ctx.save();
    ctx.setLineDash([cell * 0.15, cell * 0.25]);
    ctx.lineDashOffset = -now * cell * 1.2;
    ctx.lineWidth = Math.max(1, cell * 0.06);
    game.grid.paths.forEach((pts, k) => {
      if (pts.length < 2) return;
      ctx.strokeStyle = k ? 'rgba(255,150,220,0.35)' : 'rgba(255,220,120,0.35)';
      ctx.beginPath();
      pts.forEach(([x, y], j) => (j ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
      ctx.stroke();
    });
    ctx.restore();

    // build overlay
    if (ui.buildType) {
      const { cols, rows, zone, cells } = game.grid;
      ctx.fillStyle = 'rgba(140,200,255,0.06)';
      for (let i = 0; i < cols * rows; i++) {
        if (zone[i] || cells[i]) continue;
        ctx.fillRect(X(i % cols) + 1, Y((i / cols) | 0) + 1, cell - 2, cell - 2);
      }
    }

    // towers
    for (const t of game.towers) this.drawTower(ctx, t, X(t.x), Y(t.y), cell, now, t === ui.selected);

    // ground creeps, then shots, then air
    for (const cr of game.creeps) if (!cr.air) this.drawCreep(ctx, cr, X(cr.x), Y(cr.y), cell, now);
    for (const s of game.shots) {
      if (s.delay > 0) continue;
      ctx.fillStyle = s.color;
      const r = s.kind === 'shell' ? cell * 0.1 : s.kind === 'missile' ? cell * 0.08 : cell * 0.06;
      ctx.beginPath(); ctx.arc(X(s.x), Y(s.y), Math.max(1.5, r), 0, TAU); ctx.fill();
    }
    for (const cr of game.creeps) if (cr.air) this.drawCreep(ctx, cr, X(cr.x), Y(cr.y), cell, now);

    // effects
    for (const f of game.fx) {
      const p = f.t / f.life;
      ctx.save();
      ctx.globalAlpha = 1 - p;
      ctx.strokeStyle = ctx.fillStyle = f.color;
      if (f.kind === 'ring' || f.kind === 'boom') {
        ctx.lineWidth = Math.max(1, cell * 0.08);
        ctx.beginPath(); ctx.arc(X(f.x), Y(f.y), cell * f.r * (0.3 + p * 0.7), 0, TAU); ctx.stroke();
        if (f.kind === 'boom') { ctx.globalAlpha = (1 - p) * 0.35; ctx.fill(); }
      } else if (f.kind === 'beam' || f.kind === 'rail') {
        ctx.lineWidth = f.kind === 'rail' ? cell * 0.12 * (1 - p) + 1 : Math.max(1, cell * 0.06);
        ctx.beginPath(); ctx.moveTo(X(f.x), Y(f.y)); ctx.lineTo(X(f.x2), Y(f.y2)); ctx.stroke();
      } else if (f.kind === 'pop') {
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * TAU + f.r;
          const d = cell * (f.r + p * 0.6);
          ctx.fillRect(X(f.x) + Math.cos(a) * d - 1.5, Y(f.y) + Math.sin(a) * d - 1.5, 3, 3);
        }
      } else if (f.kind === 'spark') {
        ctx.beginPath(); ctx.arc(X(f.x), Y(f.y), cell * 0.15 * (1 + p), 0, TAU); ctx.fill();
      }
      ctx.restore();
    }

    // ghost + range for placement / selection
    if (ui.ghost) {
      const { c, r, ok, type } = ui.ghost;
      const def = TOWERS[type];
      const x = X(c + 0.5), y = Y(r + 0.5);
      ctx.save();
      ctx.fillStyle = ok ? 'rgba(80,255,160,0.18)' : 'rgba(255,80,80,0.25)';
      ctx.fillRect(X(c), Y(r), cell, cell);
      ctx.globalAlpha = ok ? 0.75 : 0.4;
      this.drawTower(ctx, { type, level: 0, angle: -Math.PI / 2 }, x, y, cell, now, false);
      ctx.restore();
      drawRange(ctx, x, y, def.levels[0].range * cell, ok ? 'rgba(120,255,180,' : 'rgba(255,110,110,');
      if (ui.ghost.pending) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.setLineDash([4, 3]);
        ctx.lineDashOffset = -now * 20;
        ctx.strokeRect(X(c) + 1, Y(r) + 1, cell - 2, cell - 2);
        ctx.restore();
      }
    }
    if (ui.selected) {
      const t = ui.selected, def = TOWERS[t.type];
      drawRange(ctx, X(t.x), Y(t.y), def.levels[t.level].range * cell, 'rgba(140,200,255,');
    }
  }

  drawRift(game, grp, now) {
    const { ctx, cell, ox, oy } = this;
    const { cols } = game.grid;
    const a = grp.entry[0], b = grp.entry[grp.entry.length - 1];
    let x, y, w, h;
    if (grp.side === 'left') {
      x = ox - cell * 0.35; y = oy + ((a / cols) | 0) * cell; w = cell * 0.5; h = (((b / cols) | 0) - ((a / cols) | 0) + 1) * cell;
    } else {
      x = ox + (a % cols) * cell; y = oy - cell * 0.35; w = ((b % cols) - (a % cols) + 1) * cell; h = cell * 0.5;
    }
    const cx = x + w / 2, cy = y + h / 2;
    ctx.save();
    const pulse = 0.6 + 0.4 * Math.sin(now * 3);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.7);
    g.addColorStop(0, `rgba(230,140,255,${0.55 * pulse})`);
    g.addColorStop(0.5, `rgba(150,60,255,${0.25 * pulse})`);
    g.addColorStop(1, 'rgba(120,40,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - Math.max(w, h), cy - Math.max(w, h), Math.max(w, h) * 2, Math.max(w, h) * 2);
    ctx.strokeStyle = `rgba(220,160,255,${0.5 + 0.3 * pulse})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy, w / 2, h / 2, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  drawTower(ctx, t, x, y, cell, now, selected) {
    const def = TOWERS[t.type];
    const s = cell / 2;
    const final = t.level === def.levels.length - 1;
    ctx.save();
    ctx.translate(x, y);
    // base plate
    ctx.fillStyle = selected ? '#2a3a63' : '#1b2440';
    ctx.strokeStyle = selected ? '#9cc9ff' : 'rgba(150,180,255,0.35)';
    ctx.lineWidth = 1;
    roundRect(ctx, -s * 0.9, -s * 0.9, s * 1.8, s * 1.8, s * 0.3);
    ctx.fill(); ctx.stroke();
    if (final) {
      ctx.shadowColor = def.color;
      ctx.shadowBlur = cell * 0.4;
    }
    ctx.fillStyle = def.color;
    ctx.strokeStyle = def.color;
    ctx.lineWidth = Math.max(1, s * 0.16);
    const turn = (fn) => { ctx.save(); ctx.rotate(t.angle + Math.PI / 2); fn(); ctx.restore(); };
    switch (t.type) {
      case 'emitter':
        ctx.beginPath(); ctx.arc(0, 0, s * 0.42, 0, TAU); ctx.fill();
        turn(() => { ctx.fillRect(-s * 0.1, -s * (final ? 0.95 : 0.75), s * 0.2, s * (final ? 0.7 : 0.5)); });
        break;
      case 'rapid':
        ctx.beginPath(); ctx.arc(0, 0, s * 0.38, 0, TAU); ctx.fill();
        turn(() => { ctx.fillRect(-s * 0.3, -s * 0.8, s * 0.15, s * 0.5); ctx.fillRect(s * 0.15, -s * 0.8, s * 0.15, s * 0.5); });
        break;
      case 'launcher':
        roundRect(ctx, -s * 0.5, -s * 0.5, s, s, s * 0.15); ctx.fill();
        ctx.fillStyle = '#1b2440';
        for (const [dx, dy] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) { ctx.beginPath(); ctx.arc(dx * s, dy * s, s * 0.12, 0, TAU); ctx.fill(); }
        break;
      case 'impact':
        ctx.beginPath();
        for (let k = 0; k < 8; k++) { const a = (k / 8) * TAU + Math.PI / 8; ctx.lineTo(Math.cos(a) * s * 0.6, Math.sin(a) * s * 0.6); }
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#1b2440';
        ctx.beginPath(); ctx.arc(0, 0, s * 0.25, 0, TAU); ctx.fill();
        break;
      case 'cryo':
        ctx.lineCap = 'round';
        for (let k = 0; k < 3; k++) {
          const a = (k / 3) * Math.PI + now * (final ? 1.5 : 0.4);
          ctx.beginPath(); ctx.moveTo(Math.cos(a) * s * 0.6, Math.sin(a) * s * 0.6); ctx.lineTo(-Math.cos(a) * s * 0.6, -Math.sin(a) * s * 0.6); ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(0, 0, s * 0.18, 0, TAU); ctx.fill();
        break;
      case 'specialist':
        turn(() => {
          ctx.beginPath(); ctx.moveTo(0, -s * 0.7); ctx.lineTo(s * 0.45, s * 0.4); ctx.lineTo(-s * 0.45, s * 0.4); ctx.closePath(); ctx.fill();
        });
        break;
    }
    ctx.shadowBlur = 0;
    // level pips
    if (t.level > 0) {
      ctx.fillStyle = final ? '#fff' : '#e2e8f0';
      for (let k = 0; k < t.level; k++) {
        ctx.fillRect(-s * 0.7 + k * s * 0.36, s * 0.62, s * 0.22, s * 0.16);
      }
    }
    if (t.flash > 0 && t.type !== 'cryo') {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath(); ctx.arc(0, 0, s * 0.5, 0, TAU); ctx.fill();
    }
    if (t.upgrading) {
      const p = 1 - t.upgrading.t / t.upgrading.total;
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      roundRect(ctx, -s * 0.9, -s * 0.9, s * 1.8, s * 1.8, s * 0.3); ctx.fill();
      ctx.strokeStyle = '#fde68a';
      ctx.lineWidth = Math.max(2, s * 0.18);
      ctx.beginPath(); ctx.arc(0, 0, s * 0.55, -Math.PI / 2, -Math.PI / 2 + p * TAU); ctx.stroke();
    }
    ctx.restore();
  }

  drawCreep(ctx, cr, x, y, cell, now) {
    const t = CREEPS[cr.type];
    const r = cr.radius * cell;
    ctx.save();
    if (cr.air) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath(); ctx.ellipse(x + r * 0.5, y + r * 1.2, r * 0.9, r * 0.45, 0, 0, TAU); ctx.fill();
    }
    ctx.translate(x, y);
    const color = cr.hitT > 0 ? '#ffffff' : cr.spec.boss ? CREEPS.boss.color : t.color;
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 1;
    const wob = Math.sin(now * 6 + cr.wobble);
    const shape = cr.spec.boss ? (cr.air ? 'aerial' : 'boss') : cr.type;
    ctx.beginPath();
    switch (shape) {
      case 'swift': {
        const a = Math.atan2(cr.ty - cr.y, cr.tx - cr.x);
        ctx.rotate(a);
        ctx.moveTo(r * 1.2, 0); ctx.lineTo(-r * 0.8, r * 0.8); ctx.lineTo(-r * 0.4, 0); ctx.lineTo(-r * 0.8, -r * 0.8);
        break;
      }
      case 'resistant':
        for (let k = 0; k < 6; k++) { const a = (k / 6) * TAU; ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
        break;
      case 'aerial': {
        const a = Math.atan2(cr.ty - cr.y, cr.tx - cr.x);
        ctx.rotate(a);
        const f = 1 + wob * 0.15;
        ctx.moveTo(r * 1.1, 0); ctx.lineTo(-r * 0.3, r * 1.1 * f); ctx.lineTo(-r * 0.6, 0); ctx.lineTo(-r * 0.3, -r * 1.1 * f);
        break;
      }
      case 'dividing':
        ctx.arc(0, 0, r * (1 + wob * 0.08), 0, TAU);
        ctx.moveTo(r * 0.3, 0); ctx.arc(0, 0, r * 0.3, 0, TAU);
        break;
      case 'boss':
        for (let k = 0; k < 10; k++) { const a = (k / 10) * TAU + now * 0.5; const rr = k % 2 ? r * 0.75 : r; ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
        break;
      default:
        ctx.arc(0, 0, r * (1 + wob * 0.05), 0, TAU);
    }
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.stroke();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (cr.slowT > 0 && cr.slow < 0.95) {
      ctx.strokeStyle = 'rgba(165,243,252,0.9)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r + 2, 0, TAU); ctx.stroke();
    }
    if (cr.dotT > 0) {
      ctx.fillStyle = 'rgba(74,222,128,0.9)';
      ctx.fillRect(x - 1, y - r - 3, 2, 2);
    }
    if (cr.stunT > 0) {
      ctx.fillStyle = '#fde68a';
      for (let k = 0; k < 3; k++) { const a = now * 8 + (k * TAU) / 3; ctx.fillRect(x + Math.cos(a) * r - 1, y - r + Math.sin(a) * 2 - 1, 2, 2); }
    }
    if (cr.hp < cr.maxHp) {
      const w = Math.max(cell * 0.6, r * 2), p = Math.max(0, cr.hp / cr.maxHp);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(x - w / 2, y - r - 6, w, 3);
      ctx.fillStyle = p > 0.5 ? '#4ade80' : p > 0.25 ? '#facc15' : '#f87171';
      ctx.fillRect(x - w / 2, y - r - 6, w * p, 3);
    }
    ctx.restore();
  }
}

// Small icon of a platform for the toolbar.
export function drawTowerIcon(canvas, type) {
  const dpr = window.devicePixelRatio || 1;
  const size = canvas.clientWidth || 34;
  canvas.width = size * dpr; canvas.height = size * dpr;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const r = new Renderer(document.createElement('canvas'));
  r.drawTower(ctx, { type, level: 0, angle: -Math.PI / 2 }, size / 2, size / 2, size, 0, false);
}

function drawRange(ctx, x, y, r, rgba) {
  ctx.save();
  ctx.fillStyle = rgba + '0.08)';
  ctx.strokeStyle = rgba + '0.6)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); ctx.stroke();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawRock(g, x, y, r, rnd, color) {
  g.save();
  g.fillStyle = color;
  g.strokeStyle = 'rgba(0,0,0,0.35)';
  g.beginPath();
  const n = 9;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU, rr = r * (0.75 + rnd() * 0.3);
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath(); g.fill(); g.stroke();
  g.fillStyle = 'rgba(0,0,0,0.2)';
  g.beginPath(); g.arc(x - r * 0.25, y - r * 0.1, r * 0.2, 0, TAU); g.fill();
  g.restore();
}

function drawStation(g, x, y, w, h, vertical) {
  g.fillStyle = '#1e2b48';
  g.strokeStyle = '#5eead4';
  g.lineWidth = 1.5;
  roundRect(g, x, y, w, h, Math.min(w, h) * 0.3);
  g.fill(); g.stroke();
  g.fillStyle = 'rgba(94,234,212,0.7)';
  const n = 4;
  for (let k = 0; k < n; k++) {
    if (vertical) g.fillRect(x + w * 0.3, y + (h * (k + 0.35)) / n, w * 0.4, h / n * 0.3);
    else g.fillRect(x + (w * (k + 0.35)) / n, y + h * 0.3, w / n * 0.3, h * 0.4);
  }
}
