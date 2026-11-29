// How the tanks, gunships and jets look and sound, and the mission props (weapon caches, the summit relay).
// Positions come from the server's snapshots; the driver's own vehicle from the driver's browser. Nothing here decides hits.
import * as THREE from 'three';
import { part, box, limb, cylG, ballG, boxG, mat, bake } from './models.js';
import { VEH } from './shared/vehicles.js';
import { CACHE, HOLD, SUMMIT } from './shared/himalaya.js';

const TEAM = { red: 0xc23b2a, blue: 0x2f6fd0 }, PAINT = { red: 0x6d6a52, blue: 0x7b8088 };
const lerpA = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;
const rnd = (a, b) => a + Math.random() * (b - a);

/* ---------------- models: nose toward -z, like a soldier with yaw 0 ---------------- */
function tankModel(team) {
  const g = new THREE.Group(), paint = mat(PAINT[team], 0.75, 0.25), dark = mat(0x1f201e, 0.85, 0.2), steel = mat(0x3a3c3a, 0.6, 0.5), mark = mat(TEAM[team], 0.7);
  const hull = new THREE.Group(); hull.name = 'hull'; g.add(hull);
  for (const s of [-1, 1]) {
    box(hull, 0.75, 0.95, 6.5, s * 1.45, 0.52, 0, dark, 0.25);
    for (let i = 0; i < 6; i++) part(hull, cylG(0.38, 0.38, 0.2, 14), steel, s * 1.62, 0.42, -2.5 + i * 1, 0, 0, Math.PI / 2);
    part(hull, cylG(0.3, 0.3, 0.22, 12), steel, s * 1.62, 0.75, -3.05, 0, 0, Math.PI / 2); part(hull, cylG(0.3, 0.3, 0.22, 12), steel, s * 1.62, 0.75, 3.05, 0, 0, Math.PI / 2);
    box(hull, 0.85, 0.08, 6.4, s * 1.45, 1.03, 0, paint);   // track guards
    box(hull, 0.06, 0.45, 5.6, s * 1.86, 0.78, -0.1, paint, 0.02);   // side skirts
    box(hull, 0.07, 0.2, 1.4, s * 1.9, 0.82, 1.2, mark);
  }
  box(hull, 2.3, 0.9, 6, 0, 0.95, 0, paint, 0.08);
  box(hull, 2.3, 0.5, 1.2, 0, 1.0, -3.0, paint, 0.06, -0.5);   // sloped glacis
  box(hull, 1.6, 0.25, 1.4, 0, 1.45, 2.4, steel, 0.05);          // engine deck grille
  const tur = new THREE.Group(); tur.name = 'turret'; tur.position.set(0, 1.4, 0.3); g.add(tur);
  box(tur, 2.5, 0.75, 3.1, 0, 0.38, 0.35, paint, 0.12); box(tur, 2.1, 0.6, 1.2, 0, 0.32, -1.5, paint, 0.1, 0.25);
  box(tur, 2.6, 0.5, 0.9, 0, 0.35, 2.1, steel, 0.08);            // bustle rack
  for (const s of [-1, 1]) { box(tur, 0.06, 0.3, 1.2, s * 1.27, 0.45, 0.4, mark); part(tur, cylG(0.07, 0.07, 0.5, 6), dark, s * 0.95, 0.5, -1.1, 0.3, 0, 0); }
  part(tur, cylG(0.32, 0.32, 0.15, 14), steel, 0.55, 0.83, 0.6); part(tur, cylG(0.04, 0.04, 0.9, 6), dark, 0.55, 1.1, 0.25, Math.PI / 2 - 0.1, 0, 0);   // hatch and its MG
  const gun = new THREE.Group(); gun.name = 'gun'; gun.position.set(0, 0.42, -1.7); gun.userData.keep = true; tur.add(gun);   // kept apart when the turret is merged, so it can lift
  box(gun, 0.7, 0.5, 0.6, 0, 0, 0, paint, 0.08);
  part(gun, cylG(0.11, 0.13, 4.4, 12), steel, 0, 0, -2.4, Math.PI / 2, 0, 0); part(gun, cylG(0.17, 0.17, 0.6, 12), steel, 0, 0, -2.6, Math.PI / 2, 0, 0); part(gun, cylG(0.13, 0.15, 0.25, 12), dark, 0, 0, -4.55, Math.PI / 2, 0, 0);
  bake(hull); bake(tur); bake(gun);
  return g;
}
function heliModel(team) {
  const g = new THREE.Group(), paint = mat(PAINT[team] - 0x080808, 0.7, 0.25), dark = mat(0x1d1e1d, 0.7, 0.3), glass = mat(0x24323c, 0.15, 0.4), mark = mat(TEAM[team], 0.7);
  const body = new THREE.Group(); body.name = 'body'; g.add(body);
  box(body, 1.3, 1.5, 4.6, 0, -0.1, -0.4, paint, 0.45);
  part(body, ballG(0.7, 1, 16), glass, 0, 0.25, -1.6).scale.set(0.85, 0.8, 1.6);   // tandem canopy
  part(body, ballG(0.65, 1, 14), paint, 0, -0.25, -2.6).scale.set(1, 0.85, 1.3);    // nose
  part(body, ballG(0.22, 1, 10), dark, 0, -0.95, -2.7); part(body, cylG(0.05, 0.05, 1.1, 8), dark, 0, -1.0, -3.2, Math.PI / 2, 0, 0);   // chin gun
  part(body, cylG(0.35, 0.18, 5.2, 12), paint, 0, 0.15, 4.2, Math.PI / 2, 0, 0);     // tail boom
  box(body, 0.12, 1.6, 1, 0, 0.8, 6.6, paint, 0.04, -0.3); box(body, 1.8, 0.08, 0.6, 0, 0.3, 6.1, paint, 0.03); box(body, 0.13, 0.6, 0.6, 0, 0.85, 6.55, mark, 0.03);
  box(body, 1.1, 0.5, 1.6, 0, 0.85, 0.2, paint, 0.2);                                // engines
  for (const s of [-1, 1]) {
    box(body, 1.4, 0.1, 0.7, s * 1.25, -0.2, 0, paint, 0.03);                        // stub wings
    part(body, cylG(0.22, 0.22, 1.4, 10), dark, s * 1.65, -0.45, 0, Math.PI / 2, 0, 0); // rocket pods
    part(body, cylG(0.22, 0.12, 0.2, 10), mat(0x8a8a86), s * 1.65, -0.45, -0.75, Math.PI / 2, 0, 0);
    limb(body, [s * 0.75, -1.65, -1.4], [s * 0.75, -1.65, 1.4], 0.06, dark); limb(body, [s * 0.6, -0.8, -0.8], [s * 0.75, -1.65, -0.9], 0.04, dark); limb(body, [s * 0.6, -0.8, 0.8], [s * 0.75, -1.65, 0.9], 0.04, dark);
    box(body, 0.05, 0.4, 1.2, s * 0.66, 0, 0.4, mark, 0.02);
  }
  bake(body);
  const rotor = new THREE.Group(); rotor.name = 'rotor'; rotor.position.set(0, 1.25, 0.1); g.add(rotor);
  for (let i = 0; i < 4; i++) { const b = part(rotor, boxG(0.32, 0.05, 6.4), dark, 0, 0, 0); b.rotation.y = i * Math.PI / 2; b.position.set(Math.sin(i * Math.PI / 2) * 3.2, 0, Math.cos(i * Math.PI / 2) * 3.2); }
  part(rotor, cylG(6.4, 6.4, 0.02, 32), new THREE.MeshBasicMaterial({ color: 0x222420, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide }));
  part(rotor, cylG(0.25, 0.25, 0.3, 10), dark);
  const tail = new THREE.Group(); tail.name = 'tail'; tail.position.set(0.18, 1.1, 6.8); g.add(tail);
  for (const a of [0, Math.PI / 2]) part(tail, boxG(0.04, 1.5, 0.16), dark, 0, 0, 0, a, 0, 0);
  return g;
}
function jetModel(team) {
  const g = new THREE.Group(), paint = mat(team === 'red' ? 0x7c7f74 : 0x8d949c, 0.55, 0.35), dark = mat(0x2a2c2e, 0.6, 0.3), glass = mat(0x2e4a5a, 0.1, 0.5), mark = mat(TEAM[team], 0.6);
  const body = new THREE.Group(); body.name = 'body'; g.add(body);
  part(body, cylG(0.85, 0.95, 9.5, 16), paint, 0, 0, 0.6, Math.PI / 2, 0, 0);
  part(body, cylG(0.05, 0.85, 3.4, 16), paint, 0, 0, -5.8, -Math.PI / 2, 0, 0);       // nose cone
  part(body, ballG(0.6, 1, 14), glass, 0, 0.55, -3.2).scale.set(0.9, 0.75, 2.2);       // canopy
  part(body, cylG(0.8, 0.65, 0.8, 16), dark, 0, 0, 5.7, Math.PI / 2, 0, 0);            // nozzle
  // delta wings: a flat triangle each side
  const wingG = s => {   // drawn for each side instead of mirrored, so the faces keep their front
    const pts = [[0, -3.4], [5.6, 2.6], [5.6, 3.6], [0, 4.2]].map(([a, b]) => new THREE.Vector2(a * s, b));
    return new THREE.ExtrudeGeometry(new THREE.Shape(s > 0 ? pts : pts.reverse()), { depth: 0.14, bevelEnabled: false });
  };
  for (const s of [-1, 1]) {
    part(body, wingG(s), paint, s * 0.5, -0.15, 0, Math.PI / 2, 0, 0);
    box(body, 0.1, 0.08, 1.2, s * 5.5, -0.1, 2.6, mark);
    const fin = new THREE.Shape(); fin.moveTo(0, 0); fin.lineTo(2.2, 0); fin.lineTo(2.6, 2.3); fin.lineTo(1.8, 2.3); fin.closePath();
    const f = part(body, new THREE.ExtrudeGeometry(fin, { depth: 0.1, bevelEnabled: false }), paint, s * 0.7, 0.5, 3.6, 0, Math.PI / 2, s * 0.25);
    f.rotation.order = 'YXZ';
    box(body, 0.12, 0.7, 0.6, s * 0.95, 1.6, 5, mark, 0.02, 0, 0, s * 0.25);
    part(body, cylG(0.14, 0.14, 2.4, 8), dark, s * 3.2, -0.45, 0.4, Math.PI / 2, 0, 0); // missiles under the wings
    limb(body, [s * 1.1, -0.9, -1], [s * 1.2, -1.3, -1], 0.06, dark); limb(body, [s * 1.1, -0.9, 1.2], [s * 1.2, -1.3, 1.2], 0.06, dark);   // gear
  }
  limb(body, [0, -0.8, -3.5], [0, -1.3, -3.6], 0.06, dark);
  bake(body);
  const burn = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xff9a40, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  burn.name = 'burn'; burn.position.set(0, 0, 6.4); burn.scale.setScalar(1.6); g.add(burn);
  return g;
}
let GLOW = null;
function glowTex() {
  if (GLOW) return GLOW;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), r = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.4, 'rgba(255,255,255,.45)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = r; x.fillRect(0, 0, 64, 64);
  return (GLOW = new THREE.CanvasTexture(c));
}
const MAKE = { tank: tankModel, heli: heliModel, jet: jetModel };
const wreckMat = new THREE.MeshStandardMaterial({ color: 0x141312, roughness: 1 });

