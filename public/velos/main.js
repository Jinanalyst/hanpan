// Velos City: the open-world mode. Third-person walking and shooting through a streamed 2.4 km city,
// story missions from missions/*.json, and parties of up to four. Reuses the shared walking physics
// (shared/physics.js), the soldiers (soldier.js) and the guns (shared/weapons.js) of the match game.
import * as THREE from 'three';
import { WORLD, DISTRICTS, LANDMARKS, SAFEHOUSES, districtAt, chunkOf, chunkData, rayWorld, moveBody, freeSpot, heightAt } from '../shared/velos/world.js';
import { totals, nextStory, available } from '../shared/velos/missions.js';
import { PHYS, dirFrom, fitStance } from '../shared/physics.js';
import { WEAPONS, damageAt } from '../shared/weapons.js';
import { packGear, unpackGear, randomGear } from '../shared/gear.js';
import { cleanName } from '../shared/game.js';
import { loadProfile, activeKit, loadName, saveName } from '../profile.js';
import { makeSoldier, setWeapon, disposeSoldier, soldierReady } from '../soldier.js';
import { createStream } from './stream.js';
import { createMaps } from './maps.js';
import { createMissions } from './missions.js';
import { createNet, loadProgress, saveProgress, loadSpot, saveSpot } from './net.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let skew = 0;   // the debug runner moves time forward by itself
const nowS = () => performance.now() / 1000 + skew;
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };

/* ---------------- renderer, sky, light, water ---------------- */
const canvas = $('c');
const R = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
R.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
R.toneMapping = THREE.ACESFilmicToneMapping;
let shadows = store.get('velos-shadows', '1') === '1';
R.shadowMap.enabled = shadows;
R.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const FOG = 0xbfd0dc;
scene.fog = new THREE.Fog(FOG, 260, 980);
scene.background = new THREE.Color(FOG);
const cam = new THREE.PerspectiveCamera(70, 1, 0.2, 1500);
cam.rotation.order = 'YXZ';
const sky = new THREE.Mesh(new THREE.SphereGeometry(1300, 24, 12), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { top: { value: new THREE.Color(0x5b8fc4) }, mid: { value: new THREE.Color(FOG) } },
  vertexShader: 'varying float h; void main(){ h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 mid; varying float h; void main(){ gl_FragColor = vec4(mix(mid, top, smoothstep(0.0, 0.45, h)), 1.0); }',
}));
scene.add(sky);
scene.add(new THREE.HemisphereLight(0xe2ecf4, 0x5f5444, 1.05));
const sun = new THREE.DirectionalLight(0xfff0d8, 1.7);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 10, far: 500 });
sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.6;
scene.add(sun, sun.target);
const water = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000), new THREE.MeshLambertMaterial({ color: 0x2f6582 }));
water.rotation.x = -Math.PI / 2; water.position.y = -0.6;
scene.add(water);
function resize() { R.setSize(innerWidth, innerHeight, false); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

const stream = createStream(scene, { shadows });
const maps = createMaps({ mini: $('mini'), full: $('fullmap'), fullWrap: $('mapWrap'), coords: $('coords') });

/* ---------------- sound ---------------- */
let AC = null, noiseBuf = null;
function audio() {
  if (AC) return AC;
  try { AC = new AudioContext(); } catch { return null; }
  noiseBuf = AC.createBuffer(1, AC.sampleRate * 0.4, AC.sampleRate);
  const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
  return AC;
}
function bang(dist = 0, heavy = false) {
  if (!AC || dist > 260) return;
  const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain();
  s.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.value = Math.max(500, (heavy ? 2400 : 3600) - dist * 14);
  g.gain.value = 0.32 * Math.max(0.03, 1 - dist / 260) * (heavy ? 1.3 : 1);
  s.connect(f).connect(g).connect(AC.destination); s.start();
}
function tone(freqs, dur = 0.12, type = 'triangle', vol = 0.12) {
  if (!AC) return;
  freqs.forEach((fq, i) => { const o = AC.createOscillator(), g = AC.createGain(), at = AC.currentTime + i * dur; o.type = type; o.frequency.value = fq; g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + dur * 1.6); o.connect(g).connect(AC.destination); o.start(at); o.stop(at + dur * 1.8); });
}
const SFX = { objective: () => tone([660, 880], 0.1), passed: () => tone([523, 659, 784, 1047], 0.16), failed: () => tone([392, 311, 233], 0.22, 'sawtooth', 0.08), hit: () => tone([1400], 0.03, 'square', 0.05), invite: () => tone([880, 1175], 0.08) };

