// Bomb Hunt: a 4 v 4 team mode in Velos City. The rules and numbers, the play area, the team bases, and where a
// match hides its bomb, key fragments and informant terminals. Server, bots and browser all use this file; the
// places come from the city's own searchable spots (shared/velos/world.js), so every machine agrees on them.
import { WORLD, chunkData, chunkKey, chunkOf, districtAt, freeSpot, heightAt, rng } from './velos/world.js';

export const BH = {
  time: 900,        // seconds in a match; then the bomb goes off
  team: 4,          // players per team (bots fill the rest)
  frags: 5,         // key fragments hidden per match
  need: 3,          // fragments a team must hold for a defuse kit
  defuse: 10,       // seconds holding E at the bomb
  hack: 4,          // seconds holding E at a terminal
  search: 1.2,      // seconds holding E at a crate, trunk, safe ...
  reach: 2.4,       // metres from a thing you use
  respawn: 10,      // seconds dead
  protect: 3,       // seconds of spawn protection
  ping: 30,         // a carrier shows on the other team's map every this many seconds ...
  pingShow: 4,      // ... for this long
  hint: 50,         // metres: within this of a hidden fragment the screen edge flashes toward it
  see: 30,          // metres: the bomb is visible to anyone this close, kit or not
  wait: 20,         // seconds quick start waits for people before bots fill the teams
  end: 20,          // seconds on the results screen before the next match
  terminals: 8,
};

// The play area: about 1.5 km x 1.5 km across all five districts. Bases sit on arterial crossings at the far
// west (Lowtown) and far east (Ironworks).
export const ARENA = { x0: -760, x1: 760, z0: -840, z1: 680 };
export const inArena = (x, z, pad = 0) => x > ARENA.x0 + pad && x < ARENA.x1 - pad && z > ARENA.z0 + pad && z < ARENA.z1 - pad;
export const clampArena = (x, z) => [Math.max(ARENA.x0 + 1, Math.min(ARENA.x1 - 1, x)), Math.max(ARENA.z0 + 1, Math.min(ARENA.z1 - 1, z))];
export const TEAMS = ['red', 'blue'];
export const other = t => (t === 'red' ? 'blue' : 'red');
export const BASES = { red: { x: -720, z: 80, name: '레드 기지' }, blue: { x: 720, z: 80, name: '블루 기지' } };
export const ZONES = { harbor: '항구', downtown: '다운타운', industrial: '공업지대', slums: '슬럼가', mountains: '산악지대' };
export const zoneOf = (x, z) => { const d = districtAt(x, z); return ZONES[d] ? d : 'harbor'; };
export const TEAM_KO = { red: '레드팀', blue: '블루팀' };
export const SPOT_KO = { crate: '상자', safe: '금고', shed: '창고', roof: '옥상 보관함', locker: '지하 사물함', trunk: '차량 트렁크', container: '컨테이너' };
export const DIFFS = { easy: 0.22, normal: 0.5, hard: 0.85 };   // bot skill 0..1; 'auto' follows the players

// The map is cut into 8 x 8 sectors of 190 m (A1 in the north-west to H8 in the south-east). What the game reveals
// ("the bomb is in ...", a hacked terminal) is a sector, named with its district: "다운타운 D4".
export const SECTOR = 190;
const COLS = 'ABCDEFGH';
export function sectorOf(x, z) {
  const i = Math.max(0, Math.min(7, Math.floor((x - ARENA.x0) / SECTOR))), j = Math.max(0, Math.min(7, Math.floor((z - ARENA.z0) / SECTOR)));
  return sectorAt(i, j);
}
export function sectorAt(i, j) {
  const x0 = ARENA.x0 + i * SECTOR, z0 = ARENA.z0 + j * SECTOR;
  return { id: COLS[i] + (j + 1), i, j, x0, z0, x1: x0 + SECTOR, z1: z0 + SECTOR, mid: { x: x0 + SECTOR / 2, z: z0 + SECTOR / 2 }, zone: zoneOf(x0 + SECTOR / 2, z0 + SECTOR / 2) };
}
export function sectorById(id) { const i = COLS.indexOf(id?.[0]), j = +String(id).slice(1) - 1; return i >= 0 && j >= 0 && j < 8 ? sectorAt(i, j) : null; }
export const sectorName = id => { const s = sectorById(id); return s ? `${ZONES[s.zone]} ${s.id}` : ''; };
export const inSector = (p, s) => p.x >= s.x0 && p.x < s.x1 && p.z >= s.z0 && p.z < s.z1;

// Spawn points around a base: open road on the crossing.
export function baseSpots(team) {
  const b = BASES[team];
  return [[0, 0], [4, 3], [-4, 3], [3, -4], [-3, -4], [6, 0], [-6, 0], [0, 6]].map(([dx, dz]) => freeSpot(b.x + dx, b.z + dz));
}

