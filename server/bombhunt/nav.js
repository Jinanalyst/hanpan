// Finding the way through Velos City for the bomb hunt bots.
//
// Two layers: far away, the bot follows the arterial roads (a grid of crossings every 160 m); near the goal it
// walks a 1 m grid of the chunk (plus a 10 m margin, so the roads around the chunk are on it) found with A*.
// Roofs and tunnels are reached through their doors (lift doors, tunnel kiosks): a path can hold a
// { door } step, and the bot uses the door when it stands at it. On a roof or in a tunnel the bot walks straight.
import { WORLD, chunkData, chunkOf, collisionFor, heightAt, roadAt, mountainness } from '../../public/shared/velos/world.js';
import { findBox } from '../../public/shared/physics.js';
import { inArena } from '../../public/shared/bombhunt.js';

const C = WORLD.chunk, H = WORLD.half, M = 10, N = C + 2 * M;
const grids = new Map();

// 1 = a person cannot stand in this cell. Mountain cells also keep their height, for the slope test.
export function gridOf(cx, cz) {
  const k = cx * 64 + cz;
  let g = grids.get(k);
  if (g) return g;
  const c = chunkData(cx, cz), ox = c.x0 - M, oz = c.z0 - M, block = new Uint8Array(N * N);
  const hilly = [-1, 0, 1].some(i => [-1, 0, 1].some(j => chunkData(cx + i, cz + j)?.district === 'mountains'));
  const hgt = hilly ? new Float32Array(N * N) : null;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = ox + i + 0.5, z = oz + j + 0.5, n = i * N + j;
    if (!inArena(x, z, 1) || z > WORLD.shore - 1) { block[n] = 1; continue; }
    const gy = heightAt(x, z);
    if (hgt) hgt[n] = gy;
    const list = collisionFor(chunkOf(x), chunkOf(z));
    if (findBox(list, x, z, 0.5, b => x + 0.42 > b.min[0] && x - 0.42 < b.max[0] && z + 0.42 > b.min[2] && z - 0.42 < b.max[2] && b.max[1] > gy + 0.45 && b.min[1] < gy + 1.75)) block[n] = 1;
  }
  g = { cx, cz, ox, oz, block, hgt };
  grids.set(k, g);
  return g;
}
const cellOf = (g, x, z) => [Math.floor(x - g.ox), Math.floor(z - g.oz)];
const inside = (i, j) => i >= 0 && j >= 0 && i < N && j < N;
const free = (g, i, j) => inside(i, j) && !g.block[i * N + j];
const climb = (g, a, b) => !g.hgt || Math.abs(g.hgt[a] - g.hgt[b]) < 0.9;
// the free cell nearest to (x, z), within r cells
function nearFree(g, x, z, r = 3) {
  const [i0, j0] = cellOf(g, x, z);
  let best = null, bd = Infinity;
  for (let i = i0 - r; i <= i0 + r; i++) for (let j = j0 - r; j <= j0 + r; j++) {
    if (!free(g, i, j)) continue;
    const d = Math.hypot(g.ox + i + 0.5 - x, g.oz + j + 0.5 - z);
    if (d < bd) { bd = d; best = [i, j]; }
  }
  return best;
}

