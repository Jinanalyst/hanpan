// Smoke tests: hit detection, bot matches, and a real WebSocket join against the server.
import { ring, area } from '../public/shared/osmgeo.js';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { Room, cleanChat, KILL_LIMIT, DROP } from '../public/shared/game.js';
import { VEH, moveVehicle, tankFit } from '../public/shared/vehicles.js';
import { CACHES, SUMMIT, HOLD, MISSION_IDS } from '../public/shared/himalaya.js';
import { encode, decode, FRAME, PACKET, RATE } from '../public/shared/adpcm.js';
import { getMap, addCity, isReady, randomMap, groundAt, randomRoute, MAP_IDS, MAP_LIST } from '../public/shared/map.js';
import { REAL } from '../public/shared/realcities.js';
import { BOMBER, HELI, planeAt, bombAt, bombLands, heliAt, flightLife, fallTime } from '../public/shared/air.js';
import { WEAPONS, EQUIP, SIDEARMS, damageAt } from '../public/shared/weapons.js';
import { GEAR, SLOTS, itemsOf, cleanGear, packGear, unpackGear, randomGear } from '../public/shared/gear.js';
import { hits, hitbox, rayMap, stanceH, fitStance, step, eyeOf, wallAt, lowWall, findWall, peekRoom, PHYS } from '../public/shared/physics.js';
import WebSocket from 'ws';
import { stamp } from '../tools/stamp.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 0) Every page loads each script under its content hash (the CDN keeps .js files for a week)
{
  const stale = Object.keys(stamp()).map(f => f.split(/[\\/]/).pop());
  assert.deepEqual(stale, [], 'import maps out of date, run npm run stamp: ' + stale.join(', '));
  console.log('ok  script URLs carry content hashes');
}

// 1) Hitscan: A shoots B in the open, then headshots
{
  const room = new Room({ minPlayers: 0 });
  const inbox = { a: [], b: [] };
  const a = room.addPlayer('Alpha', 'rifle', m => inbox.a.push(m));
  const b = room.addPlayer('Bravo', 'rifle', m => inbox.b.push(m));
  const A = room.players.get(a), B = room.players.get(b);
  assert.notEqual(A.team, B.team, 'players split across teams');
  Object.assign(A, { x: 0, y: 0, z: 30, yaw: 0, prot: 0 });   // open lane, looking toward -z
  Object.assign(B, { x: 0, y: 0, z: 26, prot: 0 });
  room.fire(A, 0, -0.05);                                      // aim at body
  const hit = inbox.a.find(m => m.t === 'hit');
  assert.ok(hit, 'body shot registers');
  assert.equal(hit.head, 0);
  assert.equal(B.hp, 100 - 26);
  A.next = 0;
  room.fire(A, 0, Math.atan2(1.6 - 1.6, 4));
  const hits = inbox.a.filter(m => m.t === 'hit');
  assert.equal(hits.length, 2);
  assert.equal(hits[1].head, 1, 'level aim at 4m is a headshot');
  assert.equal(B.hp, 100 - 26 - 52, 'headshot does double damage');
  A.next = 0;
  room.fire(A, 0, 0);
  assert.ok(B.hp <= 0 && !B.alive, 'B died');
  assert.ok(inbox.a.some(m => m.t === 'hit' && m.kill), 'shooter told about the kill');
  assert.equal(room.score[A.team], 1);
  console.log('ok  hitscan, headshot, kill credit');
}

// 1b) Keys 3 to 5: extra guns from the kit
{
  const room = new Room({ minPlayers: 0 }), got = [];
  const id = room.addPlayer('A', 'rifle', m => got.push(m), new Set(['weapon:dmr']), null, { sa: 'pistol', x: ['sniper', 'smg', 'rifle', 'dmr'] });
  const p = room.players.get(id);
  assert.deepEqual(p.xs, ['sniper', 'smg'], 'only the first three count; repeated guns are dropped');
  assert.deepEqual(got.find(m => m.t === 'tp').xs, ['sniper', 'smg'], 'the spawn message lists the extras');
  assert.equal(p.mag.sniper, WEAPONS.sniper.mag, 'an extra gun spawns loaded');
  room.onMessage(id, { t: 'w', w: 'sniper' });
  assert.equal(p.w, 'sniper', 'switch to an extra gun');
  room.onMessage(id, { t: 'w', w: 'bullpup' });
  assert.equal(p.w, 'sniper', 'a gun not carried is refused');
  room.onMessage(id, { t: 'lo', lo: 'rifle', sa: 'revolver', x: ['bullpup', 'battle', 'none'], eq: 'frag' });
  room.spawn(p);
  assert.deepEqual([p.sa, ...p.xs], ['revolver', 'bullpup', 'battle'], 'a new loadout counts from the next spawn');
  const r2 = new Room({ minPlayers: 0 }), q = r2.players.get(r2.addPlayer('B', 'rifle', () => {}, new Set(), null, {}));
  assert.deepEqual(q.xs, [], 'a kit without extras carries two guns');
  console.log('ok  extra guns on keys 3 to 5: owned, not repeated, loaded, switchable');
}

// 2) Walls block bullets
{
  const room = new Room({ minPlayers: 0 });
  const a = room.addPlayer('A', 'rifle', () => {}), b = room.addPlayer('B', 'rifle', () => {});
  const A = room.players.get(a), B = room.players.get(b);
  Object.assign(A, { x: 0, y: 0, z: -2, prot: 0 });            // inside compound
  Object.assign(B, { x: 0, y: 0, z: -9, prot: 0 });            // behind the north wall... door gap is at x=0, so offset
  A.x = 4; B.x = 4;
  room.fire(A, 0, 0);
  assert.equal(B.hp, 100, 'wall stopped the shot');
  console.log('ok  walls block bullets');
}

