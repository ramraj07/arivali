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
