// Velos City: a 2.4 km x 2.4 km open world. Every machine builds the same city from the same seed, one 160 m
// chunk at a time, so nothing big is downloaded and the server, the client and the tests all see the same walls.
//
// Layout (chunk columns cx 0..14 west to east, rows cz 0..14 north to south; x and z in metres, 0,0 at the centre):
//   rows 0-2 and the outer columns: Greyridge Mountains      rows 11-12 (and row 10 in the middle): Saltmouth Harbor
//   columns 1-4: Lowtown (slums)    columns 5-9: Downtown     columns 10-13: Ironworks (industry)
//   rows 13-14: Velos Bay (sea, piers)
// Arterial roads run along every chunk edge (x or z = -1200 + 160 k), so the crossings at x, z = ±80, ±240, ±400 ...
// are always open road: good places for mission markers.
import { boxGrid, rayMap, step } from '../physics.js';

export const WORLD = { half: 1200, chunk: 160, n: 15, shore: 880, seed: 0x5e1057 };
const C = WORLD.chunk, H = WORLD.half;

export const DISTRICTS = {
  harbor: { name: 'Saltmouth Harbor', short: 'Harbor', ground: 0x8e8b84, map: '#6c7c84' },
  downtown: { name: 'Downtown Velos', short: 'Downtown', ground: 0x9c9a94, map: '#878b95' },
  industrial: { name: 'Ironworks', short: 'Industrial', ground: 0x7e786e, map: '#837866' },
  slums: { name: 'Lowtown', short: 'Slums', ground: 0x8c7c64, map: '#8c7a60' },
  mountains: { name: 'Greyridge Mountains', short: 'Mountains', ground: 0x5f7448, map: '#55693f' },
  sea: { name: 'Velos Bay', short: 'Sea', ground: 0x2c5a72, map: '#2d5c78' },
};

// Places the missions and the map talk about.
export const LANDMARKS = {
  start: { x: -80, z: 874, name: 'Pier Road' },
  square: { x: 0, z: 0, name: 'Velos Square' },
  station: { x: 0, z: -960, name: 'Greyridge Radio Station' },
  lighthouse: { x: 0, z: 0, name: 'Bay Lighthouse' },   // set below from the pier it stands on
};
// Where a fallen player gets back up: arterial crossings, one or two per district.
export const SAFEHOUSES = [
  { x: -80, z: 720 }, { x: 400, z: 720 }, { x: -400, z: 560 }, { x: -720, z: 240 }, { x: -880, z: -400 },
  { x: 80, z: 80 }, { x: -80, z: -400 }, { x: 720, z: 80 }, { x: 880, z: 560 }, { x: 80, z: -720 }, { x: 80, z: -880 },
];

/* ---------------- numbers that are the same everywhere ---------------- */
export function hash(a, b, c = 0) {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1) ^ WORLD.seed) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function vnoise(x, z) {
  const i = Math.floor(x), j = Math.floor(z), fx = x - i, fz = z - j, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(i, j, 7), b = hash(i + 1, j, 7), c = hash(i, j + 1, 7), d = hash(i + 1, j + 1, 7);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, z) { let s = 0, a = 0.5, f = 1; for (let o = 0; o < 4; o++) { s += a * vnoise(x * f, z * f); f *= 2.03; a *= 0.5; } return s / 0.9375; }
const smooth = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/* ---------------- districts, ground and roads ---------------- */
export const chunkOf = v => Math.max(0, Math.min(WORLD.n - 1, Math.floor((v + H) / C)));
export const chunkKey = (cx, cz) => cx * 64 + cz;
export function districtOf(cx, cz) {
  if (cz >= 13) return 'sea';
  if (cz <= 2 || cx === 0 || cx === 14) return 'mountains';
  if (cz >= 11 || (cz === 10 && cx >= 5 && cx <= 9)) return 'harbor';
  if (cx <= 4) return 'slums';
  if (cx >= 10) return 'industrial';
  return 'downtown';
}
export const districtAt = (x, z) => (z > WORLD.shore ? 'sea' : districtOf(chunkOf(x), chunkOf(z)));

// 0 in the city, rising to 1 deep in the mountains. Exactly 0 on every city chunk, so the city stays flat.
export const mountainness = (x, z) => Math.max(smooth(-720, -950, z), smooth(-1040, -1160, x), smooth(1040, 1160, x));
const ST = LANDMARKS.station;
let stationH = 0;
function rawHeight(x, z) {
  const m = mountainness(x, z);
  if (m <= 0) return 0;
  const r = fbm(x / 230 + 11, z / 230 - 4);
  return m * (12 + 150 * r * r);
}
stationH = Math.round(rawHeight(ST.x, ST.z));
ST.y = stationH;
// Ground height. The sea floor lies under the bay; the radio station sits on a levelled pad.
export function heightAt(x, z) {
  if (z > WORLD.shore) return -6;
  let h = rawHeight(x, z);
  if (h <= 0) return 0;
  const d = Math.hypot(x - ST.x, z - ST.z);
  if (d < 110) h += (stationH - h) * smooth(110, 60, d);
  return h;
}
// How far v is from the nearest arterial line (chunk edge).
export const toLine = v => { const m = ((v + H) % C + C) % C; return Math.min(m, C - m); };
export const lineNear = v => Math.round((v + H) / C) * C - H;
// Mountain roads: only a few of the chunk edges carry on into the hills.
const MROAD_X = new Set([-560, -80, 80, 560]), MROAD_Z = new Set([-720, -880]);
// 0 nothing, 1 road, 2 pavement. Used to paint the mountain ground and to keep trees off the roads.
export function roadAt(x, z) {
  if (Math.abs(x) > H - 1 || z < -H + 1 || z > WORLD.shore - 10) return 0;
  const dx = toLine(x), dz = toLine(z), lx = lineNear(x), lz = lineNear(z);
  const mx = mountainness(x, z) > 0;
  const okX = Math.abs(lx) < H && (!mx || MROAD_X.has(lx)), okZ = Math.abs(lz) < H && (!mx || MROAD_Z.has(lz));
  const d = Math.min(okX ? dx : 99, okZ ? dz : 99);
  return d < 7 ? 1 : d < 10 ? 2 : 0;
}

// The pier that leaves the quay from sea chunk column cx (null for none).
export function pierOf(cx) {
  if (cx < 1 || cx > 13) return null;
  const x = -H + cx * C + 30 + Math.floor(hash(cx, 1, 41) * 90), w = 10, len = 40 + Math.floor(hash(cx, 2, 41) * 50);
  return { x0: x, x1: x + w, z0: WORLD.shore, z1: WORLD.shore + len };
}
{ const p = pierOf(7); LANDMARKS.lighthouse.x = (p.x0 + p.x1) / 2; LANDMARKS.lighthouse.z = p.z1 - 5; }

/* ---------------- chunks ---------------- */
// A chunk: { cx, cz, x0, z0, x1, z1, district, parts, boxes, buildings, cyl, trees, doors, paint, top }
//   parts   render boxes { b: [x0,y0,z0,x1,y1,z1], c: colour, lod: coarsest level that shows it (0 near only, 2 always), w: window cell or 0 }
//   boxes   collision boxes { min, max } (physics.js)
//   buildings footprints for the maps { x0, z0, x1, z1, h, c }
//   doors   { x, y, z, to: {x,y,z}, label }: E takes you to the roof (or down to a tunnel) and back
//   rooms   enterable ground floors { x0, z0, x1, z1, h, door: { x, z, nx, nz } }
//   spots   things that can be searched (bomb hunt): { x, y, z, kind, via?: the street door that leads there }
//   tunnel  the passage under the chunk { z, y, x0, x1 } or null
const CACHE = new Map(), CACHE_MAX = 240;   // the whole city fits: a bomb hunt server walks most of it
export function chunkData(cx, cz) {
  if (cx < 0 || cz < 0 || cx >= WORLD.n || cz >= WORLD.n) return null;
  const k = chunkKey(cx, cz);
  let c = CACHE.get(k);
  if (c) { CACHE.delete(k); CACHE.set(k, c); return c; }   // most recently used goes last
  c = buildChunk(cx, cz);
  CACHE.set(k, c);
  if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
  return c;
}
export const chunkAt = (x, z) => chunkData(chunkOf(x), chunkOf(z));

