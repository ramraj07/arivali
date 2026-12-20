// Simulation: waves, creeps, platforms, projectiles. No DOM here.
import { Grid, FREE, TOWER, ROCK, NORMAL } from './grid.js';
import { TOWERS, CREEPS, UPGRADE_TIME, SELL_RATE, waveSpec } from './data.js';

let nextId = 1;

export class Game {
  constructor(mode, cols, rows, rng = Math.random) {
    this.mode = mode;
    this.rng = rng;
    this.grid = new Grid(cols, rows, mode.entries);
    this.lives = mode.lives || 20;
    this.credits = mode.credits;
    this.wave = 0;
    this.maxWaves = mode.waves;
    this.waveTimer = mode.waveTimer || 25;
    this.timer = 0;           // seconds until the next wave (only runs once started)
    this.started = false;
    this.time = 0;            // total simulated seconds
    this.towers = [];
    this.creeps = [];
    this.shots = [];
    this.fx = [];
    this.spawners = [];
    this.kills = 0;
    this.leaks = 0;
    this.state = 'playing';   // playing | won | lost
    this.allowed = mode.towers || Object.keys(TOWERS);
    this.listeners = {};
    if (mode.rocks) this.placeRocks(mode.rocks);
  }

  // ---- save / restore (plain JSON; in-flight shots and effects are dropped) ----

  serialize() {
    const keys = ['lives', 'credits', 'wave', 'timer', 'started', 'time', 'kills', 'leaks'];
    const out = { v: 1, mode: this.mode.id, cols: this.grid.cols, rows: this.grid.rows, cells: Array.from(this.grid.cells) };
    for (const k of keys) out[k] = this[k];
    out.towers = this.towers.map((t) => ({ ...t, flash: 0 }));
    out.creeps = this.creeps.filter((c) => c.hp > 0 && !c.gone);
    out.spawners = this.spawners;
    return out;
  }

  static restore(mode, data) {
    const g = new Game({ ...mode, rocks: 0 }, data.cols, data.rows);
    g.mode = mode;
    for (const k of ['lives', 'credits', 'wave', 'timer', 'started', 'time', 'kills', 'leaks']) g[k] = data[k];
    g.grid.cells.set(data.cells);
    g.towers = data.towers;
    g.creeps = data.creeps;
    g.spawners = data.spawners;
    g.grid.recompute();
    nextId = Math.max(nextId, ...g.towers.map((t) => t.id + 1), ...g.creeps.map((c) => c.id + 1));
    return g;
  }

  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  emit(ev, data) { (this.listeners[ev] || []).forEach((fn) => fn(data)); }

  placeRocks(frac) {
    const { grid } = this;
    const want = Math.round(grid.cols * grid.rows * frac);
    let placed = 0;
    for (let tries = 0; placed < want && tries < want * 20; tries++) {
      const c = 1 + Math.floor(this.rng() * (grid.cols - 2));
      const r = 1 + Math.floor(this.rng() * (grid.rows - 2));
      const i = grid.idx(c, r);
      if (grid.cells[i] !== FREE || grid.zone[i] !== NORMAL) continue;
      if (!grid.stillPassable([i])) continue;
      grid.cells[i] = ROCK;
      placed++;
    }
    grid.recompute();
  }

  // ---- building ----

  towerAt(c, r) { return this.towers.find((t) => t.c === c && t.r === r); }

  // Returns { ok, reason } for placing type at (c, r).
  checkPlace(type, c, r) {
    const { grid } = this;
    if (!grid.inside(c, r)) return { ok: false, reason: 'Outside the sector' };
    const i = grid.idx(c, r);
    if (!this.allowed.includes(type)) return { ok: false, reason: 'Not allowed in this mode' };
    if (grid.zone[i] !== NORMAL) return { ok: false, reason: 'Entry and exit lanes must stay clear' };
    if (grid.cells[i] !== FREE) return { ok: false, reason: 'Square is taken' };
    if (this.credits < TOWERS[type].levels[0].cost) return { ok: false, reason: 'Not enough credits' };
    const ground = this.creeps.filter((cr) => !cr.air);
    for (const cr of ground) {
      if (Math.floor(cr.x) === c && Math.floor(cr.y) === r) return { ok: false, reason: 'An enemy is in the way' };
      if (cr.next === i) return { ok: false, reason: 'An enemy is in the way' };
    }
    if (!grid.stillPassable([i], ground)) return { ok: false, reason: 'That would block every route' };
    return { ok: true };
  }