/* ---------------- effects ---------------- */
const tracers = Array.from({ length: 32 }, () => {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0 })); l.frustumCulled = false; scene.add(l); return { l, life: 0 };
});
let tracerI = 0;
function tracer(a, b, color = 0xffe9a8) {
  const t = tracers[tracerI++ % tracers.length], p = t.l.geometry.attributes.position;
  p.setXYZ(0, ...a); p.setXYZ(1, ...b); p.needsUpdate = true; t.l.material.color.setHex(color); t.life = 0.07;
}
const puffs = Array.from({ length: 24 }, () => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 6, 4), new THREE.MeshBasicMaterial({ color: 0xcfc6b0, transparent: true, opacity: 0 })); scene.add(m); return { m, life: 0 }; });
let puffI = 0;
function puff(p, color = 0xcfc6b0) { const q = puffs[puffI++ % puffs.length]; q.m.position.set(...p); q.m.material.color.setHex(color); q.m.scale.setScalar(1); q.life = 0.4; }
function updateFx(dt) {
  for (const t of tracers) if (t.life > 0) { t.life -= dt; t.l.material.opacity = Math.max(0, t.life / 0.07) * 0.9; }
  for (const q of puffs) if (q.life > 0) { q.life -= dt; q.m.material.opacity = Math.max(0, q.life / 0.4) * 0.7; q.m.scale.setScalar(1 + (0.4 - q.life) * 4); }
}
function nameTag(text, color = '#ffffff') {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 48;
  const g = cv.getContext('2d'); g.font = '600 28px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(text, 128, 24); g.fillStyle = color; g.fillText(text, 128, 24);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false, fog: false }));
  s.scale.set(1.6, 0.3, 1); s.renderOrder = 5;
  return s;
}
function animate(g, dt, speed, pitch, dead, cr = 0) {
  const u = g.userData;
  if (u.rig) { u.rig.update(dt, dead ? { dead: true } : { speed, cr, pitch }); return; }
  if (dead) { g.rotation.z = Math.min(Math.PI / 2, g.rotation.z + dt * 5); return; }
  g.rotation.z = 0;
  u.ph = (u.ph || 0) + dt * speed * 1.9;
  const sw = Math.sin(u.ph) * Math.min(1, speed / 4) * 0.6;
  u.legs?.forEach((l, i) => { l.rotation.x = i ? sw : -sw; l.userData.knee.rotation.x = -Math.max(0, i ? -sw : sw) * 1.1; });
  if (u.aim) u.aim.rotation.x = pitch;
}

/* ---------------- the player ---------------- */
const profile = loadProfile(), kit = activeKit(profile);
let myName = loadName();
const myGear = packGear(kit.gear);
const GUNS = [kit.lo, kit.sa].filter(w => WEAPONS[w]);
const ammo = Object.fromEntries(GUNS.map(w => [w, { mag: WEAPONS[w].mag, res: WEAPONS[w].reserve }]));
let gun = GUNS[0], reloadEnd = 0, nextFire = 0, bloom = 0;
const spot0 = loadSpot();
const me = { x: LANDMARKS.start.x, y: 0, z: LANDMARKS.start.z, vx: 0, vy: 0, vz: 0, ground: true, cr: 0, yaw: 0, pitch: 0, hp: 100, alive: true, downAt: 0, hurtAt: -99 };
if (spot0 && Math.abs(spot0.x) < WORLD.half && Math.abs(spot0.z) < WORLD.half) Object.assign(me, freeSpot(spot0.x, spot0.z, spot0.y > heightAt(spot0.x, spot0.z) + 2));
let camYaw = Math.PI, camPitch = -0.12, aiming = false, firing = false, sens = +store.get('velos-sens', 1.2) || 1.2;
let model = null;