const WIN = { office: 4, glass: 2.2, house: 3.2, none: 0 };
const PAL = {
  downtown: [0xb8bcc4, 0x9aa4b0, 0xc9c0b0, 0x8a96a6, 0xd6d2c8, 0xa8a090],
  glass: [0x5d7a96, 0x4f6d88, 0x7895ad, 0x6a8a8f],
  slums: [0xc9a46a, 0x8fb0a0, 0xc78f80, 0xd8d0c0, 0x9a9488, 0xb8b070, 0x7f9bb0, 0xb07a5a],
  industrial: [0x8c9296, 0x6f7f74, 0x7c8a9c, 0xa09482, 0x99a09a, 0x8a6f5a],
  harbor: [0xa3a39a, 0x7f8d93, 0xb09a7c, 0x8e7a66, 0x9aa39a],
  box: [0xb03a2e, 0x2f5f9a, 0x3f7f4a, 0xd0802a, 0x7a7f86, 0x9a6a3a, 0x2f8f8f, 0xc8c2b0],
  car: [0xd8d8d8, 0x222428, 0x9a1f1f, 0x2a4f8a, 0x8a8f96, 0xc9a23a, 0x3c6b4a],
};
const ROAD = 0x3b3d40, WALK = 0xa9a69e, LINE = 0xe8e2c8, STEP = 0x8f8d88, DIRT = 0x7a6a55;

function buildChunk(cx, cz) {
  const district = districtOf(cx, cz), x0 = -H + cx * C, z0 = -H + cz * C, ox = x0 + C / 2, oz = z0 + C / 2;
  const R = rng(Math.floor(hash(cx, cz, 1) * 4294967296));
  const c = { cx, cz, x0, z0, x1: x0 + C, z1: z0 + C, ox, oz, district, parts: [], boxes: [], buildings: [], cyl: [], trees: [], doors: [], paint: [], rooms: [], spots: [], tunnel: null, top: 0 };
  const G = maker(c, R);
  if (district !== 'sea') roads(c, G);
  ({ downtown, slums, industrial, harbor, mountains, sea })[district](c, G, R);
  if (['downtown', 'slums', 'industrial', 'harbor'].includes(district) && hash(cx, cz, 61) < 0.45) tunnel(c, G);
  edges(c, G);
  for (const b of c.boxes) if (b.max[1] < 300) c.top = Math.max(c.top, b.max[1]);
  return c;
}

// Drawing helpers in chunk-local coordinates (0,0 = chunk centre).
function maker(c, R) {
  const { ox, oz } = c;
  const G = {
    R, c,
    solid(x0, y0, z0, x1, y1, z1) { c.boxes.push({ min: [ox + Math.min(x0, x1), Math.min(y0, y1), oz + Math.min(z0, z1)], max: [ox + Math.max(x0, x1), Math.max(y0, y1), oz + Math.max(z0, z1)] }); },
    part(x0, y0, z0, x1, y1, z1, col, lod = 2, w = 0) { c.parts.push({ b: [ox + Math.min(x0, x1), Math.min(y0, y1), oz + Math.min(z0, z1), ox + Math.max(x0, x1), Math.max(y0, y1), oz + Math.max(z0, z1)], c: col, lod, w }); },
    blk(x0, y0, z0, x1, y1, z1, col, lod = 2, w = 0) { G.part(x0, y0, z0, x1, y1, z1, col, lod, w); G.solid(x0, y0, z0, x1, y1, z1); },
    paint(x0, z0, x1, z1, col, layer = 1, lod = 2) { c.paint.push({ r: [ox + Math.min(x0, x1), oz + Math.min(z0, z1), ox + Math.max(x0, x1), oz + Math.max(z0, z1)], c: col, layer, lod }); },
    cyl(x, z, r, y0, y1, col, lod = 2, hit = true) {
      c.cyl.push({ x: ox + x, z: oz + z, r, y0, y1, c: col, lod });
      if (hit) G.solid(x - r * 0.82, y0, z - r * 0.82, x + r * 0.82, y1, z + r * 0.82);
    },
    tree(x, z, s = 1, kind = 'round') {
      const y = heightAt(ox + x, oz + z);
      c.trees.push({ x: ox + x, y, z: oz + z, s, k: kind });
      G.solid(x - 0.25 * s, y - 1, z - 0.25 * s, x + 0.25 * s, y + 3 * s, z + 0.25 * s);
    },
    door(x, y, z, tx, ty, tz, label) { const d = { x: ox + x, y, z: oz + z, to: { x: ox + tx, y: ty, z: oz + tz }, label }; c.doors.push(d); return d; },
    // something to search in bomb hunt (local coordinates); via: the street door you go through to get there
    spot(x, y, z, kind, via) { c.spots.push({ x: ox + x, y, z: oz + z, kind, ...(via ? { via } : {}) }); },
    pick: a => a[Math.floor(R() * a.length)],
    range: (a, b) => a + R() * (b - a),
    building: (...a) => building(c, G, ...a),
    car(x, z, along) {
      const [hw, hl] = along ? [0.9, 2.15] : [2.15, 0.9], col = G.pick(PAL.car);
      G.part(x - hw, 0.25, z - hl, x + hw, 1.05, z + hl, col, 1);
      const [cw, cl] = along ? [0.78, 1.15] : [1.15, 0.78];
      G.part(x - cw, 1.05, z - cl, x + cw, 1.6, z + cl, 0x30353b, 0);
      G.solid(x - hw, 0, z - hl, x + hw, 1.6, z + hl);
      if (hash(Math.round((ox + x) * 4), Math.round((oz + z) * 4), 31) < 0.45) G.spot(along ? x : x + hw + 0.2, 0.9, along ? z + hl + 0.2 : z, 'trunk');
    },
    lamp(x, z) {
      G.blk(x - 0.12, 0, z - 0.12, x + 0.12, 6.5, z + 0.12, 0x4a4d52, 0);
      G.part(x - 0.35, 6.3, z - 0.35, x + 0.35, 6.6, z + 0.35, 0xf0e6c0, 0);
    },
  };
  return G;
}

