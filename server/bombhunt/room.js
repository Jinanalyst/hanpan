// One Bomb Hunt match on the server. Everything that decides the game happens here: movement checks, every shot
// and hit (with lag compensation), who holds which key fragment, searching, hacking, defusing, respawns and the
// result. Browsers only send what their player does; bots (bots.js) act through the same doors.
import { WORLD, chunkOf, chunkData, collisionAt, rayWorld, moveBody, heightAt, freeSpot } from '../../public/shared/velos/world.js';
import { PHYS, hits, hitbox, dirFrom, eyeOf, stanceH, fitStance } from '../../public/shared/physics.js';
import { WEAPONS, damageAt, isPrimary, isSidearm } from '../../public/shared/weapons.js';
import { cleanName } from '../../public/shared/game.js';
import { BH, ARENA, BASES, TEAMS, TEAM_KO, ZONES, SPOT_KO, DIFFS, inArena, other, zoneOf, sectorOf, sectorName, baseSpots, planMatch, spotsNear, spotById, mvpScore } from '../../public/shared/bombhunt.js';
import { reachable } from './nav.js';
import { newBot, botThink, BOT_NAMES } from './bots.js';
import { now } from './clock.js';

const r2 = v => Math.round(v * 100) / 100;
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const BOT_GUNS = ['rifle', 'rifle', 'battle', 'bullpup', 'dmr', 'smg'];
const SNAP = 1 / 15;
// BH_DEV=1 (local testing only): long jumps are allowed (bh.tp in the console) and bh.where() lists the hidden things
const DEV = process.env.BH_DEV === '1';
export const SEE_FAR = 320;   // enemies further than this are not sent in snapshots

export class Match {
  constructor({ id, diff = 'auto', solo = false, wait = BH.wait, time = BH.time, log = () => {} } = {}) {
    Object.assign(this, { id, diff, solo, waitLen: wait, timeLen: time, log });
    this.players = new Map();
    this.seq = 1;
    this.phase = 'wait';
    this.waitT = wait;
    this.timeLeft = time;
    this.snapT = 0; this.hintT = 0; this.skillT = 0; this.pingT = 0;
    this.botSkill = DIFFS[diff] ?? 0.5;
    this.matchNo = 0;
    this.sounds = [];
    this.parties = new Map();   // party code -> team
  }

  /* ---------------- who is here ---------------- */
  humans() { return [...this.players.values()].filter(p => !p.bot); }
  bots() { return [...this.players.values()].filter(p => p.bot); }
  teamOf(t) { return [...this.players.values()].filter(p => p.team === t); }
  get open() { return this.phase === 'wait' ? this.humans().length < BH.team * 2 : this.phase === 'play' && this.bots().length > 0 && this.timeLeft > 90; }

  newPlayer(o) {
    const p = {
      id: this.seq++, name: cleanName(o.name), team: o.team, bot: !!o.bot, send: o.send || (() => {}), gear: typeof o.gear === 'string' ? o.gear.slice(0, 64) : '',
      lo: isPrimary(o.lo) ? o.lo : 'rifle', sa: isSidearm(o.sa) ? o.sa : 'pistol', skill: clampN(+o.skill || 0.5, 0, 1), party: o.party || null,
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, ground: true, cr: 0, yaw: 0, pitch: 0, hp: 100, alive: false, rsT: 0, prot: 0,
      w: 'rifle', mag: {}, res: {}, rlT: 0, next: 0, fr: [], hist: [], lastIn: now(), sp: 0, act: null, eHeld: false, hurtAt: -99, ping: 0.08,
      stats: { k: 0, d: 0, ck: 0, pu: 0, hk: 0, df: 0, dt: 0, hold: 0 }, hintKey: '', pingAt: 0, searched: new Set(),
    };
    p.w = p.lo;
    return p;
  }