// The first team to the kill limit wins, and the menu says the same number
{
  const room = new Room({ minPlayers: 0 }), got = [];
  const a = room.players.get(room.addPlayer('A', 'rifle', m => got.push(m))), b = room.players.get(room.addPlayer('B', 'rifle', () => {}));
  assert.equal(KILL_LIMIT, 15); assert.equal(got.find(m => m.t === 'welcome').limit, 15);
  for (let i = 1; i <= 15; i++) { assert.equal(room.phase, 'play'); room.kill(b, a, false); if (i < 15) room.spawn(b); }
  assert.equal(room.phase, 'end'); assert.equal(got.find(m => m.t === 'end').winner, a.team);
  assert.ok(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').includes(`First team to ${KILL_LIMIT} kills wins`));
  console.log('ok  match ends at 15 kills');
}

// 3) Every land: symmetric, spawns open and connected, bots get around and score kills in two simulated minutes
for (const id of MAP_IDS) {
  const map = getMap(id);
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  if (!map.whole) for (const b of map.boxes) {
    assert.ok(map.boxes.some(c => c.kind === b.kind && near(c.min[1], b.min[1]) && near(c.max[1], b.max[1]) &&
      near(c.min[0], -b.max[0]) && near(c.max[0], -b.min[0]) && near(c.min[2], -b.max[2]) && near(c.max[2], -b.min[2])), `${id}: both halves match`);
  }
  if (map.theme.ring) for (const b of map.boxes) assert.ok(b.min[1] > 3 || b.min[0] >= -map.size[0] - 1 && b.max[0] <= map.size[0] + 1 && b.min[2] >= -map.size[1] - 1 && b.max[2] <= map.size[1] + 1, `${id}: nothing sticks out of the land`);
  for (const b of [...map.boxes, ...map.decor]) assert.ok([...b.min, ...b.max].every(Number.isFinite) && [0, 1, 2].every(i => b.max[i] > b.min[i]), `${id}: every box has a size`);
  const { points, main } = map.nav;
  assert.ok(main.length > points.length * 0.9, `${id}: floor is connected`);
  for (const [x, z] of [...map.spawns.red, ...map.spawns.blue]) {
    assert.ok(!hits(x, 0, z, PHYS.h, map.boxes), `${id}: spawn ${x},${z} is open`);
    assert.ok(main.some(k => Math.hypot(points[k][0] - x, points[k][1] - z) < 5), `${id}: spawn ${x},${z} is connected`);
  }
  const room = new Room({ minPlayers: 8, map: id, killLimit: 999 });   // long enough to measure
  assert.equal(room.map.id, id);
  room.addPlayer('Watcher', 'rifle', () => {});
  const W = room.players.get(1);
  Object.assign(W, { x: map.size[0] - 1, z: 0 });             // park the human out of the way
  assert.equal(room.players.size, 8, 'bots fill to 8');
  const realNow = performance.now.bind(performance);
  let fake = realNow(), slow = 0, legs = 0;
  const from = new Map();
  performance.now = () => fake;
  for (let i = 0; i < 30 * 120; i++) {
    fake += 1000 / 30; room.update(1 / 30); W.prot = 99; W.hp = 100;
    if (i % 60) continue;                                      // every 2s: did wandering bots actually move?
    for (const p of room.players.values()) {
      const tag = p.alive && !p.ai?.target ? p.sp : -1, f = from.get(p.id);
      if (p.bot && f && tag >= 0 && f.tag === tag) { legs++; if (Math.hypot(p.x - f.x, p.z - f.z) < 1) slow++; }
      from.set(p.id, { x: p.x, z: p.z, tag });
    }
  }
  performance.now = realNow;
  const kills = room.score.red + room.score.blue;
  assert.ok(kills > 0, `${id}: bots got kills in 2 simulated minutes`);
  assert.ok(slow < legs * 0.15, `${id}: bots are not stuck (${slow} of ${legs})`);
  console.log(`ok  ${id}: ${kills} bot kills in 2 simulated minutes (red ${room.score.red} / blue ${room.score.blue}), stuck ${slow}/${legs}`);
}

// War front: bombs and helicopters hurt only the other team, give no points, respect cover, and both sides get the same flights
{
  const realNow = performance.now.bind(performance);
  let fake = realNow();
  performance.now = () => fake;
  const run = (room, s) => { for (let i = 0; i < s * 30; i++) { fake += 1000 / 30; room.update(1 / 30); } };
  const make = n => { const room = new Room({ minPlayers: 0, map: 'beach' }), P = []; for (let i = 0; i < n; i++) { const p = { got: [] }; p.s = room.players.get(room.addPlayer('P' + i, 'rifle', m => p.got.push(m))); P.push(p); } room.airNext = Infinity; return { room, P, red: P.filter(p => p.s.team === 'red'), blue: P.filter(p => p.s.team === 'blue') }; };
  const put = (p, x, z, y = 0) => Object.assign(p.s, { x, y, z, prot: 0, hp: 100 });
  // what the browser draws ends where the server's bomb lands
  const run0 = { dir: -1, z: 5 }, b0 = [10, 2, 12, 1, 3];
  assert.ok(bombAt(run0, b0, bombLands(b0)).every((v, i) => Math.abs(v - b0[i]) < 1e-9));
  for (const k of ['red', 'blue']) {
    const { room, P, red, blue } = make(4), me = k === 'red' ? red : blue, foe = k === 'red' ? blue : red;
    put(foe[0], 0, 0); put(foe[1], 38, 48); put(me[0], 1, 0); put(me[1], -38, -48);
    room.launch('bomb', k, fake / 1000);
    const s = room.flights[0];
    s.order = [[0, 0, 1, 0, 2]]; s.b = s.order;
    for (const b of s.order) assert.ok(Math.abs(planeAt(s, b[4], b[3])[0]) < 1e6);
    run(room, 4); assert.equal(foe[0].s.hp, 100, 'still falling');
    run(room, 0.6);
    assert.ok(!foe[0].s.alive, 'the bomb kills'); assert.equal(me[0].s.hp, 100, 'own team is safe'); assert.equal(foe[1].s.hp, 100, 'out of range');
    assert.deepEqual(room.score, { red: 0, blue: 0 }); assert.equal(P[0].got.find(m => m.t === 'k').k, 0); assert.equal(P[0].got.find(m => m.t === 'k').w, 'bomb');
    run(room, 8); assert.equal(room.flights.length, 0, 'the bombers leave');
  }
  { const { room, red, blue } = make(2); put(red[0], -21, -4); put(blue[0], 30, 45);   // under the roof of a bunker
    room.explode({ w: 'bomb', by: 0, team: 'blue', x: -21, y: 3.1, z: -4 }, BOMBER); assert.equal(red[0].s.hp, 100, 'a roof gives cover'); }
  { const { room } = make(2);                                   // runs stay off the spawns, whoever they are aimed at
    for (let i = 0; i < 200; i++) { room.flights = []; room.launch('bomb', i % 2 ? 'red' : 'blue', 0); for (const [x, y, z, , rel] of room.flights[0].b) assert.ok(Math.abs(x) < 42 && Math.abs(z) < 42 && y >= 0 && y < 12 && rel > 0.5, [x, y, z, rel].join()); } }
  { const { room, red, blue } = make(2); put(blue[0], 0, 13); put(red[0], 0, 44);   // helicopter: finds someone in the open
    room.launch('heli', 'red', fake / 1000);
    for (let i = 0; i < 60 && blue[0].s.alive; i++) { run(room, 0.5); if (blue[0].s.alive) put(blue[0], 0, 13); }
    const shots = blue[0].got.filter(m => m.t === 'ah');
    assert.ok(shots.length > 40 && shots.some(m => m.hit), 'it fires and hits'); assert.equal(red[0].s.hp, 100); assert.equal(room.flights.length, 0); }
  { const { room, red, blue } = make(2); put(blue[0], -21, -4); put(red[0], 0, 44);
    room.launch('heli', 'red', fake / 1000); run(room, 28); assert.equal(blue[0].s.hp, 100, 'a bunker keeps you safe'); }
  { const { room, red, blue } = make(2); put(red[0], 0, -20); put(blue[0], 30, 45);   // shot down by the other team only
    room.launch('heli', 'blue', fake / 1000); run(room, 12);
    const s = room.flights[0], shoot = p => { p.s.alive = true; put(p === red[0] ? blue[0] : red[0], 35, 45); put(p, 0, -20); const c = heliAt(s, fake / 1000 - s.t0), o = eyeOf(p.s), d = [c[0] - o[0], c[1] - o[1], c[2] - o[2]]; p.s.yaw = Math.atan2(-d[0], -d[2]); p.s.next = 0; p.s.mag.rifle = 30; p.s.ping = -0.2; room.fire(p.s, p.s.yaw, Math.atan2(d[1], Math.hypot(d[0], d[2]))); };
    shoot(blue[0]); assert.equal(s.hp, HELI.hp, 'not by its own team');
    for (let i = 0; i < 40 && s.down == null; i++) shoot(red[0]);
    assert.ok(s.down != null && red[0].got.some(m => m.t === 'ad' && m.by === red[0].s.id)); assert.ok(Number.isFinite(s.down) && flightLife(s) < s.down + 3);
    assert.ok(heliAt(s, s.down + fallTime())[1] < 1.5, 'it comes down'); assert.deepEqual(room.score, { red: 0, blue: 0 });
    const n = red[0].got.filter(m => m.t === 'ah').length; run(room, 3); assert.equal(red[0].got.filter(m => m.t === 'ah').length, n, 'and stops firing'); assert.equal(room.flights.length, 0); }
  { const { room, P } = make(2); room.airNext = 0; for (let i = 0; i < 8; i++) { room.airNext = 0; run(room, 0.1); }
    const got = P[0].got.filter(m => m.t === 'air').map(m => m.tm + m.k);
    assert.equal(got.length, 8); for (const k of ['redbomb', 'bluebomb', 'redheli', 'blueheli']) assert.equal(got.filter(g => g === k).length, 2, 'same for both: ' + got);
    const late = []; room.addPlayer('Late', 'rifle', m => late.push(m)); assert.equal(late.filter(m => m.t === 'air').length, room.flights.length, 'late joiners see them');
    room.endMatch(); assert.equal(room.flights.length, 0); room.resetMatch(); run(room, 1); assert.equal(room.flights.length, 0); }
  { const room = new Room({ minPlayers: 0 }); room.addPlayer('A', 'rifle', () => {}); run(room, 30); assert.equal(room.flights.length, 0, 'other lands stay quiet'); }
  performance.now = realNow;
  console.log('ok  war front: bombs, cover, helicopters, shooting them down, same for both teams');
}

// Medkits fall at random reachable spots; walking over one heals, first come first served
{
  for (const id of ['compound', 'hill', 'beach', 'ruins']) {
    const room = new Room({ minPlayers: 0, map: id }), got = [], N = DROP.max;
    room.dropKind = () => 'med';
    const a = room.players.get(room.addPlayer('A', 'rifle', m => got.push(m))), t0 = performance.now() / 1000;
    assert.equal(room.drops.length, 0, 'none at the start');
    a.x = 999;                                                  // out of the way while they land
    for (let i = 0; i < 20; i++) { room.dropNext = 0; room.updateDrops(t0); }
    assert.equal(room.drops.length, N, id + ': at most ' + N + ' at once');
    const spawns = [...room.map.spawns.red, ...room.map.spawns.blue];
    for (const d of room.drops) {
      assert.ok(spawns.every(s => Math.hypot(s[0] - d.x, s[1] - d.z) >= 12), id + ': away from the spawns');
      assert.equal(d.y, groundAt(room.map.boxes, d.x, d.z));
      assert.ok(!hits(d.x, d.y + 0.05, d.z, PHYS.hc - 0.1, room.map.boxes), id + ': on open floor');
    }
    assert.equal(got.filter(m => m.t === 'hd').length, N);
    const late = []; room.addPlayer('Late', 'rifle', m => late.push(m)); assert.equal(late.filter(m => m.t === 'hd').length, N, 'late joiners see them');
    const d = room.drops[0];
    Object.assign(a, { x: d.x, y: d.y, z: d.z, hp: 40 });
    room.dropNext = 1e9; room.updateDrops(t0 + 0.5); assert.equal(a.hp, 40, 'not while it falls');
    room.updateDrops(d.at); assert.equal(a.hp, 90, 'heals once it lands'); assert.equal(room.drops.length, N - 1);
    assert.ok(got.some(m => m.t === 'hx' && m.id === d.id && m.by === a.id));
    const e = room.drops[0]; Object.assign(a, { x: e.x, y: e.y, z: e.z, hp: 100 });
    room.updateDrops(e.at); assert.equal(room.drops.length, N - 1, 'full health leaves it for someone else');
    room.updateDrops(e.until); assert.equal(room.drops.length, 0, 'they go away after a while'); assert.ok(got.some(m => m.t === 'hx' && m.id === e.id && !m.by));
    room.dropNext = 0; room.updateDrops(t0); room.endMatch(); assert.equal(room.drops.length, 0, 'the end clears them');
  }
  { const room = new Room({ minPlayers: 0 }); room.dropNext = 0; room.updateDrops(performance.now() / 1000); assert.equal(room.drops.length, 0, 'an empty room drops nothing'); }
  console.log('ok  medkits: random safe spots, heal on touch, expire, cleared at the end');
}

// Ammo crates: refill every gun and throwable; whoever runs dry gets one dropped close by
{
  const room = new Room({ minPlayers: 0, map: 'compound' }), got = [], t0 = performance.now() / 1000;
  const a = room.players.get(room.addPlayer('A', 'rifle', m => got.push(m)));
  room.dropNext = 1e12;
  Object.assign(a, { x: 0, z: 14, y: 0 });
  a.mag[a.w] = 0; a.res[a.w] = 0; a.res[a.sa] = 3; a.eqN = 0;
  room.updateDrops(t0); assert.equal(room.drops.length, 0, 'not at once');
  room.updateDrops(t0 + DROP.dry[0] + 0.01);
  const d = room.drops.find(d => d.k === 'ammo');
  assert.ok(d, 'a crate comes down for someone who has run dry');
  assert.ok(Math.hypot(d.x - a.x, d.z - a.z) < 14.5, 'near them');
  assert.ok(got.some(m => m.t === 'mn' && m.dry), 'and they are told');
  room.updateDrops(t0 + DROP.dry[0] + 0.5); assert.equal(room.drops.filter(d => d.k === 'ammo').length, 1, 'only one at a time');
  Object.assign(a, { x: d.x, y: d.y, z: d.z });
  room.updateDrops(d.at);
  assert.equal(a.mag[a.w], WEAPONS[a.w].mag); assert.equal(a.res[a.w], WEAPONS[a.w].reserve); assert.equal(a.res[a.sa], WEAPONS[a.sa].reserve); assert.equal(a.eqN, EQUIP[a.eq].n, 'grenades too');
  assert.ok(got.some(m => m.t === 'hx' && m.id === d.id && m.by === a.id && m.k === 'ammo'));
  const e = room.addDrop('ammo', [a.x, a.y, a.z], t0); room.updateDrops(e.at);
  assert.ok(room.drops.includes(e), 'a full soldier leaves it for someone else');
  const kinds = new Set(); for (let i = 0; i < 60; i++) kinds.add(room.dropKind()); assert.deepEqual([...kinds].sort(), ['ammo', 'med'], 'random drops are both kinds');
  console.log('ok  ammo crates: refill everything, come to whoever runs dry');
}

// Himalaya Strike: tanks drive and climb, jets take off and crash into mountains, helicopters fly; anyone can get in;
// guns hurt vehicles of the other team, a wreck takes its driver along and comes back; missions score
{
  const map = getMap('himalaya'), B = map.boxes, S = map.size;
  const room = new Room({ minPlayers: 0, map: 'himalaya' }), got = [], gotB = [];
  const a = room.players.get(room.addPlayer('A', 'rifle', m => got.push(m))), b = room.players.get(room.addPlayer('B', 'rifle', m => gotB.push(m)));
  assert.equal(a.team, 'red'); assert.equal(b.team, 'blue');
  assert.equal(room.vehicles.length, 8); assert.equal(room.killLimit, 25);
  assert.deepEqual(room.vehicles.map(v => v.k).sort(), ['heli', 'heli', 'jet', 'jet', 'tank', 'tank', 'tank', 'tank']);
  // a tank drives up the summit
  const tank = room.vehicles.find(v => v.k === 'tank' && v.htm === 'red'), T = { ...tank, x: 0, z: -28, y: 0, yaw: Math.PI, spd: 0 };
  for (let i = 0; i < 60 * 8; i++) moveVehicle(T, { f: 1, s: 0, ay: Math.PI, ap: 0 }, 1 / 60, B, S);
  assert.ok(T.y > 6 && T.z > -10, 'the tank climbs the terraces: ' + [T.z, T.y].map(v => v.toFixed(1)));
  const Wk = { ...tank, x: -12, z: -40, y: 0, yaw: -Math.PI / 2, spd: 0 };   // drives into a truck
  for (let i = 0; i < 120; i++) moveVehicle(Wk, { f: 1, s: 0, ay: 0, ap: 0 }, 1 / 60, B, S);
  assert.ok(Wk.x < -10 && tankFit(B, Wk.x, Wk.z, Wk.y, S) != null, 'and stops at a truck: ' + Wk.x.toFixed(2));
  // a jet rolls, lifts off and flies into the mountains
  const J = { ...room.vehicles.find(v => v.k === 'jet' && v.htm === 'red') };
  let crashed = false, flew = false;
  for (let i = 0; i < 60 * 20 && !crashed; i++) { crashed = moveVehicle(J, { f: 1, s: 0, ay: Math.PI, ap: J.spd > 30 ? 0.15 : 0 }, 1 / 60, B, S); flew ||= J.y > 25; }
  assert.ok(flew, 'the jet takes off'); assert.ok(crashed, 'and crashes into the peaks north of the land');
  const H = { ...room.vehicles.find(v => v.k === 'heli') };
  for (let i = 0; i < 120; i++) moveVehicle(H, { f: 0, s: 0, u: 1, ay: H.yaw, ap: 0 }, 1 / 60, B, S);
  assert.ok(H.y > 12, 'the helicopter lifts');
  // getting in and out
  Object.assign(a, { x: tank.x + 3.2, z: tank.z, y: 0 });
  room.onMessage(a.id, { t: 'e' });
  assert.equal(a.veh, tank.id); assert.equal(tank.dr, a.id);
  assert.equal(got.filter(m => m.t === 'tp').at(-1).v.id, tank.id, 'the driver is told');
  const s0 = a.sp;
  room.onMessage(a.id, { t: 'in', sp: a.sp, v: [tank.x + 500, 0, tank.z, 0, 0, 0, 0, 0] });
  assert.equal(a.sp, s0 + 1, 'a vehicle cannot jump across the land');
  a.lastIn -= 0.2; room.onMessage(a.id, { t: 'in', sp: a.sp, yaw: 0, pitch: 0, v: [tank.x, 0, tank.z + 1, Math.PI, 0, Math.PI, 0, 5] });
  assert.equal(tank.z, -52, 'but can drive');
  // a Blue soldier shoots the Red tank: bullets do little, the driver is safe inside
  Object.assign(b, { x: tank.x, z: tank.z + 12, y: 0, yaw: 0, prot: 0 }); a.prot = 0;
  const hp0 = tank.hp; b.next = 0; room.fire(b, 0, Math.atan2(1.2 - 1.6, 12 - 3.1));
  assert.ok(tank.hp < hp0 && tank.hp > hp0 - 26, 'armour: ' + (hp0 - tank.hp)); assert.equal(a.hp, 100, 'not the driver');
  // the tank shoots back: a shell bursts at the soldier
  const kills = room.score.red; tank.next = 0; tank.ty = Math.PI; tank.tp = 0; b.prot = 0;
  room.fire(a, Math.PI, Math.atan2(1 - 2.05, 8), false);
  assert.ok(!b.alive || b.hp < 100, 'the shell hurts'); assert.ok(gotB.some(m => m.t === 'gx' && m.w === 'shell'), 'everyone sees it burst');
  if (!b.alive) assert.equal(room.score.red, kills + 1);
  room.spawn(b);
  // blowing it up takes the driver with it, and it comes back later
  room.hitVeh(b, tank, 2000, 'charge');
  assert.ok(!tank.alive && !a.alive && a.veh === 0 && tank.dr === 0, 'wrecked, driver dead');
  assert.ok(got.some(m => m.t === 'vk' && m.id === tank.id));
  room.spawn(a); tank.back = 0; room.updateVehicles(0.1, performance.now() / 1000);
  assert.ok(tank.alive && tank.hp === VEH.tank.hp && tank.x === tank.home[0], 'back at its base');
  // nobody flies it: it falls
  const heli = room.vehicles.find(v => v.k === 'heli' && v.alive); Object.assign(a, { x: heli.x + 2.5, z: heli.z, y: 0 }); room.onMessage(a.id, { t: 'e' }); assert.equal(a.veh, heli.id);
  heli.y = 30; room.onMessage(a.id, { t: 'e' }); assert.equal(a.veh, 0); assert.ok(a.y < 1 && a.alive, 'out on the ground');
  room.updateVehicles(0.1, performance.now() / 1000); assert.ok(!heli.alive, 'an empty helicopter in the air crashes');
  // the snapshot carries the vehicles
  room.snapshot(performance.now() / 1000); const snap = got.filter(m => m.t === 's').at(-1); assert.equal(snap.vs.length, 8); assert.equal(snap.vs[0][1], 'tank');
  console.log('ok  Himalaya vehicles: tank climbs and fires, jet flies and crashes, heli lifts, armour, wrecks and respawns');

  // missions: caches, summit, air, in turn
  const seen = new Set(); for (let i = 0; i < 3; i++) { room.newMission(); seen.add(room.ms.k); } assert.deepEqual([...seen].sort(), [...MISSION_IDS].sort());
  while (room.ms.k !== 'caches') room.newMission();
  room.score = { red: 0, blue: 0 };
  assert.equal(room.cachesLeft().length, CACHES.length);
  room.hitCache(b, room.ms.caches[0], 9999); assert.equal(room.cachesLeft().length, 3, 'Blue cannot blow its own caches');
  for (const c of [...room.ms.caches]) room.hitCache(a, c, 9999);
  assert.equal(room.score.red, 9); assert.equal(room.phase, 'end', 'all three: Red wins');
  room.resetMatch(); while (room.ms.k !== 'summit') room.newMission();
  Object.assign(b, { x: 50, z: 60 }); Object.assign(a, { x: SUMMIT[0] + 1, z: SUMMIT[1], y: SUMMIT[2] });
  room.score = { red: 0, blue: 0 };
  for (let i = 0; i < Math.ceil(HOLD.every * 2 / 0.1) + 1; i++) room.updateMission(0.1, performance.now() / 1000);
  assert.equal(room.score.red, 2, 'holding the summit scores');
  console.log('ok  Himalaya missions: caches, summit relay, air war in turn');
}

// Hill 625: the hill can be walked up and down from every side, by players and bots, and the bridge can be crossed
{
  const map = getMap('hill'), B = map.boxes, me = (x, z, y = 0) => ({ x, y, z, vx: 0, vy: 0, vz: 0, cr: 0, ground: true });
  const go = (p, ix, iz, s, speed = PHYS.walk) => { for (let i = 0; i < s * 60; i++) step(p, ix, iz, speed, 1 / 60, B); return p; };
  assert.equal(groundAt(B, 0, -20), 0); assert.ok(Math.abs(groundAt(B, 2, 18) - 4.5) < 1e-9); assert.equal(groundAt(getMap('compound').boxes, 0, 0), 0);
  for (const [x, z, ix, iz] of [[4.2, -7.2, 0, 1], [0, 38, 0, -1], [-26, 20.5, 1, 0], [29, 20.5, -1, 0]]) {
    const p = go(me(x, z), ix, iz, 4.6);
    assert.ok(p.y > 4.4 && p.y < 4.6, `up the hill from ${x},${z}: ${[p.x, p.y, p.z].map(v => v.toFixed(1))}`);
  }
  assert.ok(go(me(4.2, 11.2, 4.5), 0, -1, 4).y < 0.01, 'and down again');
  for (const b of B) assert.ok(b.kind === 'slope' || b.kind === 'perimeter' || b.min[1] > groundAt(B, (b.min[0] + b.max[0]) / 2, (b.min[2] + b.max[2]) / 2) - 0.5, 'nothing is buried in the hill: ' + b.kind + b.min);
  { const p = go(me(32, -43), 0, 1, 1.9); assert.ok(p.y > 2.4, 'up to the bridge: ' + p.y); assert.ok(go(me(32, -33, 2.5), 0, 1, 1).y < 2.4, 'it is broken'); assert.ok(go(me(32, -31), 0, 1, 2).y > 2.4, 'the fallen span leads up'); }
  { const p = go(me(32, -33, 2.5), 0, 1, 0.45, PHYS.sprint); p.vy = PHYS.jump; p.ground = false; assert.ok(go(p, 0, 1, 1.4, PHYS.sprint).y > 2.4 && p.z > -25, 'run and jump over the gap'); }
  assert.ok(!hits(32, 0, -33, PHYS.h, B), 'room to walk under the bridge');
  const { points, main } = map.nav;
  assert.ok(main.some(k => groundAt(B, ...points[k]) > 4.4), 'bots know the way to the top');
  let top = 0;
  for (let i = 0; i < 300; i++) { const r = randomRoute(map, 0, -50); for (let k = 1; k < r.length; k++) assert.ok(Math.abs(groundAt(B, ...r[k]) - groundAt(B, ...r[k - 1])) < 4); if (groundAt(B, ...r.at(-1)) > 4.4) top++; }
  assert.ok(top > 5, 'and go there: ' + top);
  console.log('ok  Hill 625: hill, bridge, ' + top + ' of 300 bot walks end at the top');
}

// 4) Store: paid weapons are fair, locked without ownership, and every product is in the database catalogue
{
  const ttk = (W, d) => (Math.ceil(100 / Math.round(damageAt(W, d, false) * (W.pellets || 1))) - 1) * W.rate;
  const paid = Object.keys(WEAPONS).filter(k => WEAPONS[k].product);
  for (const k of paid) for (let d = 1; d <= 120; d++) assert.ok(ttk(WEAPONS[k], d) >= ttk(WEAPONS.rifle, d) - 1e-9, `${k} does not beat the Carbine at ${d} m`);
  for (const k of ['battle', 'bullpup', ...SIDEARMS]) for (let d = 1; d <= 120; d++) assert.ok(ttk(WEAPONS[k], d) >= ttk(WEAPONS.rifle, d) - 1e-9, `${k} does not beat the Carbine at ${d} m`);
  const sql = fs.readFileSync(new URL('../supabase/migrations/20261125055445_store.sql', import.meta.url), 'utf8');
  for (const id of [...paid.map(k => WEAPONS[k].product), ...MAP_LIST.filter(m => m.product).map(m => m.product)]) assert.ok(sql.includes(`('${id}',`), id + ' is in the catalogue');
  const room = new Room({ minPlayers: 0 }), sent = [];
  const pl = (lo, owned) => room.players.get(room.addPlayer('P', lo, m => sent.push(m), owned));
  assert.equal(pl('smg').lo, 'smg', 'everything is free: no purchase needed');
  assert.equal(pl('smg', new Set(['weapon:smg'])).lo, 'smg');
  assert.equal(pl('lmg', new Set(['weapon:smg'])).lo, 'lmg');
  assert.equal(pl('lmg', 'all').lo, 'lmg', 'practice');
  for (const bad of ['pistol', '__proto__', 'constructor', null, {}]) assert.equal(pl(bad, 'all').lo, 'rifle');
  const x = pl('smg');
  assert.equal(x.w, 'smg', 'spawns with a store weapon for free');
  // shotgun: pellets add up to one hit report
  const r2 = new Room({ minPlayers: 0 }), got = [];
  const A = r2.players.get(r2.addPlayer('A', 'shotgun', m => got.push(m), 'all')), B = r2.players.get(r2.addPlayer('B', 'rifle', () => {}));
  Object.assign(A, { x: 0, y: 0, z: 30, yaw: 0, prot: 0 }); Object.assign(B, { x: 0, y: 0, z: 28, prot: 0 });
  r2.fire(A, 0, -0.2);
  const h = got.filter(m => m.t === 'hit');
  assert.equal(h.length, 1); assert.ok(B.hp < 100 && B.hp >= 10, 'a blast hurts but never kills outright'); assert.equal(h[0].dmg, 100 - B.hp); assert.equal(A.mag.shotgun, 5);
  console.log('ok  store: fair weapons, locks, catalogue, shotgun');
}

// 5) Team talk: text and voice reach teammates only, are cleaned and limited, and speech survives compression
{
  assert.equal(cleanChat('  hi\n\u202Eevil\u0000  there  '), 'hi evil there');
  assert.equal([...cleanChat('가😀'.repeat(200))].length, 120);
  for (const bad of [null, 5, {}, [], undefined]) assert.equal(cleanChat(bad), '');
  const room = new Room({ minPlayers: 0 }), P = [];
  for (let i = 0; i < 4; i++) { const p = { txt: [], bin: [] }; p.id = room.addPlayer('P' + i, 'rifle', m => p.txt.push(m), undefined, b => p.bin.push(b)); p.team = room.players.get(p.id).team; P.push(p); }
  const [a] = P, mate = P.find(p => p !== a && p.team === a.team), foes = P.filter(p => p.team !== a.team);
  assert.equal(foes.length, 2);
  const chats = p => p.txt.filter(m => m.t === 'c');
  room.onMessage(a.id, { t: 'c', x: '  안녕 <b>team</b> ' });
  assert.deepEqual(chats(mate), [{ t: 'c', id: a.id, x: '안녕 <b>team</b>' }]);
  assert.equal(chats(a).length, 1, 'sender sees it too');
  for (const f of foes) assert.equal(chats(f).length, 0, 'enemies do not see team chat');
  for (const x of ['', '   ', null, {}, '\u0000']) room.onMessage(a.id, { t: 'c', x });
  assert.equal(chats(mate).length, 1);
  for (let i = 0; i < 20; i++) room.onMessage(a.id, { t: 'c', x: 'spam ' + i });
  assert.ok(chats(mate).length <= 4 && a.txt.some(m => m.t === 'cx'), 'flood stopped');
  // voice
  const pkt = new Uint8Array(PACKET).fill(7);
  room.voice(a.id, pkt);
  assert.equal(mate.bin.length, 1); assert.equal(mate.bin[0].length, 4 + PACKET);
  assert.equal(new DataView(mate.bin[0].buffer).getUint32(0, true), a.id, 'labelled with the real sender');
  for (const p of [a, ...foes]) assert.equal(p.bin.length, 0, 'not to enemies or back to the speaker');
  room.voice(a.id, new Uint8Array(PACKET - 1)); room.voice(a.id, new Uint8Array(5000)); room.voice(999, pkt);
  assert.equal(mate.bin.length, 1, 'wrong sizes and unknown players ignored');
  for (let i = 0; i < 300; i++) room.voice(a.id, pkt);
  assert.ok(mate.bin.length <= 26, 'voice flood stopped');
  // sound quality of a speech-like signal
  const st = { value: 0, index: 0 };
  let sig = 0, err = 0;
  for (let f = 0; f < 25; f++) {
    const pcm = Int16Array.from({ length: FRAME }, (_, i) => { const t = (f * FRAME + i) / RATE; return 6000 * Math.sin(6.283 * 180 * t) + 3000 * Math.sin(6.283 * 900 * t) + 1200 * Math.sin(6.283 * 2300 * t); });
    const back = decode(encode(pcm, st));
    if (f) for (let i = 0; i < FRAME; i++) { sig += pcm[i] ** 2; err += (pcm[i] - back[i] * 32768) ** 2; }
  }
  const db = 10 * Math.log10(sig / err);
  assert.ok(db > 18, `voice quality ${db.toFixed(1)} dB`);
  console.log(`ok  team chat and voice: team only, cleaned, limited, quality ${db.toFixed(1)} dB`);
}

// 6) Character: outfits survive the trip, bad ones become standard issue, loadouts wait for the next spawn
{
  for (const s of SLOTS) assert.ok(itemsOf(s).length <= 36, s + ' fits one character');
  for (let i = 0; i < 200; i++) { const g = randomGear(); assert.deepEqual(unpackGear(packGear(g)), g); assert.equal(packGear(g).length, SLOTS.length); }
  const plain = unpackGear('');
  for (const s of SLOTS) assert.equal(plain[s], Object.keys(GEAR[s].items)[0]);
  for (const bad of [null, 5, {}, [], '~~~~', 'zzzzzzzzzzzz', '__proto__']) assert.deepEqual(unpackGear(bad), plain);
  assert.deepEqual(cleanGear({ helmet: 'constructor', vest: 5, camo: 'night', junk: 1 }), { ...plain, camo: 'night' });
  const room = new Room({ minPlayers: 0 }), got = [];
  const g = packGear({ ...plain, helmet: 'nvg', camo: 'arctic' });
  const p = room.players.get(room.addPlayer('P', 'bullpup', m => got.push(m), undefined, null, { sa: 'revolver', eq: 'med', gear: g }));
  assert.deepEqual([p.lo, p.sa, p.eq, p.w, p.eqN], ['bullpup', 'revolver', 'med', 'bullpup', 1]);
  assert.equal(got.filter(m => m.t === 'ro').at(-1).ps[0].g, g, 'others are told the outfit');
  const tp = got.find(m => m.t === 'tp'); assert.deepEqual([tp.lo, tp.sa, tp.eq], ['bullpup', 'revolver', 'med']);
  room.onMessage(p.id, { t: 'w', w: 'revolver' }); assert.equal(p.w, 'revolver');
  room.onMessage(p.id, { t: 'w', w: 'pistol' }); assert.equal(p.w, 'revolver', 'only carried guns');
  room.onMessage(p.id, { t: 'lo', lo: 'sniper', sa: 'mpistol', eq: 'smoke' });
  room.onMessage(p.id, { t: 'w', w: 'sniper' });
  assert.deepEqual([p.lo, p.w, p.mag.sniper], ['bullpup', 'revolver', undefined], 'nothing changes mid-life');
  room.spawn(p); assert.deepEqual([p.lo, p.sa, p.eq, p.eqN], ['sniper', 'mpistol', 'smoke', EQUIP.smoke.n]);
  for (const bad of [null, {}, 'rifle', '__proto__', 7]) {
    const q = room.players.get(room.addPlayer('Q', 'rifle', () => {}, undefined, null, { sa: bad, eq: bad, gear: bad }));
    assert.deepEqual([q.sa, q.eq, q.gear], ['pistol', 'frag', packGear(plain)]);
  }
  console.log('ok  character: outfit codes, bad values, sidearm and equipment, next-spawn loadout');
}

// 7) Equipment: frag (damage, cover, teammates, limits), smoke, med kit
{
  const realNow = performance.now.bind(performance);
  let fake = realNow();
  performance.now = () => fake;
  const run = (room, s) => { for (let i = 0; i < s * 30; i++) { fake += 1000 / 30; room.update(1 / 30); } };
  const make = (n, eq) => { const room = new Room({ minPlayers: 0 }), P = []; for (let i = 0; i < n; i++) { const p = { got: [] }; p.s = room.players.get(room.addPlayer('P' + i, 'rifle', m => p.got.push(m), undefined, null, { eq })); P.push(p); } return { room, P }; };
  const put = (p, x, z) => Object.assign(p.s, { x, y: 0, z, yaw: 0, prot: 0 });
  // straight at the ground far ahead, along the open lane
  const { room, P: [a, b, c, d] } = make(4, 'frag');             // a, c red; b, d blue
  put(a, 0, 30); put(b, 0, 18); put(c, 0.8, 18); put(d, 25, -25);
  room.onMessage(a.s.id, { t: 'g', yaw: 0, pitch: 0 });
  const thrown = b.got.find(m => m.t === 'gt');
  assert.ok(thrown && thrown.w === 'frag' && thrown.by === a.s.id);
  room.onMessage(a.s.id, { t: 'g', yaw: 0, pitch: 0 });
  assert.equal(a.s.eqN, 1, 'not two at once');
  run(room, 1); const mid = { ...room.nades[0] };
  assert.ok(mid.y > 0 && mid.z < 30, 'flies forward and stays above the ground');
  Object.assign(room.nades[0], { x: 0, y: 0.1, z: 16, vx: 0, vy: 0, vz: 0 });
  run(room, 1.5);
  assert.ok(b.got.some(m => m.t === 'gx'));
  assert.ok(!b.s.alive && a.s.k === 1, 'close blast kills and is credited');
  assert.equal(b.got.find(m => m.t === 'k').w, 'frag');
  assert.equal(c.s.hp, 100, 'teammates are safe'); assert.equal(d.s.hp, 100, 'out of range');
  room.spawn(b.s); put(b, 4, -9); put(a, 4, 2);                  // behind the wall from test 2
  room.onMessage(a.s.id, { t: 'g', yaw: 0, pitch: 0 });
  Object.assign(room.nades[0], { x: 4, y: 0.1, z: -5, vx: 0, vy: 0, vz: 0 });
  run(room, 2.4);
  assert.equal(b.s.hp, 100, 'walls give cover'); assert.equal(a.s.eqN, 0);
  fake += 5000; room.onMessage(a.s.id, { t: 'g', yaw: 0, pitch: 0 }); assert.equal(room.nades.length, 0, 'none left');
  // your own grenade
  room.spawn(a.s); put(a, 0, 30); run(room, 0.1); a.s.prot = 0;
  const reds = room.score.red;
  room.onMessage(a.s.id, { t: 'g', yaw: 0, pitch: 0 }); Object.assign(room.nades[0], { x: 0, y: 0.1, z: 30.5, vx: 0, vy: 0, vz: 0 }); run(room, 2.4);
  assert.ok(!a.s.alive && room.score.red === reds, 'it can kill you, without a point');
  // bad input and a thrower who leaves
  const left = make(2, 'frag'); put(left.P[0], 0, 30); put(left.P[1], 0, 28);
  for (const y of [NaN, undefined, 'x', Infinity]) left.room.onMessage(left.P[0].s.id, { t: 'g', yaw: y, pitch: 0 });
  assert.equal(left.room.nades.length, 0);
  left.room.onMessage(left.P[0].s.id, { t: 'g', yaw: 0, pitch: 0 }); left.room.removePlayer(left.P[0].s.id); run(left.room, 3);
  // a thousand throws: never inside a wall or under the ground, and no wall is thin enough to skip through in one step
  for (const id of MAP_IDS) {
    const r = new Room({ minPlayers: 0, map: id }), p = r.players.get(r.addPlayer('T', 'rifle', () => {}));
    for (const b of r.map.boxes) for (let i = 0; i < 3; i++) assert.ok(b.max[i] - b.min[i] + 0.2 > 20 / 120, id + ' has no paper-thin wall');
    for (let i = 0; i < 125; i++) {
      r.spawn(p); p.yaw = Math.random() * 6.28; fake += 2000;
      r.onMessage(p.id, { t: 'g', yaw: p.yaw, pitch: Math.random() * 1.2 - 0.6 });
      const n = r.nades[0]; assert.ok(n);
      for (let k = 0; k < 66; k++) { r.updateNades(1 / 30, fake); if (!r.nades.length) break; assert.ok(n.y > 0 && !r.map.boxes.some(b => ['x', 'y', 'z'].every((a, i) => n[a] > b.min[i] && n[a] < b.max[i])), id + ' grenade stays out of walls'); }
      r.nades = [];
    }
  }
  // smoke
  const sm = make(2, 'smoke'); put(sm.P[0], 0, 30); put(sm.P[1], 0, 10);
  sm.room.onMessage(sm.P[0].s.id, { t: 'g', yaw: 0, pitch: 0 }); Object.assign(sm.room.nades[0], { x: 0, y: 0.1, z: 20, vx: 0, vy: 0, vz: 0 }); run(sm.room, 1.7);
  assert.ok(sm.room.smoked([0, 1.6, 30], [0, 1.3, 10]), 'blocks the view'); assert.ok(!sm.room.smoked([12, 1.6, 30], [12, 1.3, 10])); assert.equal(sm.P[1].s.hp, 100);
  const late = []; sm.room.addPlayer('Late', 'rifle', m => late.push(m)); assert.ok(late.some(m => m.t === 'gx' && m.d > 10), 'late joiners see it');
  run(sm.room, 13); assert.ok(!sm.room.smoked([0, 1.6, 30], [0, 1.3, 10]), 'clears');
  // med kit
  const md = make(2, 'med'), q = md.P[0].s; q.prot = 0;
  md.room.onMessage(q.id, { t: 'g' }); assert.equal(q.eqN, 1, 'not wasted at full health');
  q.hp = 20; md.room.onMessage(q.id, { t: 'g' }); run(md.room, 1); assert.ok(q.hp > 45 && q.hp < 55); run(md.room, 2); assert.equal(Math.round(q.hp), 80); assert.equal(q.eqN, 0);
  q.hp = 90; q.eqN = 1; fake += 5000; md.room.onMessage(q.id, { t: 'g' }); run(md.room, 3); assert.equal(q.hp, 100, 'never above full');
  performance.now = realNow;
  console.log('ok  equipment: frag, cover, own team, own grenade, limits, smoke, med kit');
}

// 8) Stances and the newer bombs
{
  const realNow = performance.now.bind(performance);
  let fake = realNow();
  performance.now = () => fake;
  const run = (room, sec) => { for (let i = 0; i < sec * 30; i++) { fake += 1000 / 30; room.update(1 / 30); } };
  const make = (n, eq) => { const room = new Room({ minPlayers: 0 }), P = []; for (let i = 0; i < n; i++) { const p = { got: [] }; p.s = room.players.get(room.addPlayer('P' + i, 'rifle', m => p.got.push(m), undefined, null, { eq })); P.push(p); } return { room, P }; };
  const put = (p, x, z, yaw = 0) => Object.assign(p.s, { x, y: 0, z, yaw, pitch: 0, cr: 0, crT: 0, prot: 0 });
  const tell = (room, p, o) => { fake += 200; room.onMessage(p.s.id, { t: 'in', sp: p.s.sp, x: p.s.x, y: p.s.y, z: p.s.z, yaw: p.s.yaw, pitch: 0, cr: 0, ...o }); };
  // hit areas: a level shot at standing eye height misses someone lying or kneeling; lying bodies stretch along their yaw
  const ray = (o, d, q) => hitbox(o, d, { x: 0, y: 0, z: 0, yaw: 0, ...q });
  assert.ok(ray([0, 1.6, 10], [0, 0, -1], { cr: 0 }).head); assert.equal(ray([0, 1.6, 10], [0, 0, -1], { cr: 1 }).t, Infinity); assert.equal(ray([0, 0.9, 10], [0, 0, -1], { cr: 2 }).t, Infinity);
  assert.ok(ray([0, 0.3, -10], [0, 0, 1], { cr: 2 }).head, 'lying head points forward');
  assert.ok(ray([5, 0.2, 0.6], [-1, 0, 0], { cr: 2 }).t < 6 && !ray([5, 0.2, 0.6], [-1, 0, 0], { cr: 2 }).head, 'legs lie behind');
  assert.equal(ray([5, 0.2, 0.6], [-1, 0, 0], { cr: 2, yaw: Math.PI / 2 }).t, Infinity, 'and turn with the body');
  // the server takes three stances and stops flickering
  const st = make(2, 'frag'), [A, B] = st.P; put(A, 0, 34); put(B, 0, 26, 0);
  tell(st.room, A, { cr: 2 }); assert.equal(A.s.cr, 2); tell(st.room, A, { cr: 1 }); assert.equal(A.s.cr, 1);
  st.room.onMessage(A.s.id, { t: 'in', sp: A.s.sp, x: 0, y: 0, z: 34, yaw: 0, pitch: 0, cr: 0 }); assert.equal(A.s.cr, 1, 'too soon');
  for (const bad of [7, 'x', {}, true]) { tell(st.room, A, { cr: bad }); assert.equal(A.s.cr, 1); }
  tell(st.room, A, {}); assert.equal(A.s.cr, 0);
  A.s.next = 0; B.s.hp = 100; tell(st.room, B, { cr: 2 }); run(st.room, 0.5);
  st.room.fire(A.s, 0, 0); assert.equal(B.s.hp, 100, 'over the head'); A.s.next = 0;
  st.room.fire(A.s, 0, Math.atan2(0.25 - 1.6, 8)); assert.ok(B.s.hp < 100, 'aimed down it hits');
  const snap = A.got.filter(m => m.t === 's').at(-1); assert.equal(snap.ps.find(x => x[0] === B.s.id)[6], 2, 'everyone sees the stance');
  // standing up needs room
  const roof = [{ min: [-2, 1, -2], max: [2, 1.4, 2] }];
  assert.equal(fitStance({ x: 0, y: 0, z: 0, cr: 2 }, 0, roof), 2); assert.equal(fitStance({ x: 0, y: 0, z: 0, cr: 2 }, 0, []), 0); assert.equal(fitStance({ x: 0, y: 0, z: 0, cr: 0 }, 2, roof), 2);
  assert.ok(stanceH(0) > stanceH(1) && stanceH(1) > stanceH(2));

  const throwAt = (room, p, x, y, z) => { room.onMessage(p.s.id, { t: 'g', yaw: 0, pitch: 0 }); const n = room.nades.at(-1); Object.assign(n, { x, y, z, vx: 0, vy: 0, vz: 0 }); return n; };
  // flash: only those who can see it, stronger when looking at it, never your team
  { const { room, P: [a, b, c, d] } = make(4, 'flash'); put(a, 0, 37, Math.PI); put(b, 0, 24, Math.PI); put(c, 1, 24, Math.PI); put(d, 0, 24.5, 0);   // b looks at +z, d looks away
    throwAt(room, a, 0, 0.5, 28); run(room, 1.5);
    const blind = p => p.got.find(m => m.t === 'fl')?.s || 0;
    assert.ok(blind(b) > 1.3 && blind(d) > 0 && blind(d) < blind(b) * 0.6, 'facing it is worse'); assert.equal(blind(c), 0, 'teammates are safe'); assert.equal(b.s.hp, 100); }
  { const { room, P: [a, b] } = make(2, 'flash'); put(a, 4, 2); put(b, 4, -9, Math.PI); throwAt(room, a, 4, 0.5, -3); run(room, 1.5); assert.ok(!b.got.some(m => m.t === 'fl'), 'walls block it'); }
  // fire: bursts on contact, burns only inside, stops, and late joiners see it
  { const { room, P: [a, b, c, d] } = make(4, 'fire'); put(a, 0, 36); put(b, 0, 28); put(c, 0.5, 27); put(d, 0, 10);
    throwAt(room, a, 0, 1.2, 27); run(room, 0.8);
    assert.equal(room.fires.length, 1); assert.ok(Math.abs(room.fires[0].y) < 0.05, 'on the floor');
    run(room, 2); assert.ok(b.s.hp < 80 && b.s.hp > 20, 'burns over time: ' + b.s.hp); assert.equal(c.s.hp, 100); assert.equal(d.s.hp, 100); assert.equal(a.s.hp, 100);
    const late = []; room.addPlayer('Late', 'rifle', m => late.push(m)); assert.ok(late.some(m => m.t === 'gx' && m.w === 'fire' && m.d > 3));
    b.s.hp = 10; run(room, 1.1); assert.ok(!b.s.alive && a.s.k === 1); assert.ok(a.got.some(m => m.t === 'k' && m.w === 'fire'));
    run(room, 5); assert.equal(room.fires.length, 0, 'burns out'); }
  // charge: sticks, blows on the second press, can be shot, dies with its owner
  { const { room, P: [a, b] } = make(2, 'charge'); put(a, 0, 36); put(b, 0, 25);
    const n = throwAt(room, a, 0, 0.4, 27); run(room, 1); assert.ok(n.stuck && b.got.some(m => m.t === 'gs'));
    const at = [n.x, n.y, n.z]; run(room, 3); assert.deepEqual([n.x, n.y, n.z], at, 'stays put'); assert.equal(b.s.hp, 100); assert.equal(a.s.eqN, 1);
    room.onMessage(a.s.id, { t: 'g' }); assert.ok(b.s.hp < 100 || !b.s.alive, 'blown'); assert.equal(room.nades.length, 0); assert.equal(a.s.eqN, 1, 'blowing costs nothing');
    room.spawn(b.s); put(b, 0, 31); run(room, 2.2); put(b, 0, 31); const m = throwAt(room, a, 0, 0.4, 27); run(room, 1); assert.ok(m.stuck);
    b.s.next = 0; b.s.yaw = 0; b.s.prot = 0; room.fire(b.s, 0, Math.atan2(m.y - 1.6, 4)); assert.equal(room.nades.length, 0, 'shot'); assert.ok(b.got.some(x => x.t === 'gx' && x.w === 'fizz')); }
  { const { room, P: [a, b] } = make(2, 'charge'); put(a, 0, 36); put(b, 0, 25); throwAt(room, a, 0, 0.4, 27); run(room, 1);
    room.onMessage(b.s.id, { t: 'g' }); assert.ok(!room.nades[0] || room.nades[0].by === a.s.id, 'others cannot blow it'); room.nades = room.nades.filter(x => x.by === a.s.id);
    room.kill(a.s, b.s, false); assert.equal(room.nades.length, 0, 'gone with its owner');
    throwAt(room, b, 0, 0.4, 10); run(room, 1); room.removePlayer(b.s.id); assert.equal(room.nades.length, 0); run(room, 1); }
  // resets clean everything
  { const { room, P: [a, b] } = make(2, 'fire'); put(a, 0, 34); put(b, 0, 10); throwAt(room, a, 0, 0.5, 20); run(room, 1); room.endMatch(); assert.equal(room.fires.length + room.nades.length, 0); }
  // bots throw, kneel and stay blind while dazzled
  { const room = new Room({ minPlayers: 8, killLimit: 999 }); room.addPlayer('W', 'rifle', () => {}); const W = room.players.get(1); Object.assign(W, { x: 39, z: 0 });
    let thrown = 0, knelt = 0; const old = room.useEquip.bind(room); room.useEquip = (p, y, q) => { const n = p.eqN; old(p, y, q); if (p.bot && p.eqN < n) thrown++; };
    for (let i = 0; i < 30 * 240; i++) { fake += 1000 / 30; room.update(1 / 30); W.prot = 99; W.hp = 100; for (const p of room.players.values()) if (p.bot && p.cr === 1) knelt++; }
    assert.ok(thrown > 2 && knelt > 30, `bots threw ${thrown} and knelt ${knelt} ticks`);
    const b = [...room.players.values()].find(p => p.bot && p.alive); if (b) { b.ai.blind = 2; b.ai.target = 1; room.bot(b, 1 / 30); assert.equal(b.ai.target, 0); } }
  performance.now = realNow;
  console.log('ok  stances, flash, fire, remote charge, bots kneel and throw');
}

// 8b) Leaning on walls
{
  const realNow = performance.now.bind(performance);
  let fake = realNow();
  performance.now = () => fake;
  const wall = [{ min: [-2, 0, -1], max: [2, 3, 0] }], low = [{ min: [-2, 0, -1], max: [2, 1.2, 0] }], curb = [{ min: [-2, 0, -1], max: [2, 0.4, 0] }];
  const at = (x, o) => ({ x, y: 0, z: 0.36, yaw: 0, cr: 0, wl: 4, pk: 0, ...o });
  // which walls count
  assert.equal(findWall(at(0), wall), 4); assert.equal(findWall(at(0, { z: 0.8 }), wall), 4); assert.equal(findWall(at(0, { z: 2 }), wall), 0, 'too far'); assert.equal(findWall(at(0), curb), 0, 'too low'); assert.equal(findWall(at(2.2), wall), 0, 'past the end');
  assert.ok(!lowWall(at(0), 4, wall) && lowWall(at(0), 4, low)); assert.ok(wallAt(at(1.7), 4, wall, 0.35, 0.2) && !wallAt(at(1.7), 4, wall, 0.35, 0.4));
  // the head goes to the right of someone who faces the wall, and not through things
  assert.ok(eyeOf(at(0, { pk: 1 }))[0] > 0.5 && eyeOf(at(0, { pk: -1 }))[0] < -0.5);
  assert.equal(peekRoom(at(0), 4, 1, wall), 1); assert.ok(peekRoom(at(0), 4, 1, [...wall, { min: [0.6, 0, 0], max: [1, 3, 2] }]) < 0.7); assert.equal(peekRoom(at(0), 4, 1, [...wall, { min: [0.36, 0, 0], max: [1, 3, 2] }]) > 0.2, false);
  // only head and chest show past the corner; kneeling behind a low wall shows nothing
  const shot = (s, x, y) => Math.min(hitbox([x, y, -10], [0, 0, 1], s).t, 1e9) < rayMap([x, y, -10], [0, 0, 1], wall);
  assert.ok(shot(at(1.66, { pk: 1 }), 2.26, 1.5), 'the head shows'); assert.ok(!shot(at(1.66, { pk: 1 }), 2.26, 0.5), 'the legs do not'); assert.ok(!shot(at(1.66), 2.1, 1.5), 'tucked in');
  assert.ok(hitbox([0, 1, 10], [0, 0, -1], at(0, { wl: 0, cr: 1 })).t < 99); assert.equal(hitbox([0, 1, 10], [0, 0, -1], at(0, { cr: 1 })).t, Infinity, 'head down');
  assert.equal(hitbox([10, 1.2, 0.62], [-1, 0, 0], at(0)).t, Infinity, 'flat against the wall');
  // the server believes it only beside a wall
  const room = new Room({ minPlayers: 0 }), got = [];
  const p = room.players.get(room.addPlayer('A', 'rifle', m => got.push(m)));
  const tell = o => { fake += 200; room.onMessage(p.id, { t: 'in', sp: p.sp, x: p.x, y: 0, z: p.z, yaw: p.yaw, pitch: 0, cr: 0, ...o }); };
  Object.assign(p, { x: -7.1, z: 34, y: 0 }); tell({ wl: 4, pk: 1 }); assert.equal(p.wl, 0); assert.equal(p.pk, 0);
  Object.assign(p, { x: 6.5, y: 0, z: 5.56 }); tell({ wl: 4, pk: 1 }); assert.equal(p.wl, 4); assert.equal(p.pk, 1);
  const e = eyeOf(p); p.next = 0; room.fire(p, p.yaw, 0);
  room.snapshot(fake / 1000); assert.deepEqual(got.filter(m => m.t === 's').at(-1).ps[0].slice(10), [4, 1], 'everyone sees it'); assert.ok(e[0] > 7);
  for (const bad of [9, 'x', {}, -1, 1.5, true]) { tell({ wl: bad, pk: 1 }); assert.equal(p.wl, 0); }
  for (const bad of ['x', {}, NaN, null]) { tell({ wl: 4, pk: bad }); assert.equal(p.wl, 4); assert.equal(p.pk, 0); }
  tell({ wl: 4, pk: 99 }); assert.equal(p.pk, 1); tell({ wl: 4, cr: 2 }); assert.equal(p.wl, 0, 'not while lying');
  // shots leave from the leaning head, and come back to it
  const f = room.players.get(room.addPlayer('B', 'rifle', () => {}));
  const duel = (by, to, yaw) => { Object.assign(p, { x: 6.86, y: 0, z: 5.56, cr: 0, hp: 100, prot: 0, hist: [], next: 0, yaw: 0 }); Object.assign(f, { x: 7.46, y: 0, z: -4, cr: 0, hp: 100, prot: 0, hist: [], next: 0, yaw: Math.PI }); room.fire(by, yaw, 0); return 100 - to.hp; };
  tell({ wl: 4, pk: 0 }); Object.assign(p, { x: 6.86, z: 5.56, wl: 4, pk: 0 });
  assert.equal(duel(p, f, 0), 0, 'the wall is in the way'); assert.equal(duel(f, p, Math.PI), 0, 'and protects');
  p.pk = 1; assert.ok(duel(p, f, 0) > 0, 'around the corner'); assert.ok(duel(f, p, Math.PI) > 0, 'a head that looks out can be hit');
  performance.now = realNow;
  console.log('ok  leaning on walls: where, corner, low wall, hit areas, server checks');
}

// Private fight room: no bots, waits for both teams, team switch, countdown, a team that leaves loses
{
  const room = new Room({ map: 'compound', fight: 2, killLimit: 15 }), box = new Map();
  const add = n => { const got = []; const id = room.addPlayer(n, 'rifle', m => got.push(m), new Set()); box.set(id, got); return id; };
  const lb = id => box.get(id).filter(m => m.t === 'lb').at(-1);
  const a = add('A'), b = add('B'), c = add('C');
  assert.equal(room.botCount(), 0, 'no bots in a private fight');
  assert.equal(room.phase, 'wait');
  assert.deepEqual([room.players.get(a).team, room.players.get(b).team, room.players.get(c).team], ['red', 'blue', 'red']);
  room.onMessage(a, { t: 'tm' }); assert.equal(room.players.get(a).team, 'blue', 'switch to a team with room');
  room.onMessage(c, { t: 'tm' }); assert.equal(room.players.get(c).team, 'red', 'not to a full team');
  room.players.get(b).hp = 100; room.fire(room.players.get(b), 0, 0); assert.equal(room.players.get(b).mag.rifle, 30, 'no shooting while waiting');
  for (let i = 0; i < 60; i++) room.update(1 / 30);
  assert.equal(room.phase, 'wait', 'waits for the fourth');
  const d = add('D');
  assert.ok(lb(a).go > 0 && lb(d).r === 2 && lb(d).b === 2, 'countdown once full');
  room.removePlayer(d); assert.equal(lb(a).go, 0, 'stops when someone leaves');
  const e = add('E');
  for (let i = 0; i < 30 * 6; i++) room.update(1 / 30);
  assert.equal(room.phase, 'play', 'starts after the countdown');
  for (const id of [a, b]) room.removePlayer(id);   // the whole blue team leaves
  const end = box.get(c).find(m => m.t === 'end');
  assert.deepEqual([end.winner, end.left, end.fight], ['red', 1, 1], 'the team that stayed wins');
  for (let i = 0; i < 30 * 11; i++) room.update(1 / 30);
  assert.equal(room.phase, 'wait', 'back to waiting after the match');
  assert.ok([c, e].every(id => room.players.get(id).alive));
  assert.equal(new Room({ map: 'compound' }).phase, 'play', 'public rooms are unchanged');
  console.log('ok  private fight: no bots, lobby, team switch, countdown, leaving loses');
}

// 9) Real server: two clients join, receive snapshots, see each other in the roster
{
  const port = 3999;
  const sb = http.createServer((q, r) => { const ok = q.headers.authorization === 'Bearer a.b.owner'; r.writeHead(ok ? 200 : 401); r.end(ok ? '[{"product_id":"land:palace"},{"product_id":"weapon:dmr"}]' : '{}'); }).listen(3998);
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), MIN_PLAYERS: '6', SUPABASE_URL: 'http://localhost:3998', SUPABASE_KEY: 'test' }, stdio: 'pipe' });
  await sleep(700);
  const join = (name, map, token, lo = 'rifle') => new Promise((res, rej) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    const got = [];
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name, lo, map, token })));
    ws.on('message', d => got.push(JSON.parse(d)));
    ws.on('error', rej);
    setTimeout(() => res({ ws, got }), 1200);
  });
  const joinVoice = name => new Promise((res, rej) => {
    const c = { ws: new WebSocket(`ws://localhost:${port}/ws`), bin: [] };
    c.ws.on('open', () => c.ws.send(JSON.stringify({ t: 'join', name, lo: 'rifle', map: 'ruins' })));
    c.ws.on('message', (d, binary) => { if (binary) { c.bin.push(d); return; } const m = JSON.parse(d); if (m.t === 'welcome') { c.id = m.id; c.team = m.team; } });
    c.ws.on('error', rej);
    setTimeout(() => res(c), 800);
  });
  try {
    const [c1, c2] = await Promise.all([join('One'), join('Two')]);
    for (const c of [c1, c2]) {
      assert.ok(c.got.find(m => m.t === 'welcome'), 'welcome received');
      const snaps = c.got.filter(m => m.t === 's');
      assert.ok(snaps.length >= 10, `snapshots streaming (${snaps.length})`);
      assert.equal(snaps.at(-1).ps.length, 6, 'room has 6 players (2 humans + 4 bots)');
    }
    const ro = c2.got.filter(m => m.t === 'ro').at(-1);
    assert.ok(ro.ps.some(p => p.n === 'One') && ro.ps.some(p => p.n === 'Two'));
    const status = await (await fetch(`http://localhost:${port}/status`)).json();
    assert.equal(status.rooms[0].humans, 2);
    for (const f of ['character.html', 'character.js', 'shared/gear.js', 'soldier.js', 'soldierglb.js', 'models/soldier.glb', 'models/soldier-v2.glb', 'cityscape.js', 'shared/cities.js', 'shared/landkit.js', 'models.js', 'arsenal.js', 'studio.js', 'profile.js']) assert.equal((await fetch(`http://localhost:${port}/${f}`)).status, 200, f);
    const html = await (await fetch(`http://localhost:${port}/`)).text();
    assert.ok(html.includes('client.js'), 'client page served');
    // land choice: own room per land, 'any' joins the busiest room, bad or missing values get the default land
    const land = c => c.got.find(m => m.t === 'welcome').map;
    assert.equal(land(c1), 'compound');
    const extra = await Promise.all([join('Three', 'frost'), join('Four', 'any'), join('Five', '__proto__')]);
    assert.deepEqual(extra.map(land), ['frost', 'compound', 'compound']);
    const after = await (await fetch(`http://localhost:${port}/status`)).json();
    assert.deepEqual(after.rooms.map(r => [r.map, r.humans]), [['compound', 4], ['frost', 1]]);
    // store land and weapon: free for everyone, signed in or not
    const [own, guest, forged, gun] = await Promise.all([join('Own', 'palace', 'a.b.owner', 'dmr'), join('Guest', 'palace', undefined, 'dmr'), join('Forged', 'palace', 'a.b.forged'), join('Gun', 'harbor', undefined, 'dmr')]);
    const w = own.got.find(m => m.t === 'welcome');
    assert.deepEqual([w.map, w.lo], ['palace', 'dmr']);
    assert.equal(guest.got.find(m => m.t === 'welcome').map, 'palace');
    assert.equal(forged.got.find(m => m.t === 'welcome').map, 'palace');
    assert.equal(gun.got.find(m => m.t === 'welcome').lo, 'dmr');
    // a real city online: both clients and the server agree on every wall, so walking is never corrected and walls cannot be entered
    {
      const [g1, g2] = await Promise.all([join('City1', 'gangnam'), join('City2', 'gangnam')]), city = addCity(JSON.parse(fs.readFileSync(new URL('../public/maps/gangnam.json', import.meta.url), 'utf8')));
      assert.deepEqual([g1, g2].map(land), ['gangnam', 'gangnam']);
      const me = g1.got.find(m => m.t === 'welcome').id, p = { ...g1.got.filter(m => m.t === 'tp').at(-1), vx: 0, vy: 0, vz: 0, ground: true, cr: 0 }, tps = () => g1.got.filter(m => m.t === 'tp').length, before = tps();
      const from = [p.x, p.z];
      for (let i = 0; i < 40; i++) {   // two seconds of walking towards the middle, with the same code the browser runs
        for (let k = 0; k < 3; k++) step(p, -Math.sin(p.yaw), -Math.cos(p.yaw), PHYS.walk, 1 / 60, city.boxes);
        g1.ws.send(JSON.stringify({ t: 'in', sp: p.sp, x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: 0, cr: 0 }));
        await sleep(50);
      }
      await sleep(150);
      const dead = g1.got.filter(m => m.t === 's').some(m => !m.me.al);
      if (!dead) {
        assert.equal(tps(), before, 'the server never moved the player back');
        const seen = g2.got.filter(m => m.t === 's').at(-1).ps.find(q => q[0] === me);
        assert.ok(Math.hypot(seen[1] - p.x, seen[3] - p.z) < 0.02, 'the other player sees the same place');
        assert.ok(Math.hypot(p.x - from[0], p.z - from[1]) > 3, 'it did move');
        const wall = city.boxes.filter(b => b.kind === 'building').sort((a, b) => Math.hypot((a.min[0] + a.max[0]) / 2 - p.x, (a.min[2] + a.max[2]) / 2 - p.z) - Math.hypot((b.min[0] + b.max[0]) / 2 - p.x, (b.min[2] + b.max[2]) / 2 - p.z))[0];
        g1.ws.send(JSON.stringify({ t: 'in', sp: p.sp, x: (wall.min[0] + wall.max[0]) / 2, y: 0, z: (wall.min[2] + wall.max[2]) / 2, yaw: 0, pitch: 0, cr: 0 }));
        await sleep(150);
        assert.equal(tps(), before + 1, 'no walking into a building');
      }
      const zipped = await fetch(`http://localhost:${port}/maps/gangnam.json`);
      assert.equal(zipped.headers.get('content-encoding'), 'gzip'); assert.equal((await zipped.json()).id, 'gangnam');
      g1.ws.close(); g2.ws.close();
      console.log('ok  city online: same walls on both sides' + (dead ? ' (walker was shot, walking checks skipped)' : ''));
    }
    // voice over the real connection: only the teammate hears it
    const four = await Promise.all(['V1', 'V2', 'V3', 'V4', 'V5', 'V6'].map(n => joinVoice(n)));
    const me = four[0], mates = four.filter(c => c !== me && c.team === me.team), foes = four.filter(c => c.team !== me.team);
    assert.ok(mates.length && foes.length);
    me.ws.send(new Uint8Array(PACKET).fill(3)); me.ws.send(new Uint8Array(10));
    await sleep(300);
    for (const c of mates) assert.deepEqual(c.bin.map(b => [b.length, b.readUInt32LE(0)]), [[4 + PACKET, me.id]]);
    for (const c of [me, ...foes]) assert.equal(c.bin.length, 0);
    for (const c of four) c.ws.close();
    // malformed messages must not stop the server
    { const early = new WebSocket(`ws://localhost:${port}/ws`); await new Promise(r => early.on('open', r)); early.send(new Uint8Array(PACKET)); early.send(new Uint8Array(3)); await sleep(50); early.close(); }
    gun.ws.send('{"t":"f","yaw":{"valueOf":1,"toString":1}}'); gun.ws.send('null'); gun.ws.send('[]');
    const odd = await join({ toString: 1 }, 'frost');
    assert.ok(odd.got.find(m => m.t === 'welcome'), 'odd name accepted as default');
    // private fights: made over HTTP, joined by code, never part of matchmaking
    {
      const api = (p, o) => fetch(`http://localhost:${port}${p}`, o);
      const { lands } = await (await api('/fight/lands')).json();
      assert.ok(lands.some(l => l.id === 'ruins') && lands.some(l => l.id === 'palace'), 'every land, now that all are free');
      const make = body => api('/fight', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      assert.equal((await make({ n: 3, map: 'ruins' })).status, 400);
      assert.equal((await make({ n: '5', map: 'ruins' })).status, 400);
      { const big = await (await make({ n: 5, map: 'ruins' })).json(); assert.equal(big.n, 5, '5 vs 5'); }
      assert.equal((await make({ n: 1, map: 'palace' })).status, 200, 'a former store land works for fights');
      assert.equal((await api('/fight', { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{"n":1,"map":"ruins"}' })).status, 403);
      const f = await (await make({ n: 1, map: 'ruins' })).json();
      assert.ok(/^[a-z0-9]{10}$/.test(f.code) && f.land && f.players === 0);
      const joinFight = (name, code) => new Promise((res, rej) => {
        const ws = new WebSocket(`ws://localhost:${port}/ws`), got = [];
        ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name, lo: 'rifle', map: 'compound', fight: code })));
        ws.on('message', d => got.push(JSON.parse(d))); ws.on('error', rej);
        setTimeout(() => res({ ws, got }), 900);
      });
      const [p1, p2] = await Promise.all([joinFight('F1', f.code), joinFight('F2', f.code)]);
      for (const p of [p1, p2]) assert.equal(p.got.find(m => m.t === 'welcome').map, 'ruins', 'the fight decides the land');
      assert.equal(p1.got.filter(m => m.t === 's').at(-1).ps.length, 2, 'just the two of them');
      assert.equal(new Set([p1, p2].map(p => p.got.find(m => m.t === 'welcome').team)).size, 2, 'one on each side');
      assert.equal((await joinFight('F3', f.code)).got[0].why, 'full');
      assert.equal((await joinFight('F4', 'zzzzzzzzzz')).got[0].why, 'fight');
      assert.equal((await (await api('/fight/' + f.code)).json()).players, 2);
      const pub = await join('Pub', 'ruins');
      assert.ok(pub.got.filter(m => m.t === 's').at(-1).ps.length >= 6, 'a public join on the same land gets its own room with bots');
      p1.ws.close(); p2.ws.close(); pub.ws.close();
      console.log('ok  private fights over the server: make, join by code, full, expired, kept out of matchmaking');
    }
    assert.equal(await (await fetch(`http://localhost:${port}/healthz`)).text(), 'ok');
    for (const c of [c1, c2, ...extra, own, gun, odd]) c.ws.close();
    console.log('ok  server: join, snapshots, roster, status, static files, land choice, paid land and weapon checks, voice relay, bad messages');
  } finally {
    srv.kill();
    sb.close(); sb.closeAllConnections();
  }
}
// Generated cities: complete, small, credited, and nothing but invented shop names
for (const file of fs.readdirSync(new URL('../public/maps/', import.meta.url))) {
  const text = fs.readFileSync(new URL('../public/maps/' + file, import.meta.url)), c = JSON.parse(text);
  assert.ok(zlib.gzipSync(text).length < 5 * 1024 * 1024, file + ': under 5 MB');
  assert.equal(c.source.attribution, '© OpenStreetMap contributors');
  assert.ok(c.buildings.length > 50 && c.roads.length > 20 && c.play > 0, file + ': has a city in it');
  for (const b of c.buildings) {
    assert.ok(b.p.length >= 6 && b.p.length % 2 === 0 && b.p.every(Number.isInteger) && b.h > (b.b || 0) && b.n >= 1 && [0, 1, 2, 3].includes(b.f), file + ': building');
    assert.ok(area(ring(b.p, c.unit)) > 0, file + ': outline direction');
  }
  const signs = readShopWords();
  for (const [cat, name] of c.shopNames) assert.ok(signs[cat].words.some(w => name.startsWith(w + ' ')), file + ': invented name ' + name);
  for (const [x, z, , w, cat, name] of c.shops) {
    assert.ok(w >= 20 && c.shopNames[name][0] === cat, file + ': shop');
    const d = Math.min(...c.buildings.map(b => ring(b.p, 1)).flatMap(p => p.map((a, i) => wallDist(x, z, a, p[(i + 1) % p.length]))));
    assert.ok(d < 2, file + ': shop stands on a wall');
  }
  console.log(`ok  city ${file}: ${c.buildings.length} buildings, ${c.shops.length} shops, ${c.roads.length} roads`);
}
// The fighting area of each real city: walls where the buildings are, open and connected, fair spawns, bots meet
for (const { id } of REAL) {
  assert.ok(!isReady(id) || getMap(id).city); assert.ok(MAP_LIST.some(m => m.id === id && m.real));
  if (!isReady(id)) assert.equal(getMap(id).spawns.red.length, 0, 'only a plan before it is loaded');
  const data = JSON.parse(fs.readFileSync(new URL('../public/maps/' + id + '.json', import.meta.url))), map = addCity(data), H = map.size[0], flat = [...map.boxes];
  assert.ok(isReady(id) && getMap(id) === map);
  // the cells give the same answers as testing every box
  const { points, main } = map.nav;
  for (let i = 0; i < 3000; i++) {
    const p = points[i % points.length], o = [p[0] + Math.sin(i) * 1.5, (i % 7) * 0.5 + 0.1, p[1] + Math.cos(i * 1.7) * 1.5], a = i * 0.77, e = Math.sin(i * 0.31) * 0.5, d = [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)];
    assert.ok(Math.abs(rayMap(o, d, flat, 200) - rayMap(o, d, map.boxes, 200)) < 1e-6); assert.equal(!!hits(...o, 1.75, flat), !!hits(...o, 1.75, map.boxes));
  }
  for (const d of [[0, 0, -1], [1, 0, 0], [0, -1, 0]]) assert.ok(Math.abs(rayMap([0.5, 1, 0.5], d, flat) - rayMap([0.5, 1, 0.5], d, map.boxes)) < 1e-6, 'straight rays');
  // collision follows the drawn outlines
  const inside = (x, z, p) => { let r = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > z) !== (p[j][1] > z) && x < (p[j][0] - p[i][0]) * (z - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) r = !r; return r; };
  const outlines = data.buildings.filter(b => !b.b).map(b => ({ p: ring(b.p, data.unit), o: (b.o || []).map(h => ring(h, data.unit)) })), near = (x, z) => outlines.some(({ p, o }) => [p, ...o].some(r => r.some((a, i) => wallDist(x, z, a, r[(i + 1) % r.length]) < 0.45)));
  let n = 0;
  for (let x = -H + 1; x < H - 1; x += 1.7) for (let z = -H + 1; z < H - 1; z += 1.7) {
    const drawn = outlines.some(({ p, o }) => inside(x, z, p) && !o.some(h => inside(x, z, h))), solid = map.boxes.some(b => b.kind === 'building' && !b.min[1] && x > b.min[0] && x < b.max[0] && z > b.min[2] && z < b.max[2]);
    if (drawn !== solid && !near(x, z)) n++;
  }
  assert.equal(n, 0, id + ': walls are where the buildings are');
  // nobody gets out
  for (let a = 0; a < 360; a += 1) { const t = rayMap([points[main[0]][0], 1, points[main[0]][1]], [Math.cos(a), 0, Math.sin(a)], map.boxes, 400); assert.ok(t < H * 3, id + ': closed at ' + a); }
  assert.ok(points.every(([x, z]) => Math.abs(x) < H && Math.abs(z) < H));
  assert.ok(main.length > points.length * 0.9, id + ': floor is connected');
  for (const t of ['red', 'blue']) {
    assert.ok(map.spawns[t].length >= 7);
    for (const [x, z, yaw] of map.spawns[t]) { assert.ok(!hits(x, 0, z, PHYS.h, map.boxes), id + ': spawn is open'); assert.ok(Math.cos(yaw - Math.atan2(x, z)) > 0.9, 'faces the middle'); }
  }
  for (const a of map.spawns.red) for (const b of map.spawns.blue) { const d = [b[0] - a[0], 0, b[1] - a[1]], L = Math.hypot(...d); assert.ok(rayMap([a[0], 1.6, a[1]], d.map(v => v / L), map.boxes, L) < L - 0.2, id + ': spawns cannot see each other'); }
  const room = new Room({ minPlayers: 12, map: id, killLimit: 999 }), realNow = performance.now.bind(performance);
  room.addPlayer('Watcher', 'rifle', () => {});
  const W = room.players.get(1);
  let fake = realNow(), slow = 0, legs = 0;
  const from = new Map();
  performance.now = () => fake;
  for (let i = 0; i < 30 * 240; i++) {
    fake += 1000 / 30; room.update(1 / 30); W.prot = 99; W.hp = 100;
    if (i % 60) continue;
    for (const p of room.players.values()) { const tag = p.alive && !p.ai?.target ? p.sp : -1, f = from.get(p.id); if (p.bot && f && tag >= 0 && f.tag === tag) { legs++; if (Math.hypot(p.x - f.x, p.z - f.z) < 1) slow++; } from.set(p.id, { x: p.x, z: p.z, tag }); }
  }
  performance.now = realNow;
  const { red, blue } = room.score;
  assert.ok(red + blue > 15, id + ': the teams meet'); assert.ok(slow < legs * 0.15, id + ': bots are not stuck');
  console.log(`ok  city ${id}: ${map.boxes.length} boxes, ${red + blue} bot kills in 4 simulated minutes (red ${red} / blue ${blue}), stuck ${slow}/${legs}`);
}
{ const m = randomMap(); assert.ok(MAP_IDS.includes(m) || REAL.some(c => c.id === m)); };
function readShopWords() { return JSON.parse(fs.readFileSync(new URL('../tools/osm/shops.json', import.meta.url))).categories; }
function wallDist(x, z, a, b) { const dx = b[0] - a[0], dz = b[1] - a[1], k = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(x - a[0] - dx * k, z - a[1] - dz * k); }