/* ---------------- missions, network, party ---------------- */
let progress = loadProgress(), myId = 0, party = null, invite = null, briefDef = null, netState = 'offline';
const others = new Map();   // id -> { name, gear, model, tag, x, y, z, yaw, pitch, sp, hp, t* }
const missions = createMissions({
  scene, me,
  myId: () => myId,
  net: { send: m => net.send(m), get live() { return net.live; } },
  members: ids => ids.filter(id => id !== myId).map(id => others.get(id)).filter(Boolean).map(o => ({ id: o.id, x: o.x, y: o.y, z: o.z, alive: o.hp > 0, cr: 0, moving: o.sp > 2 })),
  enemyModel: (w, boss) => { const g = makeSoldier('blue', randomGear(), w); if (boss) g.scale.setScalar(1.15); return g; },
  freeModel: g => disposeSoldier(g),
  nameTag, animate,
  hurtMe: (d, e) => hurt(d, e),
  enemyShot: (e, aim) => { const m = [e.x, e.y + 1.4, e.z]; tracer(m, aim, 0xff9a6a); bang(Math.hypot(e.x - me.x, e.z - me.z), WEAPONS[e.w]?.heavy); },
  enemyDown: () => { const a = ammo[gun]; if (a) a.res = Math.min(WEAPONS[gun].reserve * 2, a.res + Math.ceil(WEAPONS[gun].mag / 2)); },
  sfx: k => SFX[k]?.(),
  finishedOffline: def => { const first = !progress.done[def.id]; if (first) progress.done[def.id] = Date.now(); saveProgress(progress); missionPassed(def, first, first ? def.reward : { money: 0, xp: 0 }); },
  hud: {
    objective(title, text, extra) { $('obj').hidden = !title; $('objTitle').textContent = title; $('objText').textContent = text; $('objExtra').textContent = extra; },
    banner, toast,
  },
});
let net = { send() {}, live: false };
function onMsg(m) {
  switch (m.t) {
    case 'welcome': myId = m.id; toast('Connected: other players and co-op are on'); break;
    case 'prog': progress = { done: m.done || {} }; saveProgress(progress); missions.setDone(progress.done); paintStory(); break;
    case 'missions': loadMissions(); break;
    case 'who': addOther(m); break;
    case 'bye': dropOther(m.id); break;
    case 's': for (const [id, x, y, z, yaw, pitch, sp, an, hp] of m.p) { const o = others.get(id); if (o) Object.assign(o, { tx: x, ty: y, tz: z, tyaw: yaw, pitch, sp, an, hp }); } break;
    case 'tp': Object.assign(me, { x: m.x, y: m.y, z: m.z, vx: 0, vy: 0, vz: 0 }); break;
    case 'note': toast(m.text); $('brNote').textContent = m.text; break;
    case 'party': setParty(m.id ? m : null); break;
    case 'inv': invite = m; $('invText').textContent = `${m.name} invites you to a party`; $('invite').hidden = false; SFX.invite(); break;
    case 'mgo': {
      const def = missions.byId(m.m);
      if (!def) break;
      closeBrief(false);
      const s = freeSpot(def.start.x, def.start.z);
      if (Math.hypot(me.x - s.x, me.z - s.z) > 40 || !me.alive) { Object.assign(me, freeSpot(s.x + (Math.random() - 0.5) * 6, s.z + (Math.random() - 0.5) * 6), { vx: 0, vy: 0, vz: 0 }); sendPos(true); }
      refill();
      missions.start(def, { host: m.host === myId, members: m.members });
      break;
    }
    case 'es': case 'mo': case 'eh': missions.onNet(m); break;
    case 'pd': hurt(m.d); break;
    case 'mx': if (missions.run) { missions.end(); banner('MISSION FAILED', m.why || '', '#ff5a4a'); SFX.failed(); } break;
    case 'mw': { const def = missions.byId(m.m); missions.end(); if (def) missionPassed(def, m.first, m.reward); break; }
    case 'lost': if (missions.run && !missions.run.offline && missions.run.members.length > 1) { missions.end(); banner('MISSION FAILED', 'Connection lost', '#ff5a4a'); } setParty(null); for (const id of [...others.keys()]) dropOther(id); break;
  }
}
function missionPassed(def, first, reward) {
  banner('MISSION PASSED', first ? `+$${reward.money.toLocaleString()}  ·  +${reward.xp} XP` : 'Replay: no reward this time', '#7fe38a');
  SFX.passed();
  missions.setDone(progress.done);
  const next = def.next && missions.byId(def.next);
  if (next) setTimeout(() => toast(`New mission: ${next.title} (yellow marker on the map)`), 2500);
  paintStory();
}
function addOther(m) {
  if (others.has(m.id)) return;
  const g = makeSoldier('red', unpackGear(m.gear), 'rifle');
  const o = { id: m.id, name: cleanName(m.name), model: g, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, sp: 0, hp: 100, tx: null };
  o.tag = nameTag(o.name); o.tag.position.y = 2.25; g.add(o.tag);
  scene.add(g);
  others.set(m.id, o);
}
function dropOther(id) { const o = others.get(id); if (!o) return; scene.remove(o.model); disposeSoldier(o.model); others.delete(id); }
function setParty(p) {
  const was = party;
  party = p;
  if (p && was?.id !== p.id) toast('You are in a party');
  if (!p && was) toast('You left the party');
  for (const o of others.values()) { o.model.remove(o.tag); o.tag = nameTag(o.name, p?.members.some(x => x.id === o.id) ? '#6fc4ff' : '#ffffff'); o.tag.position.y = 2.25; o.model.add(o.tag); }
  // the leader opened a briefing: show it to everyone in the party
  if (p?.brief && p.leader !== myId && (!briefDef || briefDef.id !== p.brief.m)) { const def = missions.byId(p.brief.m); if (def) openBrief(def); }
  if (p && !p.brief && p.leader !== myId && briefDef) closeBrief(false);
  if (briefDef) fillBriefParty();
  paintParty();
  $('partyHud').innerHTML = p ? p.members.filter(x => x.id !== myId).map(x => `<div>${esc(x.name)}<i style="--hp:${others.get(x.id)?.hp ?? 100}%"></i></div>`).join('') : '';
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
async function loadMissions() {
  try {
    const r = await fetch('velos/missions', { cache: 'no-store' });
    const j = await r.json();
    missions.setList(j.missions || []);
    missions.setDone(progress.done);
    if (j.problems?.length) console.warn('[velos] mission files with problems:', j.problems);
  } catch { $('status').textContent = 'Could not load missions: start the game server (npm start).'; }
  paintStory();
}

/* ---------------- HUD ---------------- */
function toast(text) { const d = document.createElement('div'); d.textContent = text; $('toasts').append(d); setTimeout(() => d.remove(), 4000); while ($('toasts').children.length > 4) $('toasts').firstChild.remove(); }
function banner(title, sub, color) { const b = $('banner'); b.hidden = true; void b.offsetWidth; $('banT').textContent = title; $('banT').style.color = color; $('banS').textContent = sub; b.hidden = false; clearTimeout(banner.t); banner.t = setTimeout(() => { b.hidden = true; }, 4500); }
let hitT = 0;
function hitMark(kill) { const h = $('hitm'); h.className = kill ? 'on kill' : 'on'; hitT = 0.18; SFX.hit(); }
let lastDistrict = '', districtT = 0;
function paintStory() {
  const list = missions.list, done = progress.done;
  $('story').innerHTML = list.length ? list.map(m => {
    const k = done[m.id] ? 'done' : available(m, done, missions.pre) ? 'open' : 'locked';
    return `<div class="${k}"><span>${m.story ? 'Ch. ' + m.chapter + ' · ' : ''}${esc(m.title)}</span><span>${k === 'done' ? 'Done' : k === 'open' ? (m.players.min > 1 ? `Open · ${m.players.min}+ players` : 'Open') : 'Locked'}</span></div>`;
  }).join('') : '';
  const t = totals(done, new Map(list.map(m => [m.id, m])));
  $('money').textContent = '$' + t.money.toLocaleString(); $('level').textContent = `Level ${t.level} · ${t.xp} XP`;
}
function updateHud(dt) {
  const W = WEAPONS[gun], a = ammo[gun];
  $('wName').textContent = W.name; $('ammoN').textContent = reloadEnd > nowS() ? '…' : a.mag; $('resN').textContent = '/ ' + a.res;
  $('hpB').style.width = me.hp + '%'; $('hpB').style.background = me.hp < 35 ? '#ff5a4a' : '#5fd36a';
  $('hurt').style.opacity = clamp(1 - (nowS() - me.hurtAt) * 1.5, 0, 1) * 0.8 + (me.hp < 30 && me.alive ? 0.25 : 0);
  if (hitT > 0) { hitT -= dt; if (hitT <= 0) $('hitm').className = ''; }
  $('cross').style.transform = `scale(${1 + bloom * 30})`;
  const d = districtAt(me.x, me.z);
  if (d !== lastDistrict) { lastDistrict = d; $('district').textContent = DISTRICTS[d].name; $('district').classList.add('on'); districtT = 3; }
  if (districtT > 0) { districtT -= dt; if (districtT <= 0) $('district').classList.remove('on'); }
  $('net').textContent = netState === 'online' ? `Online · ${others.size} nearby${party ? ' · party of ' + party.members.length : ''}` : netState === 'connecting' ? 'Connecting…' : netState === 'elsewhere' ? 'Playing in another tab' : 'Offline: solo missions only';
  if (!me.alive) $('downT').textContent = `Back up in ${Math.max(0, Math.ceil(me.downAt - nowS()))}`;
}

/* ---------------- input ---------------- */
const K = {};
let mdx = 0, mdy = 0, locked = false;
const anyOverlay = () => !$('mapOv').hidden || !$('briefOv').hidden || !$('partyOv').hidden;
canvas.addEventListener('mousedown', e => {
  if (!playing) return;
  audio();
  if (!locked && !anyOverlay()) { requestLock(); return; }
  if (e.button === 0) firing = true;
  if (e.button === 2) aiming = true;
});
addEventListener('mouseup', e => { if (e.button === 0) firing = false; if (e.button === 2) aiming = false; });
addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousemove', e => { if (locked) { mdx += e.movementX; mdy += e.movementY; } });
document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (!locked) { firing = aiming = false; for (const k in K) K[k] = false; if (playing && !anyOverlay()) showMenu(); }
});
// some browsers answer with a promise that fails when the page is not focused; the next click tries again
const requestLock = () => { try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* not now */ } };
const lock = () => { if (playing) requestLock(); };
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (invite && (e.code === 'KeyY' || e.code === 'KeyN')) { answerInvite(e.code === 'KeyY'); return; }
  if (e.code === 'KeyM' && playing) { e.preventDefault(); toggleMap(); return; }
  if (e.code === 'Escape' && anyOverlay()) { if (!$('mapOv').hidden) toggleMap(); else if (!$('briefOv').hidden) closeBrief(true); else togglePartyPanel(); return; }
  if (e.code === 'KeyP' && playing) { togglePartyPanel(); return; }
  if (e.code === 'F3') { e.preventDefault(); $('stats').hidden = !$('stats').hidden; return; }
  if (!locked) return;
  K[e.code] = true;
  if (e.code === 'KeyE') use();
  if (e.code === 'KeyR') reload();
  if (e.code === 'Digit1' || e.code === 'Digit2') { const w = GUNS[+e.code.slice(5) - 1]; if (w && w !== gun) { gun = w; reloadEnd = 0; nextFire = nowS() + 0.35; if (model) setWeapon(model, w); } }
  if (e.code === 'KeyC') me.cr = me.cr ? 0 : 1;
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', e => { K[e.code] = false; });