  // A person joins. In a running match they take a bot's place (its spot, its fragments) on the team that needs them.
  addHuman(o, send) {
    let team = o.party && this.parties.get(o.party);
    const count = t => this.teamOf(t).filter(p => !p.bot).length;
    if (!team || count(team) >= BH.team) team = count('red') <= count('blue') ? 'red' : 'blue';
    if (count(team) >= BH.team) team = other(team);
    if (count(team) >= BH.team) return null;
    const p = this.newPlayer({ ...o, team, send });
    if (o.party && !this.parties.has(o.party)) this.parties.set(o.party, team);
    if (this.phase === 'play') {
      const b = this.bots().find(q => q.team === team);
      if (b) this.takeOver(p, b);
      else this.spawn(p);
    }
    this.players.set(p.id, p);
    this.log(`[bomb] ${this.id} + ${p.name} (${team}${o.party ? ', party' : ''}) · ${this.humans().length} people`);
    if (this.phase === 'play') { this.welcome(p); this.roster(); this.notice(`${p.name} 님이 ${TEAM_KO[team]}에 들어왔습니다`); }
    else this.lobby();
    return p.id;
  }
  takeOver(p, b) {
    for (const k of ['x', 'y', 'z', 'yaw', 'pitch', 'cr', 'hp', 'alive', 'rsT', 'prot', 'fr']) p[k] = b[k];
    p.ground = true;
    p.w = p.lo; this.refill(p);
    for (const f of p.fr) { const F = this.frags[f]; F.by = p.id; }
    this.players.delete(b.id);
    this.broadcast({ t: 'swap', from: b.id, to: p.id });
  }
  removeHuman(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    if (this.phase === 'play' && this.humans().length) {   // a bot steps into the empty place
      const b = this.addBot(p.team);
      for (const k of ['x', 'y', 'z', 'yaw', 'cr', 'hp', 'alive', 'rsT', 'prot', 'fr']) b[k] = p[k];
      for (const f of b.fr) this.frags[f].by = b.id;
      this.broadcast({ t: 'swap', from: p.id, to: b.id });
      this.roster();
    }
    if (this.phase === 'wait') this.lobby();
    this.log(`[bomb] ${this.id} - ${p.name} · ${this.humans().length} people`);
  }
  addBot(team) {
    const used = new Set([...this.players.values()].map(p => p.name));
    const name = BOT_NAMES.find(n => !used.has(n)) || 'Bot' + this.seq;
    const b = this.newPlayer({ name, team, bot: true, lo: BOT_GUNS[Math.floor(Math.random() * BOT_GUNS.length)], sa: 'pistol' });
    b.ai = newBot(this, b);
    this.players.set(b.id, b);
    return b;
  }

