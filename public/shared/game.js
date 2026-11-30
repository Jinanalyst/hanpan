// Authoritative match logic. Isomorphic: the Node server runs it for online play,
// the browser runs the same code for offline practice.
import { getMap, randomRoute, groundAt } from './map.js';
import { PHYS, NADE_DT, step, stepNade, nadeStart, stanceH, stanceEye, fitStance, leanOff, eyeOf, wallAt, peekRoom, rayMap, rayBox, dirFrom, hits, hitbox } from './physics.js';
import { ALL_FREE, WEAPONS, EQUIP, SIDEARMS, EXTRA_SLOTS, isPrimary, isSidearm, isEquip, isWeapon, damageAt } from './weapons.js';
import { BOMBER, HELI, flightLife, bombRun, bombLands, heliAt, heliFiring } from './air.js';
import { packGear, unpackGear, randomGear } from './gear.js';
import { PACKET } from './adpcm.js';
import { VEH, ENTER, RESPAWN_VEH, WRECK_BURN, BOUND, newVehicle, parkVehicle, tankFit, floorAt, aimOf, muzzleOf, rayVeh, vehGap, vehCenter, airborne } from './vehicles.js';
import { MISSIONS, MISSION_IDS, CACHES, CACHE, HOLD, SUMMIT, TEAM_NAMES } from './himalaya.js';

export const MATCH_TIME = 600;   // seconds
export const KILL_LIMIT = 15;
const FIGHT_COUNT = 5;            // seconds between a full private fight and the start
export const RESPAWN = 4;
export const PROTECT = 2;        // spawn protection seconds
const SNAP_RATE = 1 / 20;
const BOT_NAMES = ['Viper', 'Ghost', 'Falcon', 'Bishop', 'Kilo', 'Raven', 'Hawk', 'Nomad', 'Sierra', 'Tango', 'Jackal', 'Wolf'];

const now = () => performance.now() / 1000;
const rnd = (a, b) => a + Math.random() * (b - a);
const r2 = v => Math.round(v * 100) / 100;
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
export const cleanName = s => String(s || '').replace(/[^\p{L}\p{N} _\-]/gu, '').trim().slice(0, 16) || 'Soldier';