// Battle voices: every file is there and every line is inside its file
{
  const { VOICES, LINES } = await import('../public/voicelines.js'), { clampVolume } = await import('../public/battle.js');
  const bytes = VOICES.map(v => fs.statSync(new URL('../public/' + v.file, import.meta.url)).size);
  assert.ok(bytes.reduce((a, b) => a + b) < 2.2e6, 'voices stay a small download');
  for (const kind of ['reload', 'frag', 'grenade', 'contact', 'kill', 'mandown', 'start', 'order', 'hurt', 'death']) VOICES.forEach((v, i) => assert.ok(v.extra || LINES[kind].some(l => l[0] === i), v.file + ': ' + kind));
  for (const kind of ['radio', 'radiokill', 'radiolost', 'far']) assert.ok(LINES[kind].length >= 2, kind);
  for (const kind in LINES) for (const [v, at, len] of LINES[kind]) assert.ok(len > 0.2 && len < (kind === 'start' || kind.startsWith('radio') ? 5 : 3.3) && at >= 0 && at + len < bytes[v] * 8 / 48000 + 0.05, kind + ' is inside ' + VOICES[v].file);   // 48 kbit/s
  assert.deepEqual([null, '', 'x', '0', '0.35', 7, -1].map(clampVolume), [0.7, 0.7, 0.7, 0, 0.35, 1, 0]);
  console.log('ok  battle voices: ' + VOICES.length + ' files, ' + Object.values(LINES).flat().length + ' lines, ' + Math.round(bytes.reduce((a, b) => a + b) / 1024) + ' KB');
}

