// Test player: builds a maze in plan order, then greedily buys the best damage-per-credit
// upgrade or platform swap, keeping a share of spending for anti-air. Used by balance.mjs.
export function makeBrain(g, TOWERS, opts = {}) {
  const m = g.mode, cols = g.grid.cols, rows = g.grid.rows;
  const plan = opts.plan ? [...opts.plan] : [];
  if (!opts.plan) for (let c = 2, k = 0; c < cols - 2; c += 2, k++) for (let r = 0; r < rows; r++) {
    if (k % 2 === 0 && r < 2) continue; if (k % 2 && r > rows - 3) continue; plan.push([c, r]);
  }
  let pi = 0, t = 0, wantAir = false, airSpent = 0, allSpent = 0;
  const cov = new Map();
  const coverage = (x, y, range) => { const key = x + ',' + y + ',' + range; if (cov.has(key)) return cov.get(key); let n = 0; for (const p of g.grid.paths) for (const [a, b] of p) if ((a - x) ** 2 + (b - y) ** 2 <= range * range) n++; cov.set(key, n); return n; };
  const airCov = (x, y, range) => { let n = 0; for (const grp of g.grid.groups) { const e = grp.entry[1]; for (let k = 0; k < (grp.side === 'left' ? cols : rows); k++) { const a = grp.side === 'left' ? k + 0.5 : (e % cols) + 0.5, b = grp.side === 'left' ? Math.floor(e / cols) + 0.5 : k + 0.5; if ((a - x) ** 2 + (b - y) ** 2 <= range * range) n++; } } return n; };
  // Ground damage per second reaching each path cell from non-slowing platforms (rebuilt every tick).
  let dcell = null;
  const pathCells = () => g.grid.paths.flat();
  const rawDps = (s, d) => { let v = s.dmg * s.rate * (s.multi || 1) * (s.shells || 1); if (s.splash) v *= 1.8; if (d.shot === 'quake') v *= 2; return v; };
  function buildDcell() {
    dcell = pathCells().map(([a, b]) => {
      let sum = 0;
      for (const tw of g.towers) { const d = TOWERS[tw.type]; if (!d.ground || tw.type === 'cryo' || tw.upgrading) continue; const s = d.levels[tw.level]; if ((a - tw.x) ** 2 + (b - tw.y) ** 2 <= s.range * s.range) sum += rawDps(s, d); }
      return [a, b, sum];
    });
  }
  const value = (type, lvl, x, y) => {
    const d = TOWERS[type], s = d.levels[lvl];
    if (type === 'cryo' && opts.cryo && !wantAir) {
      const frac = s.aoe ? 1 : 0.6, mult = (1 / s.slow - 1) * frac;
      let sum = 0; for (const [a, b, v] of dcell) if ((a - x) ** 2 + (b - y) ** 2 <= s.range * s.range) sum += v;
      return mult * sum * 0.5;
    }
    let dps = s.dmg * s.rate * (s.multi || 1) * (s.shells || 1);
    if (s.splash) dps *= 1.8; if (d.shot === 'quake') dps *= 2; if (s.slow) dps *= 2; if (s.dot) dps += s.dot;
    const gv = d.ground ? dps * coverage(x, y, s.range) : 0;
    const av = d.air ? dps * airCov(x, y, s.range) : 0;
    return wantAir ? av : gv;
  };
  function tick() {
    // Optional: call the next wave early whenever the field is clear (more bonus credits).
    if (opts.early && g.started && !g.creeps.length && !g.spawners.length && g.timer > (opts.early.min ?? 4) && g.wave < (opts.early.until ?? 99)) g.callWave();
    let built = false;
    while (pi < plan.length) {
      const [c, r] = plan[pi]; if (g.credits < 5) break;
      const res = g.build('emitter', c, r);
      if (res.ok) built = true;
      if (res.ok || res.reason !== 'An enemy is in the way') pi++; else break;
    }
    if (built) cov.clear();
    if (pi < plan.length && g.credits < (opts.reserve ?? 60)) return;
    wantAir = g.wave >= 5 && airSpent < allSpent * (opts.air ?? (m.escortFrom && g.wave >= m.escortFrom - 2 ? 0.35 : 0.22));
    buildDcell();
    let best = null;
    for (const tw of g.towers) {
      if (tw.upgrading) continue;
      const c = g.upgradeCost(tw);
      if (c != null) { const gain = value(tw.type, tw.level + 1, tw.x, tw.y) - value(tw.type, tw.level, tw.x, tw.y); const sc = gain / c; if (!best || sc > best.sc) best = { sc, act: () => g.upgrade(tw), cost: c, air: TOWERS[tw.type].air }; }
      if (tw.level === 0 && tw.type === 'emitter') for (const ty of (opts.types || g.allowed)) {
        if (ty === 'emitter') continue; const c2 = TOWERS[ty].levels[0].cost - g.sellValue(tw);
        const gain = value(ty, 0, tw.x, tw.y) - value('emitter', 0, tw.x, tw.y); const sc = gain / c2 * 0.9;
        if (!best || sc > best.sc) best = { sc, cost: c2, air: TOWERS[ty].air, act: () => { const { c, r } = tw; g.sell(tw); g.build(ty, c, r); } };
      }
    }
    if (best && g.credits >= best.cost) { best.act(); allSpent += best.cost; if (wantAir) airSpent += best.cost; }
  }
  return { tick };
}