  /* ---------------- the match ---------------- */
  lobby() {
    const hs = this.humans();
    this.broadcast({ t: 'lobby', n: hs.length, max: BH.team * 2, go: Math.ceil(this.waitT), names: hs.map(p => ({ n: p.name, tm: p.team })) });
  }
  start() {
    this.matchNo++;
    const seed = (Math.random() * 2 ** 31) | 0;
    this.plan = planMatch(seed, s => reachable(s));
    this.seed = seed;
    this.frags = this.plan.frags.map((s, i) => ({ i, spot: s, state: 'hidden', x: s.x, y: s.y, z: s.z, by: 0, path: [[r2(s.x), r2(s.z), 2]] }));
    this.bomb = { ...this.plan.bomb };
    this.terminals = this.plan.terminals.map(t => ({ ...t, used: { red: false, blue: false } }));
    this.intel = Object.fromEntries(TEAMS.map(t => [t, { secs: new Set(), searched: new Set(), carriers: new Map(), bomb: null, heard: [] }]));
    this.kit = { red: false, blue: false };
    this.defuse = null;
    this.timeLeft = this.timeLen;
    this.phase = 'play';
    this.result = null;
    for (const t of TEAMS) while (this.teamOf(t).length < BH.team) this.addBot(t);
    for (const p of this.players.values()) { p.fr = []; p.stats = { k: 0, d: 0, ck: 0, pu: 0, hk: 0, df: 0, dt: 0, hold: 0 }; p.searched = new Set(); this.spawn(p); if (p.bot) p.ai = newBot(this, p); }
    this.updateSkill(true);
    for (const p of this.humans()) this.welcome(p);
    this.roster();
    this.notice(`폭탄이 ${sectorName(this.bomb.sec)} 구역에 설치되었습니다. 열쇠 조각 ${BH.need}개로 해체 키트를 만드세요!`);
    this.log(`[bomb] ${this.id} match ${this.matchNo}: bomb in ${this.bomb.sec} ${this.bomb.zone} (${this.bomb.kind}), fragments ${this.frags.map(f => f.spot.kind + '@' + f.spot.sec).join(', ')}`);
  }
  welcome(p) {
    p.send({
      t: 'start', id: p.id, team: p.team, no: this.matchNo, time: this.timeLen, tl: Math.ceil(this.timeLeft), sec: this.bomb.sec, diff: this.diff, solo: this.solo,
      terms: this.terminals.map(t => ({ id: t.id, x: t.x, y: t.y, z: t.z, used: t.used[p.team] })),
      secs: [...this.intel[p.team].secs], x: r2(p.x), y: r2(p.y), z: r2(p.z), yaw: r2(p.yaw), w: p.w, lo: p.lo, sa: p.sa,
      searched: [...this.intel[p.team].searched].slice(-400),
    });
  }
  spawn(p) {
    const list = baseSpots(p.team), s = list[Math.floor(Math.random() * list.length)];
    Object.assign(p, { x: s.x + (Math.random() - 0.5), y: s.y, z: s.z + (Math.random() - 0.5), vx: 0, vy: 0, vz: 0, ground: true, cr: 0, hp: 100, alive: true, prot: BH.protect, act: null, eHeld: false, rlT: 0, hist: [] });
    p.yaw = p.team === 'red' ? -Math.PI / 2 : Math.PI / 2;   // looking toward the middle of the city
    p.w = p.lo;
    this.refill(p);
    p.sp++;
    if (!p.bot) p.send({ t: 'tp', x: r2(p.x), y: r2(p.y), z: r2(p.z), yaw: r2(p.yaw), sp: p.sp, spawn: 1 });
  }
  refill(p) { for (const w of [p.lo, p.sa]) { p.mag[w] = WEAPONS[w].mag; p.res[w] = WEAPONS[w].reserve; } }
  end(win, why) {
    if (this.phase !== 'play') return;
    this.phase = 'end';
    this.endT = BH.end;
    if (this.defuse) this.defuse = null;
    const ps = [...this.players.values()].map(p => ({ id: p.id, n: p.name, tm: p.team, b: p.bot ? 1 : 0, ...p.stats, hold: Math.round(p.stats.hold), score: Math.round(mvpScore(p.stats)) }));
    const pool = win === 'draw' ? ps : ps.filter(p => p.tm === win);
    const mvp = pool.sort((a, b) => b.score - a.score)[0] || ps[0];
    for (const f of this.frags) f.path.push([r2(f.x), r2(f.z), f.state === 'carried' ? (this.players.get(f.by)?.team === 'red' ? 0 : 1) : 2]);
    this.result = { t: 'end', win, why, mvp: mvp?.id, ps, paths: this.frags.map(f => f.path), bomb: [r2(this.bomb.x), r2(this.bomb.z)], bases: BASES, next: BH.end, sc: this.fragCount() };
    this.broadcast(this.result);
    this.log(`[bomb] ${this.id} match ${this.matchNo} over: ${win} (${why})`);
  }