// A block of a building: solid walls up to h, a darker roof, things on the roof and a way up.
// o.stairs: steps around the outside (needs 1.6 m free all round); otherwise buildings taller than 7 m get a
// door at street level that leads to a hatch on the roof (lift). o.face: which side the door is on ('n','s','e','w').
function building(c, G, x0, z0, x1, z1, h, col, o = {}) {
  const w = o.win ?? WIN.office;
  // o.hollow: the chance that the ground floor is a room you can walk into. Decided by position, not by R,
  // so every other building in the city stays exactly where it was.
  const hk = hash(Math.round((c.ox + x0) * 4), Math.round((c.oz + z0) * 4), 77);
  if (o.hollow && x1 - x0 >= 6 && z1 - z0 >= 6 && h >= 2.9 && hk < o.hollow) room(c, G, x0, z0, x1, z1, h, col, w, o, hk);
  else G.blk(x0, 0, z0, x1, h, z1, col, 2, w);
  const roof = darker(col, 0.72);
  G.part(x0 + 0.25, h, z0 + 0.25, x1 - 0.25, h + 0.06, z1 - 0.25, roof, 1);
  const rec = { x0: c.ox + x0, z0: c.oz + z0, x1: c.ox + x1, z1: c.oz + z1, h, c: col };
  c.buildings.push(rec);
  const W = x1 - x0, D = z1 - z0, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
  // roof clutter, kept away from the middle (where the lift hatch is) and the south-west corner (where stairs end)
  const n = Math.min(6, Math.floor(W * D / 120));
  for (let i = 0; i < n; i++) {
    const ax = G.range(x0 + 2, x1 - 3.2), az = G.range(z0 + 2, z1 - 3.2);
    if (Math.abs(ax + 0.6 - mx) < 3.5 && Math.abs(az + 0.9 - mz) < 3.5) continue;
    if (ax < x0 + 5 && az > z1 - 6) continue;
    if (G.R() < 0.25 && h > 12) G.cyl(ax + 1, az + 1, 1.1, h, h + 2.4, 0x8d9296, 0);
    else G.blk(ax, h, az, ax + 1.2, h + 1.1, az + 1.8, 0x9ea3a6, 0);
  }
  if (o.stairs && stairs(G, x0, z0, x1, z1, h)) { rec.up = 'stairs'; return; }
  if (h <= 7 || o.noLift) return;
  rec.up = 'lift';
  const f = o.face || 's';
  const [dx, dz, nx, nz] = f === 's' ? [mx, z1, 0, 1] : f === 'n' ? [mx, z0, 0, -1] : f === 'e' ? [x1, mz, 1, 0] : [x0, mz, -1, 0];
  lift(G, dx, dz, nx, nz, mx, mz, h, col);
}
// A lift: a door in the wall at (dx, dz) facing (nx, nz), and a hatch in the middle of the roof (mx, mz, height h).
// Both are marked yellow; E at one takes you to the other.
function lift(G, dx, dz, nx, nz, mx, mz, h, col) {
  const face = (px, pz, y0, y1, w, colr, d = 0.14) => nz
    ? G.part(px - w, y0, pz + (nz > 0 ? 0 : -d), px + w, y1, pz + (nz > 0 ? d : 0), colr, 1)
    : G.part(px + (nx > 0 ? 0 : -d), y0, pz - w, px + (nx > 0 ? d : 0), y1, pz + w, colr, 1);
  face(dx, dz, 0, 2.5, 0.85, 0x1d2227); face(dx, dz, 2.5, 2.8, 1.05, 0xe0b030, 0.2);
  G.blk(mx - 0.8, h, mz - 0.8, mx + 0.8, h + 2.3, mz + 0.8, darker(col, 0.6), 1);
  face(mx + nx * 0.8, mz + nz * 0.8, h, h + 2.1, 0.55, 0xe0b030, 0.06);
  const up = G.door(dx + nx * 1.1, 0, dz + nz * 1.1, mx + nx * 2, h, mz + nz * 2, 'Take the lift to the roof');
  G.door(mx + nx * 1.7, h, mz + nz * 1.7, dx + nx * 1.7, 0, dz + nz * 1.7, 'Take the lift down');
  // a stash box beside the hatch, off to the side of where the lift lets you out
  const sx = mx + nz * 2.6, sz = mz + nx * 2.6;
  if (hash(Math.round(up.x * 4), Math.round(up.z * 4), 33) < 0.55) { G.blk(sx - 0.45, h, sz - 0.35, sx + 0.45, h + 0.6, sz + 0.35, 0x5d6b4a, 1); G.spot(sx, h + 0.3, sz, 'roof', up); }
}

// A ground floor you can walk into: thin walls with a doorway, a ceiling, and the rest of the building solid above
// (warehouses and halls are one tall room). Crates, sometimes a safe, stand by the back wall: spots for bomb hunt.
function room(c, G, x0, z0, x1, z1, h, col, w, o, hk) {
  const T = 0.3, fh = h <= 3.4 ? h - 0.35 : h >= 8 && o.win === WIN.none ? h - 0.5 : 3.0, dh = Math.min(2.4, fh - 0.2);
  const LR = rng(Math.floor(hk * 4294967296) ^ 0x51ed);
  // the doorway is never on the lift's face, nor on the south face where outside stairs start
  const faces = ['n', 'e', 'w', 's'].filter(f => f !== (o.face || 's') && !(o.stairs && f === 's'));
  const f = faces[Math.floor(LR() * faces.length)];
  const along = f === 'n' || f === 's', a0 = along ? x0 : z0, a1 = along ? x1 : z1, DW = 2.2;
  const mid = (a0 + a1) / 2 + (LR() - 0.5) * Math.max(0, a1 - a0 - DW - 3);
  const d0 = mid - DW / 2, d1 = mid + DW / 2;
  for (const s of ['n', 's', 'e', 'w']) {
    const isX = s === 'n' || s === 's', fix = s === 'n' ? z0 : s === 's' ? z1 - T : s === 'w' ? x0 : x1 - T;
    const lo = isX ? x0 : z0 + T, hi = isX ? x1 : z1 - T;
    const put = (p, q, y0, y1) => { if (q - p > 0.01) isX ? G.blk(p, y0, fix, q, y1, fix + T, col, 2, w) : G.blk(fix, y0, p, fix + T, y1, q, col, 2, w); };
    if (s !== f) { put(lo, hi, 0, fh); continue; }
    put(lo, d0, 0, fh); put(d1, hi, 0, fh); put(d0, d1, dh, fh);
  }
  G.blk(x0, fh, z0, x1, h, z1, fh < h - 0.6 ? col : darker(col, 0.8), 2, fh < h - 0.6 ? w : 0);
  G.part(x0 + T, 0.01, z0 + T, x1 - T, 0.03, z1 - T, 0x6d655a, 0);   // floor
  const [nx, nz] = f === 'n' ? [0, -1] : f === 's' ? [0, 1] : f === 'e' ? [1, 0] : [-1, 0];
  const dx = along ? mid : f === 'e' ? x1 : x0, dz = along ? (f === 'n' ? z0 : z1) : mid;
  c.rooms.push({ x0: c.ox + x0, z0: c.oz + z0, x1: c.ox + x1, z1: c.oz + z1, h: fh, door: { x: c.ox + dx, z: c.oz + dz, nx, nz } });
  // crates against the wall across from the door, a safe now and then
  const n = 1 + (LR() < 0.3 ? 1 : 0), cxm = (x0 + x1) / 2, czm = (z0 + z1) / 2, hw = (x1 - x0) / 2 - T - 0.8, hd = (z1 - z0) / 2 - T - 0.8;
  for (let i = 0; i < n; i++) {
    const side = (LR() - 0.5) * 1.6;
    const px = nx ? cxm - nx * hw : cxm + side * hw, pz = nz ? czm - nz * hd : czm + side * hd;
    const safe = i === 0 && LR() < 0.3, s = safe ? 0.4 : 0.6;
    G.blk(px - s, 0, pz - s, px + s, safe ? 1.0 : 1.1, pz + s, safe ? 0x3a3f44 : 0x8a6a3a, 0);
    G.spot(px + nx * (s + 0.4), 0.6, pz + nz * (s + 0.4), safe ? 'safe' : 'crate');
  }
}
const darker = (c, k) => ((((c >> 16) & 255) * k) << 16) | ((((c >> 8) & 255) * k) << 8) | ((c & 255) * k);