/* ---------------- sound ---------------- */
function engineSound(a, kind) {
  const { AC, master, noise } = a, out = AC.createGain(), pan = AC.createStereoPanner(), lp = AC.createBiquadFilter(), nodes = [];
  out.gain.value = 0; lp.type = 'lowpass'; lp.frequency.value = kind === 'jet' ? 2400 : 700;
  lp.connect(out).connect(pan).connect(master);
  const osc = (type, f, v) => { const o = AC.createOscillator(), g = AC.createGain(); o.type = type; o.frequency.value = f; g.gain.value = v; o.connect(g).connect(lp); o.start(); nodes.push(o); return o; };
  const hiss = v => { const s = AC.createBufferSource(), g = AC.createGain(); s.buffer = noise; s.loop = true; g.gain.value = v; s.connect(g); s.start(); nodes.push(s); return g; };
  if (kind === 'tank') { osc('sawtooth', 36, 0.35); osc('square', 54, 0.12); hiss(0.35).connect(lp); }
  else if (kind === 'heli') {
    const chop = AC.createGain(), lfo = AC.createOscillator(), deep = AC.createGain();
    chop.gain.value = 0.4; lfo.type = 'sawtooth'; lfo.frequency.value = 17; deep.gain.value = 0.5; lfo.connect(deep).connect(chop.gain); lfo.start(); nodes.push(lfo);
    hiss(0.9).connect(chop).connect(lp); osc('sawtooth', 62, 0.18);
  } else { hiss(1).connect(lp); osc('sawtooth', 140, 0.06); osc('sine', 820, 0.03); }
  let last = 0;
  return {
    set(dist, p, rate, loud = 1) { const t = AC.currentTime; if (t - last < 0.05) return; last = t; out.gain.setTargetAtTime(loud * 0.32 / (1 + (dist / (kind === 'jet' ? 70 : 40)) ** 2), t, 0.08); pan.pan.setTargetAtTime(Math.max(-0.8, Math.min(0.8, p)), t, 0.08); for (const n of nodes) n.detune?.setTargetAtTime(rate, t, 0.1); },
    stop() { const t = AC.currentTime; out.gain.setTargetAtTime(0, t, 0.15); for (const n of nodes) n.stop(t + 0.8); },
  };
}

