// Himalaya Strike: a counter-terror operation high in the mountains. Red is the strike force that comes up the
// valley from the south, Blue is the Black Ridge cell dug in at the pass to the north. All of it is made up.
// The mountains are terraces of 'slope' boxes, each step low enough to walk (and drive) up.
// Tanks, helicopters and fighter jets wait at both bases (see vehicles.js); each match plays one mission (MISSIONS).
import { spawnLine, pavilion } from './landkit.js';

export const RISE = 0.45;
// A terraced mountain: steps of RISE, each one kx (along x) and kz (along z) smaller on every side than the one below.
// Three boxes per step, so the corners look rounded.
function massif(cx, cz, rx, rz, steps, kx, kz, seed) {
  const out = [];
  for (let i = 0; i < steps; i++) {
    const w = Math.sin(i * 1.7 + seed) * 0.35, v = Math.cos(i * 1.3 + seed) * 0.3;
    const x0 = cx - rx + kx * i + w, x1 = cx + rx - kx * i + w, z0 = cz - rz + kz * i + v, z1 = cz + rz - kz * i + v, W = x1 - x0, D = z1 - z0;
    const a = Math.min(5, W * 0.2), b = Math.min(5, D * 0.2);
    for (const [p, q] of [[a, 0], [a / 2, b / 2], [0, b]]) out.push([(x0 + x1) / 2, (z0 + z1) / 2, W - 2 * p, D - 2 * q, RISE * (i + 1), 'slope']);
  }
  return out;
}
const SLOPES = [
  ...massif(0, 2, 22, 16, 20, 0.9, 0.6, 0),        // the summit in the middle, a relay mast on top
  ...massif(-44, -22, 16, 13, 14, 0.9, 0.75, 2),   // west peak with the old monastery
  ...massif(42, 26, 18, 14, 16, 0.9, 0.7, 4),      // east peak above the pass
  ...massif(-30, 36, 9, 7, 7, 0.9, 0.7, 6),        // foothills
  ...massif(30, -36, 9, 7, 7, 0.9, 0.7, 8),
];
const up = (x, z) => SLOPES.reduce((y, [cx, cz, sx, sz, h]) => (h > y && Math.abs(x - cx) < sx / 2 && Math.abs(z - cz) < sz / 2 ? h : y), 0);
// Puts something on the mountain: it stands on the lowest step it touches.
const on = (x, z, sx, sz, h, kind, lift = 0) => [x, z, sx, sz, h, kind, lift + Math.min(...[-1, 1].flatMap(a => [-1, 1].map(b => up(x + a * sx / 2 * 0.98, z + b * sz / 2 * 0.98))))];
export const groundOf = up;
export const SUMMIT = [0, 2, up(0, 2)];   // where the relay stands

const sand = (x, z, w, d) => on(x, z, w, d, 1.05, 'sandbag');
const tent = (x, z, turned) => turned ? [x, z, 6, 4, 2.4, 'tent'] : [x, z, 4, 6, 2.4, 'tent'];
const pines = list => list.map(([x, z, h = 5]) => on(x, z, 0.6, 0.6, h, 'pine'));
const rocks = list => list.map(([x, z, s]) => on(x, z, s, s * 0.8, s * 0.7, 'rock'));

/* ---- the missions: one per match ---- */
export const MISSIONS = {
  caches: {
    name: 'Operation Black Ridge', short: 'Destroy the weapon caches',
    brief: 'Intel: the Black Ridge cell keeps explosives for an attack on the valley towns in three caches at the pass.',
    red: 'Destroy the 3 weapon caches in the terror camp. Each is worth 3 points, all three win the match.',
    blue: 'Guard the 3 weapon caches. If all three go up, the strike force wins.',
  },
  summit: {
    name: 'Operation Thin Air', short: 'Hold the summit relay',
    brief: 'The cell sends its detonation codes through a radio relay on the summit. Whoever holds the mast controls the codes.',
    red: 'Take the relay on the summit and hold it. Every 6 seconds you hold it alone scores 1.',
    blue: 'Keep the relay on the summit. Every 6 seconds you hold it alone scores 1.',
  },
  air: {
    name: 'Operation Iron Sky', short: 'Win the air and the road',
    brief: 'Both sides have brought armour and aircraft up the pass. Whoever owns the sky and the road owns the mountain.',
    red: 'Destroy enemy tanks, jets and helicopters: 3 points each. Downing an enemy gunship scores 2.',
    blue: 'Destroy enemy tanks, jets and helicopters: 3 points each. Downing an enemy gunship scores 2.',
  },
};
export const MISSION_IDS = Object.keys(MISSIONS);
export const TEAM_NAMES = { red: 'Strike Force', blue: 'Black Ridge cell' };
export const CACHES = [[-16, 55], [10, 60.5], [31, 52]].map(([x, z]) => [x, up(x, z), z]);
export const CACHE = { hp: 700, size: [1.8, 1.3, 1.4], points: 3 };
export const HOLD = { radius: 5.5, every: 6 };