  build(type, c, r) {
    const chk = this.checkPlace(type, c, r);
    if (!chk.ok) return chk;
    const def = TOWERS[type];
    const t = {
      id: nextId++, type, c, r, x: c + 0.5, y: r + 0.5, level: 0,
      spent: def.levels[0].cost, cooldown: 0, angle: -Math.PI / 2, upgrading: null,
      targeting: 'first', kills: 0,
    };
    this.credits -= t.spent;
    this.towers.push(t);
    this.grid.cells[this.grid.idx(c, r)] = TOWER;
    this.repath();
    this.emit('change');
    return { ok: true, tower: t };
  }

  upgradeCost(t) {
    const lv = TOWERS[t.type].levels;
    return t.level + 1 < lv.length ? lv[t.level + 1].cost : null;
  }

  upgrade(t) {
    const cost = this.upgradeCost(t);
    if (cost == null || t.upgrading) return { ok: false, reason: 'Already at full power' };
    if (this.credits < cost) return { ok: false, reason: 'Not enough credits' };
    this.credits -= cost;
    t.spent += cost;
    const time = UPGRADE_TIME[t.level + 1];
    t.upgrading = { t: time, total: time };
    this.emit('change');
    return { ok: true };
  }

  // Full refund until the first wave starts, so the opening maze can be reworked freely.
  sellValue(t) { return this.started ? Math.floor(t.spent * SELL_RATE) : t.spent; }

  sell(t) {
    this.credits += this.sellValue(t);
    this.towers = this.towers.filter((x) => x !== t);
    this.grid.cells[this.grid.idx(t.c, t.r)] = FREE;
    this.repath();
    this.emit('change');
  }

  repath() {
    this.grid.recompute();
    for (const cr of this.creeps) if (!cr.air) cr.next = -2;
  }

  // ---- waves ----

  callWave() {
    if (this.state !== 'playing' || this.wave >= this.maxWaves) return 0;
    let bonus = 0;
    if (this.started && !this.mode.noEarlyBonus) {
      bonus = Math.floor((this.timer / this.waveTimer) * (3 + this.wave * 0.5));
      this.credits += bonus;
    }
    this.started = true;
    this.launchWave();
    return bonus;
  }

  launchWave() {
    this.wave++;
    const spec = waveSpec(this.mode, this.wave);
    this.spawners.push({ spec, left: spec.count, t: 0, n: 0 });
    if (spec.escort) this.spawners.push({ spec: spec.escort, left: spec.escort.count, t: 2, n: 1 });
    this.timer = this.wave < this.maxWaves ? this.waveTimer : 0;
    this.emit('wave', spec);
  }