/* ---------------- the vehicles of a land ---------------- */
// audio(): { AC, master, noise } or null. war: the front's effects (blast, smoke, flame, trail, dust).
export function createVehicles({ scene, war, audio }) {
  const root = new THREE.Group(); scene.add(root);
  const list = new Map();   // id -> { g, k, tm, s: pose, alive, mats, snd }
  let protos = null, ear = new THREE.Vector3(), earYaw = 0, mineId = 0, mineRate = 0;

  function prepare() {
    if (protos) return;
    protos = {};
    for (const k in MAKE) for (const tm of ['red', 'blue']) protos[k + tm] = MAKE[k](tm);
  }
  function make(id, k, tm) {
    const g = protos[k + tm].clone(true), mats = [];
    g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; mats.push([o, o.material]); } });
    root.add(g);
    const e = { id, g, k, tm, alive: true, mats, snd: null, s: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, ty: 0, tp: 0, roll: 0, dr: 0, hp: 100 }, smokeT: 0, spin: 0 };
    list.set(id, e);
    return e;
  }
  function drop(id) { const e = list.get(id); if (!e) return; root.remove(e.g); e.snd?.stop(); list.delete(id); }
  function setWreck(e, dead) {
    if (e.alive === !dead) return;
    e.alive = !dead;
    for (const [o, m] of e.mats) o.material = dead ? wreckMat : m;
    const b = e.g.getObjectByName('burn'); if (b) b.visible = !dead;
  }
  // a: older vehicle rows, b: newer, k: how far between them; mine: { id, pose } of the vehicle I drive
  function pose(a, b, k, mine) {
    if (!b) return;
    const A = new Map((a || b).map(r => [r[0], r]));
    for (const r of b) {
      const id = r[0], tm = r[12] ? 'blue' : 'red';
      let e = list.get(id);
      if (e && e.tm !== tm) { drop(id); e = null; }   // a stolen vehicle takes the colours of its new team
      if (!e) e = make(id, r[1], tm);
      const p = A.get(id) || r, s = e.s;
      if (mine && mine.id === id) Object.assign(s, mine.pose);
      else {
        s.x = p[2] + (r[2] - p[2]) * k; s.y = p[3] + (r[3] - p[3]) * k; s.z = p[4] + (r[4] - p[4]) * k;
        s.yaw = lerpA(p[5], r[5], k); s.pitch = p[6] + (r[6] - p[6]) * k; s.ty = lerpA(p[7], r[7], k); s.tp = p[8] + (r[8] - p[8]) * k; s.roll = p[13] + (r[13] - p[13]) * k;
      }
      s.dr = r[9]; s.hp = r[10];
      setWreck(e, r[11] !== 1);
      e.gone = r[11] === 2; e.g.visible = !e.gone;   // the wreck has burnt out and been cleared away
    }
    for (const id of [...list.keys()]) if (!b.some(r => r[0] === id)) drop(id);
  }
  const panTo = (x, z) => { const a = Math.atan2(-(x - ear.x), -(z - ear.z)) - earYaw; return -Math.sin(a); };

  function update(dt, t, ground) {
    for (const e of list.values()) {
      if (e.gone) continue;   // cleared away: no model, no smoke
      const { g, s, k } = e;
      g.position.set(s.x, s.y, s.z);
      if (k === 'tank') {   // the hull leans with the ground under it
        const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw), front = ground(s.x + fx * 2.4, s.z + fz * 2.4), back = ground(s.x - fx * 2.4, s.z - fz * 2.4);
        e.tilt = (e.tilt || 0) + (Math.atan2(front - back, 4.8) * 0.8 - (e.tilt || 0)) * Math.min(1, dt * 6);
        g.rotation.set(e.tilt, s.yaw, 0, 'YXZ');
        const tur = g.getObjectByName('turret'), gun = g.getObjectByName('gun');
        tur.rotation.y = s.ty - s.yaw; gun.rotation.x = s.tp - e.tilt * Math.cos(s.ty - s.yaw);
      } else g.rotation.set(-s.pitch, s.yaw, -s.roll, 'YXZ');
      if (k === 'heli') {
        const on = s.dr || (e.spin > 0.05);
        e.spin += ((s.dr && e.alive ? 1 : 0) - e.spin) * Math.min(1, dt * 0.6);
        if (on && e.alive) { g.getObjectByName('rotor').rotation.y += dt * 30 * e.spin; g.getObjectByName('tail').rotation.x += dt * 45 * e.spin; }
        if (e.alive && s.dr && Math.random() < dt * 10) { const f = ground(s.x, s.z); if (s.y - f < 18) war.dust(s.x, f, s.z, 1.6); }
      }
      if (k === 'jet') { const b = g.getObjectByName('burn'); b.material.opacity = s.dr ? 0.55 + Math.random() * 0.4 : 0; b.scale.setScalar(s.dr ? 1.4 + Math.random() * 0.6 : 0.01); }
      // smoke when hurt, fire when nearly gone or wrecked
      const every = !e.alive ? 0.12 : s.hp < 30 ? 0.08 : s.hp < 60 ? 0.2 : 0;
      if (every && (e.smokeT += dt) > every) {
        e.smokeT = 0;
        const top = s.y + (VEH[k].size[2] || 1);
        if (!e.alive || s.hp < 60) war.smoke(s.x, top, s.z, k === 'jet' ? 1.2 : 1);
        if (!e.alive || s.hp < 30) war.flame(s.x, top - 0.3, s.z, 1);
      }
      // engine noise for vehicles someone drives
      const a = audio();
      if (e.alive && s.dr && a && a.AC.state === 'running') {
        e.snd ||= engineSound(a, k);
        const d = ear.distanceTo(g.position);
        const own = e.id === mineId;
        e.snd.set(own ? 0 : d, own ? 0 : panTo(s.x, s.z), own ? mineRate : 0, own ? 1.5 : 1);
      } else if (e.snd) { e.snd.stop(); e.snd = null; }
    }
  }

  return {
    load(map) { for (const id of [...list.keys()]) drop(id); root.visible = !!map.vehicles?.length; if (root.visible) prepare(); },
    pose, update,
    ear(p, yaw) { ear.copy(p); earYaw = yaw; },
    // Louder engine for the vehicle I drive, with the pitch following the throttle.
    mine(id, rate) { mineId = id; mineRate = rate; },
    get: id => list.get(id),
    all: () => list.values(),
    driver: id => { for (const e of list.values()) if (e.s.dr === id && e.alive) return e; return null; },
    clear() { for (const id of [...list.keys()]) drop(id); },
    models: () => protos ? Object.values(protos) : [],
  };
}