/* ---------------- moving, the camera, shooting ---------------- */
function updatePlayer(dt, t) {
  camYaw -= mdx * 0.0022 * sens * (aiming ? 0.6 : 1); camPitch = clamp(camPitch - mdy * 0.0022 * sens * (aiming ? 0.6 : 1), -1.25, 1.1); mdx = mdy = 0;
  if (!me.alive) {
    me.vx *= 0.9; me.vz *= 0.9; moveBody(me, 0, 0, 0, dt);
    if (t > me.downAt) respawn();
    return;
  }
  const f = (K.KeyW ? 1 : 0) - (K.KeyS ? 1 : 0), s = (K.KeyD ? 1 : 0) - (K.KeyA ? 1 : 0);
  let ix = -Math.sin(camYaw) * f + Math.cos(camYaw) * s, iz = -Math.cos(camYaw) * f - Math.sin(camYaw) * s;
  const l = Math.hypot(ix, iz); if (l > 1) { ix /= l; iz /= l; }
  const run = K.ShiftLeft && f > 0 && !aiming && !me.cr;
  if (run) me.cr = 0;
  me.cr = fitStance(me, me.cr, chunkBoxes());
  const speed = me.cr ? PHYS.crouch : aiming ? PHYS.ads + 0.6 : run ? 8.2 : PHYS.walk;
  if (K.Space && me.ground) { me.vy = PHYS.jump; me.ground = false; if (me.cr) me.cr = 0; }
  moveBody(me, ix, iz, speed, dt);
  if (me.y < -12) { hurt(200); return; }   // tunnels lie 7 m down
  // turn the body: toward the camera when aiming or shooting, toward the walking direction otherwise
  const want = aiming || firing || t < nextFire + 0.5 ? camYaw : l > 0.1 ? Math.atan2(-ix, -iz) : me.yaw;
  let dy = want - me.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); me.yaw += dy * Math.min(1, dt * (aiming ? 20 : 10));
  me.pitch = camPitch;
  bloom = Math.max(0, bloom - dt * 0.12);
  if (firing && reloadEnd < t) tryFire(t);
  if (reloadEnd && t >= reloadEnd) { const a = ammo[gun], W = WEAPONS[gun], n = Math.min(W.mag - a.mag, a.res); a.mag += n; a.res -= n; reloadEnd = 0; }
  if (t - me.hurtAt > 6 && me.hp < 100) me.hp = Math.min(100, me.hp + dt * 8);
}
const chunkBoxes = () => { const c = chunkData(chunkOf(me.x), chunkOf(me.z)); return c.col || c.boxes; };
const V = new THREE.Vector3();
function updateCamera(dt) {
  const ay = aiming ? 1 : 0;
  camDist += ((aiming ? 1.9 : 4.3) - camDist) * Math.min(1, dt * 10);
  const piv = [me.x, me.y + (me.cr ? 1.2 : 1.62) + 0.1 * (1 - ay), me.z];
  const d = dirFrom(camYaw, camPitch), rx = Math.cos(camYaw), rz = -Math.sin(camYaw), side = 0.55 + 0.15 * (1 - ay);
  const from = [piv[0] + rx * side * 0.7, piv[1], piv[2] + rz * side * 0.7];
  const to = [piv[0] - d[0] * camDist + rx * side, piv[1] - d[1] * camDist + 0.15, piv[2] - d[2] * camDist + rz * side];
  const v = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], L = Math.hypot(...v), n = v.map(x => x / L);
  const hit = rayWorld(from, n, L + 0.3), k = Math.max(0.25, Math.min(L, hit - 0.3));
  const cy = from[1] + n[1] * k;
  cam.position.set(from[0] + n[0] * k, from[1] < -1 ? cy : Math.max(cy, heightAt(from[0] + n[0] * k, from[2] + n[2] * k) + 0.3), from[2] + n[2] * k);   // in a tunnel the ceiling already holds the camera down
  cam.rotation.set(camPitch, camYaw, 0);
  const fov = aiming ? 52 : 70;
  if (Math.abs(cam.fov - fov) > 0.1) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 12); cam.updateProjectionMatrix(); }
  cam.updateMatrixWorld();
  sky.position.copy(cam.position);
  sun.position.set(me.x + 120, me.y + 220, me.z + 70); sun.target.position.set(me.x, me.y, me.z); sun.target.updateMatrixWorld();
}
let camDist = 4.3;
function tryFire(t) {
  const W = WEAPONS[gun], a = ammo[gun];
  if (t < nextFire) return;
  if (a.mag <= 0) { reload(); if (!W.auto) firing = false; return; }
  nextFire = t + W.rate; a.mag--;
  if (!W.auto) firing = false;
  cam.getWorldDirection(V);
  const co = [cam.position.x, cam.position.y, cam.position.z];
  const moving = Math.hypot(me.vx, me.vz) > 1;
  const sp = Math.min(W.spread.max, (aiming ? W.spread.ads : W.spread.hip) + (moving ? W.spread.move * 0.5 : 0) + bloom);
  bloom = Math.min(W.spread.max, bloom + W.spread.bloom);
  const muzzle = [me.x + Math.cos(me.yaw) * 0.25 - Math.sin(me.yaw) * 0.6, me.y + (me.cr ? 1.0 : 1.42), me.z - Math.sin(me.yaw) * 0.25 - Math.cos(me.yaw) * 0.6];
  let killed = false, hitAny = false;
  for (let k = 0; k < (W.pellets || 1); k++) {
    const s = W.pellets ? W.pelletSpread : sp, d = [V.x + (Math.random() - 0.5) * s * 2, V.y + (Math.random() - 0.5) * s * 2, V.z + (Math.random() - 0.5) * s * 2], dl = Math.hypot(...d);
    for (let i = 0; i < 3; i++) d[i] /= dl;
    // where the crosshair points: the nearest wall or enemy in front of the camera...
    const tw = rayWorld(co, d, W.range), he = missions.rayEnemies(co, d, tw), tAim = he ? he.t : tw;
    const aim = [co[0] + d[0] * tAim, co[1] + d[1] * tAim, co[2] + d[2] * tAim];
    // ...then the bullet flies from the gun to there, and may meet something on the way
    const b = [aim[0] - muzzle[0], aim[1] - muzzle[1], aim[2] - muzzle[2]], bl = Math.hypot(...b) || 1, bd = b.map(x => x / bl);
    const tb = rayWorld(muzzle, bd, bl + 0.5), hb = missions.rayEnemies(muzzle, bd, Math.min(tb, bl + 0.5));
    const end = hb ? hb.t : Math.min(tb, bl);
    const pt = [muzzle[0] + bd[0] * end, muzzle[1] + bd[1] * end, muzzle[2] + bd[2] * end];
    if (k < 3) tracer(muzzle, pt);
    if (hb) {
      const dmg = damageAt(W, hb.t, hb.head);
      const e = hb.e, was = e.hp;
      missions.damage(e, dmg, me);
      hitAny = true;
      if (missions.run?.host && was > 0 && e.hp <= 0) killed = true;
      puff(pt, 0xb02020);
    } else if (end < W.range - 1) puff(pt);
  }
  if (hitAny) hitMark(killed);
  camPitch += W.recoil.v * 0.7; camYaw += (Math.random() - 0.5) * W.recoil.h;
  bang(0, W.heavy);
  missions.alert(me.x, me.z, 70);
}
function reload() {
  const W = WEAPONS[gun], a = ammo[gun];
  if (reloadEnd || a.mag >= W.mag || a.res <= 0) return;
  reloadEnd = nowS() + W.reload;
}
function refill() { for (const w of GUNS) { ammo[w].mag = WEAPONS[w].mag; ammo[w].res = WEAPONS[w].reserve; } me.hp = 100; }
function hurt(d) {
  if (!me.alive) return;
  me.hp -= d; me.hurtAt = nowS();
  if (me.hp > 0) return;
  me.hp = 0; me.alive = false;
  const solo = !missions.run || missions.run.members.length < 2;
  me.downAt = nowS() + (solo ? 4 : 8);
  $('downOv').hidden = false;
  firing = false;
}
function respawn() {
  const r = missions.run, coop = r && r.members.length > 1;
  let s;
  if (coop) s = freeSpot(r.def.start.x + (Math.random() - 0.5) * 4, r.def.start.z + (Math.random() - 0.5) * 4);
  else { let best = SAFEHOUSES[0], bd = Infinity; for (const h of SAFEHOUSES) { const dd = Math.hypot(h.x - me.x, h.z - me.z); if (dd < bd) { bd = dd; best = h; } } s = freeSpot(best.x, best.z); }
  Object.assign(me, s, { vx: 0, vy: 0, vz: 0, alive: true, hp: 100, cr: 0 });
  if (!coop) refill();
  $('downOv').hidden = true;
  sendPos(true);
}

