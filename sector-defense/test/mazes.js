// Build orders for the test player. A cell list is placed as Basic Emitters in order.

// One entry: vertical walls on even columns, gaps alternating bottom/top (snake of ~88 squares on 14x19).
export function oneEntryMaze(cols = 14, rows = 19) {
  const plan = [];
  for (let c = 2, k = 0; c < cols - 2; c += 2, k++) for (let r = 0; r < rows; r++) {
    if (k % 2 === 0 && r < 2) continue;
    if (k % 2 && r > rows - 3) continue;
    plan.push([c, r]);
  }
  return plan;
}

// Two entries, found by hill-climbing wall layouts (90 walls on 14x19, 85 on 14x18) to maximise both
// route lengths (about 137/65 and 114/88 squares; diagonal walls work because enemies can't cut
// corners), then ordered so the walls that add the most length are built first.
const SEARCHED = {
  19: [[3, 10], [3, 9], [3, 8], [4, 7], [3, 11], [3, 6], [4, 12], [2, 5], [4, 13], [7, 3], [8, 2], [6, 2], [5, 2], [4, 3], [9, 1], [3, 4], [4, 14], [5, 15], [4, 16], [3, 17], [10, 1], [11, 1], [3, 18], [13, 6], [12, 7], [12, 2], [11, 7], [10, 7], [9, 6], [8, 5], [12, 3], [12, 4], [11, 5], [9, 4], [10, 3], [9, 8], [8, 9], [9, 10], [10, 11], [11, 12], [10, 13], [9, 14], [10, 15], [9, 16], [8, 17], [7, 15], [6, 15], [8, 13], [7, 13], [6, 13], [5, 11], [6, 11], [7, 11], [7, 9], [6, 9], [5, 9], [5, 7], [6, 7], [7, 7], [7, 5], [6, 5], [5, 5], [0, 6], [1, 7], [1, 8], [1, 9], [1, 10], [1, 11], [1, 12], [2, 13], [7, 17], [6, 17], [13, 11], [12, 10], [11, 9], [2, 14], [2, 15], [1, 16], [11, 16], [12, 17], [10, 18], [1, 17], [13, 15], [12, 14], [0, 14], [2, 3], [1, 2], [3, 1], [3, 0], [1, 1]],
  18: [[4, 10], [4, 9], [4, 8], [4, 7], [5, 11], [3, 6], [4, 12], [2, 5], [3, 13], [3, 4], [8, 3], [7, 3], [6, 3], [5, 2], [9, 3], [4, 3], [10, 2], [4, 14], [5, 15], [4, 16], [11, 1], [3, 17], [12, 3], [13, 4], [11, 4], [10, 5], [9, 6], [10, 7], [9, 8], [8, 9], [9, 10], [9, 11], [9, 12], [8, 13], [7, 14], [6, 16], [7, 16], [8, 16], [9, 15], [10, 15], [11, 15], [12, 14], [12, 13], [12, 12], [11, 11], [10, 13], [9, 0], [8, 1], [6, 13], [6, 11], [7, 11], [11, 10], [11, 9], [12, 8], [12, 7], [7, 9], [6, 9], [8, 5], [5, 7], [6, 7], [7, 7], [12, 6], [7, 5], [6, 5], [5, 5], [12, 1], [0, 6], [1, 7], [2, 8], [2, 9], [1, 10], [2, 11], [1, 12], [1, 13], [1, 14], [2, 15], [1, 16], [12, 16], [10, 17], [2, 3], [1, 2], [6, 1], [4, 0], [3, 1], [1, 1]],
};
export function searchedMaze(cols = 14, rows = 19) {
  return cols === 14 && SEARCHED[rows] ? SEARCHED[rows] : twoEntryMaze(cols, rows);
}

// Two entries (left + top) on the 14-wide portrait grid: a central shaft with a zigzag for the
// top route, and outer serpentine walls the left route has to wind through.
export function twoEntryMaze(cols = 14, rows = 19) {
  const walls = [];
  const add = (c, r) => walls.push([c, r]);
  for (let r = 3, k = 0; r <= rows - 4; r += 2, k++) for (let c = 5; c <= 8; c++) if (c !== (k % 2 ? 5 : 8)) add(c, r);
  for (let r = 2; r < rows; r++) { add(4, r); add(9, r); }
  for (let r = 0; r < rows - 2; r++) { add(2, r); add(11, r); }
  return walls;
}

// Ramraj's Hard-winning layout (14x18, read off his screenshot): a ring of Basic Emitters around a
// core of four Barrage Platforms, five Cryo Arrays and one Flak Lancer.
export const CORE_LAYOUT = {
  walls: [[9,0],[4,1],[5,1],[6,1],[7,1],[8,1],[11,1],[12,1],[3,2],[4,2],[10,2],[5,3],[8,3],[9,3],[12,3],[13,3],
    [2,4],[3,4],[9,4],[2,5],[10,5],[11,5],[12,5],[1,6],[11,6],[1,7],[3,7],[11,7],[1,8],[4,8],[9,8],[11,8],
    [1,9],[2,9],[9,9],[11,9],[1,10],[3,10],[7,10],[8,10],[11,10],[0,11],[4,11],[10,11],[5,12],[6,12],[7,12],[8,12],[9,12]],
  core: [['launcher',6,4],['cryo',7,5],['launcher',4,5],['cryo',5,6],['cryo',8,6],['launcher',6,7],['cryo',9,7],['cryo',7,8],['specialist',5,9],['launcher',6,10]],
};
