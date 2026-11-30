// Bomb Hunt bots. Each one gets a role at random:
//   seek  (탐색형)  looks for fragments: follows the edge signal, revealed districts, hacks terminals
//   hunt  (사냥형)  chases enemies who carry fragments (from the 30 s map pings and what it sees and hears)
//   guard (수비형)  finds the bomb and lies in wait around it
// They see in a 120 degree cone with walls in the way, hear gunfire, take cover when hurt or reloading, and
// use E through the same server code as people do (so a hit stops a bot's defuse too). skill 0..1 sets how
// far they see, how fast they react and how well they aim; the match sets it (fixed or from the players).
import { rayWorld, moveBody, chunkOf, heightAt } from '../../public/shared/velos/world.js';
import { PHYS, eyeOf, fitStance } from '../../public/shared/physics.js';
import { WEAPONS } from '../../public/shared/weapons.js';
import { BH, ZONES, SECTOR, arenaSpots, spotsNear, sectorById } from '../../public/shared/bombhunt.js';
import { plan, levelOf, gridOf } from './nav.js';
import { now } from './clock.js';

export const BOT_NAMES = ['Viper', 'Rook', 'Kestrel', 'Bishop', 'Nomad', 'Specter', 'Jackal', 'Mako', 'Talon', 'Ghost', 'Bandit', 'Ranger', 'Cobra', 'Saber', 'Wolf', 'Echo'];
export const ROLES = ['seek', 'hunt', 'guard'];
const rnd = (a, b) => a + Math.random() * (b - a);
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
let BYZONE = null;
const bySec = z => { if (!BYZONE) { BYZONE = {}; for (const s of arenaSpots()) (BYZONE[s.sec] ||= []).push(s); } return BYZONE[z] || []; };

export function newBot(room, b) {
  const mates = [...room.players.values()].filter(q => q.bot && q.team === b.team && q !== b && q.ai);
  let role = ROLES[Math.floor(Math.random() * ROLES.length)];
  if (mates.length >= 1 && !mates.some(q => q.ai.role === 'seek')) role = 'seek';   // every team keeps a seeker
  return {
    role, skill: room.botSkill, skew: rnd(-0.08, 0.08), goal: null, goalT: 0, steps: [], thinkT: rnd(0, 0.3),
    target: 0, react: 0, lastSeen: null, heard: null, hurtBy: 0, hint: null, fireT: 0, burst: 0, restT: 0,
    strafe: 1, strafeT: 0, cover: null, coverT: 0, stuckT: 0, sx: b.x, sz: b.z, stuckN: 0, bad: new Map(), lookT: 0, look: 0,
  };
}

/* ---------------- each tick ---------------- */
export function botThink(room, b, dt) {
  const a = b.ai, t = now();
  if ((a.thinkT -= dt) <= 0) { a.thinkT = rnd(0.18, 0.3); perceive(room, b, t); if (!a.target) decide(room, b, t); }
  const q = a.target && room.players.get(a.target);
  const busy = b.act?.k === 'defuse' && !a.hurtBy;   // a bot that is defusing keeps at it unless shot
  if (q && q.alive && !busy) fight(room, b, q, dt, t);
  else { if (q && !q.alive) a.target = 0; travel(room, b, dt, t); }
}

/* ---------------- seeing and hearing ---------------- */
function perceive(room, b, t) {
  const a = b.ai, eye = eyeOf(b), I = room.intel[b.team], range = 45 + 85 * a.skill;
  let best = null, bd = Infinity;
  for (const q of room.players.values()) {
    if (!q.alive || q.team === b.team) continue;
    const dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
    if (d > range * (q.cr ? 0.75 : 1) * (q.fr.length ? 1.1 : 1)) continue;
    if (Math.abs(wrapA(Math.atan2(-dx, -dz) - b.yaw)) > 1.05 && d > 5 && a.hurtBy !== q.id) continue;
    const c = [q.x, q.y + (q.cr ? 0.95 : 1.35), q.z], v = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]], L = Math.hypot(...v);
    if (rayWorld(eye, v.map(x => x / L), L) < L - 0.3) continue;
    if (d < bd) { bd = d; best = q; }
  }
  if (a.hurtBy && !best) { const h = room.players.get(a.hurtBy); if (h) a.heard = { x: h.x, y: h.y, z: h.z, t }; }
  a.hurtBy = 0;
  if (best) {
    if (best.id !== a.target) { a.react = (0.95 - 0.7 * a.skill) + rnd(0, 0.25) + (bd > 40 ? 0.2 : 0); a.burst = 0; }
    a.target = best.id;
    a.lastSeen = { x: best.x, y: best.y, z: best.z, t };
    if (best.fr.length) I.carriers.set(best.id, { x: best.x, y: best.y, z: best.z, t });
  } else if (a.target) {
    a.target = 0;
    if (a.lastSeen) a.heard = { ...a.lastSeen };   // go and look where they were last
  }
  for (const s of room.sounds) if (s.team !== b.team && t - s.t < 0.7 && dist(s, b) < 80 + 50 * a.skill && (!a.heard || t - a.heard.t > 1)) a.heard = { x: s.x, y: 0, z: s.z, t };
  if (!I.bomb && dist(room.bomb, b) < BH.see) I.bomb = { x: room.bomb.x, y: room.bomb.y, z: room.bomb.z };
}

