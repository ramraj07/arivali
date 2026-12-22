// Headless balance check: plays whole games with the test player.
// Usage: node sector-defense/test/balance.mjs [mode ...]   (default: easy standard hard)
// Prints wins out of 8 (4 seeds x 14x18 and 14x19 grids): W<integrity left> or L@<wave lost>.
import { Game } from '../js/game.js';
import { MODES, TOWERS } from '../js/data.js';
import { makeBrain } from './brain.js';
import { oneEntryMaze, searchedMaze, CORE_LAYOUT } from './mazes.js';

function play(mode, seed, rows = 19) {
  let s = seed;
  const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const g = new Game(mode, 14, rows, rng);
  const plan = mode.entries.length > 1 ? searchedMaze(14, rows) : oneEntryMaze(14, rows);
  const brain = makeBrain(g, TOWERS, { plan });
  g.started = true;
  g.launchWave();
  for (let t = 0; g.state === 'playing' && t < 180000; t++) {
    g.step(1 / 30);
    if (t % 10 === 9) brain.tick();
  }
  return g;
}

// Scripted core strategy (Ramraj's layout): build the ring from the centre out, adding core platforms
// as it grows, then upgrade launchers and cryo arrays in step, keeping the Flak Lancer ahead of the air.
function playCore(mode, seed) {
  let s = seed;
  const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const g = new Game(mode, 14, 18, rng);
  const plan = [];
  let ci = 0;
  const walls = [...CORE_LAYOUT.walls].sort((a, b) => Math.hypot(a[0] - 6.5, a[1] - 7) - Math.hypot(b[0] - 6.5, b[1] - 7));
  walls.forEach((w, k) => { plan.push(['emitter', ...w]); if (k >= 8 && k % 6 === 0 && ci < CORE_LAYOUT.core.length) plan.push(CORE_LAYOUT.core[ci++]); });
  while (ci < CORE_LAYOUT.core.length) plan.push(CORE_LAYOUT.core[ci++]);
  let pi = 0;
  g.started = true;
  g.launchWave();
  const maxLevel = (type) => Math.max(0, ...g.towers.filter((x) => x.type === type).map((x) => x.level));
  for (let t = 0; g.state === 'playing' && t < 180000; t++) {
    g.step(1 / 30);
    if (t % 10) continue;
    while (pi < plan.length) {
      const [ty, c, r] = plan[pi];
      if (g.credits < TOWERS[ty].levels[0].cost) break;
      const res = g.build(ty, c, r);
      if (res.ok || res.reason !== 'An enemy is in the way') pi++; else break;
    }
    if (pi < plan.length) continue;
    const core = g.towers.filter((x) => x.type !== 'emitter' && g.upgradeCost(x) != null && !x.upgrading).sort((a, b) => b.level - a.level);
    const want = maxLevel('cryo') < maxLevel('launcher') ? 'cryo' : 'launcher';
    core.sort((a, b) => (b.type === want) - (a.type === want));
    const sp = g.towers.find((x) => x.type === 'specialist');
    if (g.wave >= 9 && sp && !sp.upgrading && sp.level < Math.min(4, Math.floor(g.wave / 9))) core.unshift(sp);
    if (core[0] && g.credits >= g.upgradeCost(core[0])) g.upgrade(core[0]);
  }
  return g;
}

const ids = process.argv.slice(2);
for (const id of ids.length ? ids : ['easy', 'standard', 'hard']) {
  const mode = MODES.find((m) => m.id === id);
  const runs = [1, 2, 3, 4].flatMap((seed) => [18, 19].map((rows) => play(mode, seed, rows)));
  const wins = runs.filter((g) => g.state === 'won').length;
  const fmt = (gs) => gs.map((g) => (g.state === 'won' ? `W${g.lives}` : `L@${g.wave}`)).join(' ');
  console.log(`${id.padEnd(10)} won ${wins}/${runs.length}:`, fmt(runs));
  if (mode.entries.length > 1) {
    const core = [1, 2, 3, 4, 5, 6].map((seed) => playCore(mode, seed));
    console.log(`${''.padEnd(10)} core layout won ${core.filter((g) => g.state === 'won').length}/6:`, fmt(core));
  }
}