/* ---------------- using things: lifts, mission markers ---------------- */
function nearDoor() {
  let best = null, bd = 1.9;
  const cx = chunkOf(me.x), cz = chunkOf(me.z);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const c = chunkData(cx + i, cz + j);
    if (c) for (const d of c.doors) { const dd = Math.hypot(d.x - me.x, d.z - me.z); if (dd < bd && Math.abs(d.y - me.y) < 1.5) { bd = dd; best = d; } }
  }
  return best;
}
function use() {
  if (!me.alive) return;
  const door = nearDoor(), start = missions.nearStart(me);
  if (start && (!door || Math.hypot(start.start.x - me.x, start.start.z - me.z) < 2)) { openBrief(start); return; }
  if (door) { Object.assign(me, door.to, { vx: 0, vy: 0, vz: 0 }); $('hurt').style.opacity = 0; sendPos(true); }
}
function updatePrompt() {
  let text = '';
  if (me.alive && playing && !anyOverlay()) {
    const start = missions.nearStart(me), door = nearDoor();
    if (start) text = `<kbd>E</kbd>${esc(start.title)}${start.players.min > 1 ? ` · co-op ${start.players.min}-${start.players.max}` : ''}`;
    else if (door) text = `<kbd>E</kbd>${esc(door.label)}`;
  }
  if (updatePrompt.last !== text) { updatePrompt.last = text; $('prompt').innerHTML = text; $('prompt').hidden = !text; }
}

