// Velos City on the server: loads missions/*.json, keeps everyone's position for the others nearby, runs parties
// and co-op mission sessions, and keeps each player's story progress in data/velos/.
//
// Who decides what: in a co-op mission the party leader's browser runs the enemies (the "host"); the server only
// relays between party members, checks that a finished mission was really started and lasted long enough, and
// gives out the rewards from its own copy of the mission file (a client cannot change them).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { cleanMission, checkLinks, prerequisites, available, totals, MAX_PARTY } from '../public/shared/velos/missions.js';
import { WORLD, SAFEHOUSES, LANDMARKS, chunkAt } from '../public/shared/velos/world.js';
import { cleanName } from '../public/shared/game.js';
import { SUPABASE_URL, SUPABASE_KEY } from '../public/config.js';

const SNAP_HZ = 10, NEAR = 450, MAX_PLAYERS = +process.env.VELOS_MAX || 100;

/* ---------------- missions ---------------- */
export function loadMissions(dir) {
  const missions = [], problems = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter(f => f.toLowerCase().endsWith('.json')).sort(); } catch { problems.push({ file: '', errors: [`no missions folder at ${dir}`] }); }
  const seen = new Set();
  for (const f of files) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { problems.push({ file: f, errors: ['not valid JSON: ' + e.message] }); continue; }
    const { mission, errors } = cleanMission(raw, f);
    if (errors) { problems.push({ file: f, errors }); continue; }
    if (seen.has(mission.id)) { problems.push({ file: f, errors: [`id "${mission.id}" is used twice`] }); continue; }
    seen.add(mission.id);
    missions.push(mission);
  }
  for (const w of checkLinks(missions)) problems.push({ file: '', errors: [w], warning: true });
  missions.sort((a, b) => a.chapter - b.chapter || a.id.localeCompare(b.id));
  return { missions, problems };
}

