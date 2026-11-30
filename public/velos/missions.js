// Runs Velos City missions in the browser: yellow start markers, objectives, items and enemies.
// Solo, everything runs here. In a party the leader's browser is the "host": it moves the enemies, decides hits and
// objective progress, and sends them to the others through the server; the others draw what the host sends and
// report their own hits on enemies back to the host.
import * as THREE from 'three';
import { freeSpot, rayWorld, moveBody, heightAt } from '../shared/velos/world.js';
import { available, prerequisites } from '../shared/velos/missions.js';
import { hitbox, dirFrom, PHYS } from '../shared/physics.js';
import { WEAPONS, damageAt } from '../shared/weapons.js';

// ENEMY_DMG: enemies hit for a third of what the same gun does in a match, so a fight lasts long enough to take cover
const SEND_HZ = 10, SEE = 75, ENEMY_DMG = 0.35;

export function createMissions(ctx) {
  const { scene } = ctx;
  let list = [], byId = new Map(), pre = new Map(), done = {};
  let run = null;   // { def, i, host, members, enemies: Map, spawns: [], t0, objT, outside, item, sendT, lastMo }
  const markers = new Map();   // mission id -> marker group

  /* ---------------- visuals ---------------- */
  const glow = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, fog: false, blending: THREE.AdditiveBlending });
  const MAT = { beam: glow(0xffd21f, 0.28), ring: glow(0xffd21f, 0.85), obj: glow(0xffe14d, 0.22), item: new THREE.MeshLambertMaterial({ color: 0x5dff8a, emissive: 0x1f8a3a }), ibeam: glow(0x5dff8a, 0.25), zone: glow(0xffe14d, 0.12) };
  function column(r, h, mat) { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 24, 1, true), mat); m.position.y = h / 2; m.renderOrder = 2; return m; }
  function ring(r, mat) { const m = new THREE.Mesh(new THREE.RingGeometry(r - 0.25, r, 32), mat); m.rotation.x = -Math.PI / 2; m.position.y = 0.06; m.renderOrder = 2; return m; }
  function startMarker(def) {
    const g = new THREE.Group(), s = freeSpot(def.start.x, def.start.z);
    g.add(column(def.start.radius * 0.5, 7, MAT.beam), ring(def.start.radius, MAT.ring));
    g.position.set(s.x, s.y, s.z);
    g.userData.spot = s;
    return g;
  }
  let target = null, item = null, zone = null;
  function setTarget(p, r = 3) {
    if (target) { scene.remove(target); target = null; }
    if (!p) return;
    target = new THREE.Group(); target.add(column(Math.min(r, 4) * 0.4, 30, MAT.obj));
    target.position.set(p.x, p.y, p.z); scene.add(target);
  }
  function setZone(p, r) {
    if (zone) { scene.remove(zone); zone = null; }
    if (!p) return;
    zone = new THREE.Group(); zone.add(ring(r, MAT.ring), column(r, 2.5, MAT.zone)); zone.position.set(p.x, p.y, p.z); scene.add(zone);
  }
  function setItem(it) {
    if (item) { scene.remove(item); item = null; }
    if (!it) return;
    item = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.45, 0.45), MAT.item); box.position.y = 0.8; item.add(box, column(0.3, 25, MAT.ibeam));
    item.position.set(it.x, it.y, it.z); item.userData.box = box; scene.add(item);
  }
  const tag = (() => {   // the red arrow over an enemy you have to kill
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d');
    g.fillStyle = '#ff3b30'; g.strokeStyle = '#300'; g.lineWidth = 4; g.beginPath(); g.moveTo(12, 14); g.lineTo(52, 14); g.lineTo(32, 50); g.closePath(); g.fill(); g.stroke();
    return new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false, fog: false });
  })();

  /* ---------------- enemies ---------------- */
  let eseq = 1;
  function addEnemy(o) {
    const e = { id: o.id ?? eseq++, group: o.group, x: o.x, y: o.y, z: o.z, vx: 0, vy: 0, vz: 0, ground: true, cr: 0, yaw: o.yaw ?? Math.random() * 6.28, pitch: 0, hp: o.hp, max: o.hp, alive: true,
      w: o.weapon, W: WEAPONS[o.weapon] || WEAPONS.rifle, acc: o.accuracy ?? 0.35, behavior: o.behavior || 'guard', boss: !!o.boss, name: o.name || '', home: { x: o.x, z: o.z },
      state: o.behavior === 'assault' ? 'hunt' : 'idle', react: 0, next: 0, burst: 0, strafe: 1, strafeT: 0, seeT: 0, see: null, lastSeen: null, stuck: 0, deadT: 0, sp: 0,
      tx: o.x, ty: o.y, tz: o.z, tyaw: 0 };
    e.model = ctx.enemyModel(e.w, e.boss);
    e.model.position.set(e.x, e.y, e.z);
    const t = new THREE.Sprite(tag); t.scale.set(0.5, 0.5, 1); t.position.y = 2.35; t.visible = false; e.model.add(t); e.tag = t;
    if (e.boss && e.name) { const n = ctx.nameTag(e.name, '#ff6b5e'); n.position.y = 2.75; e.model.add(n); }
    scene.add(e.model);
    run.enemies.set(e.id, e);
    return e;
  }
  function dropEnemies() { if (run) for (const e of run.enemies.values()) { scene.remove(e.model); ctx.freeModel(e.model); } }
  function spawnGroup(sp) {
    const base = sp.spawn.y !== undefined ? { x: sp.spawn.x, y: sp.spawn.y, z: sp.spawn.z } : freeSpot(sp.spawn.x, sp.spawn.z, sp.spawn.roof);
    for (let k = 0; k < sp.count; k++) {
      const a = Math.random() * Math.PI * 2, r = sp.count > 1 ? Math.sqrt(Math.random()) * sp.spread : 0;
      let s = r ? freeSpot(base.x + Math.cos(a) * r, base.z + Math.sin(a) * r, sp.spawn.roof) : base;
      if (sp.spawn.roof && s.y < base.y - 1) s = freeSpot(base.x + Math.cos(a) * 1.2, base.z + Math.sin(a) * 1.2, true);
      addEnemy({ ...sp, x: s.x, y: s.y, z: s.z, hp: sp.hp });
    }
  }
  const targets = () => [{ id: ctx.myId(), x: ctx.me.x, y: ctx.me.y, z: ctx.me.z, alive: ctx.me.alive, cr: ctx.me.cr, moving: Math.hypot(ctx.me.vx, ctx.me.vz) > 2, local: true },
    ...ctx.members(run.members).map(m => ({ ...m, local: false }))];
  const eyeOf = e => [e.x, e.y + 1.55, e.z];
  function canSee(e, t) {
    const o = eyeOf(e), dx = t.x - o[0], dy = t.y + 1.3 - o[1], dz = t.z - o[2], d = Math.hypot(dx, dy, dz);
    if (d > SEE * (e.state === 'idle' ? 0.75 : 1.2)) return false;
    return rayWorld(o, [dx / d, dy / d, dz / d], d) >= d - 0.6;
  }
  function alert(x, z, r) { if (run) for (const e of run.enemies.values()) if (e.alive && e.state === 'idle' && Math.hypot(e.x - x, e.z - z) < r) { e.state = 'hunt'; e.lastSeen = { x, z }; } }

  // The host moves and shoots with each enemy.
  function think(e, dt, t, ts, fx) {
    if (!e.alive) return;
    // look for someone every quarter second
    e.seeT -= dt;
    if (e.seeT <= 0) {
      e.seeT = 0.2 + Math.random() * 0.1;
      let best = null, bd = Infinity;
      for (const p of ts) { if (!p.alive) continue; const d = Math.hypot(p.x - e.x, p.z - e.z); if (d < bd && canSee(e, p)) { bd = d; best = p; } }
      if (best && !e.see) e.react = t + (e.state === 'idle' ? 0.7 : 0.35) + Math.random() * 0.35;
      e.see = best;
      if (best) { e.state = 'fight'; e.lastSeen = { x: best.x, z: best.z }; alert(e.x, e.z, 30); }
    }
    const tg = e.see && ts.find(p => p.id === e.see.id && p.alive);
    let ix = 0, iz = 0, speed = 0;
    if (tg) {
      const dx = tg.x - e.x, dz = tg.z - e.z, d = Math.hypot(dx, dz) || 1;
      e.yaw = Math.atan2(-dx, -dz);
      e.pitch = Math.atan2(tg.y + 1.2 - (e.y + 1.5), d);
      const far = e.behavior === 'assault' ? 16 : 26, close = 8;
      e.strafeT -= dt;
      if (e.strafeT <= 0) { e.strafeT = 1 + Math.random() * 2; e.strafe = Math.random() < 0.5 ? -1 : 1; }
      if (d > far) { ix = dx / d; iz = dz / d; speed = 3.4; }
      else if (d < close) { ix = -dx / d; iz = -dz / d; speed = 2.6; }
      else { ix = -dz / d * e.strafe; iz = dx / d * e.strafe; speed = 1.8; }
      if (t > e.react && t > e.next) {   // shoot
        const W = e.W;
        e.burst = e.burst > 0 ? e.burst - 1 : 1 + Math.floor(Math.random() * 3);
        e.next = t + Math.max(0.3, W.rate * 2.5) + (e.burst === 0 ? 1 + Math.random() * 0.8 : 0);
        const dist = Math.hypot(dx, dz, tg.y - e.y);
        const chance = Math.min(0.85, e.acc * 0.8 * Math.max(0.1, 1 - dist / 90) * (tg.moving ? 0.6 : 1) * (tg.cr ? 0.7 : 1) + 0.02);
        const hit = Math.random() < chance;
        const aim = hit ? [tg.x, tg.y + 1.2, tg.z] : [tg.x + (Math.random() - 0.5) * 3, tg.y + 0.4 + Math.random() * 2, tg.z + (Math.random() - 0.5) * 3];
        fx.push([e.id, ...aim.map(v => Math.round(v * 10) / 10)]);
        ctx.enemyShot(e, aim);
        if (hit) {
          const dmg = Math.round(damageAt(W, dist, Math.random() < 0.08) * (W.pellets ? W.pellets * 0.6 : 1) * ENEMY_DMG * (e.boss ? 1.3 : 1));
          if (tg.local) ctx.hurtMe(dmg, e); else ctx.net.send({ t: 'pd', to: tg.id, d: dmg, from: e.id });
        }
      }
    } else if (e.state !== 'idle' && (e.lastSeen || e.behavior === 'assault')) {
      // go where someone was last seen, or for an assault, at the nearest player
      let goal = e.lastSeen;
      if (e.behavior === 'assault') { let bd = Infinity; for (const p of ts) if (p.alive) { const d = Math.hypot(p.x - e.x, p.z - e.z); if (d < bd) { bd = d; goal = p; } } }
      if (goal) {
        const dx = goal.x - e.x, dz = goal.z - e.z, d = Math.hypot(dx, dz);
        if (d > 2) { ix = dx / d; iz = dz / d; speed = e.behavior === 'assault' ? 4.6 : 3.4; e.yaw = Math.atan2(-dx, -dz); } else if (e.behavior !== 'assault') e.lastSeen = null;
      }
    } else if (e.behavior === 'patrol') {
      const a = t * 0.15 + e.id, gx = e.home.x + Math.cos(a) * 8, gz = e.home.z + Math.sin(a) * 8, dx = gx - e.x, dz = gz - e.z, d = Math.hypot(dx, dz);
      if (d > 1) { ix = dx / d; iz = dz / d; speed = 1.6; e.yaw = Math.atan2(-dx, -dz); }
    }
    // walk; when blocked, slide sideways for a moment
    if (e.stuck > 0) { e.stuck -= dt; const s = ix; ix = -iz * e.strafe; iz = s * e.strafe; }
    const ox = e.x, oz = e.z;
    moveBody(e, ix, iz, speed, dt);
    e.sp = Math.hypot(e.x - ox, e.z - oz) / Math.max(dt, 1e-3);
    if (speed > 1 && e.sp < speed * 0.25 && e.stuck <= 0) { e.stuck = 0.8; e.strafe = -e.strafe; }
    if (e.y < -3) e.hp = 0;
  }

  // a hit on an enemy (from this browser, or from a party member through the host)
  function damage(e, d, by) {
    if (!run || !e.alive) return;
    if (!run.host) { ctx.net.send({ t: 'eh', e: e.id, d }); return; }
    e.hp -= d;
    if (e.state === 'idle') { e.state = 'hunt'; e.lastSeen = by ? { x: by.x, z: by.z } : { x: ctx.me.x, z: ctx.me.z }; }
    if (e.hp <= 0) kill(e);
  }
  function kill(e) {
    e.alive = false; e.hp = 0; e.deadT = 0;
    if (run) run.kills++;
    ctx.enemyDown(e);
  }

  /* ---------------- objectives ---------------- */
  function spot(p) { return p.y !== undefined ? { x: p.x, y: p.y, z: p.z } : freeSpot(p.x, p.z, p.roof); }
  function begin(i) {
    run.i = i; run.objT = 0; run.outside = 0;
    const ob = run.def.objectives[i];
    setTarget(null); setZone(null); setItem(null);
    if (!ob) return;
    if (run.host) {
      for (const sp of run.def.enemies) if (sp.trigger === i) run.spawns.push({ at: run.clock + sp.delay, sp });
      ob.spot = ob.target ? spot(ob.target) : ob.item ? spot(ob.item) : null;
      if (ob.type === 'defend') run.left = ob.seconds;
    }
    show(ob);
    ctx.hud.objective(run.def.title, ob.text, '');
    if (i > 0) ctx.sfx('objective');
  }
  function show(ob) {
    if (!ob.spot && ob.target) ob.spot = spot(ob.target);
    if (!ob.spot && ob.item) ob.spot = spot(ob.item);
    if (ob.type === 'goto') setTarget(ob.spot, ob.radius);
    if (ob.type === 'defend') { setTarget(ob.spot, ob.radius); setZone(ob.spot, ob.radius); }
    if (ob.type === 'acquire') setItem(ob.spot);
  }
  const members = () => targets().filter(p => p.alive);
  const inside = (p, s, r, dy = 4) => Math.hypot(p.x - s.x, p.z - s.z) <= r && Math.abs(p.y - s.y) < dy;
  function groupLeft(ob) {
    const want = e => !ob.groups.length || ob.groups.includes(e.group);
    let n = 0;
    for (const e of run.enemies.values()) if (want(e) && e.alive) n++;
    const coming = run.spawns.filter(s => want(s.sp)).reduce((a, s) => a + s.sp.count, 0);
    return { n, coming };
  }
  // Host only: is the current objective finished? -> true, or a failure reason string
  function check(ob, dt) {
    const ps = members();
    if (ob.type === 'goto') return ob.all ? ps.length > 0 && ps.every(p => inside(p, ob.spot, ob.radius)) : ps.some(p => inside(p, ob.spot, ob.radius));
    if (ob.type === 'acquire') {
      if (ps.some(p => inside(p, ob.spot, 1.8, 2.5))) { ctx.hud.toast('Got it: ' + ob.item.name); return true; }
      return false;
    }
    if (ob.type === 'eliminate') { const { n, coming } = groupLeft(ob); run.extra = n + coming ? `${n + coming} left` : ''; return ob.count ? run.kills >= ob.count : n + coming === 0 && run.objT > 0.5; }
    if (ob.type === 'defend') {
      if (ps.some(p => inside(p, ob.spot, ob.radius, 8))) { run.outside = 0; run.left -= dt; }
      else { run.outside += dt; if (run.outside > ob.grace) return 'You left the position'; }
      run.extra = `Hold ${clock(Math.max(0, run.left))}` + (run.outside > 0.5 ? ` · get back! ${Math.ceil(ob.grace - run.outside)}` : '');
      return run.left <= 0;
    }
    return false;
  }
  function finish(ok, why) {
    const r = run;
    if (!r) return;
    if (r.host) {
      if (ok) {
        if (ctx.net.live && !r.offline) ctx.net.send({ t: 'md', m: r.def.id });
        else ctx.finishedOffline(r.def);
      } else ctx.net.send({ t: 'mx', why });
    } else if (!ok) ctx.net.send({ t: 'mx', why });   // a member gives up: only they leave the mission
    end();
    if (ok && (!ctx.net.live || r.offline)) return;   // the offline banner comes from finishedOffline
    if (!ok) ctx.hud.banner('MISSION FAILED', why || '', '#ff5a4a');
  }
  function end() {
    if (!run) return;
    dropEnemies();
    setTarget(null); setZone(null); setItem(null);
    run = null;
    ctx.hud.objective('', '', '');
    refreshMarkers();
  }

  function refreshMarkers() {
    for (const def of list) {
      const open = !done[def.id] || !def.story;
      const want = !run && open && available(def, done, pre);
      let m = markers.get(def.id);
      if (want && !m) { m = startMarker(def); markers.set(def.id, m); scene.add(m); }
      if (!want && m) { scene.remove(m); markers.delete(def.id); }
    }
  }

  /* ---------------- per frame ---------------- */
  function update(dt, t) {
    for (const m of markers.values()) m.children[0].rotation.y += dt;
    if (item) { item.userData.box.rotation.y += dt * 2; item.userData.box.position.y = 0.8 + Math.sin(t * 3) * 0.12; }
    if (!run) return;
    run.clock += dt;
    const ob = run.def.objectives[run.i];
    for (const e of run.enemies.values()) {
      e.tag.visible = e.alive && ob?.type === 'eliminate' && (!ob.groups.length || ob.groups.includes(e.group));
      if (!e.alive) { e.deadT += dt; if (e.deadT > 8 && e.model.parent) scene.remove(e.model); }
    }
    if (run.host) {
      // spawns that are due
      for (let k = run.spawns.length - 1; k >= 0; k--) if (run.spawns[k].at <= run.clock) { spawnGroup(run.spawns[k].sp); run.spawns.splice(k, 1); }
      const ts = targets(), fx = [];
      for (const e of run.enemies.values()) think(e, dt, t, ts, fx);
      for (const e of run.enemies.values()) { e.model.position.set(e.x, e.y, e.z); e.model.rotation.y = e.yaw; ctx.animate(e.model, dt, e.alive ? e.sp : 0, e.pitch, !e.alive); }
      run.fx.push(...fx);
      if (ob) {
        run.objT += dt;
        const r = check(ob, dt);
        if (typeof r === 'string') return finish(false, r);
        ctx.hud.objective(run.def.title, ob.text, run.extra || '');
        if (r === true) { run.extra = ''; begin(run.i + 1); if (run.i >= run.def.objectives.length) { sendState(true); return finish(true); } sendState(true); }
      }
      if (ts.every(p => !p.alive)) return finish(false, run.members.length > 1 ? 'Everyone is down' : 'You are down');
      if (run.def.timeLimit && run.clock > run.def.timeLimit) return finish(false, 'Out of time');
      run.sendT -= dt;
      if (run.sendT <= 0) { run.sendT = 1 / SEND_HZ; sendState(false); }
    } else {
      for (const e of run.enemies.values()) {
        const k = Math.min(1, dt * 10);
        e.x += (e.tx - e.x) * k; e.y += (e.ty - e.y) * k; e.z += (e.tz - e.z) * k;
        let dy = e.tyaw - e.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); e.yaw += dy * k;
        e.model.position.set(e.x, e.y, e.z); e.model.rotation.y = e.yaw;
        ctx.animate(e.model, dt, e.alive ? e.sp : 0, 0, !e.alive);
      }
      if (ob) ctx.hud.objective(run.def.title, ob.text, run.extra || '');
    }
  }
  function sendState(full) {
    if (!run || !ctx.net.live || run.offline || run.members.length < 2) { if (run) run.fx.length = 0; return; }
    const e = [];
    for (const x of run.enemies.values()) e.push([x.id, Math.round(x.x * 100) / 100, Math.round(x.y * 100) / 100, Math.round(x.z * 100) / 100, Math.round(x.yaw * 100) / 100, Math.max(0, Math.round(x.hp)), x.alive ? 1 : 0, Math.round(x.sp * 10) / 10, x.boss ? 1 : 0, x.w, x.group]);
    ctx.net.send({ t: 'es', e, fx: run.fx.splice(0) });
    if (full || run.objT - run.lastMo > 0.5) {
      run.lastMo = run.objT;
      const ob = run.def.objectives[run.i];
      ctx.net.send({ t: 'mo', i: run.i, x: run.extra || '', s: ob?.spot ? [ob.spot.x, ob.spot.y, ob.spot.z] : null });
    }
  }

  /* ---------------- starting and the network ---------------- */
  function start(def, { host = true, members = [], offline = false } = {}) {
    if (run) end();
    run = { def, i: -1, host, members, offline, enemies: new Map(), spawns: [], clock: 0, objT: 0, outside: 0, sendT: 0, lastMo: -1, fx: [], kills: 0, extra: '' };
    eseq = 1;
    for (const ob of def.objectives) delete ob.spot;
    refreshMarkers();
    ctx.hud.banner(def.title.toUpperCase(), def.chapter && def.story ? `Chapter ${def.chapter}` : 'Mission', '#ffd21f');
    begin(0);
    if (host) sendState(true);
  }
  function onNet(m) {
    if (m.t === 'eh' && run?.host) { const e = run.enemies.get(m.e); const by = ctx.members(run.members).find(p => p.id === m.by); if (e) damage(e, m.d, by); return; }
    if (m.t === 'es' && run && !run.host) {
      const seen = new Set();
      for (const [id, x, y, z, yaw, hp, alive, sp, boss, w, group] of m.e) {
        seen.add(id);
        let e = run.enemies.get(id);
        if (!e) e = addEnemy({ id, x, y, z, yaw, hp, weapon: w, boss: !!boss, group });
        if (e.alive && !alive) kill(e);
        Object.assign(e, { tx: x, ty: y, tz: z, tyaw: yaw, hp, sp });
      }
      for (const [id, ax, ay, az] of m.fx || []) { const e = run.enemies.get(id); if (e) ctx.enemyShot(e, [ax, ay, az]); }
      return;
    }
    if (m.t === 'mo' && run && !run.host) {
      const ob = run.def.objectives[m.i];
      if (m.i !== run.i) {
        run.i = m.i; setTarget(null); setZone(null); setItem(null);
        if (ob) { if (m.s) ob.spot = { x: m.s[0], y: m.s[1], z: m.s[2] }; show(ob); if (m.i > 0) ctx.sfx('objective'); }
      }
      run.extra = m.x || '';
    }
  }

  return {
    setList(l) { list = l; byId = new Map(l.map(m => [m.id, m])); pre = prerequisites(l); for (const m of markers.values()) scene.remove(m); markers.clear(); refreshMarkers(); },
    setDone(d) { done = d; refreshMarkers(); },
    get list() { return list; }, get done() { return done; }, get pre() { return pre; }, byId: id => byId.get(id),
    get run() { return run; },
    update, start, end, onNet, finish, damage, alert,
    // the mission start you are standing on, if any
    nearStart(p) {
      if (run) return null;
      for (const [id, m] of markers) { const s = m.userData.spot, def = byId.get(id); if (Math.hypot(p.x - s.x, p.z - s.z) < def.start.radius && Math.abs(p.y - s.y) < 3) return def; }
      return null;
    },
    // nearest enemy along a ray: { e, t, head }
    rayEnemies(o, d, maxT) {
      let best = null;
      if (run) for (const e of run.enemies.values()) {
        if (!e.alive || Math.hypot(e.x - o[0], e.z - o[2]) > maxT + 2) continue;
        const h = hitbox(o, d, { x: e.x, y: e.y, z: e.z, yaw: e.yaw, cr: 0 });
        if (h.t < maxT && (!best || h.t < best.t)) best = { e, t: h.t, head: h.head };
      }
      return best;
    },
    marks() {
      const out = [];
      if (!run) { for (const [id, m] of markers) { const s = m.userData.spot; out.push({ x: s.x, z: s.z, kind: 'mission', label: byId.get(id).title }); } return out; }
      const ob = run.def.objectives[run.i];
      if (ob?.spot) out.push({ x: ob.spot.x, z: ob.spot.z, kind: ob.type === 'acquire' ? 'item' : 'objective' });
      for (const e of run.enemies.values()) if (e.alive) out.push({ x: e.x, z: e.z, kind: 'enemy' });
      return out;
    },
    // where the GPS should point
    goal() { const ob = run?.def.objectives[run.i]; return ob?.spot ? { x: ob.spot.x, z: ob.spot.z } : null; },
  };
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
