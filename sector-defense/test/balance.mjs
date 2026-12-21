// Headless balance check: plays whole games with the test player.
// Usage: node sector-defense/test/balance.mjs [mode ...]   (default: easy standard hard)
// Prints wins out of 8 (4 seeds x 14x18 and 14x19 grids): W<integrity left> or L@<wave lost>.
import { Game } from '../js/game.js';
import { MODES, TOWERS } from '../js/data.js';
import { makeBrain } from './brain.js';
import { oneEntryMaze, searchedMaze } from './mazes.js';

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

const ids = process.argv.slice(2);
for (const id of ids.length ? ids : ['easy', 'standard', 'hard']) {
  const mode = MODES.find((m) => m.id === id);
  const runs = [1, 2, 3, 4].flatMap((seed) => [18, 19].map((rows) => play(mode, seed, rows)));
  const wins = runs.filter((g) => g.state === 'won').length;
  console.log(`${id.padEnd(10)} won ${wins}/${runs.length}:`, runs.map((g) => (g.state === 'won' ? `W${g.lives}` : `L@${g.wave}`)).join(' '));
}
