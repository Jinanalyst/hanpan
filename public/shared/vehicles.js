// Tanks, attack helicopters and fighter jets. The driver's browser moves its vehicle with these functions and the
// server checks the result, like it does for soldiers. Yaw as in physics.js: 0 looks toward -z.
import { findBox, dirFrom, rayBox } from './physics.js';
import { peakHeight } from './himalaya.js';

// size: [half width, bottom, top, half length] around the vehicle's position (bottom and top as heights above it).
// gun: left mouse; alt: right mouse (the tank zooms instead). armor: share of bullet damage that gets through.
export const VEH = {
  tank: {
    name: 'Tank', hp: 800, armor: 0.45, speed: 9, back: 4.5, acc: 6, turn: 0.95, tturn: 1.9, r: 1.75, climb: 0.62, size: [1.75, 0, 2.7, 3.1], cam: [9.5, 3.4], pivot: 2.4,
    gun: { w: 'shell', rate: 1.9, dmg: 260, radius: 6, full: 1.8, splash: 130, range: 320 },
  },
  heli: {
    name: 'Attack helicopter', hp: 480, armor: 1, speed: 26, acc: 1.6, climb: 10, turn: 1.8, ceil: 85, size: [1.4, -1.7, 1.4, 3.6], cam: [13, 3.2], pivot: 0.6,
    gun: { w: 'chain', rate: 0.1, dmg: 18, range: 240 }, alt: { w: 'rocket', rate: 0.9, dmg: 200, radius: 5, full: 1.5, splash: 95, range: 300 },
  },
  jet: {
    name: 'Fighter jet', hp: 400, armor: 1, min: 34, max: 92, cruise: 55, acc: 16, turn: 1.05, pitchRate: 1.25, ceil: 190, size: [5.6, -1.3, 1.5, 7], cam: [19, 4.5], pivot: 1,
    gun: { w: 'cannon', rate: 0.07, dmg: 22, range: 340 }, alt: { w: 'missile', rate: 2.2, dmg: 340, radius: 7, full: 2, splash: 120, range: 420 },
  },
};
export const VEH_KINDS = Object.keys(VEH);
export const VEH_NAMES = { shell: 'Tank cannon', chain: 'Gunship cannon', rocket: 'Rockets', cannon: 'Jet cannon', missile: 'Missile', wreck: 'Exploding wreck', crash: 'Crash' };
export const VEH_GUNS = new Set(Object.keys(VEH_NAMES));
export const ENTER = 4.5;        // metres from the vehicle's middle to get in with E
export const BOUND = 300;        // aircraft stay this close to the middle of the land
export const RESPAWN_VEH = 22;   // seconds until a destroyed vehicle is back at its base
export const WRECK_BURN = 8;    // seconds a wreck burns where it fell before it is cleared away
const G = 20;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));

export function newVehicle(id, [k, x, z, yaw, team], boxes, size) {
  const v = { id, k, home: [x, z, yaw], htm: team, tm: team, dr: 0, alive: true, back: 0, hp: VEH[k].hp, next: 0, next2: 0 };
  return parkVehicle(v, boxes, size);
}
export function parkVehicle(v, boxes, size) {
  const [x, z, yaw] = v.home, V = VEH[v.k];
  Object.assign(v, { x, z, yaw, pitch: 0, roll: 0, ty: yaw, tp: 0, spd: 0, vx: 0, vy: 0, vz: 0, ground: true, tm: v.htm, dr: 0, alive: true, hp: V.hp, next: 0, next2: 0 });
  v.y = floorAt(boxes, x, z, 1.5, 3, size) - V.size[1];
  return v;
}

/* ---- the ground under a vehicle ---- */
// Highest thing under the square of half size r around (x, z): boxes and the mountains outside the land.
export function floorAt(boxes, x, z, r, below = Infinity, size = [60, 70]) {
  let y = peakHeight(x, z, size[0], size[1]);
  findBox(boxes, x, z, r, b => {
    if (b.kind !== 'perimeter' && b.max[1] > y && b.min[1] < below && x + r > b.min[0] && x - r < b.max[0] && z + r > b.min[2] && z - r < b.max[2]) y = b.max[1];
    return false;
  });
  return y;
}
// For a tank at height y: where it can stand at (x, z), or null when something is in the way.
// Terraces are climbed from the middle of the tank; anything else taller than climb blocks the whole hull.
export function tankFit(boxes, x, z, y, size) {
  const V = VEH.tank, r = V.r;
  let top = peakHeight(x, z, size[0], size[1]), blocked = top > y + V.climb;
  findBox(boxes, x, z, r + 0.2, b => {
    if (b.min[1] > y + V.size[2]) return false;             // passes underneath
    if (b.kind === 'slope') {
      if (Math.abs(x - (b.min[0] + b.max[0]) / 2) < (b.max[0] - b.min[0]) / 2 && Math.abs(z - (b.min[2] + b.max[2]) / 2) < (b.max[2] - b.min[2]) / 2) {
        if (b.max[1] > y + V.climb) blocked = true; else top = Math.max(top, b.max[1]);
      }
      return false;
    }
    if (x + r > b.min[0] && x - r < b.max[0] && z + r > b.min[2] && z - r < b.max[2]) {
      if (b.max[1] > y + V.climb) blocked = true; else top = Math.max(top, b.max[1]);
    }
    return blocked;
  });
  return blocked ? null : top;
}

