// Bomb Hunt rooms: quick start matchmaking, invite parties, solo practice, and the socket at /bh/ws.
//
// Quick start puts you in the fullest open room of your difficulty: one still waiting (20 s from the first
// person, or at once when 8 are in), or one already playing that has a bot to hand its place over. A party code
// (from an invite link) puts friends in the same room and on the same team. Solo practice starts at once with
// seven bots and is never matched with anyone. Rooms run side by side, 30 ticks a second.
import { WebSocketServer } from 'ws';
import { Match } from './room.js';
import { BH, DIFFS } from '../../public/shared/bombhunt.js';
import { arenaSpots, terminalPlaces } from '../../public/shared/bombhunt.js';

export function attachBombHunt({ log = console.log, wait = +process.env.BH_WAIT || BH.wait, time = +process.env.BH_TIME || BH.time, maxRooms = +process.env.BH_ROOMS || 40 } = {}) {
  const rooms = new Set();
  let seq = 1;
  arenaSpots(); terminalPlaces();   // build the play area's chunks once, before the first match needs them

  function pick(o) {
    if (o.solo) return add(new Match({ id: 'solo-' + seq++, diff: o.diff, solo: true, time, log }));
    if (o.party) for (const r of rooms) if (!r.solo && r.parties.has(o.party) && r.humans().length < BH.team * 2) return r;
    const open = [...rooms].filter(r => !r.solo && r.diff === o.diff && r.open).sort((a, b) => b.humans().length - a.humans().length);
    return open[0] || add(new Match({ id: 'bomb-' + seq++, diff: o.diff, wait, time, log }));
  }
  function add(r) { rooms.add(r); return r; }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  wss.on('connection', ws => {
    let room = null, id = 0, count = 0, windowStart = Date.now();
    const send = m => { if (ws.readyState === 1 && ws.bufferedAmount < 256e3) ws.send(JSON.stringify(m)); };
    ws.on('message', buf => {
      const t = Date.now();
      if (t - windowStart > 1000) { windowStart = t; count = 0; }
      if (++count > 90) { ws.close(1008, 'rate limit'); return; }   // ~20 inputs and ~12 shots a second is normal
      let m;
      try { m = JSON.parse(buf.toString()); } catch { return; }
      if (!m || typeof m.t !== 'string') return;
      if (m.t === 'q') {
        if (room) return;
        if (rooms.size >= maxRooms && !m.party) { send({ t: 'deny', why: 'busy' }); ws.close(1000); return; }
        const o = {
          name: m.name, gear: m.gear, lo: m.lo, sa: m.sa, skill: +m.sk || 0.5,
          diff: Object.hasOwn(DIFFS, m.diff) ? m.diff : 'auto', solo: !!m.solo,
          party: typeof m.party === 'string' && /^[a-z0-9]{6,16}$/.test(m.party) ? m.party : null,
        };
        room = pick(o);
        id = room.addHuman(o, send) || 0;
        if (!id) { room = null; send({ t: 'deny', why: 'full' }); ws.close(1000); return; }
        send({ t: 'joined', room: room.id, solo: room.solo, diff: room.diff, party: o.party });
        return;
      }
      if (room) try { room.onMessage(id, m); } catch (e) { log('[bomb] bad message', e.message); }
    });
    ws.on('close', () => {
      if (!room) return;
      room.removeHuman(id);
      if (!room.humans().length) { rooms.delete(room); log(`[bomb] ${room.id} closed`); }
    });
  });

  let last = performance.now();
  setInterval(() => {
    const t = performance.now(), dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    for (const r of rooms) try { r.update(dt); } catch (e) { log('[bomb] room error', r.id, e.stack); }
  }, 1000 / 30).unref();

  return {
    wss,
    status: () => ({ rooms: [...rooms].map(r => ({ id: r.id, phase: r.phase, humans: r.humans().length, bots: r.bots().length, left: Math.round(r.timeLeft), diff: r.diff, skill: Math.round(r.botSkill * 100) / 100 })) }),
    rooms,
  };
}