// A* on one grid. -> [[x, z], ...] from a to b (straightened), or null
export function gridPath(g, ax, az, bx, bz, maxNodes = 40000) {
  const s = nearFree(g, ax, az), t = nearFree(g, bx, bz, 6);
  if (!s || !t) return null;
  const S = s[0] * N + s[1], T = t[0] * N + t[1];
  const cost = new Float32Array(N * N).fill(Infinity), prev = new Int32Array(N * N).fill(-1), shut = new Uint8Array(N * N);
  const heap = [], push = (n, f) => { heap.push([f, n]); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top[1]; };
  const hx = n => { const i = (n / N) | 0, j = n % N; const dx = Math.abs(i - t[0]), dz = Math.abs(j - t[1]); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
  cost[S] = 0; push(S, hx(S));
  let seen = 0;
  while (heap.length && seen++ < maxNodes) {
    const n = pop();
    if (shut[n]) continue;
    shut[n] = 1;
    if (n === T) break;
    const i = (n / N) | 0, j = n % N;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      if (!di && !dj) continue;
      const a = i + di, b = j + dj;
      if (!free(g, a, b)) continue;
      if (di && dj && (!free(g, i + di, j) || !free(g, i, j + dj))) continue;   // no cutting corners
      const m = a * N + b;
      if (shut[m] || !climb(g, n, m)) continue;
      const c = cost[n] + (di && dj ? 1.414 : 1);
      if (c < cost[m]) { cost[m] = c; prev[m] = n; push(m, c + hx(m)); }
    }
  }
  if (prev[T] < 0 && S !== T) return null;
  const cells = [];
  for (let n = T; n >= 0; n = prev[n]) { cells.push(n); if (n === S) break; }
  cells.reverse();
  // straighten: keep a cell only when the one after it cannot be seen in a straight free line
  const pts = [], at = n => [g.ox + ((n / N) | 0) + 0.5, g.oz + (n % N) + 0.5];
  let k = 0;
  pts.push(at(cells[0]));
  while (k < cells.length - 1) {
    let far = k + 1;
    for (let q = Math.min(cells.length - 1, k + 40); q > k + 1; q--) if (clearLine(g, cells[k], cells[q])) { far = q; break; }
    pts.push(at(cells[far]));
    k = far;
  }
  return pts;
}
function clearLine(g, a, b) {
  const ai = (a / N) | 0, aj = a % N, bi = (b / N) | 0, bj = b % N, n = Math.max(Math.abs(bi - ai), Math.abs(bj - aj)) * 2;
  let last = a;
  for (let s = 1; s <= n; s++) {
    const i = Math.round(ai + (bi - ai) * s / n), j = Math.round(aj + (bj - aj) * s / n), m = i * N + j;
    // the body is 0.7 m wide: the cells beside the line must be free too
    if (!free(g, i, j) || !free(g, i + 1, j) && !free(g, i - 1, j) || !free(g, i, j + 1) && !free(g, i, j - 1) || !climb(g, last, m)) return false;
    last = m;
  }
  return true;
}

/* ---------------- the road network ---------------- */
const LINES = Array.from({ length: WORLD.n - 1 }, (_, i) => -H + (i + 1) * C);
const nodeOk = (x, z) => inArena(x, z, 2) && roadAt(x, z) === 1;
const linked = (a, b) => { const x = (a.x + b.x) / 2, z = (a.z + b.z) / 2; return roadAt(x, z) === 1 && roadAt((a.x + x) / 2, (a.z + z) / 2) === 1 && roadAt((b.x + x) / 2, (b.z + z) / 2) === 1 && inArena(x, z, 2); };
function roadRoute(a, b) {   // crossings [i, j] -> list of {x, z}
  const key = ([i, j]) => i * 32 + j, node = ([i, j]) => ({ x: LINES[i], z: LINES[j] });
  const open = [[0, a]], cost = new Map([[key(a), 0]]), prev = new Map();
  while (open.length) {
    open.sort((p, q) => p[0] - q[0]);
    const [, cur] = open.shift();
    if (cur[0] === b[0] && cur[1] === b[1]) break;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = [cur[0] + di, cur[1] + dj];
      if (!LINES[n[0]] || !LINES[n[1]] || !nodeOk(LINES[n[0]], LINES[n[1]]) || !linked(node(cur), node(n))) continue;
      const c = cost.get(key(cur)) + C;
      if (c < (cost.get(key(n)) ?? Infinity)) { cost.set(key(n), c); prev.set(key(n), cur); const nn = node(n), bn = node(b); open.push([c + Math.abs(nn.x - bn.x) + Math.abs(nn.z - bn.z), n]); }
    }
  }
  if (!cost.has(key(b))) return null;
  const out = [];
  for (let p = b; p; p = prev.get(key(p))) out.unshift(node(p));
  return out;
}
// the corners of chunk (cx, cz) that are road crossings: [i, j] into LINES
function corners(cx, cz) {
  const out = [];
  for (const i of [cx - 1, cx]) for (const j of [cz - 1, cz]) if (LINES[i] !== undefined && LINES[j] !== undefined && nodeOk(LINES[i], LINES[j])) out.push([i, j]);
  return out;
}
const near2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// A ground path from a to b ({x, z}). -> [[x, z], ...] or null
const cache = new Map();
export function groundPath(a, b) {
  const ca = [chunkOf(a.x), chunkOf(a.z)], cb = [chunkOf(b.x), chunkOf(b.z)];
  const gb = gridOf(...cb);
  // close enough for one grid: the goal's chunk with its margin holds the start too
  if (a.x > gb.ox + 1 && a.x < gb.ox + N - 1 && a.z > gb.oz + 1 && a.z < gb.oz + N - 1) return gridPath(gb, a.x, a.z, b.x, b.z);
  const ga = gridOf(...ca);
  const ka = corners(...ca).sort((p, q) => near2({ x: LINES[p[0]], z: LINES[p[1]] }, b) - near2({ x: LINES[q[0]], z: LINES[q[1]] }, b));
  const kb = corners(...cb).sort((p, q) => near2({ x: LINES[p[0]], z: LINES[p[1]] }, a) - near2({ x: LINES[q[0]], z: LINES[q[1]] }, a));
  for (const p of ka) {
    const P = { x: LINES[p[0]], z: LINES[p[1]] }, first = gridPath(ga, a.x, a.z, P.x, P.z);
    if (!first) continue;
    for (const q of kb) {
      const Q = { x: LINES[q[0]], z: LINES[q[1]] }, k = `${q[0]},${q[1]}:${b.x | 0},${b.z | 0}`;
      let last = cache.get(k);
      if (last === undefined) { last = gridPath(gb, Q.x, Q.z, b.x, b.z); cache.set(k, last); if (cache.size > 4000) cache.delete(cache.keys().next().value); }
      if (!last) continue;
      const road = roadRoute(p, q);
      if (!road) continue;
      return [...first, ...road.slice(1, -1).map(n => [n.x, n.z]), ...last];
    }
  }
  return null;
}