// Steps that climb around the outside of the walls, anticlockwise from the south-west corner, ending at roof height.
// Each step rises 0.4 m (the walker steps up 0.5 m on its own). False when the building is too small to wind around.
function stairs(G, x0, z0, x1, z1, h) {
  const W = 1.5, RISE = 0.4, RUN = 0.55, n = Math.floor(h / RISE);
  const sides = [
    { sx: x0, sz: z1, dx: 1, dz: 0, len: x1 - x0, nx: 0, nz: 1 },
    { sx: x1, sz: z1, dx: 0, dz: -1, len: z1 - z0, nx: 1, nz: 0 },
    { sx: x1, sz: z0, dx: -1, dz: 0, len: x1 - x0, nx: 0, nz: -1 },
    { sx: x0, sz: z0, dx: 0, dz: 1, len: z1 - z0, nx: -1, nz: 0 },
  ];
  const perLap = sides.reduce((s, S) => s + Math.floor(S.len / RUN), 0) * RISE;
  if (perLap < h + 2.4 || n < 3) return false;   // the next lap would hit your head
  const put = (ax, az, bx, bz, top) => {
    const y0 = top < 2.3 ? 0 : top - 0.45;
    G.blk(ax, y0, az, bx, top, bz, STEP, 1);
  };
  let k = 0;
  for (let s = 0; k < n; s = (s + 1) % 4) {
    const S = sides[s], m = Math.floor(S.len / RUN);
    for (let i = 0; i < m && k < n; i++, k++) {
      const a = i * RUN, b = a + RUN, top = (k + 1) * RISE;
      put(S.sx + S.dx * a, S.sz + S.dz * a, S.sx + S.dx * b + S.nx * W, S.sz + S.dz * b + S.nz * W, top);
    }
    if (k >= n) break;
    // corner landing at the height of the last step
    const ex = S.sx + S.dx * S.len, ez = S.sz + S.dz * S.len;
    put(ex, ez, ex + S.dx * W + S.nx * W, ez + S.dz * W + S.nz * W, k * RISE);
  }
  return true;
}

// Arterial roads along the chunk edges (each chunk paints its half), the pavements beside them and the lamps.
function roads(c, G) {
  const { cx, cz, district } = c, m = district === 'mountains';
  G.paint(-80, -80, 80, 80, DISTRICTS[district].ground, 0);
  if (m) return;   // the mountain ground mesh paints its own roads (roadAt)
  const quay = cz === 12;
  const edge = [
    { on: cx > 0, x0: -80, z0: -80, x1: -73, z1: 80, wx0: -73, wz0: -73, wx1: -70, wz1: 73, axis: 'z', at: -79.85 },
    { on: cx < 14, x0: 73, z0: -80, x1: 80, z1: 80, wx0: 70, wz0: -73, wx1: 73, wz1: 73, axis: 'z', at: 79.85 },
    { on: cz > 0, x0: -80, z0: -80, x1: 80, z1: -73, wx0: -73, wz0: -73, wx1: 73, wz1: -70, axis: 'x', at: -79.85 },
    { on: !quay, x0: -80, z0: 73, x1: 80, z1: 80, wx0: -73, wz0: 70, wx1: 73, wz1: 73, axis: 'x', at: 79.85 },
  ];
  for (const e of edge) {
    if (!e.on) { G.paint(e.x0, e.z0, e.x1, e.z1, WALK, 2); continue; }
    G.paint(e.x0, e.z0, e.x1, e.z1, ROAD, 1);
    G.paint(e.wx0, e.wz0, e.wx1, e.wz1, WALK, 2);
    for (let t = -70; t < 70; t += 8) {   // dashed centre line, half on each side of the edge
      if (e.axis === 'z') G.paint(e.at - 0.15, t, e.at + 0.15, t + 3.5, LINE, 3, 0);
      else G.paint(t, e.at - 0.15, t + 3.5, e.at + 0.15, LINE, 3, 0);
    }
    for (let t = -64; t <= 64; t += 32) {
      if (e.axis === 'z') G.lamp(e.wx0 < 0 ? -71.2 : 71.2, t); else G.lamp(t, e.wz0 < 0 ? -71.2 : 71.2);
    }
  }
  // zebra crossings at the four corners
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (let i = 0; i < 5; i++) {
    G.paint(sx * (74 + i * 1.2), sz * 69, sx * (74 + i * 1.2 + 0.6), sz * 64, LINE, 3, 0);
    G.paint(sx * 69, sz * (74 + i * 1.2), sx * 64, sz * (74 + i * 1.2 + 0.6), LINE, 3, 0);
  }
  if (quay) {   // the quay: a concrete promenade, bollards, and a wall into the water with gaps for the pier
    G.paint(-80, 70, 80, 80, 0xb4b0a6, 2);
    const p = pierOf(cx), px0 = p ? p.x0 - c.ox : 999, px1 = p ? p.x1 - c.ox : 999;
    for (let x = -76; x < 80; x += 9) if (x < px0 - 1 || x > px1 + 1) G.blk(x - 0.25, 0, 78.4, x + 0.25, 0.7, 78.9, 0x2d2f33, 0);
    for (const [a, b] of [[-80, Math.min(80, px0)], [Math.max(-80, px1), 80]]) if (b > a) G.solid(a, -8, 80, b, 300, 81);
  }
}

// A passage 7 m under the chunk from the west pavement to the east one. A kiosk on each pavement has a door (E)
// down, and lockers along the walls can be searched. Drawn only up close (level 0): from above it is out of sight.
export const TUNNEL = { y: -7, top: -3.6, half: 2 };
function tunnel(c, G) {
  const zt = hash(c.cx, c.cz, 62) < 0.5 ? 16 : -16, { y: Y0, top: Y1, half: HW } = TUNNEL, E = 69, T = 0.3, WALL = 0x55585c;
  c.tunnel = { z: c.oz + zt, y: Y0, x0: c.ox - E + T, x1: c.ox + E - T };
  G.blk(-E, Y0 - 0.4, zt - HW - T, E, Y0, zt + HW + T, 0x46484b, 0);
  G.blk(-E, Y1, zt - HW - T, E, Y1 + 0.4, zt + HW + T, 0x3c3e41, 0);
  G.blk(-E, Y0, zt - HW - T, E, Y1, zt - HW, WALL, 0); G.blk(-E, Y0, zt + HW, E, Y1, zt + HW + T, WALL, 0);
  G.blk(-E, Y0, zt - HW, -E + T, Y1, zt + HW, WALL, 0); G.blk(E - T, Y0, zt - HW, E, Y1, zt + HW, WALL, 0);
  G.part(-E + T, Y0, zt - 0.35, E - T, Y0 + 0.02, zt + 0.35, 0x2f4f5a, 0);   // a wet channel down the middle
  for (let x = -60; x <= 60; x += 12) G.part(x - 0.7, Y1 - 0.06, zt - 0.14, x + 0.7, Y1, zt + 0.14, 0xfff0b8, 0);
  const LR = rng(Math.floor(hash(c.cx, c.cz, 63) * 4294967296));
  const ups = [];
  for (const s of [-1, 1]) {   // a kiosk on the pavement, and the way up at each end
    const kx = s * 71.6;
    G.blk(kx - 0.8, 0, zt - 0.9, kx + 0.8, 2.6, zt + 0.9, 0x2e5d4a, 1);
    G.part(kx - 0.85, 2.6, zt - 0.95, kx + 0.85, 2.9, zt + 0.95, 0xe0b030, 1);
    G.part(s > 0 ? kx + 0.8 : kx - 0.86, 0.2, zt - 0.55, s > 0 ? kx + 0.86 : kx - 0.8, 2.2, zt + 0.55, 0x1d2227, 1);   // the door, on the road side
    ups.push(G.door(s * 73.4, 0, zt, s * (E - 2), Y0, zt, 'Go down to the tunnel'));
    G.door(s * (E - 1.4), Y0, zt, s * 74.2, 0, zt, 'Go up to the street');
  }
  for (let i = 0, n = 2 + Math.floor(LR() * 2); i < n; i++) {
    const x = -50 + (i + 0.2 + LR() * 0.6) * (100 / n), s = LR() < 0.5 ? -1 : 1;
    G.blk(x - 0.5, Y0, s > 0 ? zt + HW - 0.6 : zt - HW, x + 0.5, Y0 + 1.9, s > 0 ? zt + HW : zt - HW + 0.6, 0x5a6a5a, 0);
    G.spot(x, Y0 + 1, zt + s * (HW - 1.0), 'locker', ups[x < 0 ? 0 : 1]);
  }
}