  /* ---------------- messages from browsers ---------------- */
  onMessage(id, m) {
    const p = this.players.get(id);
    if (!p || p.bot || !m) return;
    const t = now();
    switch (m.t) {
      case 'in': return this.input(p, m, t);
      case 'f': return this.fire(p, +m.yaw, +m.pitch);
      case 'r': return this.reload(p);
      case 'w': if ((m.w === p.lo || m.w === p.sa) && p.alive && m.w !== p.w) { p.w = m.w; p.rlT = 0; p.next = t + 0.35; } return;
      case 'e': p.eHeld = !!m.on; if (!p.eHeld) this.stopAct(p); return;
      case 'po': if (Number.isFinite(m.s)) p.ping = clampN(t - m.s, 0, 1); return;
      case 'dev': if (DEV && this.frags) p.send({ t: 'dev', bomb: [r2(this.bomb.x), r2(this.bomb.y), r2(this.bomb.z), this.bomb.kind], frags: this.frags.map(f => [f.i, f.state, r2(f.x), r2(f.y), r2(f.z), f.spot.kind, f.spot.sec]), terms: this.terminals.map(x => [x.id, x.x, x.z]) }); return;
    }
  }
  input(p, m, t) {
    if (!p.alive || m.sp !== p.sp || this.phase !== 'play') return;
    const x = +m.x, y = +m.y, z = +m.z;
    if (![x, y, z].every(Number.isFinite)) return;
    const dt = Math.max(0.1, t - p.lastIn);
    p.lastIn = t;
    const cr = m.cr ? 1 : 0, far = Math.hypot(x - p.x, z - p.z), max = 8.6 * 1.4 * dt + 0.8;
    const door = far > max && (DEV || this.doorJump(p, x, y, z));
    const bad = (far > max && !door) || !inArena(x, z) || y < -8 || y > 260 || Math.abs(y - p.y) > (door ? 300 : 14 * dt + 2) ||
      hits(x, y + 0.05, z, (cr ? PHYS.hc : PHYS.h) - 0.15, collisionAt(x, z));
    if (bad) { p.sp++; p.send({ t: 'tp', x: r2(p.x), y: r2(p.y), z: r2(p.z), yaw: r2(p.yaw), sp: p.sp }); return; }
    p.x = x; p.y = y; p.z = z; p.cr = cr;
    p.yaw = wrapA(+m.yaw || 0); p.pitch = clampN(+m.pitch || 0, -1.5, 1.5);
    if (m.mv && p.prot > 0) p.prot = Math.min(p.prot, 0.6);
  }
  // a long move is fine when it is a door: you stood at it and came out where it leads
  doorJump(p, x, y, z) {
    const cx = chunkOf(p.x), cz = chunkOf(p.z);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const c = chunkData(cx + i, cz + j);
      if (c) for (const d of c.doors) if (Math.hypot(d.x - p.x, d.z - p.z) < 3 && Math.abs(d.y - p.y) < 2 && Math.hypot(d.to.x - x, d.to.z - z) < 3 && Math.abs(d.to.y - y) < 2) return true;
    }
    return false;
  }

  /* ---------------- shooting ---------------- */
  fire(p, yaw, pitch) {
    const t = now();
    if (!p.alive || this.phase !== 'play' || p.rlT > 0 || t < p.next || !Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    const W = WEAPONS[p.w];
    if (p.mag[p.w] <= 0) { this.reload(p); return; }
    if (!p.bot && Math.abs(wrapA(yaw - p.yaw)) > 0.6) yaw = p.yaw;
    p.mag[p.w]--;
    p.next = t + W.rate * 0.9;
    p.prot = 0;
    this.stopAct(p);
    const o = eyeOf(p), rt = t - (p.bot ? 0 : Math.min(0.3, p.ping / 2 + 0.1));
    const tally = new Map(), ends = [];
    for (let i = 0; i < (W.pellets || 1); i++) {
      const s = W.pellets ? W.pelletSpread : 0;
      const d = dirFrom(yaw + (Math.random() * 2 - 1) * s, clampN(pitch + (Math.random() * 2 - 1) * s, -1.5, 1.5));
      let bt = rayWorld(o, d, W.range), hq = null, head = false;
      for (const q of this.players.values()) {
        if (!q.alive || q.team === p.team || Math.hypot(q.x - p.x, q.z - p.z) > W.range + 2) continue;
        const r = hitbox(o, d, this.posAt(q, rt));
        if (r.t < bt) { bt = r.t; hq = q; head = r.head; }
      }
      ends.push([o[0] + d[0] * bt, o[1] + d[1] * bt, o[2] + d[2] * bt].map(r2));
      if (!hq) continue;
      const e = tally.get(hq) || { dmg: 0, head: false };
      e.dmg += damageAt(W, bt, head); e.head ||= head;
      tally.set(hq, e);
    }
    const shot = { t: 'sh', id: p.id, w: p.w, o: o.map(r2), e: ends[0] };
    if (ends.length > 1) shot.m = ends.slice(1, 4);
    for (const q of this.humans()) if (q !== p && Math.hypot(q.x - p.x, q.z - p.z) < 400) q.send(shot);
    this.sounds.push({ x: p.x, z: p.z, team: p.team, t, id: p.id });
    for (const [q, e] of tally) this.damage(p, q, Math.round(e.dmg), e.head);
  }
  posAt(q, t) {
    const h = q.hist;
    if (!h.length || t >= h[h.length - 1].t) return q;
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1], b = h[i];
      if (a.t <= t) { const k = (t - a.t) / ((b.t - a.t) || 1); return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k, yaw: b.yaw, cr: b.cr }; }
    }
    return h[0];
  }
  damage(p, q, dmg, head) {
    if (!q.alive || q.prot > 0) return;
    if (q.bot) q.ai.hurtBy = p.id;
    q.hp -= dmg;
    q.hurtAt = now();
    // a hit stops whatever you were holding E for: defusing, hacking, searching
    if (q.act) { if (q.act.k === 'defuse') this.notice(`${TEAM_KO[q.team]}의 해체가 끊겼습니다!`); this.stopAct(q, true); }
    const kill = q.hp <= 0;
    p.send({ t: 'hit', head: head ? 1 : 0, kill: kill ? 1 : 0, dmg });
    q.send({ t: 'dmg', from: [r2(p.x), r2(p.z)], hp: Math.ceil(Math.max(0, q.hp)) });
    if (kill) this.kill(q, p, head);
  }
  kill(q, p, head) {
    const carried = q.fr.length;
    q.alive = false; q.hp = 0; q.rsT = BH.respawn; q.stats.d++; q.act = null; q.eHeld = false;
    if (p && p !== q) { p.stats.k++; if (carried) p.stats.ck++; }
    this.broadcast({ t: 'k', k: p ? p.id : 0, v: q.id, w: p ? p.w : '', hs: head ? 1 : 0, fr: carried });
    if (carried) this.dropAll(q);
  }
  dropAll(q) {
    const n = q.fr.length;
    q.fr.forEach((f, k) => {
      const F = this.frags[f], a = k / n * Math.PI * 2, s = freeSpot(q.x + Math.cos(a) * 0.9 * (n > 1), q.z + Math.sin(a) * 0.9 * (n > 1), q.y > heightAt(q.x, q.z) + 2);
      const y = q.y < -3 ? q.y : s.y;
      Object.assign(F, { state: 'dropped', by: 0, x: q.y < -3 ? q.x : s.x, y, z: q.y < -3 ? q.z : s.z, at: now() });
      F.path.push([r2(F.x), r2(F.z), 2]);
    });
    q.fr = [];
    this.notice(`${q.name} 님이 조각 ${n}개를 떨어뜨렸습니다`, null, q.team);
    this.checkKits();
  }
  reload(p) {
    const W = WEAPONS[p.w];
    if (!p.alive || p.rlT > 0 || p.mag[p.w] >= W.mag || p.res[p.w] <= 0) return;
    p.rlT = W.reload;
    p.send({ t: 'rl', d: W.reload });
  }

  /* ---------------- E: pick up, search, hack, defuse ---------------- */
  // What E would do for p right now -> { k, ... } or null
  useTarget(p) {
    const R = BH.reach;
    if (this.kit[p.team] && Math.hypot(this.bomb.x - p.x, this.bomb.z - p.z) < R + 0.6 && Math.abs(this.bomb.y - p.y) < 2.2 && !(this.defuse && this.defuse.by !== p.id)) return { k: 'defuse', len: BH.defuse };
    for (const t of this.terminals) if (!t.used[p.team] && Math.hypot(t.x - p.x, t.z - p.z) < R && Math.abs(t.y - p.y) < 2) return { k: 'hack', term: t, len: BH.hack };
    let best = null, bd = R;
    for (const s of spotsNear(p.x, p.z, R)) {
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < bd && Math.abs(s.y - p.y - 0.8) < 1.6 && !p.searched.has(s.id)) { bd = d; best = s; }
    }
    return best ? { k: 'search', spot: best, len: BH.search } : null;
  }
  stopAct(p, hit = false) {
    if (!p.act) return;
    if (p.act.k === 'defuse' && this.defuse?.by === p.id) { this.defuse = null; this.broadcast({ t: 'dfx', tm: p.team, hit: hit ? 1 : 0 }); }
    p.act = null;
    if (hit) p.eHeld = false;   // let go and press again
  }
  updateAct(p, dt) {
    if (!p.alive || !p.eHeld) { if (p.act) this.stopAct(p); return; }
    if (!p.act) {
      const a = this.useTarget(p);
      if (!a) { p.eHeld = false; return; }
      p.act = { ...a, t: 0, x: p.x, z: p.z };
      if (a.k === 'defuse') {
        this.defuse = { by: p.id, tm: p.team, p: 0 };
        p.stats.dt++;
        this.notice(`${TEAM_KO[p.team]}이 폭탄 해체를 시작했습니다!`, p.team);
      }
    }
    const a = p.act;
    if (Math.hypot(p.x - a.x, p.z - a.z) > 1.2) { this.stopAct(p); p.eHeld = false; return; }
    a.t += dt;
    if (a.k === 'defuse') { this.defuse.p = a.t / a.len; if (!this.kit[p.team]) { this.stopAct(p); return; } }
    if (a.t < a.len) return;
    p.act = null; p.eHeld = false;
    if (a.k === 'defuse') { p.stats.df++; this.defuse = null; this.notice(`${TEAM_KO[p.team]}이 폭탄을 해체했습니다!`, p.team); this.end(p.team, 'defuse'); return; }
    if (a.k === 'hack') return this.hacked(p, a.term);
    if (a.k === 'search') return this.searched(p, a.spot);
  }
  searched(p, s) {
    p.searched.add(s.id);
    this.intel[p.team].searched.add(s.id);
    const F = this.frags.find(f => f.state === 'hidden' && f.spot.id === s.id);
    if (!F) { p.send({ t: 'se', id: s.id }); for (const q of this.teamOf(p.team)) if (q !== p && !q.bot) q.send({ t: 'se', id: s.id, quiet: 1 }); return; }
    this.pickUp(p, F, SPOT_KO[s.kind]);
  }
  pickUp(p, F, where) {
    Object.assign(F, { state: 'carried', by: p.id });
    F.path.push([r2(p.x), r2(p.z), p.team === 'red' ? 0 : 1]);
    p.fr.push(F.i);
    p.stats.pu++;
    if (!p.pingAt || p.fr.length === 1) p.pingAt = now() + BH.ping;
    this.notice(`${TEAM_KO[p.team]}이 조각을 획득했습니다${where ? ` (${where})` : ''}`, p.team);
    p.send({ t: 'got', where: where || '' });
    this.checkKits();
  }
  hacked(p, term) {
    term.used[p.team] = true;
    p.stats.hk++;
    // the sector of the fragment nearest to the terminal that is not in someone's pocket
    const left = this.frags.filter(f => f.state !== 'carried').sort((a, b) => Math.hypot(a.x - term.x, a.z - term.z) - Math.hypot(b.x - term.x, b.z - term.z))[0];
    const sec = left ? sectorOf(left.x, left.z).id : null;
    if (sec) this.intel[p.team].secs.add(sec);
    for (const q of this.teamOf(p.team)) q.send({ t: 'rv', term: term.id, sec, by: p.name });
    this.notice(`${TEAM_KO[p.team]}이 정보원 단말기를 해킹했습니다`, p.team);
  }
  fragCount() { const c = { red: 0, blue: 0 }; for (const p of this.players.values()) c[p.team] += p.fr.length; return c; }
  checkKits() {
    const c = this.fragCount();
    for (const t of TEAMS) {
      const has = c[t] >= BH.need;
      if (has === this.kit[t]) continue;
      this.kit[t] = has;
      if (has) { this.intel[t].bomb = { x: this.bomb.x, y: this.bomb.y, z: this.bomb.z }; this.notice(`${TEAM_KO[t]}이 해체 키트를 완성했습니다! 폭탄 위치가 표시됩니다`, t); }
      else { this.notice(`${TEAM_KO[t]}의 해체 키트가 흩어졌습니다`, t); if (this.defuse?.tm === t) { const d = this.players.get(this.defuse.by); if (d) this.stopAct(d); } }
    }
  }
  notice(text, tm = null, to = null) {
    const m = { t: 'n', text, ...(tm ? { tm } : {}) };
    for (const p of this.humans()) if (!to || p.team === to) p.send(m);
  }

  /* ---------------- every tick ---------------- */
  update(dt) {
    const t = now();
    if (this.phase === 'wait') {
      const was = Math.ceil(this.waitT);
      this.waitT -= dt;
      if (this.humans().length >= BH.team * 2 || this.solo) this.waitT = 0;
      if (this.waitT <= 0) this.start();
      else if (Math.ceil(this.waitT) !== was) this.lobby();
      return;
    }
    if (this.phase === 'end') {
      if ((this.endT -= dt) <= 0) { this.phase = 'wait'; this.waitT = 3; for (const b of this.bots()) this.players.delete(b.id); }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      const c = this.fragCount();
      this.notice('폭탄이 폭발했습니다!');
      this.broadcast({ t: 'boom', x: r2(this.bomb.x), y: r2(this.bomb.y), z: r2(this.bomb.z) });
      this.end(c.red > c.blue ? 'red' : c.blue > c.red ? 'blue' : 'draw', 'time');
      return;
    }
    while (this.sounds.length && this.sounds[0].t < t - 2) this.sounds.shift();
    for (const p of this.players.values()) {
      if (!p.alive) { if ((p.rsT -= dt) <= 0) this.spawn(p); continue; }
      if (p.prot > 0) p.prot -= dt;
      if (p.rlT > 0 && (p.rlT -= dt) <= 0) {
        p.rlT = 0;
        const W = WEAPONS[p.w], n = Math.min(W.mag - p.mag[p.w], p.res[p.w]);
        p.mag[p.w] += n; p.res[p.w] -= n;
      }
      if (t - p.hurtAt > 6 && p.hp < 100) p.hp = Math.min(100, p.hp + dt * 6);
      const b = BASES[p.team];
      if (Math.hypot(b.x - p.x, b.z - p.z) < 14 && (p.res[p.w] < WEAPONS[p.w].reserve)) this.refill(p);   // ammo at your own base
      if (p.bot) botThink(this, p, dt);
      this.updateAct(p, dt);
      // walking over a dropped fragment picks it up
      for (const F of this.frags) if (F.state === 'dropped' && Math.hypot(F.x - p.x, F.z - p.z) < 1.6 && Math.abs(F.y - p.y) < 1.8 && t - F.at > 0.5) this.pickUp(p, F, '');
      if (p.fr.length) {
        p.stats.hold += dt * p.fr.length;
        if (t >= p.pingAt) {   // every 30 s the other team sees where a carrier is
          p.pingAt = t + BH.ping;
          const m = { t: 'pg', id: p.id, x: r2(p.x), z: r2(p.z), n: p.fr.length, for: BH.pingShow };
          for (const q of this.teamOf(other(p.team))) { if (q.bot) this.intel[q.team].carriers.set(p.id, { x: p.x, y: p.y, z: p.z, t }); else q.send(m); }
        }
        for (const f of p.fr) { const F = this.frags[f], L = F.path[F.path.length - 1]; F.x = p.x; F.y = p.y; F.z = p.z; if (Math.hypot(L[0] - p.x, L[1] - p.z) > 10) F.path.push([r2(p.x), r2(p.z), p.team === 'red' ? 0 : 1]); }
      }
      p.hist.push({ t, x: p.x, y: p.y, z: p.z, yaw: p.yaw, cr: p.cr });
      while (p.hist.length && p.hist[0].t < t - 1) p.hist.shift();
    }
    if (this.phase !== 'play') return;
    if ((this.hintT -= dt) <= 0) { this.hintT = 0.5; this.hints(); }
    if ((this.skillT -= dt) <= 0) { this.skillT = 20; this.updateSkill(); }
    if ((this.pingT -= dt) <= 0) { this.pingT = 2; for (const p of this.humans()) p.send({ t: 'pi', s: t }); }
    if ((this.snapT -= dt) <= 0) { this.snapT += SNAP; if (this.snapT < 0) this.snapT = SNAP; this.snapshot(t); }
  }
  // The edge-of-screen signal: the nearest hidden fragment within 50 m, as a direction (never its exact place).
  hints() {
    for (const p of this.players.values()) {
      let best = null, bd = BH.hint;
      if (p.alive) for (const F of this.frags) if (F.state === 'hidden') { const d = Math.hypot(F.x - p.x, F.z - p.z); if (d < bd) { bd = d; best = F; } }
      const h = best ? { a: r2(Math.atan2(best.x - p.x, best.z - p.z)), d: Math.ceil(bd / 10) * 10, f: best.i } : null;
      if (p.bot) { p.ai.hint = h; continue; }
      const key = h ? `${h.a.toFixed(1)}:${h.d}` : '';
      if (key !== p.hintKey) { p.hintKey = key; p.send({ t: 'hn', h: h ? { a: h.a, d: h.d } : null }); }
    }
  }
  // Bot skill: a fixed level, or (auto) the average of the people playing: what their browsers remember from
  // earlier matches, mixed with how this match is going for them.
  updateSkill(first = false) {
    if (this.diff !== 'auto') { this.botSkill = DIFFS[this.diff] ?? 0.5; }
    else {
      const hs = this.humans();
      if (hs.length) {
        const live = p => clampN(0.5 + (p.stats.k - p.stats.d) * 0.06 + p.stats.pu * 0.04, 0.05, 0.95);
        const s = hs.reduce((a, p) => a + (first ? p.skill : p.skill * 0.6 + live(p) * 0.4), 0) / hs.length;
        this.botSkill = clampN(s, 0.1, 0.95);
      }
    }
    for (const b of this.bots()) b.ai.skill = clampN(this.botSkill + b.ai.skew, 0.05, 1);
  }
  roster() {
    this.broadcast({ t: 'ro', ps: [...this.players.values()].map(p => ({ id: p.id, n: p.name, tm: p.team, b: p.bot ? 1 : 0, g: p.gear, w: p.w, k: p.stats.k, d: p.stats.d, role: p.bot ? p.ai.role : '' })) });
  }
  snapshot(t) {
    const c = this.fragCount(), list = [...this.players.values()];
    const dropped = this.frags.filter(f => f.state === 'dropped').map(f => [f.i, r2(f.x), r2(f.y), r2(f.z)]);
    const df = this.defuse ? { tm: this.defuse.tm, p: r2(this.defuse.p), by: this.defuse.by } : null;
    for (const p of list) {
      if (p.bot) continue;
      const ps = [];
      for (const q of list) {
        if (q.team !== p.team && Math.hypot(q.x - p.x, q.z - p.z) > SEE_FAR) continue;
        ps.push([q.id, r2(q.x), r2(q.y), r2(q.z), r2(q.yaw), r2(q.pitch), q.cr, q.alive ? 1 : 0, q.w, q.team === 'red' ? 0 : 1, q.fr.length, q.act ? 1 : 0]);
      }
      const seeBomb = this.kit[p.team] || this.defuse || Math.hypot(this.bomb.x - p.x, this.bomb.z - p.z) < BH.see;
      p.send({
        t: 's', ts: r2(t), tl: Math.ceil(this.timeLeft), sc: [c.red, c.blue], kit: [this.kit.red ? 1 : 0, this.kit.blue ? 1 : 0], ps, dr: dropped,
        bomb: seeBomb ? [r2(this.bomb.x), r2(this.bomb.y), r2(this.bomb.z)] : null, df,
        me: { hp: Math.ceil(p.hp), a: p.mag[p.w] ?? 0, r: p.res[p.w] ?? 0, w: p.w, al: p.alive ? 1 : 0, rs: p.alive ? 0 : r2(Math.max(0, p.rsT)), rl: p.rlT > 0 ? 1 : 0, pr: p.prot > 0 ? 1 : 0, sp: p.sp, fr: p.fr.length, act: p.act ? { k: p.act.k, p: r2(p.act.t / p.act.len) } : null, pg: Math.round(p.ping * 1000) },
      });
    }
  }
  broadcast(m, skip = 0) { for (const p of this.players.values()) if (!p.bot && p.id !== skip) p.send(m); }
}