/* ---------------- what to do next ---------------- */
function decide(room, b, t) {
  const a = b.ai;
  if (a.goal && t < a.goalT && !done(room, b, a.goal)) return;
  const g = choose(room, b, t);
  if (!g) { a.goal = null; a.steps = []; return; }
  a.goalT = t + (g.re || 6);
  if (a.goal && a.goal.key === g.key && a.steps.length) return;
  a.goal = g;
  a.steps = plan(b, g) || [];
  a.stuckN = 0;
  if (!a.steps.length && dist(g, b) > 3) { a.bad.set(g.key, t + 60); a.goal = null; }
}
function done(room, b, g) {
  switch (g.k) {
    case 'search': return room.intel[b.team].searched.has(g.spot.id) || b.searched.has(g.spot.id);
    case 'hack': return g.term.used[b.team];
    case 'pick': return room.frags[g.f].state !== 'dropped';
    case 'defuse': return !room.kit[b.team];
    case 'rush': return !room.defuse || room.defuse.tm === b.team;
    case 'guard': return false;
    default: return !b.ai.steps.length;
  }
}
const okKey = (a, k, t) => !(a.bad.get(k) > t);
function choose(room, b, t) {
  const a = b.ai, I = room.intel[b.team], bomb = room.bomb;
  // the other team is defusing: everyone who can get there in time goes
  if (room.defuse && room.defuse.tm !== b.team && dist(bomb, b) < 420) return { k: 'rush', key: 'rush', x: bomb.x, y: bomb.y, z: bomb.z, via: bomb.via, re: 3 };
  // our kit is ready: the carriers and whoever is closest defuse, the rest guard
  if (room.kit[b.team]) {
    const mates = room.teamOf(b.team).filter(q => q.alive).sort((p, q) => dist(p, bomb) - dist(q, bomb));
    if (b.fr.length || mates[0] === b) return { k: 'defuse', key: 'defuse', x: bomb.x, y: bomb.y, z: bomb.z, via: bomb.via, re: 5 };
    return guardPlace(room, b, bomb, t);
  }
  // a fragment lies on the ground
  const dr = room.frags.filter(f => f.state === 'dropped').sort((p, q) => dist(p, b) - dist(q, b))[0];
  if (dr && dist(dr, b) < (a.role === 'guard' ? 90 : 360) && okKey(a, 'pick' + dr.i, t)) return { k: 'pick', key: 'pick' + dr.i, f: dr.i, x: dr.x, y: dr.y, z: dr.z, re: 3 };
  if (a.role === 'hunt') {
    let c = null;
    for (const [id, v] of I.carriers) { const q = room.players.get(id); if (!q || !q.fr.length || t - v.t > 45) { I.carriers.delete(id); continue; } if (!c || v.t > c.t) c = v; }
    if (c) return { k: 'chase', key: 'chase' + Math.round(c.x / 20) + ',' + Math.round(c.z / 20), x: c.x, y: c.y, z: c.z, re: 2.5 };
  }
  if (a.heard && t - a.heard.t < 10 && a.role !== 'seek' && dist(a.heard, b) < 160) {
    const h = a.heard; a.heard = null;
    return { k: 'look', key: 'look' + Math.round(h.x) + ',' + Math.round(h.z), x: h.x, y: Math.max(0, h.y), z: h.z, re: 8 };
  }
  if (a.role === 'guard') {
    if (I.bomb) return guardPlace(room, b, bomb, t);
    const s = pickSpot(room, b, bySec(bomb.sec), t, 1);   // look through the bomb's sector
    if (s) return s;
  }
  // seek: the flashing edge signal first, then sectors the terminals gave away, then a terminal, then anywhere
  if (a.hint) {
    const near = spotsNear(b.x, b.z, BH.hint + 6).filter(s => !I.searched.has(s.id) && !b.searched.has(s.id) && okKey(a, 's' + s.id, t));
    const score = s => Math.abs(wrapA(Math.atan2(s.x - b.x, s.z - b.z) - a.hint.a)) * 25 + Math.abs(dist(s, b) - a.hint.d) * 0.8 + Math.abs(s.y - b.y) * 2;
    near.sort((p, q) => score(p) - score(q));
    if (near[0]) return spotGoal(near[0]);
  }
  // a revealed sector: walk through its four quarters (the edge signal reaches 50 m), searching on the way
  for (const z of [...I.secs].sort((p, q) => dist(sectorById(p).mid, b) - dist(sectorById(q).mid, b))) {
    if (!room.frags.some(f => f.state === 'hidden' && f.spot.sec === z)) continue;
    const S = sectorById(z);
    I.swept ||= new Set();
    const qs = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([u, v], k) => ({ k: z + k, x: S.mid.x + u * SECTOR / 4, z: S.mid.z + v * SECTOR / 4 }))
      .filter(q => !I.swept.has(q.k) && okKey(a, 'w' + q.k, t)).sort((p, q) => dist(p, b) - dist(q, b));
    if (qs[0]) return { k: 'sweep', key: 'w' + qs[0].k, sw: qs[0].k, x: qs[0].x, y: 0, z: qs[0].z, re: 25 };
    const s = pickSpot(room, b, bySec(z), t, 0.5);
    if (s) return s;
  }
  const terms = room.terminals.filter(x => !x.used[b.team] && okKey(a, 'h' + x.id, t)).sort((p, q) => dist(p, b) - dist(q, b));
  if (terms[0] && (a.role !== 'guard' || dist(terms[0], b) < 200)) return { k: 'hack', key: 'h' + terms[0].id, term: terms[0], x: terms[0].x, y: terms[0].y, z: terms[0].z, re: 30 };
  return pickSpot(room, b, spotsNear(b.x, b.z, 260), t, 1) || { k: 'roam', key: 'roam' + t, ...room.terminals[Math.floor(Math.random() * room.terminals.length)], re: 20 };
}
const spotGoal = s => ({ k: 'search', key: 's' + s.id, spot: s, x: s.x, y: s.y, z: s.z, via: s.via, re: 40 });
// an unsearched spot: mostly the nearest few, sometimes one further away (so a team spreads out)
function pickSpot(room, b, list, t, spread) {
  const I = room.intel[b.team], a = b.ai;
  const mates = room.teamOf(b.team).filter(q => q.bot && q !== b && q.ai.goal?.k === 'search').map(q => q.ai.goal.spot.id);
  const c = list.filter(s => !I.searched.has(s.id) && !b.searched.has(s.id) && !mates.includes(s.id) && okKey(a, 's' + s.id, t));
  if (!c.length) return null;
  c.sort((p, q) => dist(p, b) - dist(q, b));
  return spotGoal(c[Math.min(c.length - 1, Math.floor(Math.random() * Math.random() * 6 * spread))]);
}
// a place near the bomb with a view of it, where a guard crouches and waits
function guardPlace(room, b, bomb, t) {
  const a = b.ai;
  if (a.goal?.k === 'guard' && t < a.goal.until) return a.goal;
  let spot = null;
  if (levelOf(bomb) === 'ground') {
    for (let k = 0; k < 24 && !spot; k++) {
      const ang = rnd(0, Math.PI * 2), r = rnd(8, 22), x = bomb.x + Math.cos(ang) * r, z = bomb.z + Math.sin(ang) * r;
      const g = gridOf(chunkOf(x), chunkOf(z)), i = Math.floor(x - g.ox), j = Math.floor(z - g.oz);
      if (i < 0 || j < 0 || i >= 180 || j >= 180 || g.block[i * 180 + j]) continue;
      const o = [x, heightAt(x, z) + 1.0, z], v = [bomb.x - o[0], bomb.y + 0.3 - o[1], bomb.z - o[2]], L = Math.hypot(...v);
      if (rayWorld(o, v.map(q => q / L), L) >= L - 0.5) spot = { x, y: heightAt(x, z), z };
    }
  }
  spot ||= bomb.via ? { x: bomb.via.x + rnd(-3, 3), y: 0, z: bomb.via.z + rnd(-3, 3) } : { x: bomb.x + rnd(-3, 3), y: bomb.y, z: bomb.z + rnd(-3, 3) };
  return { k: 'guard', key: 'g' + Math.round(spot.x) + ',' + Math.round(spot.z), ...spot, until: t + rnd(25, 45), re: 10, face: Math.atan2(-(bomb.x - spot.x), -(bomb.z - spot.z)) };
}