  spawn(spec, n, gen = 0, from = null) {
    const g = this.grid;
    const group = from ? from.group : n % g.groups.length;
    const side = g.groups[group].side;
    const lane = g.groups[group].entry;
    let x, y;
    if (from) {
      x = from.x + (this.rng() - 0.5) * 0.5;
      y = from.y + (this.rng() - 0.5) * 0.5;
    } else {
      const cell = lane[Math.floor(this.rng() * lane.length)];
      const jitter = (this.rng() - 0.5) * 0.5;
      if (side === 'left') { x = -0.5; y = Math.floor(cell / g.cols) + 0.5 + jitter; } else { x = (cell % g.cols) + 0.5 + jitter; y = -0.5; }
    }
    const scale = Math.pow(0.45, gen);
    const cr = {
      id: nextId++, spec, type: spec.type, group, gen,
      x, y, hp: spec.hp * scale, maxHp: spec.hp * scale,
      speed: spec.speed * (gen ? 1.15 : 1), air: spec.air, resistant: spec.resistant,
      reward: spec.reward * (gen ? 0.5 : 1),
      radius: (spec.boss ? 0.42 : spec.type === 'cluster' ? 0.2 : 0.28) * (gen ? 0.8 ** gen : 1),
      slow: 1, slowT: 0, stunT: 0, dot: 0, dotT: 0, next: -2, tx: 0, ty: 0, leaving: false,
      left: 0, wobble: this.rng() * 6.28, hitT: 0,
    };
    if (cr.air) {
      if (side === 'left') { cr.tx = g.cols + 0.6; cr.ty = y; } else { cr.tx = x; cr.ty = g.rows + 0.6; }
    }
    this.creeps.push(cr);
    return cr;
  }

  // ---- simulation ----

  step(dt) {
    if (this.state !== 'playing') return;
    this.time += dt;
    if (this.started && this.wave < this.maxWaves) {
      this.timer -= dt;
      if (this.timer <= 0) this.launchWave();
    }
    for (const sp of this.spawners) {
      sp.t -= dt;
      while (sp.left > 0 && sp.t <= 0) {
        this.spawn(sp.spec, sp.n++);
        sp.left--;
        sp.t += sp.spec.interval * (0.85 + this.rng() * 0.3);
      }
    }
    this.spawners = this.spawners.filter((sp) => sp.left > 0);

    for (const cr of this.creeps) this.updateCreep(cr, dt);
    for (const t of this.towers) this.updateTower(t, dt);
    for (const s of this.shots) this.updateShot(s, dt);
    this.creeps = this.creeps.filter((c) => c.hp > 0 && !c.gone);
    this.shots = this.shots.filter((s) => !s.done);
    for (const f of this.fx) f.t += dt;
    this.fx = this.fx.filter((f) => f.t < f.life);

    if (this.lives <= 0) {
      this.lives = 0;
      this.state = 'lost';
      this.emit('end', 'lost');
    } else if (this.wave >= this.maxWaves && !this.spawners.length && !this.creeps.length) {
      this.state = 'won';
      this.emit('end', 'won');
    }
  }

  updateCreep(cr, dt) {
    if (cr.dotT > 0) {
      cr.dotT -= dt;
      this.damage(cr, cr.dot * dt, null);
      if (cr.hp <= 0) return;
    }
    if (cr.hitT > 0) cr.hitT -= dt;
    if (cr.slowT > 0) { cr.slowT -= dt; if (cr.slowT <= 0) cr.slow = 1; }
    if (cr.stunT > 0) { cr.stunT -= dt; return; }
    let move = cr.speed * cr.slow * dt;
    const g = this.grid;
    if (cr.air) {
      const dx = cr.tx - cr.x, dy = cr.ty - cr.y, d = Math.hypot(dx, dy);
      cr.left = d;
      if (d <= move) return this.leak(cr);
      cr.x += (dx / d) * move; cr.y += (dy / d) * move;
      return;
    }
    const grp = g.groups[cr.group];
    for (let guard = 0; move > 1e-6 && guard < 8; guard++) {
      if (cr.next === -2) this.pickNext(cr, grp);
      if (cr.next === -1) return; // stuck (should not happen)
      const dx = cr.tx - cr.x, dy = cr.ty - cr.y, d = Math.hypot(dx, dy);
      if (d <= move) {
        cr.x = cr.tx; cr.y = cr.ty; move -= d;
        if (cr.leaving) return this.leak(cr);
        cr.next = -2;
      } else {
        cr.x += (dx / d) * move; cr.y += (dy / d) * move; move = 0;
      }
    }
    const c = Math.floor(cr.x), r = Math.floor(cr.y);
    cr.left = g.inside(c, r) ? grp.dist[g.idx(c, r)] + 0.5 : 99;
  }