/* ---------------- briefing ---------------- */
function openBrief(def) {
  briefDef = def;
  $('brChapter').textContent = def.story ? `Chapter ${def.chapter}` : 'Side mission';
  $('brTitle').textContent = def.title;
  $('brText').textContent = def.briefing;
  $('brObj').innerHTML = def.objectives.map(o => `<li>${esc(o.text)}</li>`).join('');
  $('brMeta').textContent = `Reward: $${def.reward.money.toLocaleString()} · ${def.reward.xp} XP` + (progress.done[def.id] ? ' (already earned)' : '') + ` · Players: ${def.players.min === def.players.max ? def.players.min : def.players.min + '-' + def.players.max}` + (def.timeLimit ? ` · Time limit ${Math.round(def.timeLimit / 60)} min` : '');
  $('brNote').textContent = '';
  $('briefOv').hidden = false;
  document.exitPointerLock?.();
  if (party && party.leader === myId) net.send({ t: 'mb', m: def.id });
  fillBriefParty();
}
function fillBriefParty() {
  const def = briefDef, go = $('brGo');
  if (!def) return;
  const leader = !party || party.leader === myId, size = party ? party.members.length : 1;
  const ready = new Set(party?.brief?.m === def.id ? party.brief.ready : []);
  $('brParty').innerHTML = party ? '<h3>Party</h3>' + party.members.map(x => `<div><span>${esc(x.name)}${x.id === party.leader ? ' ★' : ''}</span><span class="${ready.has(x.id) ? 'ready' : 'wait'}">${ready.has(x.id) ? 'Ready' : 'Not ready'}</span></div>`).join('') : '';
  if (leader) {
    go.textContent = 'Start mission';
    const allReady = !party || party.members.every(x => ready.has(x.id));
    go.disabled = size < def.players.min || size > def.players.max || (party && !allReady) || (!net.live && def.players.min > 1);
    $('brNote').textContent = size < def.players.min ? `Needs at least ${def.players.min} players: press P to invite people nearby.` : size > def.players.max ? `At most ${def.players.max} players.` : party && !allReady ? 'Waiting for everyone to be ready…' : !net.live && def.players.min > 1 ? 'Co-op needs the server connection.' : '';
  } else {
    go.disabled = false;
    go.textContent = ready.has(myId) ? 'Not ready' : 'Ready';
    $('brNote').textContent = 'The party leader starts the mission.';
  }
}
function closeBrief(tell) {
  if (tell && party && party.leader === myId) net.send({ t: 'mc' });
  if (tell && party && party.leader !== myId) net.send({ t: 'mr', on: false });
  briefDef = null; $('briefOv').hidden = true;
  if (playing && tell) lock();
}
$('brGo').onclick = () => {
  const def = briefDef;
  if (!def) return;
  if (party && party.leader !== myId) { const on = !(party.brief?.ready || []).includes(myId); net.send({ t: 'mr', on }); return; }
  if (net.live) net.send({ t: 'ms', m: def.id });
  else { closeBrief(false); refill(); missions.start(def, { host: true, members: [0], offline: true }); lock(); }
};
$('brNo').onclick = () => closeBrief(true);