/* ---------------- walking ---------------- */
function travel(room, b, dt, t) {
  const a = b.ai;
  let ix = 0, iz = 0, speed = PHYS.walk, want = b.yaw;
  if (a.steps.length) {
    const s = a.steps[0];
    if (s.door) {
      if (Math.hypot(s.door.x - b.x, s.door.z - b.z) < 2.2) Object.assign(b, { x: s.door.to.x, y: s.door.to.y, z: s.door.to.z, vx: 0, vy: 0, vz: 0, ground: true });
      a.steps.shift();
    } else {
      const dx = s.x - b.x, dz = s.z - b.z, d = Math.hypot(dx, dz);
      const next = a.steps[1];
      if (d < 0.55 || (d < 1.4 && next && !next.door)) a.steps.shift();
      if (d > 0.05) { ix = dx / d; iz = dz / d; want = Math.atan2(-dx, -dz); }
      const long = a.steps.length > 3 && !a.target && room.defuse?.tm !== b.team;
      speed = long || a.goal?.k === 'rush' ? 7 : PHYS.walk;
    }
    // stuck against something: hop, then plan again, then give up on this goal for a while
    if ((a.stuckT += dt) > 1.1) {
      if (Math.hypot(b.x - a.sx, b.z - a.sz) < 0.35 && a.steps.length) {
        a.stuckN++;
        if (b.ground) b.vy = PHYS.jump;
        if (a.stuckN === 2 && a.goal) a.steps = plan(b, a.goal) || [];
        if (a.stuckN >= 4 && a.goal) { a.bad.set(a.goal.key, t + 60); a.goal = null; a.steps = []; }
      } else a.stuckN = Math.max(0, a.stuckN - 1);
      a.stuckT = 0; a.sx = b.x; a.sz = b.z;
    }
    b.cr = fitStance(b, 0, []);
  } else arrive(room, b, t);
  if (a.steps.length === 0 && a.goal?.k === 'guard') {   // crouched, looking around the bomb
    b.cr = 1;
    if ((a.lookT -= dt) <= 0) { a.lookT = rnd(1.5, 3.5); a.look = a.goal.face + rnd(-1.4, 1.4); }
    want = a.look;
  }
  if (a.heard && t - a.heard.t < 3 && !a.steps.length) want = Math.atan2(-(a.heard.x - b.x), -(a.heard.z - b.z));
  b.yaw = wrapA(b.yaw + clampN(wrapA(want - b.yaw), -4 * dt, 4 * dt));
  b.pitch *= 0.9;
  if (b.mag[b.w] < WEAPONS[b.w].mag * 0.5 && !a.target) room.reload(b);
  if (b.cr) speed = Math.min(speed, PHYS.crouch);
  moveBody(b, ix, iz, speed, dt);
}
// At the goal: press E where there is something to use.
function arrive(room, b, t) {
  const a = b.ai, g = a.goal;
  if (!g) return;
  if (['search', 'hack', 'defuse'].includes(g.k)) {
    if (dist(g, b) > BH.reach + 0.3) { a.steps = plan(b, g) || []; if (!a.steps.length) { a.bad.set(g.key, t + 60); a.goal = null; } return; }
    if (!b.act && !b.eHeld) {
      if (g.k === 'search' && (b.searched.has(g.spot.id) || room.intel[b.team].searched.has(g.spot.id))) { a.goal = null; return; }
      b.eHeld = true;
      if (!room.useTarget(b)) { b.eHeld = false; if (g.k === 'search') b.searched.add(g.spot.id); a.goal = null; }
    }
    return;
  }
  if (g.k === 'sweep') (room.intel[b.team].swept ||= new Set()).add(g.sw);
  if (g.k !== 'guard') a.goal = null;
}