/* ---- driving ---- */
// inp: { f: -1..1 forward, s: -1..1 right, u: -1..1 up, ay, ap: where the driver aims (yaw, pitch) }
export function driveTank(v, inp, dt, boxes, size) {
  const V = VEH.tank;
  v.yaw = wrapA(v.yaw - clamp(inp.s, -1, 1) * V.turn * dt * (v.spd < -0.5 ? -1 : 1));
  const want = inp.f > 0 ? V.speed * inp.f : inp.f < 0 ? V.back * inp.f : 0;
  v.spd += clamp(want - v.spd, -V.acc * dt * (want ? 1 : 1.6), V.acc * dt * (want ? 1 : 1.6));
  const dx = -Math.sin(v.yaw) * v.spd * dt, dz = -Math.cos(v.yaw) * v.spd * dt;
  let moved = false;
  for (const [ax, d] of [['x', dx], ['z', dz]]) {
    if (!d) continue;
    const old = v[ax]; v[ax] += d;
    const top = tankFit(boxes, v.x, v.z, v.y, size);
    if (top == null) v[ax] = old; else moved = true;
  }
  if (!moved && (dx || dz)) v.spd *= 0.2;
  const top = tankFit(boxes, v.x, v.z, v.y, size) ?? v.y;
  if (top >= v.y - 0.02) { v.y = top; v.vy = 0; v.ground = true; }
  else { v.vy -= G * dt; v.y = Math.max(top, v.y + v.vy * dt); v.ground = v.y <= top + 0.01; if (v.ground) v.vy = 0; }
  v.ty = wrapA(v.ty + clamp(wrapA(inp.ay - v.ty), -V.tturn * dt, V.tturn * dt));
  v.tp += clamp(clamp(inp.ap, -0.14, 0.42) - v.tp, -dt, dt);
}

const inBounds = v => { const r = Math.hypot(v.x, v.z); if (r > BOUND) { v.x *= BOUND / r; v.z *= BOUND / r; return false; } return true; };

export function flyHeli(v, inp, dt, boxes, size) {
  const V = VEH.heli, low = v.y + V.size[1];
  v.yaw = wrapA(v.yaw + clamp(wrapA(inp.ay - v.yaw), -V.turn * dt, V.turn * dt));
  const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw), rx = Math.cos(v.yaw), rz = -Math.sin(v.yaw);
  let wx = (fx * inp.f + rx * inp.s * 0.7) * V.speed, wz = (fz * inp.f + rz * inp.s * 0.7) * V.speed;
  if (v.ground && inp.u <= 0) wx = wz = 0;                 // it has to lift off first
  const k = Math.min(1, dt * V.acc);
  v.vx += (wx - v.vx) * k; v.vz += (wz - v.vz) * k; v.vy += (inp.u * V.climb - v.vy) * Math.min(1, dt * 3);
  const ox = v.x, oz = v.z;
  v.x += v.vx * dt; v.z += v.vz * dt; v.y = Math.min(V.ceil, v.y + v.vy * dt);
  if (!inBounds(v)) { v.vx *= 0.5; v.vz *= 0.5; }
  const f = floorAt(boxes, v.x, v.z, 2, low + 1.2, size);
  let crash = false;
  v.ground = false;
  if (v.y + V.size[1] < f) {
    if (f - low > 1) {                                     // flew into a wall: stop, or crash if fast
      if (Math.hypot(v.vx, v.vz) > 14) crash = true;
      v.x = ox; v.z = oz; v.vx = v.vz = 0;
      const f0 = floorAt(boxes, v.x, v.z, 2, low + 1.2, size);
      if (v.y + V.size[1] < f0) { v.y = f0 - V.size[1]; v.ground = true; }
    } else { if (v.vy < -12) crash = true; v.y = f - V.size[1]; v.vy = Math.max(0, v.vy); v.ground = true; }
  }
  const fw = v.vx * fx + v.vz * fz, sd = v.vx * rx + v.vz * rz;
  v.pitch += (-fw * 0.012 - v.pitch) * Math.min(1, dt * 4);
  v.roll += (-sd * 0.02 - v.roll) * Math.min(1, dt * 4);
  v.spd = Math.hypot(v.vx, v.vz);
  return crash;
}