/* ---------------- searchable spots ---------------- */
// A spot's id: its chunk and its place in the chunk's list. The same on every machine.
export const spotId = (cx, cz, i) => chunkKey(cx, cz) * 256 + i;
export function spotById(id) {
  const k = Math.floor(id / 256), c = chunkData(Math.floor(k / 64), k % 64);
  const s = c?.spots[id % 256];
  return s ? { ...s, id } : null;
}
// Spots within r of (x, z) (and inside the play area).
export function spotsNear(x, z, r) {
  const out = [];
  for (let cx = chunkOf(x - r); cx <= chunkOf(x + r); cx++) for (let cz = chunkOf(z - r); cz <= chunkOf(z + r); cz++) {
    const c = chunkData(cx, cz);
    if (c) c.spots.forEach((s, i) => { if (Math.hypot(s.x - x, s.z - z) <= r && inArena(s.x, s.z)) out.push({ ...s, id: spotId(cx, cz, i) }); });
  }
  return out;
}
let ALL = null;
export function arenaSpots() {
  if (ALL) return ALL;
  ALL = [];
  for (let cx = chunkOf(ARENA.x0); cx <= chunkOf(ARENA.x1); cx++) for (let cz = chunkOf(ARENA.z0); cz <= chunkOf(ARENA.z1); cz++) {
    const c = chunkData(cx, cz);
    c.spots.forEach((s, i) => { if (inArena(s.x, s.z, 4)) ALL.push({ ...s, id: spotId(cx, cz, i), zone: zoneOf(s.x, s.z), sec: sectorOf(s.x, s.z).id }); });
  }
  return ALL;
}

/* ---------------- informant terminals ---------------- */
// Places a terminal may stand: the west pavement of every city chunk (mid-block, away from lamps and tunnel
// kiosks), and beside the mountain roads.
let TERMS = null;
export function terminalPlaces() {
  if (TERMS) return TERMS;
  TERMS = [];
  for (let cx = chunkOf(ARENA.x0); cx <= chunkOf(ARENA.x1); cx++) for (let cz = chunkOf(ARENA.z0); cz <= chunkOf(ARENA.z1); cz++) {
    const c = chunkData(cx, cz);
    if (c.district === 'sea') continue;
    const tries = c.district === 'mountains' ? [[c.x0 + 9.5, c.oz + 40], [c.x1 - 9.5, c.oz + 40]] : [[c.x0 + 8.6, c.oz + 48], [c.x1 - 8.6, c.oz - 48]];
    for (const [x, z] of tries) {
      if (!inArena(x, z, 20)) continue;
      const s = freeSpot(x, z);
      if (Math.hypot(s.x - x, s.z - z) > 1.5 || Math.abs(s.y - heightAt(s.x, s.z)) > 0.5) continue;
      TERMS.push({ x: Math.round(s.x * 10) / 10, y: Math.round(s.y * 100) / 100, z: Math.round(s.z * 10) / 10, zone: zoneOf(s.x, s.z) });
    }
  }
  return TERMS;
}

/* ---------------- one match ---------------- */
// Where this match's bomb, fragments and terminals are. seed: any 31-bit number. reachable(spot): optional test
// (the server passes the bots' path finder so nothing lands where nobody could get to it).
export function planMatch(seed, reachable = () => true) {
  const R = rng(seed), all = arenaSpots();
  const pick = list => list[Math.floor(R() * list.length)];
  const far = (s, list, d) => list.every(o => Math.hypot(o.x - s.x, o.z - s.z) >= d);
  const fromBases = (s, d) => Object.values(BASES).every(b => Math.hypot(b.x - s.x, b.z - s.z) >= d);
  let bomb = null;
  for (let i = 0; i < 400 && !bomb; i++) {
    const s = pick(all);
    if (s.kind !== 'trunk' && fromBases(s, 360) && Math.abs(s.x) < 450 && reachable(s)) bomb = s;
  }
  bomb ||= all.find(s => fromBases(s, 300)) || all[0];
  // fragments: spread across the city, never two in one district until each district has one
  const frags = [], zones = Object.keys(ZONES).filter(z => all.some(s => s.zone === z));
  for (let i = 0; i < 4000 && frags.length < BH.frags; i++) {
    const s = pick(all), used = new Set(frags.map(f => f.zone));
    if (used.size < zones.length && used.has(s.zone)) continue;
    if (s.id === bomb.id || !fromBases(s, 160) || !far(s, frags, 160) || Math.hypot(s.x - bomb.x, s.z - bomb.z) < 80 || !reachable(s)) continue;
    frags.push(s);
  }
  for (let i = 0; frags.length < BH.frags && i < all.length; i++) if (all[i].id !== bomb.id && !frags.includes(all[i])) frags.push(all[i]);
  // terminals: one in each district first, then anywhere, at least 150 m apart
  const places = terminalPlaces(), terms = [];
  for (const z of zones) { const list = places.filter(p => p.zone === z && far(p, terms, 150)); if (list.length) terms.push(pick(list)); }
  for (let i = 0; i < 600 && terms.length < BH.terminals; i++) { const p = pick(places); if (far(p, terms, 150) && fromBases(p, 60)) terms.push(p); }
  return { bomb: { ...bomb, zone: zoneOf(bomb.x, bomb.z), sec: sectorOf(bomb.x, bomb.z).id }, frags, terminals: terms.map((t, i) => ({ ...t, id: i + 1 })) };
}

// Who played best: what a player did for the team, in points.
export const MVP = { kill: 10, carrierKill: 15, pickup: 20, hack: 10, defuse: 60, defuseTry: 10, hold: 0.25 /* per second carrying */ };
export const mvpScore = s => s.k * MVP.kill + s.ck * MVP.carrierKill + s.pu * MVP.pickup + s.hk * MVP.hack + s.df * MVP.defuse + s.dt * MVP.defuseTry + s.hold * MVP.hold;
export const WORLD_HALF = WORLD.half;