/* ---------------- fighting ---------------- */
function fight(room, b, q, dt, t) {
  const a = b.ai, W = WEAPONS[b.w], eye = eyeOf(b), c = [q.x, q.y + (q.cr ? 0.95 : 1.35), q.z];
  const dx = c[0] - b.x, dz = c[2] - b.z, d = Math.hypot(dx, dz);
  const ty = Math.atan2(-dx, -dz), tp = Math.atan2(c[1] - eye[1], d), turn = (2.4 + 5 * a.skill) * dt;
  b.yaw = wrapA(b.yaw + clampN(wrapA(ty - b.yaw), -turn, turn));
  b.pitch += clampN(tp - b.pitch, -turn, turn);
  if (b.eHeld && b.act?.k !== 'defuse') { b.eHeld = false; room.stopAct(b); }
  let ix = 0, iz = 0, speed = PHYS.walk * 0.8;
  const reloading = b.rlT > 0, hurt = b.hp < 45;
  // cover: somewhere close the enemy cannot see a crouching body
  if ((hurt || reloading) && a.skill > 0.25 && levelOf(b) === 'ground') {
    if (!a.cover || t > a.coverT) { a.cover = findCover(b, q); a.coverT = t + 1.6; }
  } else if (t > a.coverT) a.cover = null;
  if (a.cover) {
    const vx = a.cover.x - b.x, vz = a.cover.z - b.z, L = Math.hypot(vx, vz);
    if (L > 0.5) { ix = vx / L; iz = vz / L; speed = PHYS.walk; b.cr = 0; } else b.cr = reloading || hurt ? 1 : 0;
  } else {
    if ((a.strafeT -= dt) <= 0) { a.strafeT = rnd(0.5, 1.5); a.strafe = Math.random() < 0.5 ? -1 : 1; b.cr = d > 18 && Math.random() < 0.35 * a.skill + 0.1 ? 1 : 0; }
    ix = Math.cos(b.yaw) * a.strafe * 0.8; iz = -Math.sin(b.yaw) * a.strafe * 0.8;
    if (d > Math.min(45, W.range * 0.5)) { ix += -Math.sin(b.yaw); iz += -Math.cos(b.yaw); }
    if (b.cr) speed = PHYS.crouch;
  }
  b.cr = fitStance(b, b.cr, []);
  if (b.mag[b.w] === 0) room.reload(b);
  if (a.react > 0) a.react -= dt;
  else if (!reloading && Math.abs(wrapA(ty - b.yaw)) < 0.14 && t > a.restT && t > a.fireT) {
    const moving = Math.hypot(b.vx, b.vz) > 1.2, err = (0.08 - 0.066 * a.skill) * (1 + d / 50) * (moving ? 1.3 : 1) * (q.cr ? 1.15 : 1);
    room.fire(b, b.yaw + rnd(-err, err), b.pitch + rnd(-err, err) * 0.6);
    if (!W.auto) a.fireT = t + W.rate + rnd(0.1, 0.4) * (1.4 - a.skill);
    else if (++a.burst > 5 + 6 * a.skill) { a.burst = 0; a.restT = t + rnd(0.2, 0.5) * (1.3 - a.skill); }
  }
  const l = Math.hypot(ix, iz);
  if (l > 1) { ix /= l; iz /= l; }
  moveBody(b, ix, iz, speed, dt);
}
function findCover(b, q) {
  const eq = [q.x, q.y + 1.5, q.z];
  const seen = p => { const v = [p[0] - eq[0], p[1] - eq[1], p[2] - eq[2]], L = Math.hypot(...v); return rayWorld(eq, v.map(x => x / L), L) >= L - 0.3; };
  let best = null, bs = -Infinity;
  for (let k = 0; k < 14; k++) {
    const ang = rnd(0, Math.PI * 2), r = rnd(1.5, 8), x = b.x + Math.cos(ang) * r, z = b.z + Math.sin(ang) * r;
    const g = gridOf(chunkOf(x), chunkOf(z)), i = Math.floor(x - g.ox), j = Math.floor(z - g.oz);
    if (i < 0 || j < 0 || i >= 180 || j >= 180 || g.block[i * 180 + j]) continue;
    const y = heightAt(x, z);
    if (seen([x, y + 0.9, z])) continue;
    const s = (seen([x, y + 1.6, z]) ? 2 : 0) - r * 0.15;   // best: hidden when crouched, can shoot standing up
    if (s > bs) { bs = s; best = { x, z }; }
  }
  return best;
}
export const ZONE_NAMES = ZONES;
