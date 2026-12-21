// Headless balance check: plays whole games with the test player.
// Usage: node sector-defense/test/balance.mjs [mode ...]   (default: easy standard hard)
import { Game } from '../js/game.js';
import { MODES, TOWERS } from '../js/data.js';
import { makeBrain } from './brain.js';
import { oneEntryMaze, twoEntryMaze } from './mazes.js';

function play(mode, seed, rows = 19) {
  let s = seed;
  const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const g = new Game(mode, 14, rows, rng);
  const plan = mode.entries.length > 1 ? twoEntryMaze(14, rows) : oneEntryMaze(14, rows);
  const brain = makeBrain(g, TOWERS, { plan });
  g.started = true;
  g.launchWave();
  for (let t = 0; g.state === 'playing' && t < 180000; t++) {
    g.step(1 / 30);
    if (t % 10 === 9) brain.tick();
  }
  return g;
}

const ids = process.argv.slice(2);
for (const id of ids.length ? ids : ['easy', 'standard', 'hard']) {
  const mode = MODES.find((m) => m.id === id);
  const runs = [1, 2, 3].map((seed) => play(mode, seed));
  console.log(id.padEnd(10), runs.map((g) => `${g.state} wave ${g.wave} integrity ${g.lives}`).join(' | '));
}