export function attachVelos({ root, dataDir = process.env.VELOS_DATA || path.join(root, 'data', 'velos'), watch = true, log = console.log } = {}) {
  const dir = path.join(root, 'missions');
  let M = { missions: [], problems: [] }, byId = new Map(), pre = new Map(), version = 0;
  function reload() {
    M = loadMissions(dir);
    byId = new Map(M.missions.map(m => [m.id, m]));
    pre = prerequisites(M.missions);
    version++;
    log(`[velos] ${M.missions.length} missions loaded` + (M.problems.length ? `, ${M.problems.length} problem(s):` : ''));
    for (const p of M.problems) log(`[velos]   ${p.warning ? 'warning' : 'skipped'} ${p.file}: ${p.errors.join('; ')}`);
    for (const p of players.values()) send(p, { t: 'missions', v: version });
  }
  const players = new Map();   // id -> player
  reload();
  if (watch) {
    let t = null;
    try { fs.watch(dir, () => { clearTimeout(t); t = setTimeout(reload, 300); }).unref?.(); } catch { /* no folder to watch */ }
  }

  /* ---------------- progress on disk ---------------- */
  try { fs.mkdirSync(dataDir, { recursive: true }); } catch { /* read-only disk: progress lives in the browser only */ }
  const fileOf = who => path.join(dataDir, who + '.json');
  function loadProgress(who) {
    try { const p = JSON.parse(fs.readFileSync(fileOf(who), 'utf8')); return { done: p && typeof p.done === 'object' ? p.done : {} }; } catch { return { done: {} }; }
  }
  const saving = new Map();
  function saveProgress(who, prog) {
    clearTimeout(saving.get(who));
    saving.set(who, setTimeout(() => {
      saving.delete(who);
      fs.writeFile(fileOf(who), JSON.stringify({ done: prog.done, at: Date.now() }), e => { if (e) log('[velos] could not save progress:', e.message); });
    }, 500));
  }
  const progressMsg = p => ({ t: 'prog', done: p.prog.done, ...totals(p.prog.done, byId) });
  // Missions finished offline: kept when the story allows them (the one before is done, or none is needed).
  function claim(p, ids) {
    let added = 0, more = true;
    const want = new Set(ids.filter(id => typeof id === 'string' && byId.has(id) && byId.get(id).players.min === 1));
    while (more) {
      more = false;
      for (const id of want) if (!p.prog.done[id] && available(byId.get(id), p.prog.done, pre)) { p.prog.done[id] = Date.now(); want.delete(id); added++; more = true; }
    }
    if (added) saveProgress(p.who, p.prog);
    return added;
  }

  /* ---------------- who is who ---------------- */
  async function identify(key, token) {
    if (typeof token === 'string' && token.length < 4000 && SUPABASE_URL && SUPABASE_KEY) {
      try {
        const r = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: SUPABASE_KEY, authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(4000) });
        if (r.ok) { const u = await r.json(); if (u && /^[0-9a-f-]{36}$/.test(u.id)) return 'u_' + u.id; }
      } catch { /* fall back to the browser key */ }
    }
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(key)) return null;
    return 'k_' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  }

  /* ---------------- parties and sessions ---------------- */
  const parties = new Map(), sessions = new Map();
  let seq = 1, pseq = 1, sseq = 1;
  const send = (p, m) => { if (p.ws.readyState === 1 && p.ws.bufferedAmount < 256e3) p.ws.send(JSON.stringify(m)); };
  const partyOf = p => (p.party ? parties.get(p.party) : null);
  const membersOf = q => [...q.members].map(id => players.get(id)).filter(Boolean);
  function partyMsg(q) { return { t: 'party', id: q.id, leader: q.leader, members: membersOf(q).map(m => ({ id: m.id, name: m.name })), brief: q.brief ? { m: q.brief.m, ready: [...q.brief.ready] } : null }; }
  function tellParty(q) { const m = partyMsg(q); for (const x of membersOf(q)) send(x, m); }
  function leaveParty(p) {
    const q = partyOf(p);
    if (!q) return;
    endSession(p, 'left the party');
    q.members.delete(p.id); p.party = null;
    send(p, { t: 'party', id: null });
    if (!q.members.size) { parties.delete(q.id); return; }
    if (q.leader === p.id) q.leader = [...q.members][0];
    q.brief = null;
    tellParty(q);
  }
  function sessionOf(p) { return p.sid ? sessions.get(p.sid) : null; }
  function endSession(p, why) {
    const s = sessionOf(p);
    if (!s) return;
    if (s.host === p.id) {   // the host leaves: the mission is over for everyone
      for (const id of s.members) { const x = players.get(id); if (x) { x.sid = null; if (x !== p) send(x, { t: 'mx', m: s.m, why: 'The host ' + why }); } }
      sessions.delete(s.id);
    } else { s.members.delete(p.id); p.sid = null; }
  }
  const relayTo = (s, from, m, onlyHost = false) => {
    for (const id of s.members) {
      if (id === from.id || (onlyHost && id !== s.host)) continue;
      const x = players.get(id);
      if (x) send(x, m);
    }
  };
  const near = (a, b, r) => Math.hypot(a.x - b.x, a.z - b.z) <= r;
  // Long jumps are fine only to places the game itself takes you: a lift, a safehouse, a mission start.
  const DEV = process.env.VELOS_DEV === '1';   // mission writers: lets velos.tp() in the browser console jump anywhere
  function allowedJump(x, y, z) {
    if (DEV) return true;
    for (const s of [...SAFEHOUSES, LANDMARKS.start]) if (Math.hypot(s.x - x, s.z - z) < 8) return true;
    for (const m of M.missions) if (Math.hypot(m.start.x - x, m.start.z - z) < 16) return true;   // a party gathers at the start
    const c = chunkAt(x, z);
    return !!c && c.doors.some(d => Math.hypot(d.to.x - x, d.to.z - z) < 4 && Math.abs(d.to.y - y) < 4);
  }

  function onMessage(p, m) {
    switch (m.t) {
      case 'p': {   // position, ~10 per second
        const f = k => (Number.isFinite(m[k]) ? m[k] : p[k]);
        const x = Math.max(-WORLD.half, Math.min(WORLD.half, f('x'))), z = Math.max(-WORLD.half, Math.min(WORLD.half, f('z'))), y = Math.max(-10, Math.min(400, f('y')));
        if (p.placed && Math.hypot(x - p.x, z - p.z, (y - p.y) * 0.3) > 30 && !allowedJump(x, y, z)) { send(p, { t: 'tp', x: p.x, y: p.y, z: p.z }); return; }
        Object.assign(p, { x, y, z, yaw: f('yaw'), pitch: f('pitch'), sp: Math.max(0, Math.min(20, f('sp'))), an: m.an | 0, hp: Math.max(0, Math.min(100, f('hp'))), placed: true });
        return;
      }
      case 'sync': if (Array.isArray(m.done) && m.done.length <= 500) { claim(p, m.done.slice(0, 500)); send(p, progressMsg(p)); } return;
      case 'pc': if (!p.party) { const q = { id: 'P' + pseq++, leader: p.id, members: new Set([p.id]), invites: new Set(), brief: null }; parties.set(q.id, q); p.party = q.id; tellParty(q); } return;
      case 'pi': {
        let q = partyOf(p);
        const to = players.get(m.id | 0);
        if (!to || to === p || to.party) return send(p, { t: 'note', text: to?.party ? to.name + ' is already in a party' : 'That player is gone' });
        if (!q) { onMessage(p, { t: 'pc' }); q = partyOf(p); }
        if (q.leader !== p.id) return send(p, { t: 'note', text: 'Only the party leader can invite' });
        if (q.members.size >= MAX_PARTY) return send(p, { t: 'note', text: `A party has at most ${MAX_PARTY} players` });
        q.invites.add(to.id);
        send(to, { t: 'inv', party: q.id, from: p.id, name: p.name });
        send(p, { t: 'note', text: 'Invited ' + to.name });
        return;
      }
      case 'pa': case 'pn': {
        const q = parties.get(m.party);
        if (!q || !q.invites.has(p.id)) return;
        q.invites.delete(p.id);
        const lead = players.get(q.leader);
        if (m.t === 'pn') { if (lead) send(lead, { t: 'note', text: p.name + ' said no' }); return; }
        if (p.party || q.members.size >= MAX_PARTY || [...sessions.values()].some(s => s.party === q.id)) return send(p, { t: 'note', text: 'Could not join: the party is full or on a mission' });
        q.members.add(p.id); p.party = q.id; q.brief = null;
        tellParty(q);
        return;
      }
      case 'pl': leaveParty(p); return;
      case 'pk': { const q = partyOf(p), x = players.get(m.id | 0); if (q && q.leader === p.id && x && x.party === q.id && x !== p) { leaveParty(x); send(x, { t: 'note', text: 'You were removed from the party' }); } return; }
      case 'mb': case 'mr': {   // briefing open / ready
        const q = partyOf(p);
        if (m.t === 'mb') {
          const mis = byId.get(m.m);
          if (!mis || sessionOf(p)) return;
          if (!available(mis, p.prog.done, pre)) return send(p, { t: 'note', text: 'Finish the mission before this one first' });
          if (q && q.leader !== p.id) return send(p, { t: 'note', text: 'Your party leader starts missions' });
          if (q) { q.brief = { m: mis.id, ready: new Set([p.id]) }; tellParty(q); }
          return;
        }
        if (q?.brief) { m.on ? q.brief.ready.add(p.id) : q.brief.ready.delete(p.id); tellParty(q); }
        return;
      }
      case 'mc': { const q = partyOf(p); if (q && q.leader === p.id && q.brief) { q.brief = null; tellParty(q); } return; }   // briefing closed
      case 'ms': {   // start
        const mis = byId.get(m.m), q = partyOf(p);
        if (!mis || sessionOf(p)) return;
        if (!available(mis, p.prog.done, pre)) return send(p, { t: 'note', text: 'That mission is not open yet' });
        const team = q ? membersOf(q) : [p];
        if (q && q.leader !== p.id) return;
        if (q && (!q.brief || q.brief.m !== mis.id || team.some(x => !q.brief.ready.has(x.id)))) return send(p, { t: 'note', text: 'Everyone in the party has to be ready' });
        if (team.length < mis.players.min) return send(p, { t: 'note', text: `This mission needs at least ${mis.players.min} players: invite someone with P` });
        if (team.length > mis.players.max) return send(p, { t: 'note', text: `This mission takes at most ${mis.players.max} players` });
        if (team.some(x => x.sid)) return send(p, { t: 'note', text: 'Someone in the party is still on a mission' });
        const s = { id: sseq++, m: mis.id, host: p.id, party: q?.id || null, members: new Set(team.map(x => x.id)), at: Date.now(), seed: crypto.randomInt(1, 2 ** 31) };
        sessions.set(s.id, s);
        if (q) q.brief = null;
        for (const x of team) { x.sid = s.id; send(x, { t: 'mgo', m: mis.id, host: p.id, members: [...s.members], seed: s.seed }); }
        if (q) tellParty(q);
        return;
      }
      case 'es': case 'mo': { const s = sessionOf(p); if (s && s.host === p.id) relayTo(s, p, { ...m, t: m.t }); return; }   // enemy states, objective progress
      case 'pd': { const s = sessionOf(p), to = players.get(m.to | 0); if (s && s.host === p.id && to && s.members.has(to.id)) send(to, { t: 'pd', d: Math.max(0, Math.min(150, +m.d || 0)), from: m.from | 0 }); return; }
      case 'eh': { const s = sessionOf(p); if (s && s.host !== p.id) relayTo(s, p, { t: 'eh', e: m.e | 0, d: Math.max(0, Math.min(120, +m.d || 0)), by: p.id }, true); return; }   // a member hit an enemy
      case 'md': {   // the host says the mission is done
        const s = sessionOf(p), mis = s && byId.get(s.m);
        if (!s || s.host !== p.id || m.m !== s.m) return;
        const min = Math.max(12, mis.objectives.length * 6) * 1000;
        if (Date.now() - s.at < min) { log(`[velos] ${p.name} finished ${s.m} too fast, not counted`); for (const id of s.members) { const x = players.get(id); if (x) { x.sid = null; send(x, { t: 'mx', m: s.m, why: 'The mission did not count' }); } } sessions.delete(s.id); return; }
        for (const id of s.members) {
          const x = players.get(id);
          if (!x) continue;
          const first = !x.prog.done[s.m];
          if (first) { x.prog.done[s.m] = Date.now(); saveProgress(x.who, x.prog); }
          x.sid = null;
          send(x, { t: 'mw', m: s.m, first, reward: first ? mis.reward : { money: 0, xp: 0 }, next: mis.next });
          send(x, progressMsg(x));
        }
        sessions.delete(s.id);
        log(`[velos] ${s.m} done by ${s.members.size} player(s)`);
        return;
      }
      case 'mx': {   // failed or given up
        const s = sessionOf(p);
        if (!s) return;
        if (s.host === p.id) { for (const id of s.members) { const x = players.get(id); if (x) { x.sid = null; if (x !== p) send(x, { t: 'mx', m: s.m, why: typeof m.why === 'string' ? m.why.slice(0, 80) : 'Mission failed' }); } } sessions.delete(s.id); }
        else endSession(p, '');
        return;
      }
    }
  }

  /* ---------------- sockets ---------------- */
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16384 });
  wss.on('connection', ws => {
    let p = null, count = 0, windowStart = Date.now(), joining = false;
    ws.on('message', async (buf, binary) => {
      const t = Date.now();
      if (t - windowStart > 1000) { windowStart = t; count = 0; }
      if (++count > 80) { ws.close(1008, 'rate limit'); return; }
      if (binary) return;
      let m;
      try { m = JSON.parse(buf.toString()); } catch { return; }
      if (!m || typeof m.t !== 'string') return;
      if (!p) {
        if (m.t !== 'hello' || joining) return;
        if (players.size >= MAX_PLAYERS) { ws.send(JSON.stringify({ t: 'deny', why: 'full' })); ws.close(1000); return; }
        joining = true;
        const who = await identify(m.key, m.token);
        if (!who || ws.readyState !== 1) { if (ws.readyState === 1) { ws.send(JSON.stringify({ t: 'deny', why: 'key' })); ws.close(1000); } return; }
        for (const o of players.values()) if (o.who === who) { send(o, { t: 'deny', why: 'elsewhere' }); o.ws.close(1000); }
        p = { id: seq++, ws, who, name: cleanName(m.name), gear: typeof m.gear === 'string' ? m.gear.slice(0, 64) : '', prog: loadProgress(who), x: LANDMARKS.start.x, y: 0, z: LANDMARKS.start.z, yaw: 0, pitch: 0, sp: 0, an: 0, hp: 100, party: null, sid: null, placed: false, knows: new Set() };
        players.set(p.id, p);
        send(p, { t: 'welcome', id: p.id, v: version });
        send(p, progressMsg(p));
        if (Array.isArray(m.done)) { if (claim(p, m.done.slice(0, 500))) send(p, progressMsg(p)); }
        log(`[velos] join #${p.id} ${p.name} (${players.size} in the city)`);
        return;
      }
      try { onMessage(p, m); } catch (e) { log('[velos] bad message', e.message); }
    });
    ws.on('close', () => {
      if (!p) return;
      endSession(p, 'left the game');
      leaveParty(p);
      players.delete(p.id);
      for (const o of players.values()) if (o.knows.delete(p.id)) send(o, { t: 'bye', id: p.id });
    });
  });

  // ten times a second: everyone near you (and your party wherever they are)
  const R1 = v => Math.round(v * 100) / 100, R3 = v => Math.round(v * 1000) / 1000;
  setInterval(() => {
    for (const p of players.values()) {
      if (!p.placed) continue;
      const list = [], q = partyOf(p);
      for (const o of players.values()) {
        if (o === p || !o.placed || !(near(p, o, NEAR) || (q && q.members.has(o.id)))) continue;
        if (!p.knows.has(o.id)) { p.knows.add(o.id); send(p, { t: 'who', id: o.id, name: o.name, gear: o.gear }); }
        list.push([o.id, R1(o.x), R1(o.y), R1(o.z), R3(o.yaw), R3(o.pitch), R1(o.sp), o.an, Math.round(o.hp)]);
      }
      for (const id of p.knows) if (!players.has(id) || !list.some(r => r[0] === id)) { p.knows.delete(id); send(p, { t: 'bye', id }); }
      send(p, { t: 's', p: list });
    }
  }, 1000 / SNAP_HZ).unref();

  return {
    wss,
    // HTTP: the mission list. -> true when handled
    http(req, res, url) {
      if (url !== '/velos/missions') return false;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ v: version, missions: M.missions, problems: M.problems }));
      return true;
    },
    status: () => ({ players: players.size, parties: parties.size, sessions: sessions.size, missions: M.missions.length }),
    missions: () => M,
  };
}