// 10) Velos City: the world, its stairs, the mission files, and the open-world server (parties, co-op, progress)
{
  const W = await import('../public/shared/velos/world.js');
  const MS = await import('../public/shared/velos/missions.js');
  const { loadMissions } = await import('../server/velos.js');
  // every chunk builds quickly, every district is there, and the city is bigger than 2 km each way
  const t0 = performance.now(), seen = new Set();
  let landRows = 0, ups = { stairs: [], lift: 0 };
  for (let cz = 0; cz < W.WORLD.n; cz++) {
    let land = false;
    for (let cx = 0; cx < W.WORLD.n; cx++) {
      const c = W.chunkData(cx, cz); seen.add(c.district); land ||= c.district !== 'sea';
      for (const b of c.buildings) if (b.up === 'stairs') ups.stairs.push({ ...b, d: c.district }); else if (b.up === 'lift') ups.lift++;
      for (const b of c.boxes) assert.ok(b.min.every((v, i) => v <= b.max[i]), 'boxes are not inside out');
    }
    landRows += land;
  }
  const ms = performance.now() - t0;
  assert.deepEqual([...seen].sort(), ['downtown', 'harbor', 'industrial', 'mountains', 'sea', 'slums']);
  assert.ok(landRows * W.WORLD.chunk >= 2000 && W.WORLD.n * W.WORLD.chunk >= 2000, 'at least 2 km by 2 km of land');
  assert.ok(ms < 3000, 'the whole city builds in under 3 s (took ' + ms.toFixed(0) + ' ms)');
  // the same seed gives the same city
  assert.equal(W.hash(3, 4, 5), W.hash(3, 4, 5));
  // walls stop bullets; the mountains are solid ground
  assert.ok(W.rayWorld([0, 1.6, 0], [1, 0, 0], 300) < 80, 'a ray down a downtown street meets a building');
  assert.ok(W.rayWorld([80, W.heightAt(80, -800) + 1, -800], [0, 0, -1], 400) < 400, 'a level ray into the hills meets the ground');
  // outside stairs really take you to the roof: walk a body around the lane until it stands on top
  const climb = b => {
    const p = { x: b.x0 - 0.3, y: 0, z: b.z1 + 0.75, vx: 0, vy: 0, vz: 0, ground: true, cr: 0 };
    const lane = [[b.x1 + 0.75, b.z1 + 0.75], [b.x1 + 0.75, b.z0 - 0.75], [b.x0 - 0.75, b.z0 - 0.75], [b.x0 - 0.75, b.z1 + 0.75]];
    let k = 0;
    for (let i = 0; i < 60 * 90; i++) {
      const top = p.y >= b.h - 0.45, [gx, gz] = top ? [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2] : lane[k % 4];
      const dx = gx - p.x, dz = gz - p.z, d = Math.hypot(dx, dz);
      if (!top && d < 0.4) { k++; continue; }
      if (top && d < 1) break;
      W.moveBody(p, dx / d, dz / d, 4, 1 / 60);
    }
    return p.y;
  };
  const pick = d => ups.stairs.filter(b => b.d === d).slice(0, 3);
  for (const b of [...pick('slums'), ...pick('industrial'), ...pick('harbor'), ...pick('downtown')]) {
    const y = climb(b);
    assert.ok(Math.abs(y - b.h) < 0.3, `${b.d} building at ${b.x0.toFixed(0)},${b.z0.toFixed(0)}: the stairs reach the ${b.h} m roof (got to ${y.toFixed(1)} m)`);
  }
  // lifts: both ends stand on something
  const door = W.chunkAt(39, -39).doors.find(d => d.to.y > 100);
  assert.ok(door && Math.abs(W.topAt(door.to.x, door.to.z, 1e4, 12) - door.to.y) < 0.01, 'the tower lift lands on the roof');
  // the mission files: all load, the story runs from chapter 1 to the end, every point is near open ground
  const { missions, problems } = loadMissions((await import('node:url')).fileURLToPath(new URL('../missions', import.meta.url)));
  assert.deepEqual(problems, [], 'mission files load without problems');
  const byId = new Map(missions.map(m => [m.id, m])), pre = MS.prerequisites(missions);
  let chain = missions.find(m => m.story && !pre.get(m.id).length), steps = 0;
  for (const done = {}; chain; chain = byId.get(chain.next)) { assert.ok(MS.available(chain, done, pre), chain.id + ' opens in order'); done[chain.id] = 1; steps++; }
  assert.ok(steps >= 5, 'a story of at least five missions');
  for (const m of missions) {
    const pts = [m.start, ...m.objectives.flatMap(o => [o.target, o.item]), ...m.enemies.map(e => e.spawn)].filter(Boolean);
    for (const q of pts) { const s = W.freeSpot(q.x, q.z, q.roof); assert.ok(Math.hypot(s.x - q.x, s.z - q.z) < 6, `${m.id}: ${q.x},${q.z} is open ground${q.roof ? ' (roof)' : ''}`); }
  }
  // the rules for a mission file catch mistakes
  const bad = MS.cleanMission({ id: 'Bad Id', title: '', briefing: 'x', start: { x: 0, z: 9999 }, objectives: [{ type: 'eliminate', text: 'x', group: 'nobody' }], enemies: [{ group: 'a', spawn: { x: 0, z: 0 }, trigger: 3 }] });
  assert.ok(bad.errors.length >= 5, 'bad files are refused with reasons: ' + bad.errors.join(' | '));
  assert.deepEqual(MS.totals({ velos_01_arrival: 1, velos_02_lowtown: 1 }, byId), { money: 1150, xp: 280, level: 2 });
  console.log(`ok  velos city: ${W.WORLD.n ** 2} chunks in ${ms.toFixed(0)} ms, ${ups.stairs.length} buildings with outside stairs, ${ups.lift} with lifts, ${missions.length} missions`);

  // the open-world server
  const port = 3997, data = fs.mkdtempSync((await import('node:os')).tmpdir() + '/velos-');
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), VELOS_DATA: data, SUPABASE_URL: '', SUPABASE_KEY: '' }, stdio: 'pipe' });
  try {
    await sleep(800);
    const list = await new Promise(res => http.get(`http://localhost:${port}/velos/missions`, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res(JSON.parse(b))); }));
    assert.equal(list.missions.length, missions.length, 'the server hands out the missions');
    const hello = (key, done = []) => new Promise((res, rej) => {
      const c = { ws: new WebSocket(`ws://localhost:${port}/velos/ws`), got: [] };
      c.ws.on('open', () => c.ws.send(JSON.stringify({ t: 'hello', key, name: key.slice(0, 6), done })));
      c.ws.on('message', d => c.got.push(JSON.parse(d)));
      c.ws.on('error', rej);
      c.send = m => c.ws.send(JSON.stringify(m));
      c.last = t => c.got.filter(m => m.t === t).pop();
      setTimeout(() => res(c), 400);
    });
    // offline claims: a mission that is not open yet is refused, the first one is kept
    const a = await hello('AlphaKeyAlphaKey01', ['velos_02_lowtown', 'velos_01_arrival']);
    assert.deepEqual(Object.keys(a.last('prog').done).sort(), ['velos_01_arrival', 'velos_02_lowtown'], 'claims are kept in story order');
    const c = await hello('CharlieKeyCharlie1', ['velos_03_ironworks', 'coop_harbor_heist']);
    assert.deepEqual(Object.keys(c.last('prog').done), [], 'claims out of order and co-op claims are refused');
    const b = await hello('BravoKeyBravoKey01');
    const ida = a.last('welcome').id, idb = b.last('welcome').id;
    // positions: you see who is near; a long jump to nowhere is sent back
    for (const [x, q] of [[400, a], [404, b], [-900, c]]) q.send({ t: 'p', x, y: 0, z: 730, yaw: 0, pitch: 0, sp: 0, hp: 100 });
    await sleep(300);
    assert.ok(a.got.some(m => m.t === 'who' && m.id === idb) && !a.got.some(m => m.t === 'who' && m.name === 'Charli'), 'near players are seen, far ones are not');
    b.send({ t: 'p', x: 404, y: 0, z: 300, yaw: 0, pitch: 0, sp: 0, hp: 100 });
    await sleep(150);
    assert.ok(b.last('tp') && b.last('tp').z === 730, 'a jump across the city is undone');
    // party: invite, join, the leader's briefing reaches the member, both get ready, the co-op mission starts
    a.send({ t: 'pi', id: idb }); await sleep(150);
    assert.equal(b.last('inv')?.from, ida);
    b.send({ t: 'pa', party: b.last('inv').party }); await sleep(150);
    assert.equal(a.last('party').members.length, 2, 'two in the party');
    a.send({ t: 'ms', m: 'coop_harbor_heist' }); await sleep(150);
    assert.ok(!a.got.some(m => m.t === 'mgo'), 'no start before everyone is ready');
    a.send({ t: 'mb', m: 'coop_harbor_heist' }); await sleep(150);
    assert.equal(b.last('party').brief?.m, 'coop_harbor_heist', 'the member sees the briefing');
    b.send({ t: 'mr', on: true }); await sleep(100);
    a.send({ t: 'ms', m: 'coop_harbor_heist' }); await sleep(150);
    assert.ok(a.last('mgo') && b.last('mgo') && a.last('mgo').host === ida, 'the co-op mission starts for both, the leader hosts');
    // relays inside the session: enemies to the member, the member's hits to the host, the host's damage to the member
    a.send({ t: 'es', e: [[1, 440, 0, 790, 0, 100, 1, 0, 0, 'rifle', 'yard_guards']], fx: [] });
    b.send({ t: 'eh', e: 1, d: 999 });
    a.send({ t: 'pd', to: idb, d: 12, from: 1 });
    c.send({ t: 'eh', e: 1, d: 50 });   // not in the session: ignored
    await sleep(150);
    assert.equal(b.last('es')?.e[0][0], 1);
    assert.deepEqual(a.got.filter(m => m.t === 'eh').map(m => [m.d, m.by]), [[120, idb]], 'hits are capped and only come from the party');
    assert.equal(b.last('pd')?.d, 12);
    // finishing in a few seconds does not count
    a.send({ t: 'md', m: 'coop_harbor_heist' }); await sleep(150);
    assert.ok(a.last('mx') && b.last('mx') && !a.got.some(m => m.t === 'mw'), 'a too-quick finish is refused');
    // progress lives on disk under a hash of the key, never the key itself
    await sleep(700);
    const files = fs.readdirSync(data);
    assert.ok(files.length >= 1 && files.every(f => /^k_[0-9a-f]{32}\.json$/.test(f)), 'progress files are named by hash');
    assert.ok(!files.some(f => fs.readFileSync(data + '/' + f, 'utf8').includes('AlphaKey')), 'the key is not stored');
    for (const q of [a, b, c]) q.ws.close();
    console.log('ok  velos server: missions over HTTP, offline claims, nearby players, jump check, party, co-op relays, progress files');
  } finally {
    srv.kill();
    fs.rmSync(data, { recursive: true, force: true });
  }
}