// Invisible walls at the edge of the world.
function edges(c, G) {
  if (c.cx === 0) G.solid(-81, -10, -80, -80, 600, 80);
  if (c.cx === 14) G.solid(80, -10, -80, 81, 600, 80);
  if (c.cz === 0) G.solid(-80, -10, -81, 80, 600, -80);
}

// Split [a, b] into pieces no longer than max, with gaps between them. -> [[a0, b0], ...]
function split(G, a, b, min, max, gap) {
  if (b - a <= max) return [[a, b]];
  const cut = G.range(a + min, Math.min(b - min - gap, a + max));
  return [[a, cut], ...split(G, cut + gap, b, min, max, gap)];
}

/* ---------------- districts ---------------- */
function downtown(c, G) {
  const d = Math.hypot(c.ox, c.oz) / 520, tall = Math.max(30, 175 - 120 * d);
  // a cross street through the middle splits the chunk into four blocks
  G.paint(-70, -6, 70, 6, ROAD, 1); G.paint(-6, -70, 6, 70, ROAD, 1);
  for (const s of [-1, 1]) { G.paint(-70, s * 6, 70, s * 8, WALK, 2); G.paint(s * 6, -70, s * 8, 70, WALK, 2); }
  for (let t = -66; t < 66; t += 8) { G.paint(t, -0.12, t + 3.5, 0.12, LINE, 3, 0); G.paint(-0.12, t, 0.12, t + 3.5, LINE, 3, 0); }
  for (let t = -62; t <= 62; t += 16) if (Math.abs(t) > 12) for (const s of [-1, 1]) { G.tree(t, s * 7, 0.9); G.tree(s * 7, t, 0.9); }
  for (let t = -60; t < 60; t += 9) if (Math.abs(t) > 10 && G.R() < 0.3) G.car(t + 2, G.R() < 0.5 ? -4.6 : 4.6, false);
  const plaza = c.cx === 7 && c.cz === 7;
  let q = 0;
  for (const [bx0, bx1] of [[-70, -8], [8, 70]]) for (const [bz0, bz1] of [[-70, -8], [8, 70]]) {
    q++;
    if ((plaza && q === 1) || (!plaza && G.R() < 0.08)) { park(c, G, bx0, bz0, bx1, bz1, plaza); continue; }
    const kind = G.R(), glass = G.R() < 0.45;
    const lots = kind < 0.35 ? [[bx0, bz0, bx1, bz1]] : kind < 0.75
      ? (G.R() < 0.5 ? [[bx0, bz0, bx1, (bz0 + bz1) / 2 - 2], [bx0, (bz0 + bz1) / 2 + 2, bx1, bz1]] : [[bx0, bz0, (bx0 + bx1) / 2 - 2, bz1], [(bx0 + bx1) / 2 + 2, bz0, bx1, bz1]])
      : [[bx0, bz0, (bx0 + bx1) / 2 - 2, (bz0 + bz1) / 2 - 2], [(bx0 + bx1) / 2 + 2, bz0, bx1, (bz0 + bz1) / 2 - 2], [bx0, (bz0 + bz1) / 2 + 2, (bx0 + bx1) / 2 - 2, bz1], [(bx0 + bx1) / 2 + 2, (bz0 + bz1) / 2 + 2, bx1, bz1]];
    for (const [lx0, lz0, lx1, lz1] of lots) {
      G.paint(lx0, lz0, lx1, lz1, 0x8f8c86, 2, 1);
      const h = Math.round(G.range(0.35, 1) * tall / (lots.length > 2 ? 1.6 : 1)), low = h <= 26;
      const ins = low ? 1.8 : 1.2, face = lz0 > 0 ? 'n' : 's';
      if (!low && G.R() < 0.5 && lx1 - lx0 > 24 && lz1 - lz0 > 24) {   // podium with a tower on top
        const ph = Math.round(G.range(6, 10)), s = G.range(4, 7), tc = G.pick(glass ? PAL.glass : PAL.downtown);
        G.building(lx0 + ins, lz0 + ins, lx1 - ins, lz1 - ins, ph, G.pick(PAL.downtown), { win: WIN.office, noLift: true });
        G.building(lx0 + ins + s, lz0 + ins + s, lx1 - ins - s, lz1 - ins - s, h, tc, { win: glass ? WIN.glass : WIN.office, noLift: true });
        // the tower's lift starts at a door in the podium's street wall
        const n = face === 's' ? 1 : -1;
        lift(G, (lx0 + lx1) / 2, face === 's' ? lz1 - ins : lz0 + ins, 0, n, (lx0 + lx1) / 2, (lz0 + lz1) / 2, h, tc);
        c.buildings[c.buildings.length - 1].up = 'lift';
      } else G.building(lx0 + ins, lz0 + ins, lx1 - ins, lz1 - ins, h, G.pick(glass && !low ? PAL.glass : PAL.downtown), { win: glass && !low ? WIN.glass : WIN.office, stairs: low, face, hollow: low ? 0.35 : 0 });
    }
  }
}
function park(c, G, x0, z0, x1, z1, plaza) {
  G.paint(x0, z0, x1, z1, plaza ? 0xb9b2a2 : 0x5f8048, 2);
  const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
  if (plaza) {   // Velos Square: a fountain and a statue on a plinth
    G.cyl(mx, mz, 7, 0, 0.7, 0xa8a49a, 2); G.cyl(mx, mz, 6.2, 0.7, 0.75, 0x4f7fa0, 1, false);
    G.blk(mx - 1.2, 0.7, mz - 1.2, mx + 1.2, 3.2, mz + 1.2, 0x8f8a80, 1); G.part(mx - 0.5, 3.2, mz - 0.5, mx + 0.5, 6, mz + 0.5, 0x6a7a6a, 1);
  }
  for (let i = 0; i < 18; i++) {
    const x = G.range(x0 + 3, x1 - 3), z = G.range(z0 + 3, z1 - 3);
    if (Math.hypot(x - mx, z - mz) > 10) G.tree(x, z, G.range(0.8, 1.3));
  }
  for (let i = 0; i < 6; i++) { const x = G.range(x0 + 4, x1 - 6), z = G.range(z0 + 4, z1 - 4); if (Math.hypot(x - mx, z - mz) > 9) G.blk(x, 0, z, x + 1.8, 0.45, z + 0.5, 0x6a4a32, 0); }
}

