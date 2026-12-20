// Sector grid and ground pathing (8-way Dijkstra from the exits, no corner cutting).

export const FREE = 0, TOWER = 1, ROCK = 2;
export const NORMAL = 0, ENTRY = 1, EXIT = 2;
const SQRT2 = Math.SQRT2;
const BAND = 4;

export class Grid {
  constructor(cols, rows, entries) {
    this.cols = cols;
    this.rows = rows;
    this.cells = new Uint8Array(cols * rows);
    this.zone = new Uint8Array(cols * rows);
    this.groups = [];
    for (const side of entries) {
      const g = { side, entry: [], exit: [], dist: null };
      if (side === 'left') {
        const r0 = Math.floor((rows - BAND) / 2);
        for (let r = r0; r < r0 + BAND; r++) { g.entry.push(this.idx(0, r)); g.exit.push(this.idx(cols - 1, r)); }
      } else {
        const c0 = Math.floor((cols - BAND) / 2);
        for (let c = c0; c < c0 + BAND; c++) { g.entry.push(this.idx(c, 0)); g.exit.push(this.idx(c, rows - 1)); }
      }
      for (const i of g.entry) this.zone[i] = ENTRY;
      for (const i of g.exit) this.zone[i] = EXIT;
      this.groups.push(g);
    }
    this.recompute();
  }

  idx(c, r) { return r * this.cols + c; }
  inside(c, r) { return c >= 0 && r >= 0 && c < this.cols && r < this.rows; }
  passable(c, r) { return this.inside(c, r) && this.cells[this.idx(c, r)] === FREE; }

  recompute() {
    for (const g of this.groups) g.dist = this.distances(g.exit);
    this.paths = this.groups.map((g) => this.tracePath(g));
  }

  distances(sources) {
    const { cols, rows, cells } = this;
    const dist = new Float64Array(cols * rows).fill(Infinity);
    const heap = new MinHeap();
    for (const s of sources) if (cells[s] === FREE) { dist[s] = 0; heap.push(0, s); }
    while (heap.size) {
      const [d, i] = heap.pop();
      if (d > dist[i]) continue;
      const c = i % cols, r = (i / cols) | 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (!dc && !dr) continue;
          const nc = c + dc, nr = r + dr;
          if (!this.passable(nc, nr)) continue;
          if (dc && dr && (!this.passable(c + dc, r) || !this.passable(c, r + dr))) continue;
          const nd = d + (dc && dr ? SQRT2 : 1);
          const ni = nr * cols + nc;
          if (nd < dist[ni]) { dist[ni] = nd; heap.push(nd, ni); }
        }
      }
    }
    return dist;
  }

  // Best neighbour (cell index) to step to from (c, r) for a group, or -1.
  nextStep(g, c, r) {
    let best = -1, bestD = g.dist[this.idx(c, r)];
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dc && !dr) continue;
        const nc = c + dc, nr = r + dr;
        if (!this.passable(nc, nr)) continue;
        if (dc && dr && (!this.passable(c + dc, r) || !this.passable(c, r + dr))) continue;
        const ni = this.idx(nc, nr);
        const d = g.dist[ni] + (dc && dr ? SQRT2 : 1) * 0.001;
        if (d < bestD) { bestD = d; best = ni; }
      }
    }
    return best;
  }

  // Cell-centre polyline from the middle of the entry band to an exit (for the path preview).
  tracePath(g) {
    let i = g.entry[Math.floor(g.entry.length / 2) - 1];
    const pts = [];
    if (!isFinite(g.dist[i])) return pts;
    for (let guard = 0; guard < this.cols * this.rows; guard++) {
      const c = i % this.cols, r = (i / this.cols) | 0;
      pts.push([c + 0.5, r + 0.5]);
      if (g.dist[i] === 0) break;
      i = this.nextStep(g, c, r);
      if (i < 0) break;
    }
    return pts;
  }

  // Would blocking these extra cells keep every group's entry connected to its exit,
  // and every listed ground position able to reach its exit?
  stillPassable(extra, creeps) {
    const saved = extra.map((i) => this.cells[i]);
    for (const i of extra) this.cells[i] = TOWER;
    let ok = true;
    const dists = this.groups.map((g) => this.distances(g.exit));
    for (let k = 0; ok && k < this.groups.length; k++) {
      if (!this.groups[k].entry.some((i) => isFinite(dists[k][i]))) ok = false;
    }
    if (ok && creeps) {
      for (const cr of creeps) {
        const c = Math.floor(cr.x), r = Math.floor(cr.y);
        if (!this.inside(c, r)) continue;
        if (!isFinite(dists[cr.group][this.idx(c, r)])) { ok = false; break; }
      }
    }
    extra.forEach((i, k) => { this.cells[i] = saved[k]; });
    return ok;
  }
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const { k, v } = this;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const { k, v } = this;
    const top = [k[0], v[0]];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      const n = k.length;
      for (;;) {
        let m = i * 2 + 1;
        if (m >= n) break;
        if (m + 1 < n && k[m + 1] < k[m]) m++;
        if (k[m] >= lk) break;
        k[i] = k[m]; v[i] = v[m]; i = m;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}