/* ---------------- mission props ---------------- */
export function createMission(scene) {
  const g = new THREE.Group(); scene.add(g);
  let caches = [], ring = null, state = null;
  const crate = () => {
    const c = new THREE.Group(), wood = mat(0x4f4330), metal = mat(0x2f3330, 0.6, 0.4), red = mat(0xb3261e, 0.6);
    const [w, h, d] = CACHE.size;
    box(c, w, h * 0.7, d, 0, h * 0.35, 0, wood, 0.04); box(c, w + 0.05, 0.08, d + 0.05, 0, h * 0.7, 0, metal);
    for (let i = 0; i < 3; i++) part(c, cylG(0.12, 0.12, d * 0.9, 10), mat(0x3d4430, 0.7, 0.2), (i - 1) * 0.42, h * 0.82, 0, Math.PI / 2, 0, 0);   // rockets on top
    box(c, 0.5, 0.3, 0.02, 0, h * 0.4, -d / 2 - 0.01, red); box(c, 0.5, 0.3, 0.02, 0, h * 0.4, d / 2 + 0.01, red);
    const lit = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: 0xff3020, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    lit.position.y = h + 0.6; lit.scale.setScalar(0.7); lit.name = 'lit'; c.add(lit);
    return c;
  };
  function show(m) {
    state = m;
    if (m.k === 'caches') {
      while (caches.length < m.c.length) { const c = crate(); g.add(c); caches.push(c); }
      m.c.forEach(([x, y, z, hp], i) => { const c = caches[i]; c.position.set(x, y, z); c.visible = hp > 0; });
    }
    for (let i = m.k === 'caches' ? m.c.length : 0; i < caches.length; i++) caches[i].visible = false;
    if (m.k === 'summit' && !ring) {
      ring = new THREE.Mesh(new THREE.RingGeometry(HOLD.radius - 0.25, HOLD.radius, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(SUMMIT[0], SUMMIT[2] + 0.06, SUMMIT[1]); g.add(ring);
    }
    if (ring) { ring.visible = m.k === 'summit'; ring.material.color.set(m.o === 'red' ? 0xff6a4d : m.o === 'blue' ? 0x5aa5ff : 0xffffff); }
  }
  return {
    show, state: () => state,
    clear() { state = null; for (const c of caches) c.visible = false; if (ring) ring.visible = false; },
    update(t) { for (const c of caches) { const l = c.getObjectByName('lit'); if (l) l.material.opacity = Math.sin(t * 6) > 0 ? 0.9 : 0.2; } if (ring) ring.material.opacity = 0.45 + Math.sin(t * 3) * 0.15; },
  };
}