// The jet turns toward where the pilot looks. W/S: throttle. On the ground it rolls until it is fast enough to lift.
export function flyJet(v, inp, dt, boxes, size) {
  const V = VEH.jet, low = v.y + V.size[1];
  const dy = wrapA(inp.ay - v.yaw);
  v.spd += inp.f * V.acc * dt;
  if (!v.ground && !inp.f) v.spd += (V.cruise - v.spd) * 0.25 * dt;
  const lift = v.spd >= V.min * 0.85;
  v.yaw = wrapA(v.yaw + clamp(dy, -V.turn * dt, V.turn * dt) * (v.ground && !lift ? 0.5 : 1));
  let want = clamp(inp.ap, -1.1, 1.1);
  if (v.ground) want = lift ? Math.max(0, want) : 0;
  v.pitch += clamp(want - v.pitch, -V.pitchRate * dt, V.pitchRate * dt);
  v.spd -= Math.sin(v.pitch) * 7 * dt;                     // climbing costs speed, diving gains it
  v.spd = clamp(v.spd, v.ground ? 0 : V.min, V.max);
  v.roll += (clamp(dy * 1.4 + (inp.s || 0) * 0.9, -1.3, 1.3) * (v.ground ? 0 : 1) - v.roll) * Math.min(1, dt * 3);
  const d = dirFrom(v.yaw, v.pitch), ox = v.x, oz = v.z;
  v.x += d[0] * v.spd * dt; v.z += d[2] * v.spd * dt; v.y = Math.min(V.ceil, v.y + d[1] * v.spd * dt);
  if (!inBounds(v)) v.yaw = wrapA(v.yaw + clamp(wrapA(Math.atan2(v.x, v.z) - v.yaw), -V.turn * 2 * dt, V.turn * 2 * dt));
  const f = floorAt(boxes, v.x, v.z, 2.5, low + 1.5, size);
  v.ground = false;
  if (v.y + V.size[1] < f + 0.02) {
    if (f - low > 1 || v.pitch < -0.3 || d[1] * v.spd < -9) {
      if (v.spd > V.min * 0.6 || f - low > 2.5) return true;   // into the ground or a mountain
      v.x = ox; v.z = oz; v.spd = 0;                         // taxied into something
      return false;
    }
    v.y = f - V.size[1]; v.pitch = Math.max(0, v.pitch); v.ground = true;
  }
  return false;
}

export function moveVehicle(v, inp, dt, boxes, size) {
  if (v.k === 'tank') { driveTank(v, inp, dt, boxes, size); return false; }
  return v.k === 'heli' ? flyHeli(v, inp, dt, boxes, size) : flyJet(v, inp, dt, boxes, size);
}

/* ---- aiming and hits ---- */
// Where its main gun points: the tank's turret, otherwise the nose.
export const aimOf = v => v.k === 'tank' ? [v.ty, v.tp] : [v.yaw, v.k === 'jet' ? v.pitch : 0];
export function muzzleOf(v, alt) {
  if (v.k === 'tank') { const d = dirFrom(v.ty, v.tp); return [v.x + d[0] * 3.9, v.y + 2.05 + d[1] * 3.9, v.z + d[2] * 3.9]; }
  const d = dirFrom(v.yaw, 0), r = [Math.cos(v.yaw), 0, -Math.sin(v.yaw)], s = alt ? (Math.random() < 0.5 ? -1 : 1) : 0;
  if (v.k === 'heli') return [v.x + d[0] * 2.6 + r[0] * s * 1.3, v.y - 1.1, v.z + d[2] * 2.6 + r[2] * s * 1.3];
  return [v.x + d[0] * 7.2 + r[0] * s * 3, v.y - 0.3, v.z + d[2] * 7.2 + r[2] * s * 3];
}
// Distance along the ray o + t*d to the vehicle's box (turned with it), or Infinity.
export function rayVeh(o, d, v) {
  const [hw, lo, hi, hl] = VEH[v.k].size, c = Math.cos(v.yaw), s = Math.sin(v.yaw);
  const ox = o[0] - v.x, oz = o[2] - v.z;
  const lo3 = [ox * c - oz * s, o[1] - v.y, ox * s + oz * c], ld = [d[0] * c - d[2] * s, d[1], d[0] * s + d[2] * c];
  return rayBox(lo3, ld, [-hw, lo, -hl], [hw, hi, hl]);
}
// How far a point is from the outside of the vehicle (0 inside).
export function vehGap(v, p) {
  const [hw, lo, hi, hl] = VEH[v.k].size, c = Math.cos(v.yaw), s = Math.sin(v.yaw), ox = p[0] - v.x, oz = p[2] - v.z;
  const lx = ox * c - oz * s, lz = ox * s + oz * c, ly = p[1] - v.y;
  return Math.hypot(Math.max(0, Math.abs(lx) - hw), Math.max(0, ly - hi, lo - ly), Math.max(0, Math.abs(lz) - hl));
}
export const vehCenter = v => [v.x, v.y + (VEH[v.k].size[1] + VEH[v.k].size[2]) / 2, v.z];
// Is it up in the air (so it falls when nobody flies it)?
export const airborne = (v, boxes, size) => v.k !== 'tank' && v.y + VEH[v.k].size[1] > floorAt(boxes, v.x, v.z, 2, v.y, size) + 1.5;