  pickNext(cr, grp) {
    const g = this.grid;
    const c = Math.floor(cr.x), r = Math.floor(cr.y);
    cr.leaving = false;
    if (!g.inside(c, r)) {
      // Still outside the grid: walk straight into the lane.
      if (grp.side === 'left') { cr.tx = 0.5; cr.ty = cr.y; cr.next = g.idx(0, Math.min(g.rows - 1, Math.max(0, r))); } else { cr.tx = cr.x; cr.ty = 0.5; cr.next = g.idx(Math.min(g.cols - 1, Math.max(0, c)), 0); }
      return;
    }
    const i = g.idx(c, r);
    if (grp.dist[i] === 0) {
      cr.leaving = true;
      cr.next = i;
      if (grp.side === 'left') { cr.tx = g.cols + 0.6; cr.ty = r + 0.5; } else { cr.tx = c + 0.5; cr.ty = g.rows + 0.6; }
      return;
    }
    const n = g.nextStep(grp, c, r);
    if (n < 0) {
      // Between cells after a re-path: head back to the centre of this cell.
      if (Math.hypot(cr.x - c - 0.5, cr.y - r - 0.5) > 0.01) { cr.next = i; cr.tx = c + 0.5; cr.ty = r + 0.5; return; }
      cr.next = -1;
      return;
    }
    cr.next = n;
    cr.tx = (n % g.cols) + 0.5;
    cr.ty = Math.floor(n / g.cols) + 0.5;
  }

  leak(cr) {
    cr.gone = true;
    this.lives -= 1;
    this.leaks++;
    this.emit('leak', cr);
  }

  damage(cr, amount, tower) {
    if (cr.hp <= 0) return;
    cr.hp -= amount;
    if (amount > 1) cr.hitT = 0.08;
    if (cr.hp > 0) return;
    this.kills++;
    if (tower) tower.kills++;
    this.credits += cr.reward;
    this.fx.push({ kind: 'pop', x: cr.x, y: cr.y, color: CREEPS[cr.type].color, r: cr.radius, t: 0, life: 0.45, air: cr.air });
    if (cr.spec.splits && cr.gen < cr.spec.gens) {
      for (let k = 0; k < cr.spec.splits; k++) {
        const child = this.spawn(cr.spec, 0, cr.gen + 1, cr);
        child.next = -2;
      }
    }
  }

  inRange(t, cr, range) {
    const dx = cr.x - t.x, dy = cr.y - t.y;
    return dx * dx + dy * dy <= range * range;
  }

  findTargets(t, def, stats, n) {
    const list = [];
    for (const cr of this.creeps) {
      if (cr.hp <= 0 || cr.gone) continue;
      if (cr.air ? !def.air : !def.ground) continue;
      if (cr.x < -0.2 || cr.y < -0.2) continue;
      if (this.inRange(t, cr, stats.range)) list.push(cr);
    }
    const key = {
      first: (c) => c.left,
      strong: (c) => -c.hp,
      near: (c) => (c.x - t.x) ** 2 + (c.y - t.y) ** 2,
    }[t.targeting];
    list.sort((a, b) => key(a) - key(b));
    return n === Infinity ? list : list.slice(0, n);
  }