/* ---------------- party panel ---------------- */
function togglePartyPanel() {
  const o = $('partyOv');
  o.hidden = !o.hidden;
  if (!o.hidden) { document.exitPointerLock?.(); paintParty(); } else if (playing) lock();
}
function paintParty() {
  if ($('partyOv').hidden) return;
  const lead = !party || party.leader === myId;
  $('pMembers').innerHTML = party ? party.members.map(x => `<div><span>${esc(x.name)}${x.id === party.leader ? ' ★ leader' : ''}${x.id === myId ? ' (you)' : ''}</span>${lead && x.id !== myId ? `<button data-kick="${x.id}">Remove</button>` : ''}</div>`).join('') : '<p class="small">You are not in a party. Invite someone nearby to start one.</p>';
  const near = [...others.values()].filter(o => Math.hypot(o.x - me.x, o.z - me.z) < 250 && !party?.members.some(x => x.id === o.id)).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
  $('pNear').innerHTML = !net.live ? '<p class="small">Offline: parties need the server.</p>' : near.length ? near.map(o => `<div><span>${esc(o.name)} · ${Math.round(Math.hypot(o.x - me.x, o.z - me.z))} m</span>${lead && (!party || party.members.length < 4) ? `<button data-inv="${o.id}">Invite</button>` : ''}</div>`).join('') : '<p class="small">Nobody within 250 m.</p>';
  $('pLeave').hidden = !party;
}
$('partyOv').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.inv) net.send({ t: 'pi', id: +b.dataset.inv });
  if (b.dataset.kick) net.send({ t: 'pk', id: +b.dataset.kick });
});
$('pLeave').onclick = () => net.send({ t: 'pl' });
$('pClose').onclick = () => togglePartyPanel();
function answerInvite(yes) { if (!invite) return; net.send({ t: yes ? 'pa' : 'pn', party: invite.party }); invite = null; $('invite').hidden = true; }
$('invYes').onclick = () => answerInvite(true); $('invNo').onclick = () => answerInvite(false);

/* ---------------- map ---------------- */
function toggleMap() {
  const o = $('mapOv');
  if (o.hidden) { o.hidden = false; maps.open(me); document.exitPointerLock?.(); }
  else { o.hidden = true; maps.close(); lock(); }
}

/* ---------------- menu ---------------- */
let playing = false;
function showMenu() {
  $('menuOv').hidden = false; $('hud').hidden = true;
  $('abandon').hidden = !missions.run;
  $('play').textContent = playing ? 'Back to the city' : 'Play';
  paintStory();
}
$('nameIn').value = myName;
$('nameIn').addEventListener('change', () => { myName = cleanName($('nameIn').value); $('nameIn').value = myName; saveName(myName); });
$('sensIn').value = sens; $('sensOut').textContent = sens.toFixed(1);
$('sensIn').addEventListener('input', () => { sens = +$('sensIn').value; $('sensOut').textContent = sens.toFixed(1); store.set('velos-sens', sens); });
$('shadowIn').checked = shadows;
$('shadowIn').addEventListener('change', () => { store.set('velos-shadows', $('shadowIn').checked ? '1' : '0'); $('status').textContent = 'Shadows change after the page reloads.'; });
$('abandon').onclick = () => { if (missions.run) { missions.finish(false, 'You gave up'); } $('abandon').hidden = true; };
$('play').onclick = () => {
  audio();
  if (!model) return;
  playing = true;
  $('menuOv').hidden = true; $('hud').hidden = false;
  if (!net.live && netState !== 'connecting' && !startedNet) startNet();
  lock();
};
let startedNet = false;
function startNet() {
  startedNet = true;
  net = createNet({ name: myName, gear: myGear, done: () => progress.done, onMsg, onState: s => { netState = s; if (briefDef) fillBriefParty(); } });
}