/* ---- the land ---- */
export const HIMALAYA = {
  name: 'Himalaya Strike', desc: 'A terror cell on the roof of the world: tanks, jets, helicopters', size: [60, 70], air: true, focus: 30, killLimit: 25,
  spawns: spawnLine(-66.5, [-30, -20, -10, 0, 10, 20, 30]),
  blue: spawnLine(66.5, [-30, -20, -10, 0, 10, 20, 30]),
  // [kind, x, z, yaw, team]; yaw π faces +z (toward Blue), 0 faces -z
  vehicles: [
    ['tank', -24, -53, Math.PI, 'red'], ['tank', 22, -53, Math.PI, 'red'], ['heli', -8, -59, Math.PI, 'red'], ['jet', 50, -60, Math.PI, 'red'],
    ['tank', 24, 53, 0, 'blue'], ['tank', -22, 53, 0, 'blue'], ['heli', 8, 59, 0, 'blue'], ['jet', -50, 60, 0, 'blue'],
  ],
  mission: true,
  whole: [
    ...SLOPES,
    /* ---- Forward base Tango (Red) ---- */
    tent(-36, -62), tent(-14, -63, true), tent(14, -63, true), tent(34, -62), [-44, -56, 2.5, 6, 2.3, 'truck'], [40, -55, 6, 2.5, 2.3, 'truck'],
    [-30, -54, 4, 0.9, 1.05, 'sandbag'], [-6, -52, 4, 0.9, 1.05, 'sandbag'], [8, -51.5, 4, 0.9, 1.05, 'sandbag'], [30, -50, 4, 0.9, 1.05, 'sandbag'], [-16, -48, 0.9, 4, 1.05, 'sandbag'], [16, -47, 0.9, 4, 1.05, 'sandbag'],
    [-3, -64, 1.2, 1.2, 1.2, 'crate'], [-1.6, -64, 1.2, 1.2, 1.2, 'crate'], [-2.3, -64, 1.2, 1.2, 1.2, 'crate', 1.2], [24, -64, 0.8, 0.8, 1.1, 'barrel'], [25, -64.6, 0.8, 0.8, 1.1, 'barrel'], [-24, -65, 1.2, 1.2, 1.2, 'crate'],
    [-40, -46, 6.1, 2.6, 2.6, 'container'], [38, -44, 2.6, 6.1, 2.6, 'container'], [0, -45, 1.8, 2.6, 1.3, 'cannon'],
    /* ---- the valley road and the river gorge ---- */
    ...rocks([[-12, -36, 2.2], [14, -30, 1.8], [-20, -22, 2.4], [20, -18, 2], [-8, -26, 1.4], [26, -6, 2.2], [-27, 6, 2], [6, -34, 1.6], [-34, 14, 1.8], [30, 8, 1.6], [-14, 30, 2.2], [16, 34, 2], [-4, 38, 1.4], [4, 44, 1.8]]),
    [-6, -40, 6, 2.5, 2.3, 'truck'], [18, -40, 1.8, 3.4, 1.3, 'cart'], [-22, -32, 4, 0.9, 1.05, 'sandbag'], [10, -24, 0.9, 4, 1.05, 'sandbag'], [-14, -14, 4, 0.9, 1.05, 'sandbag'],
    [26, -22, 1.2, 1.2, 1.2, 'crate'], [-34, -2, 1.2, 1.2, 1.2, 'crate'], [34, 0, 0.8, 0.8, 1.1, 'barrel'],
    ...pines([[-52, -48], [-48, -40], [-56, -36], [58, -46], [58.5, -37], [58, -28], [-58, 2], [-58.5, 8], [56, 4], [-58, 46], [-57.5, 53], [54, 46], [50, 52, 6], [-10, -46], [12, -44]]),
    /* ---- the summit: trenches on the way up, the relay mast at the top ---- */
    ...[[-12, -10], [10, -11], [-16, 8], [16, 10], [-6, 14], [8, -4], [-8, -4]].map(([x, z]) => sand(x, z, 3.6, 0.8)),
    ...rocks([[-18, -6, 1.4], [18, -2, 1.6], [-10, 12, 1.2], [12, 14, 1.3], [4, -8, 1.1]]),
    on(0, 2, 0.6, 0.6, 9, 'mast'), on(2.6, 3.6, 1.6, 1.2, 1.4, 'crate'), on(-2.4, 0.4, 2.2, 1.4, 1.4, 'stone'), on(-2.2, 4.2, 0.8, 0.8, 1.1, 'barrel'),
    /* ---- the old monastery on the west peak ---- */
    on(-44, -22, 3, 3, 4.2, 'stupa'), on(-48.5, -19.5, 4, 0.7, 2.4, 'stone'), on(-48.5, -24.5, 0.7, 4, 2.4, 'stone'), on(-40, -26, 3, 0.7, 2.2, 'stone'), on(-39.5, -18.5, 0.7, 3, 2.2, 'stone'),
    ...rocks([[-50, -28, 1.6], [-36, -14, 1.4], [-52, -14, 1.8]]),
    /* ---- the east peak: a gun nest over the pass ---- */
    on(42, 26, 1.8, 2.6, 1.3, 'cannon'), on(42, 23, 5, 0.9, 1.05, 'sandbag'), on(38.6, 25.5, 0.9, 4, 1.05, 'sandbag'), on(45.4, 25.5, 0.9, 4, 1.05, 'sandbag'),
    ...rocks([[34, 18, 1.6], [50, 32, 1.8], [48, 18, 1.4]]),
    /* ---- Black Ridge camp (Blue) at the pass ---- */
    tent(-34, 62), tent(-6, 63, true), tent(20, 64, true), tent(38, 62), [-44, 56, 2.5, 6, 2.3, 'truck'], [42, 57, 6, 2.5, 2.3, 'truck'],
    [-28, 50, 4, 0.9, 1.05, 'sandbag'], [-4, 49.5, 4, 0.9, 1.05, 'sandbag'], [14, 50, 4, 0.9, 1.05, 'sandbag'], [36, 48, 4, 0.9, 1.05, 'sandbag'], [-18, 46, 0.9, 4, 1.05, 'sandbag'], [20, 45, 0.9, 4, 1.05, 'sandbag'],
    [-10, 57, 3.4, 3.4, 4.6, 'fuel'], [-5, 57.5, 2.6, 2.6, 3.6, 'fuel'], [30, 60, 3, 3, 1.2, 'radar'], [3, 63.5, 1.2, 1.2, 1.2, 'crate'], [27, 66, 0.8, 0.8, 1.1, 'barrel'],
    [-40, 46, 6.1, 2.6, 2.6, 'container'], [40, 44, 2.6, 6.1, 2.6, 'container'], [-46, 66, 1.2, 1.2, 1.2, 'crate'],
    ...pavilion(4, 54, 5, 4, 0, 2.4, 'wood', 'canvas'),
  ],
  decor: [
    ...[[-8, -59], [8, 59]].map(([x, z]) => [x, z, 7, 7, 0.04, 'pad']),
    // prayer flags on two poles, along x or z
    [-30, -40, 16, 0.2, 3.2, 'flags'], [24, 40, 14, 0.2, 3.2, 'flags'], [-46, 40, 0.2, 12, 3, 'flags'], on(-44, -25.6, 9, 0.2, 3, 'flags'), on(-47.6, -22, 0.2, 8, 3, 'flags'), on(3.5, 2, 6, 0.2, 3, 'flags'), on(-3.5, 2, 6, 0.2, 2.6, 'flags'),
    ...[[-12, -30, 2], [14, -12, 1.6], [-24, 20, 2.2], [20, 24, 1.8], [-36, -36, 2], [34, 38, 1.6], [0, -50, 1.4], [-2, 46, 1.8], [40, -20, 2]].map(([x, z, r]) => [x, z, r * 2, r * 2, 0.06, 'crater', up(x, z)]),
    ...[[-24, -46], [6, -48], [-20, 42], [26, 46]].map(([x, z]) => [x, z, 6, 0.9, 0.9, 'wire']),
  ],
  theme: {
    skyTop: 0x2f5e9e, skyHor: 0xdbe6f0, fog: [0xd3dfe9, 120, 640], hemi: [0xe6effc, 0x8a8f98, 1.75], sun: [0xfff2dc, 3.0, [46, 64, -34]],
    ground: ['#c9d2d9', '#aab3ba', '#e3e8ec', '#8d8a80', '#f1f4f6'], perimeter: 0xd6d1c6, wall: 0xb9b6aa, far: ['peak', 0], particles: { color: 0xffffff, fall: 1.4, size: 0.06 }, vm: 1,
    front: { peaks: true, dirt: [0x4b463f, 0xcfd6db], dust: 0xe4eaee, fires: [[-6, 1.8, -40, 1], [-44, 3, 56, 0.9], [26, 1.6, -22, 0.8], [-130, 40, 160, 3.4], [140, 50, -90, 3.6], [90, 30, 180, 3]] },
  },
};

/* ---- the mountains around the land, where only aircraft go ---- */
const smooth = (a, b, v) => { const k = Math.max(0, Math.min(1, (v - a) / (b - a))); return k * k * (3 - 2 * k); };
export function peakHeight(x, z, hx = 60, hz = 70) {
  const d = Math.max(Math.abs(x) - hx, Math.abs(z) - hz);
  if (d <= 0) return 0;
  const ridge = Math.abs(Math.sin(x * 0.013 + z * 0.009 + 1) + Math.sin(z * 0.017 - x * 0.006) * 0.8);
  const bump = Math.sin(x * 0.05 + z * 0.03) * Math.sin(z * 0.045 - x * 0.02);
  // the valley goes on to the south and the north, so aircraft can come in low along it
  const valley = Math.abs(z) > hz ? 1 - smooth(12, 70, Math.abs(x + Math.sin(z * 0.012) * 30)) : 0;
  return (smooth(0, 6, d) * 3 + smooth(4, 230, d) * (60 + (1.8 - ridge) * 85 + bump * 14) + Math.min(d, 40) * 0.25) * (1 - valley * 0.7);
}