function slums(c, G) {
  // lanes and alleys: the chunk is cut and cut again with 3-4.5 m gaps until the lots are house sized
  G.paint(-70, -70, 70, 70, DIRT, 1);
  const houses = [];
  const cut = (x0, z0, x1, z1, depth) => {
    const W = x1 - x0, D = z1 - z0;
    if ((W < 22 && D < 22) || depth > 7) { lot(x0, z0, x1, z1); return; }
    const gap = depth < 2 ? 6 : G.range(3, 4.5), alongX = W > D;
    const a = alongX ? x0 : z0, b = alongX ? x1 : z1, at = G.range(a + (b - a) * 0.35, a + (b - a) * 0.65);
    if (depth < 2) { if (alongX) G.paint(at, z0, at + gap, z1, 0x55524c, 1); else G.paint(x0, at, x1, at + gap, 0x55524c, 1); }
    if (alongX) { cut(x0, z0, at, z1, depth + 1); cut(at + gap, z0, x1, z1, depth + 1); } else { cut(x0, z0, x1, at, depth + 1); cut(x0, at + gap, x1, z1, depth + 1); }
  };
  const lot = (x0, z0, x1, z1) => {
    const W = x1 - x0, D = z1 - z0;
    if (W < 6 || D < 6 || G.R() < 0.1) {   // a yard: junk, a shed, maybe a tree
      if (W > 3 && D > 3) {
        G.blk(x0 + 0.5, 0, z0 + 0.5, x0 + Math.min(W - 0.5, 2.4), 2.2, z0 + Math.min(D - 0.5, 2), 0x6f6a60, 1);
        if (hash(Math.round((c.ox + x0) * 4), Math.round((c.oz + z0) * 4), 37) < 0.35) G.spot(x0 + 0.5 + (Math.min(W - 0.5, 2.4) - 0.5) / 2, 1, z0 + Math.min(D - 0.5, 2) + 0.5, 'shed');
      }
      if (W > 6 && D > 6) G.tree((x0 + x1) / 2 + 1, (z0 + z1) / 2 + 1, 0.8);
      return;
    }
    const floors = 1 + Math.floor(G.R() * G.R() * 4), h = floors * 3, st = floors >= 2 && G.R() < 0.4 && W > 9 && D > 9;
    const ins = st ? 1.6 : 0.3, hx0 = x0 + ins, hz0 = z0 + ins, hx1 = x1 - ins, hz1 = z1 - ins;
    G.building(hx0, hz0, hx1, hz1, h, G.pick(PAL.slums), { win: WIN.house, stairs: st, hollow: 0.45 });
    houses.push({ x0: hx0, z0: hz0, x1: hx1, z1: hz1, h });
    if (G.R() < 0.5) G.cyl(G.range(hx0 + 1, hx1 - 1), G.range(hz0 + 1, hz1 - 1), 0.7, h, h + 1.3, 0x3a5f8a, 0);
    if (G.R() < 0.4) G.part(hx0 + 1, h, hz0 + 1, hx0 + 1.1, h + 3, hz0 + 1.1, 0x333333, 0);   // antenna
  };
  cut(-70, -70, 70, 70, 0);
  // planks between roofs of the same height across an alley: a way over Lowtown without touching the street
  for (let i = 0; i < houses.length; i++) for (let j = i + 1; j < houses.length; j++) {
    const a = houses[i], b = houses[j];
    if (a.h !== b.h || a.h < 6) continue;
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
    const gx = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1), gz = Math.max(a.z0, b.z0) - Math.min(a.z1, b.z1);
    if (oz > 3 && gx > 1 && gx < 5) {
      const z = Math.max(a.z0, b.z0) + oz / 2, xa = Math.min(a.x1, b.x1), xb = Math.max(a.x0, b.x0);
      G.blk(xa - 0.3, a.h - 0.15, z - 0.6, xb + 0.3, a.h + 0.02, z + 0.6, 0x7a5a3a, 1);
    } else if (ox > 3 && gz > 1 && gz < 5) {
      const x = Math.max(a.x0, b.x0) + ox / 2, za = Math.min(a.z1, b.z1), zb = Math.max(a.z0, b.z0);
      G.blk(x - 0.6, a.h - 0.15, za - 0.3, x + 0.6, a.h + 0.02, zb + 0.3, 0x7a5a3a, 1);
    } else if (ox > 2 && gz > 1 && gz < 5 && G.R() < 0.5) {   // washing line
      const x = Math.max(a.x0, b.x0) + ox / 2;
      G.part(x - 0.02, 4.2, Math.min(a.z1, b.z1), x + 0.02, 4.24, Math.max(a.z0, b.z0), 0xdddddd, 0);
    }
  }
}

function industrial(c, G) {
  G.paint(-70, -70, 70, 70, 0x77736b, 1);
  const lots = [];
  if (G.R() < 0.65) {   // a service road splits the works in two
    const at = Math.round(G.range(-20, 20)), x = G.R() < 0.5;
    if (x) { G.paint(at - 5, -70, at + 5, 70, ROAD, 1); lots.push([-70, -70, at - 5, 70, 'e'], [at + 5, -70, 70, 70, 'w']); }
    else { G.paint(-70, at - 5, 70, at + 5, ROAD, 1); lots.push([-70, -70, 70, at - 5, 's'], [-70, at + 5, 70, 70, 'n']); }
  } else lots.push([-70, -70, 70, 70, G.pick(['n', 's', 'e', 'w'])]);
  for (const [x0, z0, x1, z1, gate] of lots) works(G, x0 + 2, z0 + 2, x1 - 2, z1 - 2, gate);
}
// A fenced yard with a hall, tanks, a chimney and stacked containers.
function works(G, x0, z0, x1, z1, gate) {
  fence(G, x0, z0, x1, z1, gate);
  const W = x1 - x0, D = z1 - z0, alongX = W >= D, k = G.range(0.5, 0.62);
  const hall = alongX ? [x0 + 3, z0 + 3, x0 + W * k, z1 - 3] : [x0 + 3, z0 + 3, x1 - 3, z0 + D * k];
  const yard = alongX ? [x0 + W * k + 3, z0 + 3, x1 - 3, z1 - 3] : [x0 + 3, z0 + D * k + 3, x1 - 3, z1 - 3];
  const h = Math.round(G.range(9, 16));
  G.building(hall[0] + 1.6, hall[1] + 1.6, hall[2] - 1.6, hall[3] - 1.6, h, G.pick(PAL.industrial), { win: WIN.none, stairs: true, hollow: 0.6 });
  if (G.R() < 0.7) { const cx = hall[2] - 4, cz = hall[1] + 4; G.blk(cx - 1.3, h, cz - 1.3, cx + 1.3, h + G.range(16, 34), cz + 1.3, 0x7a6a62, 2); }
  const [yx0, yz0, yx1, yz1] = yard;
  if (yx1 - yx0 < 8 || yz1 - yz0 < 8) return;
  let y = yz0;
  const tanks = Math.floor(G.range(1, 4));
  for (let i = 0; i < tanks && y < yz1 - 10; i++) {
    const r = Math.min(G.range(3, 6), (yx1 - yx0) / 2 - 1);
    G.cyl((yx0 + yx1) / 2, y + r + 1, r, 0, G.range(6, 13), G.pick([0xc8c4b8, 0x9aa0a4, 0xb0a080]), 2);
    y += r * 2 + 3;
  }
  for (; y < yz1 - 6.5; y += 9) containers(G, yx0, y, yx1, y + 6.1, 3);
}
function fence(G, x0, z0, x1, z1, gate) {
  const F = 0x55595e, t = 0.12, hh = 2.2, g0 = -5, g1 = 5, mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
  const run = (ax, az, bx, bz) => G.blk(ax, 0, az, bx, hh, bz, F, 0);
  for (const [side, a, b, fixed, isX] of [['n', x0, x1, z0, true], ['s', x0, x1, z1, true], ['w', z0, z1, x0, false], ['e', z0, z1, x1, false]]) {
    const m = isX ? mx : mz;
    const parts = side === gate ? [[a, m + g0], [m + g1, b]] : [[a, b]];
    for (const [p, q] of parts) if (q > p) isX ? run(p, fixed - t, q, fixed + t) : run(fixed - t, p, fixed + t, q);
  }
}
// Rows of shipping containers, stacked 1 to 4 high, with lanes between the rows.
function containers(G, x0, z0, x1, z1, maxH) {
  for (let x = x0; x + 2.44 <= x1; x += G.R() < 0.2 ? 5.5 : 2.6) {
    const n = 1 + Math.floor(G.R() * maxH), len = z1 - z0 >= 12.2 && G.R() < 0.4 ? 12.2 : 6.1;
    for (let i = 0; i < n; i++) G.part(x, i * 2.6, z0, x + 2.44, i * 2.6 + 2.55, z0 + len, G.pick(PAL.box), 2);
    G.solid(x, 0, z0, x + 2.44, n * 2.6, z0 + len);
    if (hash(Math.round((G.c.ox + x) * 4), Math.round((G.c.oz + z0) * 4), 35) < 0.025) G.spot(x + 1.22, 1.2, z0 - 0.4, 'container');
  }
}