/* ---------------- levels: street, roofs, tunnels ---------------- */
export const levelOf = p => (p.y < -3 ? 'tunnel' : p.y > heightAt(p.x, p.z) + 2.2 ? 'roof' : 'ground');
// the door near p on its own level (a hatch on this roof, a stair up from this tunnel)
export function doorHere(p, r = 90) {
  let best = null, bd = r;
  const cx = chunkOf(p.x), cz = chunkOf(p.z);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const c = chunkData(cx + i, cz + j);
    if (c) for (const d of c.doors) { const dd = Math.hypot(d.x - p.x, d.z - p.z); if (Math.abs(d.y - p.y) < 1.6 && dd < bd && (p.y > -3 || Math.abs(d.z - p.z) < 3)) { bd = dd; best = d; } }
  }
  return best;
}
// Steps from where the bot is to a place: [{ x, z } | { door }]. target: {x, y, z, via?}. -> steps or null
export function plan(from, target) {
  const steps = [];
  let at = { x: from.x, y: from.y, z: from.z };
  const lv = levelOf(at);
  if (lv !== 'ground') {
    const same = Math.abs(target.y - at.y) < 1.6 && Math.hypot(target.x - at.x, target.z - at.z) < 60 && levelOf(target) === lv;
    if (same) return [{ x: target.x, z: target.z }];
    const d = doorHere(at);
    if (!d) return null;
    steps.push({ x: d.x, z: d.z }, { door: d });
    at = { ...d.to };
  }
  const tl = levelOf(target);
  const goal = tl === 'ground' ? target : target.via;
  if (!goal) return null;
  const path = groundPath(at, goal);
  if (!path) return null;
  for (const [x, z] of path.slice(1)) steps.push({ x, z });
  if (tl !== 'ground') steps.push({ x: goal.x, z: goal.z }, { door: goal }, { x: target.x, z: target.z });
  else steps.push({ x: target.x, z: target.z });
  return steps;
}
// Can a bot get from the street to this spot? (used when a match hides its things)
export function reachable(s, from) {
  if (levelOf(s) !== 'ground' && !s.via) return false;
  const g = s.via || s, gr = gridOf(chunkOf(g.x), chunkOf(g.z));
  const ks = corners(gr.cx, gr.cz);
  return ks.some(q => !!gridPath(gr, LINES[q[0]], LINES[q[1]], g.x, g.z)) && (!from || !!plan(from, s));
}
export const MOUNTAIN = (x, z) => mountainness(x, z) > 0;