/* ---------------- sending where I am ---------------- */
let posT = 0, spotT = 0;
function sendPos(now) {
  posT = now ? 0 : posT;
  net.send({ t: 'p', x: me.x, y: me.y, z: me.z, yaw: me.yaw, pitch: me.pitch, sp: Math.hypot(me.vx, me.vz), an: me.cr, hp: me.hp });
}
function updateOthers(dt) {
  const k = Math.min(1, dt * 10);
  for (const o of others.values()) {
    if (o.tx === null) continue;
    if (!o.seen) { o.x = o.tx; o.y = o.ty; o.z = o.tz; o.yaw = o.tyaw; o.seen = true; }
    if (Math.hypot(o.tx - o.x, o.tz - o.z) > 20) { o.x = o.tx; o.y = o.ty; o.z = o.tz; }
    o.x += (o.tx - o.x) * k; o.y += (o.ty - o.y) * k; o.z += (o.tz - o.z) * k;
    let dy = o.tyaw - o.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); o.yaw += dy * k;
    o.model.position.set(o.x, o.y, o.z); o.model.rotation.y = o.yaw;
    animate(o.model, dt, o.sp, o.pitch, o.hp <= 0, o.an);
  }
}

/* ---------------- the loop ---------------- */
let last = nowS(), fps = 60, statT = 0, miniT = 0, booted = false;
function frame() {
  requestAnimationFrame(frame);
  const t = nowS(), dt = Math.min(0.05, t - last); last = t;
  fps += (1 / Math.max(1e-3, t - (frame.t || t - 1 / 60)) - fps) * 0.05; frame.t = t;
  if (booted) tick(dt, t, true);
}
function tick(dt, t, draw) {
  if (playing) updatePlayer(dt, t);
  if (model) { model.position.set(me.x, me.y, me.z); model.rotation.y = me.yaw; animate(model, dt, me.alive ? Math.hypot(me.vx, me.vz) : 0, me.pitch, !me.alive, me.cr); }
  if (playing) updateCamera(dt);
  else { const a = t * 0.04; cam.position.set(me.x + Math.sin(a) * 60, me.y + 45, me.z + Math.cos(a) * 60); cam.lookAt(me.x, me.y + 10, me.z); cam.updateMatrixWorld(); sky.position.copy(cam.position); sun.position.set(me.x + 120, 220, me.z + 70); sun.target.position.set(me.x, 0, me.z); sun.target.updateMatrixWorld(); }
  stream.update(cam);
  missions.update(dt, t);
  updateOthers(dt);
  updateFx(dt);
  if (playing) {
    updateHud(dt); updatePrompt();
    if (net.live && (posT -= dt) <= 0) { posT = 0.1; sendPos(); }
    if ((spotT -= dt) <= 0 && me.alive) { spotT = 5; saveSpot(me); }
    if ((miniT -= dt) <= 0) {
      miniT = 1 / 30;
      const marks = missions.marks();
      if (party) for (const x of party.members) { const o = others.get(x.id); if (o && x.id !== myId) marks.push({ x: o.x, z: o.z, kind: 'party' }); }
      for (const o of others.values()) if (!party?.members.some(x => x.id === o.id)) marks.push({ x: o.x, z: o.z, kind: 'player' });
      maps.pathTo(me, maps.waypoint || missions.goal(), t);
      if ($('mapOv').hidden) maps.drawMini(me, camYaw, marks); else maps.drawFull(me, camYaw, marks);
    }
  }
  maps.step(maps.ready() ? 0 : 5);
  if (!draw) return;
  R.render(scene, cam);
  if (!$('stats').hidden && (statT -= dt) <= 0) {
    statT = 0.25;
    const s = stream.stats, i = R.info.render;
    $('stats').textContent = `${fps.toFixed(0)} fps · ${i.calls} draw calls · ${(i.triangles / 1000).toFixed(0)}k triangles\nchunks ${s.chunks} loaded, ${s.visible} in view, ${s.queue} waiting · x ${me.x.toFixed(0)} y ${me.y.toFixed(1)} z ${me.z.toFixed(0)}`;
  }
}

// On a local dev server: window.velos.tp(x, z) jumps anywhere (roof = true lands on the roof below), handy when writing missions.
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  window.velos = { me, missions, stream, maps, get net() { return net; }, keys: K, tp(x, z, roof = false) { Object.assign(me, freeSpot(x, z, roof), { vx: 0, vy: 0, vz: 0 }); }, look(yaw, pitch = camPitch) { camYaw = yaw; camPitch = pitch; },
    // runs the game for this many seconds right now, 60 steps a second (a hidden tab gets one frame a second)
    run(sec) { const n = Math.round(sec * 60); for (let i = 0; i < n; i++) { skew += 1 / 60; tick(1 / 60, nowS(), i === n - 1); } last = nowS(); }, fire(on = true) { firing = on; }, aim(on = true) { aiming = on; }, use, renderer: R, cam };
}

/* ---------------- start ---------------- */
(async function boot() {
  $('status').textContent = 'Building the city…';
  await Promise.race([soldierReady, new Promise(r => setTimeout(r, 6000))]).catch(() => {});
  model = makeSoldier('red', kit.gear, gun);
  scene.add(model);
  me.y = Math.max(me.y, heightAt(me.x, me.z));
  camYaw = Math.PI; updateCamera(0.016);
  stream.warm(cam);
  booted = true;
  requestAnimationFrame(frame);
  await loadMissions();
  $('status').textContent = '';
  const next = nextStory(missions.list, progress.done, missions.pre);
  if (next) $('status').textContent = `Next: ${next.title}. Look for the yellow marker on the map (M).`;
  startNet();
})();