function harbor(c, G) {
  G.paint(-70, -70, 70, 70, 0x86837c, 1);
  const kind = c.cz === 10 ? 0 : hash(c.cx, c.cz, 9);
  if (kind < 0.4) {   // warehouses
    for (const [z0, z1] of split(G, -68, 66, 20, 34, 8)) {
      for (const [x0, x1] of split(G, -68, 68, 30, 60, 8)) G.building(x0 + 1.6, z0 + 1.6, x1 - 1.6, z1 - 1.6, Math.round(G.range(8, 14)), G.pick(PAL.harbor), { win: WIN.none, stairs: true, hollow: 0.6 });
      if (z1 < 60) for (let x = -60; x < 60; x += 14) if (G.R() < 0.3) G.car(x, z1 + 4, false);
    }
  } else {   // container yard under gantry cranes
    for (let z = -66; z < 60; z += 10) containers(G, -68, z, 68, z + 6.1, 4);
    for (let k = 0; k < 2; k++) {
      const x = G.range(-50, 50);
      for (const zz of [-68.6, 68.6]) { G.blk(x - 0.8, 0, zz - 0.8, x + 0.8, 34, zz + 0.8, 0xd0a020, 2); G.blk(x + 11.2, 0, zz - 0.8, x + 12.8, 34, zz + 0.8, 0xd0a020, 2); }
      G.part(x - 1, 34, -69.4, x + 13, 36.5, 69.4, 0xd0a020, 2);
      G.part(x + 3, 30, -6, x + 9, 34, 6, 0x5a5f66, 1);
    }
  }
}

function mountains(c, G, R) {
  const { ox, oz } = c;
  for (let i = 0; i < 140; i++) {
    const x = G.range(-78, 78), z = G.range(-78, 78), wx = ox + x, wz = oz + z;
    if (roadAt(wx, wz) || Math.hypot(wx - ST.x, wz - ST.z) < 52 || wz > WORLD.shore - 6) continue;
    const hh = heightAt(wx, wz);
    if (hh > 150 && R() < 0.6) continue;   // thin out near the snowy tops
    G.tree(x, z, G.range(0.8, 1.6), 'pine');
  }
  for (let i = 0; i < 14; i++) {
    const x = G.range(-75, 75), z = G.range(-75, 75), wx = ox + x, wz = oz + z, s = G.range(1, 3.5);
    if (roadAt(wx, wz) || Math.hypot(wx - ST.x, wz - ST.z) < 52 || wz > WORLD.shore - 6) continue;
    const y = heightAt(wx, wz);
    G.blk(x - s, y - 1.5, z - s * 0.8, x + s, y + s * 0.9, z + s * 0.8, G.pick([0x7d7a74, 0x6a6862, 0x8a867e]), 1);
  }
  if (R() < 0.45) {   // a cabin on a flat spot
    for (let t = 0; t < 8; t++) {
      const x = G.range(-60, 60), z = G.range(-60, 60), wx = ox + x, wz = oz + z;
      if (Math.hypot(wx - ST.x, wz - ST.z) < 100 || wz > WORLD.shore - 20) continue;
      const hs = [[-4, -3], [4, -3], [-4, 3], [4, 3]].map(([a, b]) => heightAt(wx + a, wz + b)), lo = Math.min(...hs), hi = Math.max(...hs);
      if (hi - lo > 2.5 || roadAt(wx, wz)) continue;
      G.blk(x - 4, lo - 1, z - 3, x + 4, hi + 3.4, z + 3, 0x7a5638, 2, WIN.house);
      G.part(x - 4.4, hi + 3.4, z - 3.4, x + 4.4, hi + 3.8, z + 3.4, 0x4a3a30, 1);
      c.buildings.push({ x0: ox + x - 4, z0: oz + z - 3, x1: ox + x + 4, z1: oz + z + 3, h: hi + 3.4, c: 0x7a5638 });
      break;
    }
  }
  // supply crates beside the mountain roads (their own random numbers, so the hills above stay as they were)
  const LR = rng(Math.floor(hash(c.cx, c.cz, 65) * 4294967296));
  for (let i = 0, got = 0; i < 40 && got < 3; i++) {
    const x = -70 + LR() * 140, z = -70 + LR() * 140, wx = ox + x, wz = oz + z, y = heightAt(wx, wz);
    if (roadAt(wx, wz) || !roadAt(wx + 6, wz) && !roadAt(wx - 6, wz) && !roadAt(wx, wz + 6) && !roadAt(wx, wz - 6)) continue;
    if (Math.abs(heightAt(wx + 1.5, wz) - heightAt(wx - 1.5, wz)) + Math.abs(heightAt(wx, wz + 1.5) - heightAt(wx, wz - 1.5)) > 1.6 || wz > WORLD.shore - 10) continue;
    if (c.boxes.some(b => wx > b.min[0] - 1.5 && wx < b.max[0] + 1.5 && wz > b.min[2] - 1.5 && wz < b.max[2] + 1.5)) continue;
    G.blk(x - 0.6, y - 0.3, z - 0.45, x + 0.6, y + 0.85, z + 0.45, 0x6a5232, 0);
    G.spot(x, y + 0.5, z + 1.0, 'crate');
    got++;
  }
  if (c.cx === chunkOf(ST.x) && c.cz === chunkOf(ST.z)) station(c, G);
}
// Greyridge Radio Station: a fenced compound on a levelled pad with a tall mast and a dish.
function station(c, G) {
  const x = ST.x - c.ox, z = ST.z - c.oz, y = stationH;
  const raise = (x0, z0, x1, z1, h, col, o) => {   // a building on the pad: build at 0 and raise it
    const n0 = c.parts.length, b0 = c.boxes.length, d0 = c.doors.length, f0 = c.buildings.length, y0 = c.cyl.length;
    G.building(x0, z0, x1, z1, h, col, o);
    for (let i = n0; i < c.parts.length; i++) { c.parts[i].b[1] += y; c.parts[i].b[4] += y; }
    for (let i = b0; i < c.boxes.length; i++) { c.boxes[i].min[1] += y; c.boxes[i].max[1] += y; }
    for (let i = d0; i < c.doors.length; i++) { c.doors[i].y += y; c.doors[i].to.y += y; }
    for (let i = f0; i < c.buildings.length; i++) c.buildings[i].h += y;
    for (let i = y0; i < c.cyl.length; i++) { c.cyl[i].y0 += y; c.cyl[i].y1 += y; }
  };
  G.blk(x - 40, y - 6, z - 40, x + 40, y, z + 40, 0x8a8780, 2);
  const fz = (z0, z1, xx) => G.blk(xx - 0.1, y, z0, xx + 0.1, y + 2.4, z1, 0x55595e, 0);
  const fx = (x0, x1, zz) => G.blk(x0, y, zz - 0.1, x1, y + 2.4, zz + 0.1, 0x55595e, 0);
  fz(z - 38, z + 38, x - 38); fz(z - 38, z + 38, x + 38); fx(x - 38, x + 38, z - 38); fx(x - 38, x - 6, z + 38); fx(x + 6, x + 38, z + 38);
  raise(x - 30, z - 30, x - 12, z - 16, 9, 0x9aa0a4, { win: WIN.house, stairs: true });
  raise(x + 14, z - 28, x + 30, z - 14, 6, 0xb0a890, { win: WIN.house });
  raise(x - 28, z + 12, x - 16, z + 24, 4, 0x8a9a8a, { win: WIN.none });
  for (const [a, b] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) G.blk(x + a - 0.2 + 8, y, z + b - 0.2 + 6, x + a + 0.2 + 8, y + 62, z + b + 0.2 + 6, 0xc04030, 2);
  for (let k = 6; k < 62; k += 6) G.part(x + 5.8, y + k, z + 3.8, x + 10.2, y + k + 0.25, z + 8.2, 0xd8d8d8, 1);
  G.cyl(x + 20, z + 18, 4, y, y + 1.2, 0x9a9a9a, 1); G.cyl(x + 20, z + 18, 3.2, y + 3, y + 3.5, 0xe6e6e6, 1, false);
  G.blk(x + 19.6, y + 1.2, z + 17.6, x + 20.4, y + 3, z + 18.4, 0x666666, 1);
}