// Chat text: one line, no control or direction-flipping characters, at most 120 characters.
export const cleanChat = s => typeof s !== 'string' ? '' : [...s.replace(/[\p{Cc}\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 120).join('');
const CHAT_BURST = 4, CHAT_EVERY = 1.5;   // messages at once, then seconds per message
const VOICE_PER_SEC = 25;                 // packets of 40 ms
// Medkits and ammo crates that fall onto the land now and then. Whoever walks over one first gets it.
// Someone who has shot every round of the gun in hand gets a crate near them after a moment (dry: seconds between those).
export const DROP = { max: 4, every: [8, 15], fall: 1.5, life: 45, heal: 50, reach: 1.2, dry: [2.5, 10] };

export class Room {
  constructor(o = {}) {
    this.id = o.id || 'local';
    this.map = getMap(o.map);
    this.minPlayers = o.minPlayers ?? 6;   // bots fill up to this many players
    this.maxPlayers = o.maxPlayers ?? 12;
    this.killLimit = o.killLimit ?? this.map.killLimit ?? KILL_LIMIT;
    this.matchTime = o.matchTime ?? MATCH_TIME;
    this.players = new Map();
    this.seq = 1;
    this.botSeq = 0;
    this.score = { red: 0, blue: 0 };
    this.phase = 'play';
    this.timeLeft = this.matchTime;
    this.endT = 0;
    this.snapAcc = 0;
    this.pingAcc = 0;
    this.nadeSeq = 1;
    this.nades = [];    // grenades in the air
    this.smokes = [];   // { x, y, z, until }
    this.fires = [];    // { x, y, z, until, by, team, next }
    this.airSeq = 1;
    this.clearAir();
    this.clearDrops();
    this.yMax = Math.max(12, (this.map.top || 0) + 8);   // how high a soldier can be
    this.vehicles = (this.map.vehicles || []).map((h, i) => newVehicle(i + 1, h, this.map.boxes, this.map.size));
    this.newMission();
    // A private fight (fight = players per team): no bots, and the match starts once both teams are full.
    this.fight = o.fight || 0;
    if (this.fight) { this.minPlayers = 0; this.maxPlayers = this.fight * 2; this.phase = 'wait'; this.goT = 0; }
  }

  humanCount() { let n = 0; for (const p of this.players.values()) if (!p.bot) n++; return n; }
  botCount() { return this.players.size - this.humanCount(); }
  teamSize(t) { let n = 0; for (const p of this.players.values()) if (p.team === t) n++; return n; }

  // owned: Set of bought product ids, or 'all' (bots and offline practice)
  canUse(p, w) { const id = WEAPONS[w].product; return ALL_FREE || !id || p.owned === 'all' || p.owned.has(id); }
  pickPrimary(p, lo) { return isPrimary(lo) && this.canUse(p, lo) ? lo : 'rifle'; }

  // What the player carries from the next spawn on. Anything invalid or not owned becomes the standard issue.
  // The extra guns (keys 3 to 5) are dropped instead: unknown, not owned, or already carried.
  setLoadout(p, l) {
    const lo = this.pickPrimary(p, l.lo), sa = isSidearm(l.sa) && this.canUse(p, l.sa) ? l.sa : 'pistol', xs = [];
    for (const w of Array.isArray(l.x) ? l.x.slice(0, EXTRA_SLOTS) : []) if (isWeapon(w) && this.canUse(p, w) && w !== lo && w !== sa && !xs.includes(w)) xs.push(w);
    p.want = { lo, sa, xs, eq: isEquip(l.eq) ? l.eq : 'frag' };
  }
  carries(p, w) { return w === p.lo || w === p.sa || p.xs.includes(w); }

  // kit: { sa, x, eq, gear } = sidearm, extra guns (keys 3 to 5), equipment and outfit code
  newPlayer(name, lo, bot, send, owned = new Set(), kit = {}) {
    const id = this.seq++;
    const team = this.teamSize('red') <= this.teamSize('blue') ? 'red' : 'blue';
    const p = {
      id, name: bot ? name : cleanName(name), team, bot, send: send || (() => {}), owned: bot ? 'all' : owned,
      lo: 'rifle', sa: 'pistol', xs: [], eq: 'frag', eqN: 0, eqNext: 0, healT: 0, want: null, gear: packGear(unpackGear(kit.gear)), k: 0, d: 0,
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: true, cr: 0, crT: 0, wl: 0, pk: 0, yaw: 0, pitch: 0,
      hp: 100, alive: false, rsT: 0, prot: 0, w: '', mag: {}, res: {}, rlT: 0, next: 0, veh: 0, dryT: 0,
      hist: [], ping: 0, sp: 0, lastIn: 0,
      sendBin: null, chatN: CHAT_BURST, chatAt: now(), voiceN: VOICE_PER_SEC, voiceAt: now(),
      ai: bot ? { route: [], scan: 0, target: 0, hurtBy: 0, react: 0, strafe: 1, strafeT: 0, stuckT: 0, sx: 0, sz: 0, err: rnd(0.02, 0.05), kneel: false, blind: 0, bombT: rnd(6, 16) } : null,
    };
    this.setLoadout(p, { lo, sa: kit.sa, x: kit.x, eq: kit.eq });
    this.players.set(id, p);
    return p;
  }

  addPlayer(name, lo, send, owned, sendBin, kit) {
    const p = this.newPlayer(name, lo, false, send, owned, kit);
    p.sendBin = sendBin || null;
    this.spawn(p);
    p.send({ t: 'welcome', id: p.id, team: p.team, room: this.id, map: this.map.id, lo: p.lo, limit: this.killLimit });
    const t = now();
    for (const [w, list] of [['smoke', this.smokes], ['fire', this.fires]]) for (const s of list) if (s.until > t) p.send({ t: 'gx', id: 0, w, p: [s.x, s.y, s.z].map(r2), d: r2(s.until - t) });
    for (const n of this.nades) if (n.stuck) p.send({ t: 'gt', id: n.id, w: n.w, by: n.by, tm: n.team, o: [n.x, n.y, n.z].map(r2), v: [0, 0, 0], st: 1 });
    for (const s of this.flights) p.send(this.flightMsg(s, t));
    for (const d of this.drops) p.send(this.dropMsg(d, t));
    if (this.ms) p.send(this.missionMsg());
    this.balanceBots();
    this.roster();
    this.lobby();
    return p.id;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!this.players.delete(id)) return;
    if (p.veh) this.leaveVeh(p, false);
    for (const n of [...this.nades]) if (n.by === id) { this.dropNade(n); this.broadcast({ t: 'gx', id: n.id, w: 'fizz', p: [n.x, n.y, n.z].map(r2) }); }
    this.balanceBots();
    this.roster();
    // In a private fight a team that has nobody left loses.
    if (this.fight && this.phase === 'play' && this.players.size && !this.teamSize(p.team)) this.endMatch(p.team === 'red' ? 'blue' : 'red');
    this.lobby();
  }

  balanceBots() {
    const humans = this.humanCount();
    const want = humans ? Math.max(0, this.minPlayers - humans) : 0;
    let bots = [...this.players.values()].filter(p => p.bot);
    while (bots.length > want) {
      const big = this.teamSize('red') >= this.teamSize('blue') ? 'red' : 'blue';
      const b = bots.find(x => x.team === big) || bots[0];
      this.players.delete(b.id);
      bots = bots.filter(x => x !== b);
    }
    while (bots.length < want) {
      const b = this.newPlayer(BOT_NAMES[this.botSeq++ % BOT_NAMES.length], ['rifle', 'rifle', 'rifle', 'battle', 'bullpup', 'sniper'][Math.random() * 6 | 0], true, null, undefined,
        { eq: ['frag', 'frag', 'frag', 'frag', 'smoke', 'fire', 'fire', 'flash'][Math.random() * 8 | 0], sa: SIDEARMS[Math.random() * SIDEARMS.length | 0], gear: packGear({ ...randomGear(), camo: 'team' }) });
      this.spawn(b);
      bots.push(b);
    }
    for (let i = 0; i < 4; i++) {
      const r = this.teamSize('red'), bl = this.teamSize('blue');
      if (Math.abs(r - bl) <= 1) break;
      const from = r > bl ? 'red' : 'blue';
      const b = [...this.players.values()].find(p => p.bot && p.team === from);
      if (!b) break;
      b.team = from === 'red' ? 'blue' : 'red';
      this.spawn(b);
    }
  }

  spawn(p) {
    if (p.veh) this.leaveVeh(p, false);
    const pts = this.map.spawns[p.team];
    let best = pts[0], bs = -1;
    for (const s of pts) {
      let m = 1e9;
      for (const q of this.players.values()) if (q.alive && q.team !== p.team) m = Math.min(m, Math.hypot(q.x - s[0], q.z - s[1]));
      m += Math.random() * 6;
      if (m > bs) { bs = m; best = s; }
    }
    Object.assign(p, p.want);
    Object.assign(p, {
      x: best[0], y: 0, z: best[1], vx: 0, vy: 0, vz: 0, cr: 0, crT: 0, wl: 0, pk: 0, ground: true,
      yaw: best[2] ?? (p.team === 'red' ? Math.PI : 0), pitch: 0, hp: 100, alive: true, prot: PROTECT,
      w: p.lo, rlT: 0, next: 0, hist: [], eqN: EQUIP[p.eq].n, eqNext: 0, healT: 0,
    });
    p.mag = {}; p.res = {};
    for (const k of [p.lo, p.sa, ...p.xs]) { p.mag[k] = WEAPONS[k].mag; p.res[k] = WEAPONS[k].reserve; }
    if (p.ai) p.ai.route = [];
    p.sp++;
    p.lastIn = now();
    p.send({ t: 'tp', x: p.x, y: p.y, z: p.z, yaw: p.yaw, sp: p.sp, lo: p.lo, sa: p.sa, xs: p.xs, eq: p.eq });
  }

  // ---- client messages ----
  onMessage(id, m) {
    const p = this.players.get(id);
    if (!p || p.bot || !m) return;
    const t = now();
    switch (m.t) {
      case 'in': {
        if (!p.alive || m.sp !== p.sp) return;
        if (p.veh) { this.vehInput(p, m, t); return; }
        const x = +m.x, y = +m.y, z = +m.z;
        if (![x, y, z].every(Number.isFinite)) return;
        const dt = Math.max(0.1, t - p.lastIn);
        p.lastIn = t;
        const max = PHYS.sprint * 1.5 * dt + 0.75;
        const cr = m.cr === 2 ? 2 : m.cr ? 1 : 0;
        if (Math.hypot(x - p.x, z - p.z) > max || y < -0.1 || y > this.yMax || hits(x, y + 0.05, z, (cr === 2 ? PHYS.hp : PHYS.hc) - 0.1, this.map.boxes)) {
          p.sp++;
          p.send({ t: 'tp', x: p.x, y: p.y, z: p.z, yaw: p.yaw, sp: p.sp });
          return;
        }
        p.x = x; p.y = y; p.z = z;
        p.yaw = wrapA(+m.yaw || 0);
        p.pitch = clampN(+m.pitch || 0, -1.5, 1.5);
        if (cr !== p.cr && t - p.crT > 0.15) { p.cr = cr; p.crT = t; }   // no flickering between stances to dodge shots
        // leaning counts only beside a real wall, and the head never goes through something
        const wl = [1, 2, 3, 4].includes(m.wl) && p.cr !== 2 && wallAt(p, m.wl, this.map.boxes, 0.45) ? m.wl : 0;
        const pk = wl ? clampN(+m.pk || 0, -1, 1) : 0, was = wl === p.wl ? p.pk : 0, can = pk || was ? peekRoom(p, wl, Math.sign(pk || was), this.map.boxes) : 0;
        p.wl = wl;
        p.pk = clampN(clampN(pk, was - 8 * dt, was + 8 * dt), -can, can);
        break;
      }
      case 'f': this.fire(p, +m.yaw, +m.pitch); break;
      case 'f2': this.fire(p, +m.yaw, +m.pitch, true); break;
      case 'e': this.useVeh(p); break;
      case 'vc': { const v = this.vehOf(p); if (v) this.wreck(v, null, 'crash'); break; }
      case 'r': this.reload(p); break;
      case 'w':
        if (p.alive && !p.veh && this.carries(p, m.w) && m.w !== p.w) { p.w = m.w; p.rlT = 0; p.next = t + 0.35; }
        break;
      case 'lo': this.setLoadout(p, m); break;   // takes effect at the next spawn
      case 'g': this.useEquip(p, +m.yaw, +m.pitch); break;
      case 'c': this.chat(p, m.x); break;
      case 'po': if (Number.isFinite(m.s)) p.ping = clampN(t - m.s, 0, 1); break;
      case 'tm': this.switchTeam(p); break;
    }
  }

  // ---- private fight lobby ----
  full() { return this.teamSize('red') === this.fight && this.teamSize('blue') === this.fight; }
  switchTeam(p) {
    const to = p.team === 'red' ? 'blue' : 'red';
    if (!this.fight || this.phase !== 'wait' || this.teamSize(to) >= this.fight) return;
    p.team = to;
    this.spawn(p);
    this.roster();
    this.lobby();
  }
  // Tells everyone who is still missing, and starts or stops the countdown.
  lobby() {
    if (!this.fight || this.phase !== 'wait') return;
    const full = this.full();
    if (full && this.goT <= 0) this.goT = FIGHT_COUNT;
    if (!full) this.goT = 0;
    this.broadcast({ t: 'lb', n: this.fight, r: this.teamSize('red'), b: this.teamSize('blue'), go: this.goT > 0 ? Math.ceil(this.goT) : 0 });
  }
  toLobby() {
    this.phase = 'wait'; this.goT = 0;
    this.nades = []; this.smokes = []; this.fires = []; this.clearAir(); this.clearDrops();
    for (const p of this.players.values()) this.spawn(p);
    this.resetVehicles();
    this.lobby();
  }

  // ---- team talk ----
  chat(p, text) {
    const x = cleanChat(text), t = now();
    if (!x) return;
    p.chatN = Math.min(CHAT_BURST, p.chatN + (t - p.chatAt) / CHAT_EVERY);
    p.chatAt = t;
    if (p.chatN < 1) { p.send({ t: 'cx' }); return; }   // too fast
    p.chatN--;
    for (const q of this.players.values()) if (!q.bot && q.team === p.team) q.send({ t: 'c', id: p.id, x });
  }

  // One voice packet, passed on to human teammates only.
  voice(id, data) {
    const p = this.players.get(id), t = now();
    if (!p || p.bot || data.byteLength !== PACKET) return;
    p.voiceN = Math.min(VOICE_PER_SEC, p.voiceN + (t - p.voiceAt) * VOICE_PER_SEC * 1.1);
    p.voiceAt = t;
    if (p.voiceN < 1) return;
    p.voiceN--;
    let packet = null;
    for (const q of this.players.values()) {
      if (q === p || q.team !== p.team || !q.sendBin) continue;
      if (!packet) { packet = new Uint8Array(4 + PACKET); new DataView(packet.buffer).setUint32(0, id, true); packet.set(data, 4); }
      q.sendBin(packet);
    }
  }

  // ---- combat ----
  // What a ray from o meets first, for a shooter of team: { t, q (soldier), head, veh, cache, flight (helicopter) }.
  // rt: the time the shooter saw (lag compensation). self: the shooter's own vehicle.
  trace(o, d, range, team, rt, self) {
    const h = { t: rayMap(o, d, this.map.boxes, range), q: null, head: false, veh: null, cache: null, flight: null };
    const set = (t, k, v) => { h.t = t; h.q = h.veh = h.cache = h.flight = null; h.head = false; h[k] = v; };
    for (const q of this.players.values()) {
      if (!q.alive || q.team === team || q.veh) continue;
      const r = hitbox(o, d, this.posAt(q, rt));
      if (r.t < h.t) { set(r.t, 'q', q); h.head = r.head; }
    }
    for (const v of this.vehicles) {
      if (v === self || !v.alive || v.tm === team) continue;
      const r = rayVeh(o, d, v);
      if (r < h.t) set(r, 'veh', v);
    }
    if (team === 'red') for (const c of this.cachesLeft()) { const r = rayBox(o, d, c.min, c.max); if (r < h.t) set(r, 'cache', c); }
    for (const s of this.flights) {                       // enemy helicopters
      if (s.k !== 'heli' || s.tm === team || s.down != null || rt < s.t0) continue;
      const c = heliAt(s, rt - s.t0), r = rayBox(o, d, [c[0] - 2, c[1] - 1.3, c[2] - 2], [c[0] + 2, c[1] + 1.5, c[2] + 2]);
      if (r < h.t) set(r, 'flight', s);
    }
    return h;
  }

  fire(p, yaw, pitch, alt = false) {
    const t = now();
    if (!p.alive || this.phase !== 'play') return;
    if (p.veh) { this.vehFire(p, yaw, pitch, alt, t); return; }
    if (alt || p.rlT > 0 || t < p.next) return;
    const W = WEAPONS[p.w];
    if (!W) return;
    if (p.mag[p.w] <= 0) { this.reload(p); return; }
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    if (!p.bot && Math.abs(wrapA(yaw - p.yaw)) > 0.35) yaw = p.yaw; // shots must stay near reported aim
    p.mag[p.w]--;
    p.next = t + W.rate * 0.9;
    p.prot = 0;
    const o = eyeOf(p);
    // lag compensation: test targets where the shooter saw them
    const rt = t - (p.bot ? 0 : Math.min(0.3, p.ping / 2 + 0.1));
    const ends = [], tally = new Map();   // target -> { dmg, head } summed over pellets
    for (let i = 0; i < (W.pellets || 1); i++) {
      const s = W.pellets ? W.pelletSpread : 0;   // pellets scatter on the server so clients cannot choose the pattern
      const d = dirFrom(yaw + rnd(-s, s), clampN(pitch + rnd(-s, s), -1.5, 1.5));
      const h = this.trace(o, d, W.range, p.team, rt);
      for (const n of this.nades) {                       // enemy charges can be shot
        if (!n.stuck || n.team === p.team) continue;
        const r = rayBox(o, d, [n.x - 0.16, n.y - 0.12, n.z - 0.16], [n.x + 0.16, n.y + 0.16, n.z + 0.16]);
        if (r < h.t + 0.2) { h.t = r; h.q = h.veh = h.cache = h.flight = null; this.dropNade(n); this.broadcast({ t: 'gx', id: n.id, w: 'fizz', p: [n.x, n.y, n.z].map(r2) }); break; }
      }
      const bt = h.t;
      ends.push([o[0] + d[0] * bt, o[1] + d[1] * bt, o[2] + d[2] * bt].map(r2));
      if (h.flight) this.hitHeli(p, h.flight, damageAt(W, bt, false), t);
      if (h.veh) this.hitVeh(p, h.veh, damageAt(W, bt, false) * VEH[h.veh.k].armor, p.w);
      if (h.cache) this.hitCache(p, h.cache, damageAt(W, bt, false) * 0.5);
      if (!h.q) continue;
      const e = tally.get(h.q) || { dmg: 0, head: false };
      e.dmg += damageAt(W, bt, h.head); e.head ||= h.head;
      tally.set(h.q, e);
    }
    const shot = { t: 'sh', id: p.id, w: p.w, o: o.map(r2), e: ends[0], hit: tally.size ? 1 : 0 };
    if (ends.length > 1) shot.m = ends.slice(1);
    this.broadcast(shot, p.id);
    for (const [q, e] of tally) this.damage(p, q, Math.round(e.dmg), e.head);
  }

  /* ---- vehicles: tanks, helicopters, jets ---- */
  vehOf(p) { return p.veh ? this.vehicles.find(v => v.id === p.veh) || null : null; }
  vehState(v) { return { id: v.id, k: v.k, s: [v.x, v.y, v.z, v.yaw, v.pitch, v.ty, v.tp, v.spd].map(x => Math.round(x * 1000) / 1000), hp: Math.ceil(v.hp) }; }

  // E: get into the nearest free vehicle, or out of the one you are in.
  useVeh(p) {
    if (!p.alive || this.phase === 'end') return;
    if (p.veh) { this.leaveVeh(p, true); return; }
    let best = null, bd = ENTER;
    for (const v of this.vehicles) {
      if (!v.alive || v.dr) continue;
      const g = vehGap(v, [p.x, p.y + 1, p.z]);
      if (g < bd) { bd = g; best = v; }
    }
    if (!best) return;
    p.veh = best.id; best.dr = p.id; best.tm = p.team; best.idle = 0;
    Object.assign(p, { wl: 0, pk: 0, cr: 0, rlT: 0, x: best.x, y: best.y, z: best.z });
    p.sp++;
    p.send({ t: 'tp', x: p.x, y: p.y, z: p.z, yaw: p.yaw, sp: p.sp, v: this.vehState(best) });
  }

  // place: put the driver down beside it (not when the driver died).
  leaveVeh(p, place) {
    const v = this.vehOf(p);
    p.veh = 0;
    if (!v) return;
    v.dr = 0; v.tm = v.htm; v.spd = v.vx = v.vy = v.vz = 0; v.idle = 0;
    if (!place || !p.alive) return;
    const [hx, hz] = this.map.size, [hw, , , hl] = VEH[v.k].size, c = Math.cos(v.yaw), s = Math.sin(v.yaw);
    let spot = null;
    for (const [a, b] of [[-1, 0], [1, 0], [0, 1], [0, -1], [-1, 1], [1, 1], [-1, -1], [1, -1]]) {   // left, right, behind, in front
      for (const extra of [1.1, 2.5]) {
        const lx = a * (hw + extra), lz = b * (hl + extra), x = clampN(v.x + lx * c + lz * s, 1 - hx, hx - 1), z = clampN(v.z - lx * s + lz * c, 1 - hz, hz - 1), y = groundAt(this.map.boxes, x, z);
        if (!hits(x, y + 0.05, z, PHYS.h - 0.05, this.map.boxes)) { spot = [x, y, z]; break; }
      }
      if (spot) break;
    }
    if (!spot) { const x = clampN(v.x, 1 - hx, hx - 1), z = clampN(v.z, 1 - hz, hz - 1); spot = [x, groundAt(this.map.boxes, x, z), z]; }
    Object.assign(p, { x: spot[0], y: spot[1], z: spot[2], vx: 0, vy: 0, vz: 0, ground: true, cr: 0, hist: [] });
    p.sp++;
    p.send({ t: 'tp', x: p.x, y: p.y, z: p.z, yaw: p.yaw, sp: p.sp, v: 0 });
  }

  // The driver's browser moves the vehicle; this checks it could have.
  vehInput(p, m, t) {
    const v = this.vehOf(p);
    if (!v || !v.alive) return;
    const s = Array.isArray(m.v) ? m.v.slice(0, 9).map(Number) : null;
    if (!s || s.length < 8 || !s.every(Number.isFinite)) return;
    const [x, y, z, yaw, pitch, ty, tp, spd, roll = 0] = s, V = VEH[v.k], top = V.max || V.speed;
    const dt = Math.max(0.1, t - p.lastIn);
    p.lastIn = t;
    const ceil = V.ceil || this.yMax + 3;
    if (Math.hypot(x - v.x, z - v.z) > top * 1.6 * dt + 2 || Math.abs(y - v.y) > top * 1.3 * dt + 2 || Math.hypot(x, z) > BOUND + 5 || y < -2 || y > ceil + 3 ||
        (v.k === 'tank' && tankFit(this.map.boxes, x, z, y, this.map.size) == null)) {
      p.sp++;
      p.send({ t: 'tp', x: p.x, y: p.y, z: p.z, yaw: p.yaw, sp: p.sp, v: this.vehState(v) });
      return;
    }
    Object.assign(v, { x, y, z, yaw: wrapA(yaw), pitch: clampN(pitch, -1.5, 1.5), ty: wrapA(ty), tp: clampN(tp, -0.3, 0.6), spd: clampN(spd, -10, 100), roll: clampN(roll, -1.5, 1.5) });
    p.x = x; p.y = y; p.z = z;
    p.yaw = wrapA(+m.yaw || 0);
    p.pitch = clampN(+m.pitch || 0, -1.5, 1.5);
  }

  // Left mouse: the main gun. Right mouse (alt): rockets or a missile. Explosive rounds burst where they land.
  vehFire(p, yaw, pitch, alt, t) {
    const v = this.vehOf(p);
    if (!v || !v.alive || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    const V = VEH[v.k], G = alt ? V.alt : V.gun, key = alt ? 'next2' : 'next';
    if (!G || t < v[key]) return;
    const [ay, ap] = aimOf(v);
    // how far off the nose a shot may go. The gunship's gun turns 0.38 either way, and the heading here is a moment
    // behind the pilot's while it turns, so it gets room for that.
    if (Math.abs(wrapA(yaw - ay)) > (v.k === 'heli' ? 0.75 : 0.4)) yaw = ay;
    pitch = v.k === 'heli' ? clampN(pitch, -1.2, 0.4) : Math.abs(pitch - ap) > 0.4 ? ap : pitch;
    v[key] = t + G.rate * 0.9;
    p.prot = 0;
    const o = muzzleOf(v, alt), d = dirFrom(yaw, clampN(pitch, -1.5, 1.5));
    const h = this.trace(o, d, G.range, p.team, t - Math.min(0.3, p.ping / 2 + 0.1), v);
    const e = [0, 1, 2].map(i => o[i] + d[i] * h.t);
    this.broadcast({ t: 'vf', id: v.id, w: G.w, o: o.map(r2), e: e.map(r2), hit: h.q || h.veh || h.cache || h.flight ? 1 : 0 }, p.id);
    const dmg = G.dmg * (G.radius ? 1 : h.veh ? VEH[h.veh.k].armor : 1);
    if (h.veh) this.hitVeh(p, h.veh, dmg, G.w);
    if (h.cache) this.hitCache(p, h.cache, dmg);
    if (h.flight) this.hitHeli(p, h.flight, dmg, t);
    if (h.q && !G.radius) this.damage(p, h.q, Math.round(G.dmg * (h.head ? 1.5 : 1)), h.head, G.w, [v.x, v.z]);
    if (!G.radius || h.t >= G.range) return;
    const at = [0, 1, 2].map(i => o[i] + d[i] * Math.max(0, h.t - 0.3));
    this.broadcast({ t: 'gx', id: 0, w: G.w, p: at.map(r2) });
    this.explode({ w: G.w, by: p.id, team: p.team, x: at[0], y: at[1] - 0.15, z: at[2], skip: h.veh || v }, { radius: G.radius, full: G.full, dmg: G.splash, vdmg: G.dmg * 0.35 });
  }

  hitVeh(p, v, dmg, w) {
    if (!v.alive || this.phase !== 'play' || dmg <= 0) return;
    v.hp -= dmg;
    const gone = v.hp <= 0, d = v.dr && this.players.get(v.dr);
    if (p) p.send({ t: 'hit', head: 0, kill: gone ? 1 : 0, dmg: Math.round(dmg) });
    if (d) d.send({ t: 'vd', hp: Math.max(0, Math.ceil(v.hp)), from: (p ? [p.x, p.z] : [v.x, v.z]).map(r2) });
    if (gone) this.wreck(v, p, w);
  }

  // Blows a vehicle up. p: who did it (none for a crash). The driver goes with it.
  wreck(v, p, w) {
    if (!v.alive) return;
    const owner = v.tm, d = v.dr && this.players.get(v.dr), c = vehCenter(v);
    v.alive = false; v.hp = 0; v.back = now() + RESPAWN_VEH; v.gone = now() + WRECK_BURN; v.vy = 0;
    this.broadcast({ t: 'vk', id: v.id, by: p ? p.id : 0, p: c.map(r2) });
    if (d) { this.leaveVeh(d, false); this.kill(d, p && p !== d ? p : null, false, w); }
    else v.dr = 0;
    if (p && p.team !== owner && this.ms?.k === 'air') this.addScore(p.team, 3, `${p.name} destroyed a ${VEH[v.k].name.toLowerCase()}`);
    if (p) this.explode({ w: 'wreck', by: p.id, team: p.team, x: c[0], y: c[1], z: c[2], skip: v }, { radius: 6, full: 2, dmg: 70 });
  }

  updateVehicles(dt, t) {
    for (const v of this.vehicles) {
      if (!v.alive) {
        if (t >= v.back) { parkVehicle(v, this.map.boxes, this.map.size); continue; }
        const f = floorAt(this.map.boxes, v.x, v.z, 2, v.y + 0.5, this.map.size) - VEH[v.k].size[1];   // a wreck shot down in the air falls
        if (v.y > f) { v.vy -= 20 * dt; v.y = Math.max(f, v.y + v.vy * dt); } else v.vy = 0;
        continue;
      }
      if (v.dr) { if (!this.players.has(v.dr)) v.dr = 0; continue; }
      if (airborne(v, this.map.boxes, this.map.size)) { this.wreck(v, null, 'crash'); continue; }   // nobody flies it
      if (v.k !== 'tank') v.y = Math.max(floorAt(this.map.boxes, v.x, v.z, 2, v.y + 0.5, this.map.size) - VEH[v.k].size[1], v.y - 6 * dt);
      // left somewhere: back to its base after a while
      if ((v.idle = (v.idle || 0) + dt) > 90 && Math.hypot(v.x - v.home[0], v.z - v.home[1]) > 8) parkVehicle(v, this.map.boxes, this.map.size);
    }
  }

  /* ---- missions (lands that have them): one per match ---- */
  newMission() {
    this.ms = null;
    if (!this.map.mission) return;
    this.msTurn = ((this.msTurn ?? Math.random() * MISSION_IDS.length | 0) + 1) % MISSION_IDS.length;
    const k = MISSION_IDS[this.msTurn], [w, h, d] = CACHE.size;
    this.ms = { k, own: '', hold: 0, caches: k === 'caches' ? CACHES.map(([x, y, z], i) => ({ id: i + 1, x, y, z, hp: CACHE.hp, min: [x - w / 2, y, z - d / 2], max: [x + w / 2, y + h, z + d / 2] })) : [] };
    this.msDirty = true; this.msAt = 0;
  }
  cachesLeft() { return this.ms ? this.ms.caches.filter(c => c.hp > 0) : []; }
  missionMsg() { const m = this.ms; return { t: 'ms', k: m.k, c: m.caches.map(c => [r2(c.x), r2(c.y), r2(c.z), Math.ceil(c.hp / CACHE.hp * 100)]), o: m.own, h: r2(Math.min(1, m.hold / HOLD.every)) }; }
  addScore(team, n, note) {
    if (this.phase !== 'play') return;
    this.score[team] += n;
    if (note) this.broadcast({ t: 'mn', x: note + ` (+${n} ${TEAM_NAMES[team] || team})`, tm: team });
    if (this.score[team] >= this.killLimit) this.endMatch();
  }
  hitCache(p, c, dmg) {
    if (!p || c.hp <= 0 || this.phase !== 'play' || p.team !== 'red') return;
    c.hp -= dmg;
    this.msDirty = true;
    p.send({ t: 'hit', head: 0, kill: c.hp <= 0 ? 1 : 0, dmg: Math.round(dmg) });
    if (c.hp > 0) return;
    c.hp = 0;
    const at = [c.x, c.y + 0.7, c.z];
    this.broadcast({ t: 'gx', id: 0, w: 'bomb', p: at.map(r2) });
    this.explode({ w: 'cache', by: p.id, team: p.team, x: at[0], y: c.y, z: at[2] }, { radius: 7, full: 2.5, dmg: 90 });
    const left = this.cachesLeft().length;
    this.addScore('red', CACHE.points, `${p.name} blew up a weapon cache, ${left} left`);
    if (!left) this.endMatch('red');
  }
  updateMission(dt, t) {
    const m = this.ms;
    if (!m || this.phase !== 'play') return;
    if (m.k === 'summit') {
      const [sx, sz, sy] = SUMMIT;
      let r = 0, b = 0;
      for (const p of this.players.values()) if (p.alive && Math.hypot(p.x - sx, p.z - sz) < HOLD.radius && Math.abs(p.y - sy) < 3) { if (p.team === 'red') r++; else b++; }
      const own = r && !b ? 'red' : b && !r ? 'blue' : '';
      if (own !== m.own) {
        if (own) this.broadcast({ t: 'mn', x: `${TEAM_NAMES[own]} took the summit relay`, tm: own });
        m.own = own; m.hold = 0; this.msDirty = true;
      }
      if (own) {
        m.hold += dt;
        if (m.hold >= HOLD.every) { m.hold -= HOLD.every; this.addScore(own, 1); }
        if (t - this.msAt > 0.5) this.msDirty = true;
      }
    }
    if (this.msDirty && t - this.msAt > 0.25) { this.msDirty = false; this.msAt = t; this.broadcast(this.missionMsg()); }
  }

  // ---- equipment ----
  useEquip(p, yaw, pitch) {
    const t = now(), E = EQUIP[p.eq];
    if (!p.alive || p.veh || this.phase !== 'play' || t < p.eqNext) return;
    const set = E.sticky && this.nades.find(n => n.by === p.id && n.w === p.eq);
    if (set) {                             // a second press blows the charge
      if (!set.stuck) return;
      this.burst(set, t);
      p.eqNext = t + 0.6;
      return;
    }
    if (p.eqN <= 0) return;
    if (E.heal) {
      if (p.hp >= 100 || p.healT > 0) return;
      p.healT = E.over;
      p.send({ t: 'heal' });
    } else {
      if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
      if (Math.abs(wrapA(yaw - p.yaw)) > 0.35) yaw = p.yaw;
      const n = { id: this.nadeSeq++, w: p.eq, by: p.id, team: p.team, fuse: E.fuse, acc: 0, stuck: false, ...nadeStart(p, yaw, clampN(pitch, -1.5, 1.5), E) };
      this.nades.push(n);
      this.broadcast({ t: 'gt', id: n.id, w: n.w, by: p.id, tm: n.team, o: [n.x, n.y, n.z], v: [n.vx, n.vy, n.vz] });
    }
    p.eqN--;
    p.eqNext = t + 1;
    p.rlT = 0;                             // hands are busy
    p.next = Math.max(p.next, t + 0.4);
    p.prot = 0;
  }

  updateNades(dt, t) {
    if (this.smokes.length) this.smokes = this.smokes.filter(s => s.until > t);
    for (const n of [...this.nades]) {
      const E = EQUIP[n.w];
      for (n.acc += dt; n.acc >= NADE_DT && !n.stuck; n.acc -= NADE_DT) {
        if (!stepNade(n, NADE_DT, this.map.boxes)) continue;
        if (E.impact) n.fuse = 0;
        if (E.sticky) { n.stuck = true; n.vx = n.vy = n.vz = 0; this.broadcast({ t: 'gs', id: n.id, p: [n.x, n.y, n.z].map(r2) }); }
      }
      if ((n.fuse -= dt) <= 0) this.burst(n, t);
    }
    for (const f of [...this.fires]) {
      if (t >= f.until) { this.fires.splice(this.fires.indexOf(f), 1); continue; }
      if (t >= f.next) { f.next = t + 0.5; this.burn(f); }
    }
  }

  dropNade(n) {
    const at = this.nades.indexOf(n);
    if (at >= 0) this.nades.splice(at, 1);
    return at >= 0;
  }

  burst(n, t) {
    if (!this.dropNade(n)) return;         // the match ended in this very tick
    const E = EQUIP[n.w];
    if (E.burns) n.y = Math.max(0, n.y - rayMap([n.x, n.y, n.z], [0, -1, 0], this.map.boxes, 50));   // fire falls to the floor
    const msg = { t: 'gx', id: n.id, w: n.w, p: [n.x, n.y, n.z].map(r2) };
    if (E.lasts) { msg.d = E.lasts; this.smokes.push({ x: n.x, y: n.y, z: n.z, until: t + E.lasts }); }
    if (E.burns) { msg.d = E.burns; this.fires.push({ x: n.x, y: n.y, z: n.z, until: t + E.burns, by: n.by, team: n.team, next: t + 0.25 }); }
    this.broadcast(msg);
    if (E.dmg) this.explode(n, E);
    if (E.blind) this.dazzle(n, E);
  }

  // Everyone a bomb thrown by p's team may touch: the other team and the thrower.
  *victims(n) {
    for (const q of [...this.players.values()]) if (q.alive && !q.veh && (q.team !== n.team || q.id === n.by)) yield q;
  }

  clear(a, b) {                            // nothing solid between two points
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(...d) || 0.01;
    return rayMap(a, d.map(v => v / L), this.map.boxes, L) >= L - 0.1;
  }

  burn(f) {
    const p = this.players.get(f.by);
    if (!p) { f.until = 0; return; }
    for (const q of this.victims(f)) {
      if (this.phase !== 'play') return;
      const dy = q.y - f.y;
      if (dy < -0.6 || dy > 1.6 || Math.hypot(q.x - f.x, q.z - f.z) > EQUIP.fire.radius) continue;
      if (this.clear([f.x, f.y + 0.35, f.z], [q.x, q.y + 0.4, q.z])) this.damage(p, q, EQUIP.fire.tick, false, 'fire', [f.x, f.z]);
    }
  }

  dazzle(n, E) {
    for (const q of this.victims(n)) {
      if (q.prot > 0) continue;
      const eye = eyeOf(q), d = [n.x - eye[0], n.y + 0.2 - eye[1], n.z - eye[2]], L = Math.hypot(...d) || 0.01;
      if (L > E.radius || !this.clear(eye, [n.x, n.y + 0.2, n.z])) continue;
      const look = dirFrom(q.yaw, q.pitch), dot = (look[0] * d[0] + look[1] * d[1] + look[2] * d[2]) / L;
      const sec = E.blind * (1 - L / E.radius * 0.7) * (dot > 0.35 ? 1 : dot > -0.2 ? 0.6 : 0.25);
      q.send({ t: 'fl', s: r2(sec) });
      if (q.ai) { q.ai.blind = sec + 0.4; q.ai.target = 0; }
    }
  }

  explode(n, E) {
    const p = this.players.get(n.by), o = [n.x, n.y + 0.15, n.z];
    if (!p && n.by) return;                // the thrower left; bombs from a plane have none
    for (const q of this.victims(n)) {       // your own bomb can hurt you, not your team
      if (this.phase !== 'play') return;
      let near = Infinity;
      for (const h of [0.3, 0.9, 1.5].filter(h => h < stanceH(q.cr) + leanOff(q).y)) {
        const at = [q.x, q.y + h, q.z], L = Math.hypot(at[0] - o[0], at[1] - o[1], at[2] - o[2]);
        if (L < near && L < E.radius && this.clear(o, at)) near = L;
      }
      if (near === Infinity) continue;
      const k = near <= E.full ? 1 : 1 - (near - E.full) / (E.radius - E.full);
      this.damage(p, q, Math.max(1, Math.round(E.dmg * k)), false, n.w, [n.x, n.z]);
    }
    // vehicles of the other team, and the caches when Red set it off
    for (const v of this.vehicles) {
      if (!v.alive || v === n.skip || v.tm === n.team || this.phase !== 'play') continue;
      const g = vehGap(v, o);
      if (g >= E.radius) continue;
      const k = g <= E.full ? 1 : 1 - (g - E.full) / (E.radius - E.full);
      this.hitVeh(p, v, (E.vdmg ?? E.dmg * 0.8) * k, n.w);
    }
    if (p && n.team === 'red') for (const c of this.cachesLeft()) {
      const g = Math.hypot(Math.max(c.min[0] - o[0], 0, o[0] - c.max[0]), Math.max(c.min[1] - o[1], 0, o[1] - c.max[1]), Math.max(c.min[2] - o[2], 0, o[2] - c.max[2]));
      if (g < E.radius) this.hitCache(p, c, E.dmg * (g <= E.full ? 1 : 1 - (g - E.full) / (E.radius - E.full)));
    }
  }

  /* ---- air: bombers and helicopters, only on lands that have them ---- */
  // Both sides get the same flights in turn. They only hurt the other team, and their kills give no points.
  clearAir() {
    this.flights = [];
    this.airNext = now() + 9;
    this.airTurn = Math.random() < 0.5 ? 0 : 1;
    this.airN = 0;
  }

  flightMsg(s, t) { return { t: 'air', id: s.id, k: s.k, tm: s.tm, a: r2(t - s.t0), dir: s.dir, z: s.z, b: s.b, down: s.down }; }

  updateAir(t) {
    if (t >= this.airNext && this.humanCount()) {
      const tm = (this.airN + this.airTurn) % 2 ? 'blue' : 'red', k = (this.airN >> 1) % 2 ? 'heli' : 'bomb';
      this.airN++;
      this.airNext = t + rnd(9, 13);
      this.launch(k, tm, t);
    }
    for (const s of [...this.flights]) {
      const at = t - s.t0;
      if (at > flightLife(s)) { this.flights.splice(this.flights.indexOf(s), 1); continue; }
      if (s.k === 'heli') { if (s.down == null && heliFiring(at)) this.heliGun(s, at, t); continue; }
      for (; s.hits < s.order.length && at >= bombLands(s.order[s.hits]); s.hits++) {
        const [x, y, z] = s.order[s.hits];
        this.broadcast({ t: 'gx', id: 0, w: 'bomb', p: [x, y, z] });
        this.explode({ w: 'bomb', by: 0, team: s.tm, x, y, z }, BOMBER);
      }
    }
  }

  launch(k, tm, t) {
    const [hx, hz] = this.map.size, dir = Math.random() < 0.5 ? 1 : -1, s = { id: this.airSeq++, k, tm, t0: t, dir, z: 0 };
    if (k === 'bomb') {                    // near one of the enemies, never at the spawns
      const foes = [...this.players.values()].filter(q => q.alive && q.team !== tm), q = foes[Math.random() * foes.length | 0] || { x: 0, z: 0 };
      const cx = clampN(q.x + rnd(-9, 9), 12 - hx, hx - 12);
      s.z = r2(clampN(q.z + rnd(-9, 9), 24 - hz, hz - 24));
      const ground = (x, z) => 60 - rayMap([x, 60, z], [0, -1, 0], this.map.boxes, 60);
      s.b = bombRun(dir, cx, s.z, ground, () => rnd(-1.5, 1.5)).map(b => b.map(r2));
      s.order = [...s.b].sort((a, b) => a[4] - b[4]);
      s.hits = 0;
    } else {                               // stays over its own half
      s.z = r2((tm === 'red' ? -1 : 1) * hz * rnd(0.3, 0.45));
      Object.assign(s, { hp: HELI.hp, left: 0, next: 0, target: 0, aim: null });
    }
    this.flights.push(s);
    this.broadcast(this.flightMsg(s, t));
  }

  // Short bursts. The rounds start a few metres off and walk onto the target, so there is time to move.
  heliGun(s, at, t) {
    if (t < s.next) return;
    const c = heliAt(s, at), o = [c[0], c[1] - 1.3, c[2]];
    const seen = q => {
      const e = [q.x, q.y + 1, q.z], L = Math.hypot(e[0] - o[0], e[1] - o[1], e[2] - o[2]);
      return q.alive && !q.veh && q.team !== s.tm && q.prot <= 0 && L < HELI.range && this.clear(o, e) && !this.smoked(o, e);
    };
    if (!s.left) {
      const foes = [...this.players.values()].filter(seen), q = foes[Math.random() * foes.length | 0], a = rnd(0, 6.283);
      s.left = HELI.burst;
      s.target = q ? q.id : 0;
      s.aim = q ? [q.x + Math.cos(a) * 5, 0, q.z + Math.sin(a) * 5] : [c[0] + rnd(-14, 14), 0, -s.z * rnd(0, 1.2) + rnd(-6, 6)];
    }
    s.left--;
    s.next = Math.max(s.next + HELI.rate, t - HELI.rate) + (s.left ? 0 : rnd(...HELI.rest));
    const q = s.target && this.players.get(s.target);
    if (q && seen(q)) [q.x, q.y + 0.9, q.z].forEach((v, i) => { s.aim[i] += (v - s.aim[i]) * 0.16; });
    const d = [s.aim[0] + rnd(-1, 1) - o[0], s.aim[1] + rnd(-0.6, 0.6) - o[1], s.aim[2] + rnd(-1, 1) - o[2]], L = Math.hypot(...d);
    for (let i = 0; i < 3; i++) d[i] /= L;
    let bt = rayMap(o, d, this.map.boxes, 160), best = null;
    let veh = null;
    for (const p of this.players.values()) if (p.alive && !p.veh && p.team !== s.tm) { const h = hitbox(o, d, p); if (h.t < bt) { bt = h.t; best = p; } }
    for (const v of this.vehicles) if (v.alive && v.tm !== s.tm) { const h = rayVeh(o, d, v); if (h < bt) { bt = h; best = null; veh = v; } }
    if (veh) this.hitVeh(null, veh, HELI.dmg * VEH[veh.k].armor, 'heligun');
    this.broadcast({ t: 'ah', id: s.id, e: [o[0] + d[0] * bt, o[1] + d[1] * bt, o[2] + d[2] * bt].map(r2), hit: best ? 1 : 0 });
    if (best) this.damage(null, best, HELI.dmg, false, 'heligun', [c[0], c[2]]);
  }

  hitHeli(p, s, dmg, t) {
    if (s.down != null) return;
    s.hp -= dmg;
    const gone = s.hp <= 0;
    p.send({ t: 'hit', head: 0, kill: gone ? 1 : 0, dmg: Math.round(dmg) });
    if (!gone) return;
    s.down = r2(t - s.t0);
    this.broadcast({ t: 'ad', id: s.id, by: p.id, down: s.down });
    if (this.ms?.k === 'air') this.addScore(p.team, 2);
  }

  /* ---- medkits and ammo crates falling onto the land ---- */
  clearDrops() {
    this.drops = [];                       // { id, k: 'med' | 'ammo', x, y, z, at: lands, until }
    this.dropSeq ||= 1;
    this.dropNext = now() + rnd(...DROP.every);
  }

  dropMsg(d, t) { return { t: 'hd', id: d.id, k: d.k, p: [d.x, d.y, d.z], f: r2(Math.max(0, d.at - t)) }; }

  // A random spot that people can walk to, away from the spawns, the other drops and the players.
  // near: a player who needs it; then the spot is a few metres from them instead.
  dropSpot(near) {
    const { points, main } = this.map.nav, spawns = [...this.map.spawns.red, ...this.map.spawns.blue];
    const pool = near ? main.filter(k => { const d = Math.hypot(points[k][0] - near.x, points[k][1] - near.z); return d > 3 && d < 14; }) : main;
    for (let i = 0; i < 30 && pool.length; i++) {
      const [x, z] = points[pool[Math.random() * pool.length | 0]];
      if (!near && spawns.some(s => Math.hypot(s[0] - x, s[1] - z) < 12)) continue;
      if (this.drops.some(d => Math.hypot(d.x - x, d.z - z) < (near ? 3 : 10))) continue;
      if (!near && [...this.players.values()].some(q => q.alive && Math.hypot(q.x - x, q.z - z) < 5)) continue;
      const y = groundAt(this.map.boxes, x, z);
      if (hits(x, y + 0.05, z, PHYS.hc - 0.1, this.map.boxes)) continue;   // against a step or a wall
      return [x, y, z];
    }
    return null;
  }

  // Guns, rounds and throwables the player carries: is anything missing?
  needsAmmo(p) { return [p.lo, p.sa, ...p.xs].some(k => WEAPONS[k] && (p.res[k] < WEAPONS[k].reserve || p.mag[k] < WEAPONS[k].mag)) || p.eqN < EQUIP[p.eq].n; }
  dryOf(p) { return !!WEAPONS[p.w] && p.mag[p.w] + p.res[p.w] <= 0; }
  refill(p) {
    for (const k of [p.lo, p.sa, ...p.xs]) if (WEAPONS[k]) { p.mag[k] = WEAPONS[k].mag; p.res[k] = WEAPONS[k].reserve; }
    p.eqN = Math.max(p.eqN, EQUIP[p.eq].n);
    p.rlT = 0;
  }
  // More ammo crates while people are short of rounds, more medkits while they are hurt.
  dropKind() {
    let low = 0, hurt = 0;
    for (const p of this.players.values()) if (!p.bot && p.alive && !p.veh) { if (WEAPONS[p.w] && p.mag[p.w] + p.res[p.w] < WEAPONS[p.w].mag * 2) low++; if (p.hp < 60) hurt++; }
    return Math.random() < 0.5 + (low ? 0.25 : 0) - (hurt && !low ? 0.2 : 0) ? 'ammo' : 'med';
  }
  addDrop(k, at, t) {
    const d = { id: this.dropSeq++, k, x: at[0], y: at[1], z: at[2], at: t + DROP.fall, until: t + DROP.fall + DROP.life };
    this.drops.push(d);
    this.broadcast(this.dropMsg(d, t));
    return d;
  }

  updateDrops(t) {
    for (const d of [...this.drops]) if (t >= d.until) { this.drops.splice(this.drops.indexOf(d), 1); this.broadcast({ t: 'hx', id: d.id, k: d.k }); }
    if (t >= this.dropNext) {
      this.dropNext = t + rnd(...DROP.every);
      const at = this.drops.length < DROP.max && this.humanCount() && this.map.nav.main.length && this.dropSpot();
      if (at) this.addDrop(this.dropKind(), at, t);
    }
    // Out of rounds for the gun in hand: a crate comes down close by after a moment.
    for (const p of this.players.values()) {
      if (p.bot || !p.alive || p.veh || !this.dryOf(p)) { p.dryT = 0; continue; }
      if (!p.dryT) { p.dryT = t + DROP.dry[0]; continue; }
      if (t < p.dryT) continue;
      p.dryT = t + DROP.dry[1];
      if (this.drops.some(d => d.k === 'ammo' && Math.hypot(d.x - p.x, d.z - p.z) < 20)) continue;
      const at = this.map.nav.main.length && this.dropSpot(p);
      if (at) { this.addDrop('ammo', at, t); p.send({ t: 'mn', x: 'Out of ammo: a supply crate is coming down near you', dry: 1 }); }
    }
    for (const d of [...this.drops]) {
      if (t < d.at) continue;              // still falling
      for (const p of this.players.values()) {
        if (!p.alive || p.veh || Math.hypot(p.x - d.x, p.z - d.z) > DROP.reach || Math.abs(p.y - d.y) > 1.2) continue;
        if (d.k === 'ammo') { if (!this.needsAmmo(p)) continue; this.refill(p); }
        else { if (p.hp >= 100) continue; p.hp = Math.min(100, p.hp + DROP.heal); }
        this.drops.splice(this.drops.indexOf(d), 1);
        this.broadcast({ t: 'hx', id: d.id, k: d.k, by: p.id });
        break;
      }
    }
  }

  // Is the straight line from a to b cut by smoke?
  smoked(a, b) {
    const t = now(), r = EQUIP.smoke.radius;
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], LL = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1;
    return this.smokes.some(s => {
      if (s.until <= t) return false;
      const k = clampN(((s.x - a[0]) * d[0] + (s.y + 1 - a[1]) * d[1] + (s.z - a[2]) * d[2]) / LL, 0, 1);
      return Math.hypot(a[0] + d[0] * k - s.x, a[1] + d[1] * k - s.y - 1, a[2] + d[2] * k - s.z) < r;
    });
  }

  damage(p, q, dmg, head, w = p.w, from = [p.x, p.z]) {
    if (q.bot && p) { q.ai.hurtBy = p.id; q.ai.scan = 0; }
    if (q.prot > 0) return;
    q.hp -= dmg;
    const kill = q.hp <= 0;
    if (p && p !== q) p.send({ t: 'hit', head: head ? 1 : 0, kill: kill ? 1 : 0, dmg });
    q.send({ t: 'dmg', from: from.map(r2), hp: Math.ceil(Math.max(0, q.hp)) });
    if (kill) this.kill(q, p, head, w);
  }

  posAt(q, t) {
    const h = q.hist;
    if (!h.length || t >= h[h.length - 1].t) return q;
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1], b = h[i];
      if (a.t <= t) {
        const k = (t - a.t) / ((b.t - a.t) || 1);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, yaw: b.yaw, cr: b.cr, wl: b.wl, pk: a.wl === b.wl ? a.pk + (b.pk - a.pk) * k : b.pk };
      }
    }
    return h[0];
  }

  kill(q, p, head, w = p ? p.w : '') {
    if (q.veh) this.leaveVeh(q, false);
    for (const n of [...this.nades]) if (n.stuck && n.by === q.id) { this.dropNade(n); this.broadcast({ t: 'gx', id: n.id, w: 'fizz', p: [n.x, n.y, n.z].map(r2) }); }   // charges die with their owner
    q.alive = false; q.hp = 0; q.rsT = RESPAWN; q.d++;
    if (p && p !== q) { p.k++; this.score[p.team]++; }
    this.broadcast({ t: 'k', k: p ? p.id : 0, v: q.id, w, hs: head ? 1 : 0 });
    this.roster();
    if (p && this.score[p.team] >= this.killLimit) this.endMatch();
  }

  reload(p) {
    const W = WEAPONS[p.w];
    if (!p.alive || p.veh || p.rlT > 0 || !W || p.mag[p.w] >= W.mag || p.res[p.w] <= 0) return;
    p.rlT = W.reload;
    p.send({ t: 'rl', d: W.reload });
  }

  // win: the team that wins anyway (the other side left a private fight)
  endMatch(win) {
    if (this.phase !== 'play') return;
    this.phase = 'end';
    this.endT = 10;
    this.nades = []; this.fires = []; this.clearAir(); this.clearDrops();
    const s = this.score;
    this.broadcast({ t: 'end', winner: win || (s.red === s.blue ? 'draw' : s.red > s.blue ? 'red' : 'blue'), score: [s.red, s.blue], fight: this.fight ? 1 : 0, left: win ? 1 : 0 });
  }

  resetMatch() {
    this.phase = 'play';
    this.timeLeft = this.matchTime;
    this.score = { red: 0, blue: 0 };
    this.nades = []; this.smokes = []; this.fires = []; this.clearAir(); this.clearDrops();
    for (const p of this.players.values()) { p.k = 0; p.d = 0; this.spawn(p); }
    this.resetVehicles();
    this.newMission();
    this.broadcast({ t: 'start' });
    this.roster();
  }

  resetVehicles() { for (const v of this.vehicles) parkVehicle(v, this.map.boxes, this.map.size); }

  broadcast(m, except) { for (const p of this.players.values()) if (p.id !== except) p.send(m); }

  roster() {
    this.broadcast({ t: 'ro', ps: [...this.players.values()].map(p => ({ id: p.id, n: p.name, tm: p.team, k: p.k, d: p.d, b: p.bot ? 1 : 0, g: p.gear })) });
  }

  // ---- simulation tick ----
  update(dt) {
    const t = now();
    if (this.phase === 'play') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endMatch(); }
    } else if (this.phase === 'end') {
      this.endT -= dt;
      if (this.endT <= 0) { if (this.fight) this.toLobby(); else this.resetMatch(); }   // a private fight waits until everyone is back
    } else if (this.phase === 'wait' && this.goT > 0) {
      const was = Math.ceil(this.goT);
      this.goT -= dt;
      if (this.goT <= 0) { this.goT = 0; this.resetMatch(); }
      else if (Math.ceil(this.goT) !== was) this.broadcast({ t: 'lb', n: this.fight, r: this.teamSize('red'), b: this.teamSize('blue'), go: Math.ceil(this.goT) });
    }
    this.updateNades(dt, t);
    if (this.map.air && this.phase === 'play') this.updateAir(t);
    if (this.phase === 'play') this.updateDrops(t);
    if (this.vehicles.length) this.updateVehicles(dt, t);
    if (this.ms) this.updateMission(dt, t);
    for (const p of this.players.values()) {
      if (!p.alive) {
        if (this.phase === 'play' && (p.rsT -= dt) <= 0) this.spawn(p);
        continue;
      }
      if (p.prot > 0) p.prot -= dt;
      if (p.healT > 0) {
        const E = EQUIP.med;
        p.hp = Math.min(100, p.hp + E.heal / E.over * Math.min(dt, p.healT));
        p.healT -= dt;
      }
      if (p.rlT > 0 && (p.rlT -= dt) <= 0) {
        p.rlT = 0;
        const W = WEAPONS[p.w], n = Math.min(W.mag - p.mag[p.w], p.res[p.w]);
        p.mag[p.w] += n; p.res[p.w] -= n;
      }
      if (p.bot && this.phase === 'play') this.bot(p, dt);
      p.hist.push({ t, x: p.x, y: p.y, z: p.z, yaw: p.yaw, cr: p.cr, wl: p.wl, pk: p.pk });
      while (p.hist.length && p.hist[0].t < t - 1) p.hist.shift();
    }
    this.pingAcc += dt;
    if (this.pingAcc > 2) { this.pingAcc = 0; for (const p of this.players.values()) if (!p.bot) p.send({ t: 'pi', s: t }); }
    this.snapAcc += dt;
    if (this.snapAcc >= SNAP_RATE) { this.snapAcc %= SNAP_RATE; this.snapshot(t); }   // keeps the remainder, or a 30 a second tick would only give 15
  }

  snapshot(t) {
    const ps = [];
    for (const p of this.players.values()) {
      const a = [p.id, r2(p.x), r2(p.y), r2(p.z), r2(p.yaw), r2(p.pitch), p.cr, p.alive ? 1 : 0, p.w, p.team === 'red' ? 0 : 1];
      if (p.wl) a.push(p.wl, r2(p.pk));
      ps.push(a);
    }
    const base = { t: 's', ts: t, ps, sc: [this.score.red, this.score.blue], tl: Math.ceil(this.timeLeft), ph: this.phase };
    // vehicles: [id, kind, x, y, z, yaw, pitch, turret yaw, turret pitch, driver, health %, state, team, roll]
    // state: 1 working, 0 a burning wreck, 2 the wreck has been cleared away (back at base soon)
    if (this.vehicles.length) base.vs = this.vehicles.map(v => [v.id, v.k, r2(v.x), r2(v.y), r2(v.z), r2(v.yaw), r2(v.pitch), r2(v.ty), r2(v.tp), v.dr, Math.ceil(v.hp / VEH[v.k].hp * 100), v.alive ? 1 : t < v.gone ? 0 : 2, v.tm === 'red' ? 0 : 1, r2(v.roll || 0)]);
    for (const p of this.players.values()) {
      if (p.bot) continue;
      p.send({ ...base, me: {
        hp: Math.ceil(p.hp), eq: p.eqN, a: p.mag[p.w] ?? 0, r: p.res[p.w] ?? 0, w: p.w, al: p.alive ? 1 : 0,
        rs: p.alive ? 0 : Math.max(0, r2(p.rsT)), rl: p.rlT > 0 ? 1 : 0, pg: Math.round(p.ping * 1000),
        pr: p.prot > 0 ? 1 : 0, sp: p.sp, vh: p.veh ? Math.ceil(this.vehOf(p)?.hp || 0) : undefined,
      } });
    }
  }

  // ---- bots ----
  bot(b, dt) {
    const a = b.ai;
    const eh = stanceEye(b.cr), o = [b.x, b.y + eh, b.z];
    // the spot to look for and aim at: the chest, or the head of someone who leans out from a wall
    const spot = q => { if (q.veh) { const v = this.vehOf(q); if (v) return vehCenter(v); } const l = leanOff(q), out = Math.abs(q.pk) > 0.3; return [q.x + l.x, q.y + (out ? stanceEye(q.cr) - 0.1 : [1.3, 0.9, 0.25][q.cr]) + l.y, q.z + l.z]; };
    a.scan -= dt;
    a.bombT -= dt;
    if (a.blind > 0) { a.blind -= dt; a.scan = 0.1; a.target = 0; }
    if (a.scan <= 0) {
      a.scan = 0.2;
      let best = null, bd = 60;
      for (const q of this.players.values()) {
        if (!q.alive || q.team === b.team) continue;
        const dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
        if (d > bd) continue;
        if (Math.abs(wrapA(Math.atan2(-dx, -dz) - b.yaw)) > 1.6 && a.hurtBy !== q.id) continue;
        const c = spot(q), dir = [c[0] - o[0], c[1] - o[1], c[2] - o[2]];
        const L = Math.hypot(dir[0], dir[1], dir[2]);
        dir[0] /= L; dir[1] /= L; dir[2] /= L;
        if (rayMap(o, dir, this.map.boxes, L) < L - 0.2 || this.smoked(o, c)) continue;
        bd = d; best = q;
      }
      if (best && best.id !== a.target) a.react = rnd(0.3, 0.7) + (bd > 30 ? 0.2 : 0);
      a.target = best ? best.id : 0;
      a.hurtBy = 0;
    }
    const tq = a.target && this.players.get(a.target);
    let ix = 0, iz = 0, speed = PHYS.walk;
    if (tq && tq.alive) {
      const c = spot(tq), dx = c[0] - b.x, dz = c[2] - b.z, d = Math.hypot(dx, dz);
      const ty = Math.atan2(-dx, -dz), tp = Math.atan2(c[1] - (b.y + eh), d);
      b.yaw = wrapA(b.yaw + clampN(wrapA(ty - b.yaw), -4 * dt, 4 * dt));
      b.pitch += clampN(tp - b.pitch, -3 * dt, 3 * dt);
      if ((a.strafeT -= dt) <= 0) { a.strafeT = rnd(0.6, 1.6); a.strafe = Math.random() < 0.5 ? -1 : 1; a.kneel = d > 14 && Math.random() < 0.4; }
      b.cr = fitStance(b, a.kneel ? 1 : 0, this.map.boxes);
      ix = Math.cos(b.yaw) * a.strafe; iz = -Math.sin(b.yaw) * a.strafe;
      if (d > (b.w === 'sniper' ? 30 : 14)) { ix += -Math.sin(b.yaw) * 0.8; iz += -Math.cos(b.yaw) * 0.8; }
      speed = b.cr ? PHYS.crouch : PHYS.walk * 0.8;
      if (a.react > 0) a.react -= dt;
      else if (Math.abs(wrapA(ty - b.yaw)) < 0.12) {
        const e = a.err * (1 + d / 40);
        if (a.bombT <= 0 && d > 11 && d < 26 && b.eqN > 0) {          // lob one now and then
          a.bombT = rnd(14, 30);
          this.useEquip(b, b.yaw + rnd(-0.06, 0.06), clampN((d - 14) * 0.028, -0.1, 0.4));
        }
        this.fire(b, b.yaw + rnd(-e, e), b.pitch + rnd(-e, e) * 0.6);
      }
    } else {
      b.cr = fitStance(b, 0, this.map.boxes);
      if (b.cr) speed = b.cr === 2 ? PHYS.prone : PHYS.crouch;
      while (a.route.length && Math.hypot(a.route[0][0] - b.x, a.route[0][1] - b.z) < 0.8) a.route.shift();
      if (!a.route.length) a.route = randomRoute(this.map, b.x, b.z);
      const wp = a.route[0], dx = wp[0] - b.x, dz = wp[1] - b.z, d = Math.hypot(dx, dz) || 1;
      ix = dx / d; iz = dz / d;
      b.yaw = wrapA(b.yaw + clampN(wrapA(Math.atan2(-dx, -dz) - b.yaw), -3 * dt, 3 * dt));
      b.pitch *= 0.9;
      if (b.mag[b.w] < WEAPONS[b.w].mag * 0.4) this.reload(b);
      a.stuckT += dt;
      if (a.stuckT > 1) {
        if (Math.hypot(b.x - a.sx, b.z - a.sz) < 0.4) { a.route = []; if (b.ground) b.vy = PHYS.jump; }
        a.stuckT = 0; a.sx = b.x; a.sz = b.z;
      }
    }
    const l = Math.hypot(ix, iz);
    if (l > 1) { ix /= l; iz /= l; }
    if (b.mag[b.w] === 0) this.reload(b);
    step(b, ix, iz, speed, dt, this.map.boxes);
  }
}