  updateTower(t, dt) {
    if (t.upgrading) {
      t.upgrading.t -= dt;
      if (t.upgrading.t <= 0) { t.upgrading = null; t.level++; this.emit('change'); }
      return;
    }
    t.cooldown = Math.max(0, t.cooldown - dt);
    if (t.flash > 0) t.flash -= dt;
    if (t.cooldown > 0) return;
    const def = TOWERS[t.type];
    const s = def.levels[t.level];
    const fire = () => { t.cooldown = 1 / s.rate; t.flash = 0.08; };

    switch (def.shot) {
      case 'quake': {
        const hits = this.findTargets(t, def, s, Infinity);
        if (!hits.length) return;
        for (const cr of hits) {
          this.damage(cr, s.dmg, t);
          if (!cr.resistant && cr.hp > 0 && this.rng() < s.stun) cr.stunT = Math.max(cr.stunT, cr.spec.boss ? s.stunTime / 2 : s.stunTime);
        }
        this.fx.push({ kind: 'ring', x: t.x, y: t.y, r: s.range, color: def.color, t: 0, life: 0.35 });
        return fire();
      }
      case 'beam': {
        const hits = this.findTargets(t, def, s, s.aoe ? Infinity : 1);
        if (!hits.length) return;
        for (const cr of hits) {
          const f = cr.resistant ? 1 - (1 - s.slow) * 0.25 : s.slow;
          cr.slow = cr.slowT > 0 ? Math.min(cr.slow, f) : f;
          cr.slowT = Math.max(cr.slowT, s.slowTime);
          this.damage(cr, s.dmg, t);
          this.fx.push({ kind: 'beam', x: t.x, y: t.y, x2: cr.x, y2: cr.y, color: def.color, t: 0, life: 0.15 });
        }
        t.angle = Math.atan2(hits[0].y - t.y, hits[0].x - t.x);
        if (s.aoe) this.fx.push({ kind: 'ring', x: t.x, y: t.y, r: s.range, color: def.color, t: 0, life: 0.5 });
        return fire();
      }
      default: {
        const n = s.multi || 1;
        const targets = this.findTargets(t, def, s, n);
        if (!targets.length) return;
        t.angle = Math.atan2(targets[0].y - t.y, targets[0].x - t.x);
        if (s.rail) {
          const cr = targets[0];
          this.damage(cr, s.dmg, t);
          this.fx.push({ kind: 'rail', x: t.x, y: t.y, x2: cr.x, y2: cr.y, color: def.color, t: 0, life: 0.25 });
          return fire();
        }
        const shells = s.shells || 1;
        for (let k = 0; k < shells; k++) {
          for (const cr of targets) {
            this.shots.push({
              kind: def.shot, tower: t, target: cr, x: t.x, y: t.y,
              tx: cr.x + (k ? (this.rng() - 0.5) * 0.9 : 0), ty: cr.y + (k ? (this.rng() - 0.5) * 0.9 : 0),
              offset: k > 0,
              speed: { bolt: 14, shell: 7, missile: 9 }[def.shot], dmg: s.dmg, splash: s.splash || 0,
              dot: s.dot || 0, color: def.color, delay: k * 0.12,
            });
          }
        }
        return fire();
      }
    }
  }

  updateShot(s, dt) {
    if (s.delay > 0) { s.delay -= dt; return; }
    const alive = s.target.hp > 0 && !s.target.gone;
    if (alive && !s.offset) { s.tx = s.target.x; s.ty = s.target.y; }
    const dx = s.tx - s.x, dy = s.ty - s.y, d = Math.hypot(dx, dy);
    const move = s.speed * dt;
    if (d > move) { s.x += (dx / d) * move; s.y += (dy / d) * move; return; }
    s.x = s.tx; s.y = s.ty; s.done = true;
    if (s.splash) {
      for (const cr of this.creeps) {
        if (cr.air || cr.hp <= 0) continue;
        const dd = Math.hypot(cr.x - s.x, cr.y - s.y);
        if (dd <= s.splash) this.damage(cr, s.dmg * (dd < s.splash * 0.4 ? 1 : 0.6), s.tower);
      }
      this.fx.push({ kind: 'boom', x: s.x, y: s.y, r: s.splash, color: s.color, t: 0, life: 0.35 });
      return;
    }
    if (!alive) return;
    this.damage(s.target, s.dmg, s.tower);
    if (s.dot && s.target.hp > 0) { s.target.dot = s.target.dotT > 0 ? Math.max(s.target.dot, s.dot) : s.dot; s.target.dotT = 3; }
    this.fx.push({ kind: 'spark', x: s.x, y: s.y, color: s.color, t: 0, life: 0.15 });
  }
}