function sea(c, G) {
  if (c.cz !== 13) return;
  const p = pierOf(c.cx);
  if (!p) return;
  const x0 = p.x0 - c.ox, x1 = p.x1 - c.ox, z0 = p.z0 - c.oz, z1 = p.z1 - c.oz;
  G.blk(x0, -6, z0, x1, 0, z1, 0xa29e94, 2);
  G.solid(x0 - 1, 0, z0, x0, 300, z1 + 1); G.solid(x1, 0, z0, x1 + 1, 300, z1 + 1); G.solid(x0, 0, z1, x1, 300, z1 + 1);
  for (let z = z0 + 4; z < z1; z += 8) for (const xx of [x0 + 0.3, x1 - 0.3]) G.blk(xx - 0.2, 0, z - 0.2, xx + 0.2, 0.6, z + 0.2, 0x2d2f33, 0);
  if (c.cx === 7) {   // the bay lighthouse at the end of the long pier
    const lx = (x0 + x1) / 2, lz = z1 - 5;
    G.cyl(lx, lz, 2.6, 0, 18, 0xf2efe6, 2); G.cyl(lx, lz, 2.7, 6, 9, 0xc03028, 2, false); G.cyl(lx, lz, 2, 18, 21, 0xf0d070, 2);
  } else {   // a boat moored beside the pier
    const bx = x1 + 1.5, bz = G.range(z0 + 8, Math.max(z0 + 9, z1 - 22));
    G.blk(bx, -1, bz, bx + 5, 1, bz + 16, G.pick([0xe8e8e0, 0x2f5f9a, 0x9a3a2e]), 2);
    G.part(bx + 1, 1, bz + 9, bx + 4, 3.2, bz + 14, 0xdedad0, 1);
  }
}

/* ---------------- questions about the world ---------------- */
// Collision boxes for anything inside chunk (cx, cz), including those of neighbours that reach 6 m into it.
export function collisionFor(cx, cz) {
  const c = chunkData(cx, cz);
  if (!c) return EMPTY;
  if (c.col) return c.col;
  const pad = 6, list = c.boxes.slice();
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    if (!i && !j) continue;
    const n = chunkData(cx + i, cz + j);
    if (n) for (const b of n.boxes) if (b.max[0] > c.x0 - pad && b.min[0] < c.x1 + pad && b.max[2] > c.z0 - pad && b.min[2] < c.z1 + pad) list.push(b);
  }
  if (!list.length) return (c.col = EMPTY);
  boxGrid(list);
  c.col = list;
  return list;
}
const EMPTY = boxGrid([{ min: [1e6, 0, 1e6], max: [1e6 + 1, 1, 1e6 + 1] }]);
export const collisionAt = (x, z) => collisionFor(chunkOf(x), chunkOf(z));

// Nearest hit along a ray against buildings, props and the ground (terrain too). -> distance, or maxT
export function rayWorld(o, d, maxT = 300) {
  let t = maxT;
  const seen = new Set();
  for (let s = 0; s <= maxT + 20; s += 20) {
    const k = Math.min(s, maxT), x = o[0] + d[0] * k, z = o[2] + d[2] * k, cx = chunkOf(x), cz = chunkOf(z), key = chunkKey(cx, cz);
    if (seen.has(key)) continue;
    seen.add(key);
    t = Math.min(t, rayMap(o, d, collisionFor(cx, cz), t));
  }
  // the mountain ground: march, then halve the step a few times
  if (mountainness(o[0], o[2]) > 0 || mountainness(o[0] + d[0] * t, o[2] + d[2] * t) > 0 || mountainness(o[0] + d[0] * t / 2, o[2] + d[2] * t / 2) > 0) {
    const below = k => o[1] + d[1] * k < heightAt(o[0] + d[0] * k, o[2] + d[2] * k);
    for (let k = 1.5; k < t; k += 1.5) if (below(k)) {
      let a = k - 1.5, b = k;
      for (let i = 0; i < 5; i++) { const m = (a + b) / 2; if (below(m)) b = m; else a = m; }
      t = b;
      break;
    }
  }
  return t;
}

// The roof (or other top surface) right under (x, z), or the ground. minArea skips small things (roof vents, hatches).
export function topAt(x, z, below = 1e4, minArea = 0) {
  let y = heightAt(x, z);
  for (const b of collisionAt(x, z)) if (x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2] && b.max[1] < below && b.max[1] > y && b.max[1] < 300 && (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]) >= minArea) y = b.max[1];
  return y;
}
const blocked = (x, y, z, list) => list.some(b => x + 0.4 > b.min[0] && x - 0.4 < b.max[0] && z + 0.4 > b.min[2] && z - 0.4 < b.max[2] && y + 1.8 > b.min[1] && y + 0.05 < b.max[1]);
// A spot near (x, z) where a person fits: on the ground, or on the roof below there when roof is true.
export function freeSpot(x, z, roof = false) {
  for (let r = 0; r <= 40; r += 1.5) {
    const n = r ? Math.max(8, Math.round(r * 2)) : 1;
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      const g = heightAt(px, pz), y = roof ? topAt(px, pz, 1e4, 12) : topAt(px, pz, Math.max(g, 0) + 0.3);
      if (!blocked(px, y, pz, collisionAt(px, pz))) return { x: px, y, z: pz };
    }
  }
  return { x, y: heightAt(x, z), z };
}

// Walks a body (physics.js shape: x, y, z, vx, vy, vz, ground, cr) through the city and over the mountain ground.
// Slopes steeper than about 50 degrees stop you; going downhill keeps your feet on the ground.
export function moveBody(p, ix, iz, speed, dt) {
  const ox = p.x, oz = p.z, oy = p.y, was = p.ground;
  step(p, ix, iz, speed, dt, collisionAt(p.x, p.z));
  const g = heightAt(p.x, p.z);
  if (p.y < g && p.y > g - 2.5) {   // far below the ground is a tunnel, whose floor holds you up
    const climb = g - Math.max(oy, heightAt(ox, oz)), run = Math.hypot(p.x - ox, p.z - oz);
    if (climb > 0.05 && climb > run * 1.25 + 0.02) { p.x = ox; p.z = oz; p.vx *= 0.3; p.vz *= 0.3; p.y = Math.max(p.y, heightAt(ox, oz)); }
    else p.y = g;
    p.vy = Math.max(0, p.vy); p.ground = true;
  } else if (!p.ground && was && p.vy <= 0 && g > 0 && p.y - g < 0.6) { p.y = g; p.vy = 0; p.ground = true; }
}