// 11) Bomb Hunt: match plan, bot paths, a simulated bot match, and a person taking a bot's place
{
  const B = await import('../public/shared/bombhunt.js');
  const N = await import('../server/bombhunt/nav.js');
  const { Match } = await import('../server/bombhunt/room.js');
  const { advance } = await import('../server/bombhunt/clock.js');
  const plan = B.planMatch(4242, s => N.reachable(s));
  assert.equal(new Set(plan.frags.map(f => f.id)).size, B.BH.frags, 'five different fragment spots');
  assert.ok(Object.values(B.BASES).every(b => Math.hypot(b.x - plan.bomb.x, b.z - plan.bomb.z) > 300), 'the bomb is far from both bases');
  for (const f of plan.frags) assert.ok(N.plan({ x: B.BASES.red.x, y: 0, z: B.BASES.red.z }, f), `a bot can walk to the ${f.kind} in ${f.sec}`);
  const got = [];
  const m = new Match({ id: 't', solo: true, diff: 'normal', time: 180, log: () => {} });
  const h = m.addHuman({ name: 'Tester' }, x => got.push(x));
  for (let i = 0; i < 30 * 120; i++) { advance(1 / 30); m.update(1 / 30); }
  assert.equal(m.phase, 'play');
  assert.equal(m.players.size, 8, 'bots fill both teams');
  assert.ok(m.bots().some(b => Math.hypot(b.x - B.BASES[b.team].x, b.z - B.BASES[b.team].z) > 100), 'bots leave their bases');
  assert.ok(got.some(x => x.t === 's') && got.some(x => x.t === 'start'), 'the person gets the start and snapshots');
  const h2 = m.addHuman({ name: 'Late' }, () => {});
  assert.equal(m.players.size, 8, 'a late person takes a bot\'s place');
  m.removeHuman(h2);
  assert.equal(m.players.size, 8, 'a bot takes the place back');
  for (let i = 0; i < 30 * 70; i++) { advance(1 / 30); m.update(1 / 30); }
  assert.ok(got.some(x => x.t === 'end'), 'the bomb goes off when time runs out');
  assert.ok(m.players.has(h));
  console.log(`ok  bomb hunt: plan, bot paths, simulated match, hand-over, result (${got.find(x => x.t === 'end').win})`);
}

console.log('all smoke tests passed');
