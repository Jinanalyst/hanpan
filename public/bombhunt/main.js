// Bomb Hunt in the browser: draws Velos City (velos/stream.js), moves the local player (shared physics), and shows
// what the server says. The server (server/bombhunt/) decides every hit, who holds the key fragments, searching,
// hacking and defusing; this page only predicts its own walking and sends inputs.
import * as THREE from 'three';
import { WORLD, DISTRICTS, districtAt, chunkOf, chunkData, rayWorld, moveBody, heightAt } from '../shared/velos/world.js';
import { PHYS, dirFrom, fitStance, eyeOf, hitbox } from '../shared/physics.js';
import { WEAPONS } from '../shared/weapons.js';
import { packGear, unpackGear } from '../shared/gear.js';
import { cleanName } from '../shared/game.js';
import { BH, ARENA, BASES, TEAM_KO, SPOT_KO, SECTOR, sectorAt, sectorName, sectorById, spotsNear, inArena, clampArena } from '../shared/bombhunt.js';
import { loadProfile, activeKit, loadName, saveName } from '../profile.js';
import { makeSoldier, setWeapon, disposeSoldier, soldierReady } from '../soldier.js';
import { createStream } from '../velos/stream.js';
import { createMaps } from '../velos/maps.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));
const nowS = () => performance.now() / 1000;
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TC = { red: '#ff5a4a', blue: '#4fa8ff' };

/* ---------------- renderer, sky, light, water ---------------- */
const canvas = $('c');
const R = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
R.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
R.toneMapping = THREE.ACESFilmicToneMapping;
const shadows = store.get('velos-shadows', '1') === '1';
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
const hemi = new THREE.HemisphereLight(0xe2ecf4, 0x5f5444, 1.05);
scene.add(hemi);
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
function bang(dist = 0, heavy = false, vol = 1) {
  if (!AC || dist > 300) return;
  const s = AC.createBufferSource(), f = AC.createBiquadFilter(), g = AC.createGain();
  s.buffer = noiseBuf; f.type = 'lowpass'; f.frequency.value = Math.max(400, (heavy ? 2400 : 3600) - dist * 14);
  g.gain.value = 0.32 * Math.max(0.03, 1 - dist / 300) * (heavy ? 1.3 : 1) * vol;
  s.connect(f).connect(g).connect(AC.destination); s.start();
}
function tone(freqs, dur = 0.12, type = 'triangle', vol = 0.12) {
  if (!AC) return;
  freqs.forEach((fq, i) => { const o = AC.createOscillator(), g = AC.createGain(), at = AC.currentTime + i * dur; o.type = type; o.frequency.value = fq; g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + dur * 1.6); o.connect(g).connect(AC.destination); o.start(at); o.stop(at + dur * 1.8); });
}
const SFX = { got: () => tone([660, 880, 1175], 0.09), empty: () => tone([300], 0.08, 'square', 0.05), hit: () => tone([1400], 0.03, 'square', 0.05), alarm: () => tone([880, 660, 880, 660], 0.14, 'sawtooth', 0.07), win: () => tone([523, 659, 784, 1047], 0.16), lose: () => tone([392, 311, 233], 0.22, 'sawtooth', 0.08), hack: () => tone([500, 750, 1000], 0.07, 'square', 0.05), ping: () => tone([1200], 0.05, 'sine', 0.06) };

/* ---------------- effects ---------------- */
const tracers = Array.from({ length: 40 }, () => {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: 0xffe9a8, transparent: true, opacity: 0 })); l.frustumCulled = false; scene.add(l); return { l, life: 0 };
});
let tracerI = 0;
function tracer(a, b, color = 0xffe9a8) { const t = tracers[tracerI++ % tracers.length], p = t.l.geometry.attributes.position; p.setXYZ(0, ...a); p.setXYZ(1, ...b); p.needsUpdate = true; t.l.material.color.setHex(color); t.life = 0.07; }
const puffs = Array.from({ length: 24 }, () => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 6, 4), new THREE.MeshBasicMaterial({ color: 0xcfc6b0, transparent: true, opacity: 0 })); scene.add(m); return { m, life: 0 }; });
let puffI = 0;
function puff(p, color = 0xcfc6b0) { const q = puffs[puffI++ % puffs.length]; q.m.position.set(...p); q.m.material.color.setHex(color); q.m.scale.setScalar(1); q.life = 0.4; }
const blast = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), new THREE.MeshBasicMaterial({ color: 0xffb040, transparent: true, opacity: 0, fog: false }));
scene.add(blast);
let blastT = 0;
function updateFx(dt) {
  for (const t of tracers) if (t.life > 0) { t.life -= dt; t.l.material.opacity = Math.max(0, t.life / 0.07) * 0.9; }
  for (const q of puffs) if (q.life > 0) { q.life -= dt; q.m.material.opacity = Math.max(0, q.life / 0.4) * 0.7; q.m.scale.setScalar(1 + (0.4 - q.life) * 4); }
  if (blastT > 0) { blastT -= dt; const k = 1 - blastT / 3; blast.scale.setScalar(4 + k * 90); blast.material.opacity = Math.max(0, blastT / 3) * 0.85; }
}
function nameTag(text, color = '#ffffff', through = true) {
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 48;
  const g = cv.getContext('2d'); g.font = '600 28px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.strokeText(text, 128, 24); g.fillStyle = color; g.fillText(text, 128, 24);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: !through, fog: false }));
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

/* ---------------- things in the city: terminals, fragments, the bomb, search marks ---------------- */
const glow = c => new THREE.MeshBasicMaterial({ color: c, fog: false });
const beamGeo = new THREE.CylinderGeometry(0.18, 0.18, 1, 8, 1, true); beamGeo.translate(0, 0.5, 0);
const beam = c => { const m = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, fog: false })); m.renderOrder = 3; return m; };
function terminalMesh() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.5, 0.45), new THREE.MeshLambertMaterial({ color: 0x2b3238 })); body.position.y = 0.75; g.add(body);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.42), glow(0x3fe0d0)); scr.position.set(0, 1.15, 0.231); g.add(scr);
  const scr2 = scr.clone(); scr2.material = scr.material; scr2.rotation.y = Math.PI; scr2.position.z = -0.231; g.add(scr2);
  const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.8), new THREE.MeshLambertMaterial({ color: 0x777777 })); ant.position.set(0.25, 1.9, 0); g.add(ant);
  const b = beam(0x3fe0d0); b.scale.set(0.6, 8, 0.6); b.position.y = 1.5; g.add(b);
  g.userData = { scr, b };
  return g;
}
const fragGeo = new THREE.OctahedronGeometry(0.28);
function fragMesh() { const g = new THREE.Group(); const m = new THREE.Mesh(fragGeo, glow(0x5dff8a)); m.position.y = 0.6; g.add(m); const b = beam(0x5dff8a); b.scale.set(1, 40, 1); g.add(b); g.userData.m = m; return g; }
function bombMesh() {
  const g = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.5, 0.55), new THREE.MeshLambertMaterial({ color: 0x5a1d1a })); box.position.y = 0.25; g.add(box);
  for (const x of [-0.25, 0, 0.25]) { const c = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.5, 8), new THREE.MeshLambertMaterial({ color: 0xb88a3a })); c.rotation.x = Math.PI / 2; c.position.set(x, 0.55, 0); g.add(c); }
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), glow(0xff2020)); led.position.set(0, 0.55, 0.3); g.add(led);
  const b = beam(0xff3020); b.scale.set(1.4, 70, 1.4); g.add(b);
  g.userData = { led, b };
  return g;
}
const bombObj = bombMesh(); bombObj.visible = false; scene.add(bombObj);
const termObjs = new Map();   // id -> mesh
const fragObjs = new Map();   // fragment index -> mesh (dropped ones)
const markTex = (() => { const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d'); g.fillStyle = 'rgba(255,210,31,0.92)'; g.beginPath(); g.arc(32, 32, 22, 0, 7); g.fill(); g.fillStyle = '#1c1600'; g.font = 'bold 34px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('?', 32, 34); return new THREE.CanvasTexture(cv); })();
const marks = Array.from({ length: 12 }, () => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: markTex, depthTest: true, transparent: true, opacity: 0.85 })); s.scale.set(0.45, 0.45, 1); s.visible = false; scene.add(s); return s; });

/* ---------------- the player ---------------- */
const profile = loadProfile(), kit = activeKit(profile);
let myName = loadName();
const myGear = packGear(kit.gear);
const GUNS = [kit.lo, kit.sa].filter(w => WEAPONS[w]);
let gun = GUNS[0], reloadEnd = 0, nextFire = 0, bloom = 0, mag = WEAPONS[gun].mag, res = WEAPONS[gun].reserve, lastShot = -9;
const me = { x: BASES.red.x, y: 0, z: BASES.red.z, vx: 0, vy: 0, vz: 0, ground: true, cr: 0, yaw: 0, pitch: 0, hp: 100, alive: false, hurtAt: -99 };
let camYaw = -Math.PI / 2, camPitch = -0.12, aiming = false, firing = false, sens = +store.get('velos-sens', 1.2) || 1.2;
let model = null, camDist = 4.3;

/* ---------------- match state (as the server tells it) ---------------- */
const S = {
  phase: 'menu', id: 0, team: 'red', sp: 0, tl: BH.time, sc: [0, 0], kit: [0, 0], fr: 0, sec: '', secs: new Set(), terms: [], bomb: null, df: null,
  dropped: [], pings: [], hint: null, searched: new Set(), act: null, roster: new Map(), heard: new Map(), rs: 0, ping: 0, solo: false, party: null, result: null,
};
const others = new Map();   // id -> { model, tag, buf: [], team, name, alive, fr, w }
let clockOff = null, lastSnap = 0;

/* ---------------- the connection ---------------- */
let ws = null;
const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
const urlParty = new URLSearchParams(location.search).get('party');
const partyOk = c => typeof c === 'string' && /^[a-z0-9]{6,16}$/.test(c);
function connect(opt) {
  if (ws) { ws.onclose = null; ws.close(); }
  S.phase = 'connecting';
  $('status').textContent = '서버에 연결하는 중…';
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/bh/ws');
  ws.onopen = () => send({ t: 'q', name: myName, gear: myGear, lo: kit.lo, sa: kit.sa, sk: +store.get('bh-skill', 0.5) || 0.5, diff: $('diffIn').value, ...opt });
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
  ws.onclose = () => { ws = null; if (S.phase !== 'menu') { leave(); $('status').textContent = '서버와 연결이 끊겼습니다. (npm start로 서버를 켰나요?)'; } };
}
function leave() {
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  S.phase = 'menu';
  for (const id of [...others.keys()]) dropOther(id);
  for (const o of termObjs.values()) scene.remove(o);
  termObjs.clear();
  for (const o of fragObjs.values()) scene.remove(o);
  fragObjs.clear();
  bombObj.visible = false;
  for (const k of ['hud', 'lobbyOv', 'endOv', 'mapOv', 'scoreOv']) $(k).hidden = true;
  $('menuOv').hidden = false;
  document.exitPointerLock?.();
}

function onMsg(m) {
  switch (m.t) {
    case 'joined': S.solo = m.solo; S.party = m.party; $('status').textContent = ''; break;
    case 'deny': $('status').textContent = m.why === 'full' ? '방이 가득 찼습니다.' : '서버가 바쁩니다. 잠시 뒤 다시 해 보세요.'; leave(); break;
    case 'lobby': showLobby(m); break;
    case 'start': startMatch(m); break;
    case 'ro': S.roster = new Map(m.ps.map(p => [p.id, p])); for (const p of m.ps) if (p.id !== S.id) ensureOther(p); for (const id of [...others.keys()]) if (!S.roster.has(id)) dropOther(id); paintScore(); break;
    case 'swap': { const o = others.get(m.from); if (o) { others.delete(m.from); others.set(m.to, o); } if (m.from === S.id) S.id = m.to; break; }
    case 's': snapshot(m); break;
    case 'tp': Object.assign(me, { x: m.x, y: m.y, z: m.z, vx: 0, vy: 0, vz: 0 }); S.sp = m.sp; if (m.spawn) { me.alive = true; me.hp = 100; camYaw = m.yaw; $('downOv').hidden = true; mag = WEAPONS[gun].mag; } break;
    case 'sh': { const o = [m.o[0], m.o[1] - 0.15, m.o[2]]; tracer(o, m.e, 0xffd08a); for (const e of m.m || []) tracer(o, e, 0xffd08a); bang(Math.hypot(m.o[0] - me.x, m.o[2] - me.z), WEAPONS[m.w]?.heavy); S.heard.set(m.id, nowS()); break; }
    case 'hit': hitMark(m.kill); break;
    case 'dmg': me.hp = m.hp; me.hurtAt = nowS(); break;
    case 'rl': reloadEnd = nowS() + m.d; break;
    case 'k': killFeed(m); break;
    case 'n': toast(m.text, m.tm); if (/해체를 시작/.test(m.text)) SFX.alarm(); break;
    case 'pg': S.pings.push({ id: m.id, x: m.x, z: m.z, n: m.n, until: nowS() + m.for }); SFX.ping(); break;
    case 'hn': S.hint = m.h; break;
    case 'rv': if (m.sec) S.secs.add(m.sec); { const t = S.terms.find(x => x.id === m.term); if (t) { t.used = true; paintTerm(t); } } toast(m.sec ? `정보원 단말기 (${m.by}): 가장 가까운 조각은 ${sectorName(m.sec)} 구역` : '정보원 단말기: 남은 조각이 없습니다', S.team); SFX.hack(); break;
    case 'se': S.searched.add(m.id); if (!m.quiet) { toast('비어 있습니다'); SFX.empty(); } break;
    case 'got': banner('열쇠 조각 획득!', m.where ? m.where + '에서 찾았습니다' : '떨어진 조각을 주웠습니다', '#5dff8a'); SFX.got(); break;
    case 'dfx': if (m.hit) toast(`${TEAM_KO[m.tm]}의 해체가 끊겼습니다`, m.tm); break;
    case 'boom': blast.position.set(m.x, m.y, m.z); blastT = 3; bang(0, true, 3); break;
    case 'end': showEnd(m); break;
    case 'pi': send({ t: 'po', s: m.s }); break;
    case 'dev': S.dev = m; console.log('[bh] hidden things', m); break;
  }
}

/* ---------------- lobby, start ---------------- */
function showLobby(m) {
  S.phase = 'lobby';
  $('menuOv').hidden = true; $('hud').hidden = true; $('endOv').hidden && ($('lobbyOv').hidden = false);
  if (!$('endOv').hidden) return;
  $('lbTitle').textContent = `사람 ${m.n} / ${m.max}`;
  $('lbText').textContent = m.go > 0 ? `${m.go}초 뒤 시작합니다. 자리가 비면 봇이 채웁니다.` : '곧 시작합니다…';
  $('lbList').innerHTML = m.names.map(p => `<div class="${p.tm}"><span>${esc(p.n)}</span><span>${TEAM_KO[p.tm]}</span></div>`).join('');
  $('lbInvite').hidden = !S.party;
  if (S.party) $('lbLink').value = inviteLink(S.party);
}
const inviteLink = code => location.origin + location.pathname + '?party=' + code;
function startMatch(m) {
  S.phase = 'play';
  Object.assign(S, { id: m.id, team: m.team, tl: m.tl, sec: m.sec, secs: new Set(m.secs), searched: new Set(m.searched), bomb: null, df: null, dropped: [], pings: [], hint: null, act: null, result: null, fr: 0 });
  S.terms = m.terms;
  for (const o of termObjs.values()) scene.remove(o);
  termObjs.clear();
  for (const t of S.terms) { const g = terminalMesh(); g.position.set(t.x, t.y, t.z); g.rotation.y = Math.atan2(-t.x, -t.z); scene.add(g); termObjs.set(t.id, g); paintTerm(t); }
  if (GUNS.includes(m.w)) gun = m.w;
  Object.assign(me, { x: m.x, y: m.y, z: m.z, vx: 0, vy: 0, vz: 0, alive: true, hp: 100 });
  camYaw = m.yaw; S.sp = 0;
  mag = WEAPONS[gun].mag; res = WEAPONS[gun].reserve; reloadEnd = 0;
  if (model) { disposeSoldier(model); scene.remove(model); }
  model = makeSoldier(m.team, kit.gear, gun); scene.add(model);
  for (const k of ['menuOv', 'lobbyOv', 'endOv']) $(k).hidden = true;
  $('hud').hidden = false; $('downOv').hidden = true;
  banner(TEAM_KO[m.team], `폭탄: ${sectorName(m.sec)} 구역 · 열쇠 조각 ${BH.need}개로 해체 키트를 만드세요`, TC[m.team]);
  lock();
}
function paintTerm(t) { const g = termObjs.get(t.id); if (!g) return; g.userData.scr.material.color.setHex(t.used ? 0x55606a : 0x3fe0d0); g.userData.b.visible = !t.used; }

/* ---------------- other players ---------------- */
function ensureOther(p) {
  let o = others.get(p.id);
  if (o && o.team === p.tm && o.name === p.n) return o;
  if (o) dropOther(p.id);
  const g = makeSoldier(p.tm, unpackGear(p.g || ''), p.w || 'rifle');
  const mate = p.tm === S.team;
  o = { id: p.id, team: p.tm, name: p.n, model: g, buf: [], alive: true, fr: 0, w: p.w, seen: 0, x: 0, y: 0, z: 0, yaw: 0, sp: 0 };
  o.tag = nameTag(p.n + (p.b ? ' (봇)' : ''), mate ? TC[p.tm] : '#ffd0c8', mate); o.tag.position.y = 2.25; g.add(o.tag);
  o.frTag = nameTag('◆', '#5dff8a', mate); o.frTag.position.y = 2.55; o.frTag.scale.set(0.9, 0.17, 1); o.frTag.visible = false; g.add(o.frTag);
  g.visible = false;
  scene.add(g);
  others.set(p.id, o);
  return o;
}
function dropOther(id) { const o = others.get(id); if (!o) return; scene.remove(o.model); disposeSoldier(o.model); others.delete(id); }
function snapshot(m) {
  const t = nowS(), off = m.ts - t;
  clockOff = clockOff === null || Math.abs(off - clockOff) > 1 ? off : clockOff + (off - clockOff) * 0.05;
  lastSnap = m.ts;
  S.tl = m.tl; S.sc = m.sc; S.kit = m.kit; S.df = m.df; S.dropped = m.dr;
  S.bomb = m.bomb;
  const my = m.me;
  me.hp = my.hp; S.fr = my.fr; S.act = my.act; S.rs = my.rs; S.ping = my.pg;
  if (!my.al && me.alive) { me.alive = false; $('downOv').hidden = false; firing = false; }
  if (t - lastShot > 0.4 && !reloadEnd) { mag = my.a; res = my.r; }
  if (my.sp !== S.sp && my.al) S.sp = my.sp;
  for (const a of m.ps) {
    const [id, x, y, z, yaw, pitch, cr, al, w, ti, fr] = a;
    if (id === S.id) continue;
    const o = others.get(id) || (S.roster.has(id) ? ensureOther(S.roster.get(id)) : null);
    if (!o) continue;
    o.buf.push({ ts: m.ts, x, y, z, yaw, pitch, cr, al });
    if (o.buf.length > 12) o.buf.shift();
    o.seen = m.ts; o.alive = !!al; o.fr = fr;
    if (w !== o.w && WEAPONS[w]) { o.w = w; setWeapon(o.model, w); }
  }
}
function updateOthers(dt) {
  const rt = nowS() + (clockOff || 0) - 0.12;
  for (const o of others.values()) {
    const b = o.buf;
    if (!b.length || o.seen < lastSnap - 0.01) { o.model.visible = false; continue; }   // not in the last snapshot: far away
    let s = b[b.length - 1];
    for (let i = b.length - 1; i > 0; i--) if (b[i - 1].ts <= rt) { const a = b[i - 1], c = b[i], k = clamp((rt - a.ts) / ((c.ts - a.ts) || 1), 0, 1); s = { x: a.x + (c.x - a.x) * k, y: a.y + (c.y - a.y) * k, z: a.z + (c.z - a.z) * k, yaw: a.yaw + wrapA(c.yaw - a.yaw) * k, pitch: c.pitch, cr: c.cr, al: c.al }; break; }
    const sp = Math.hypot(s.x - o.x, s.z - o.z) / Math.max(dt, 1e-3);
    o.sp += (Math.min(9, sp) - o.sp) * Math.min(1, dt * 8);
    Object.assign(o, { x: s.x, y: s.y, z: s.z, yaw: s.yaw, cr: s.cr });
    o.model.visible = true;
    o.model.position.set(s.x, s.y, s.z); o.model.rotation.y = s.yaw;
    o.frTag.visible = o.fr > 0 && o.alive;
    animate(o.model, dt, o.alive ? o.sp : 0, s.pitch, !o.alive, s.cr);
  }
}

/* ---------------- HUD ---------------- */
function toast(text, tm) { const d = document.createElement('div'); d.textContent = text; if (tm) d.className = tm; $('toasts').append(d); setTimeout(() => d.remove(), 4500); while ($('toasts').children.length > 5) $('toasts').firstChild.remove(); }
function banner(title, sub, color) { const b = $('banner'); b.hidden = true; void b.offsetWidth; $('banT').textContent = title; $('banT').style.color = color; $('banS').textContent = sub; b.hidden = false; clearTimeout(banner.t); banner.t = setTimeout(() => { b.hidden = true; }, 4500); }
let hitT = 0;
function hitMark(kill) { $('hitm').className = kill ? 'on kill' : 'on'; hitT = 0.18; SFX.hit(); }
function killFeed(m) {
  const k = S.roster.get(m.k), v = S.roster.get(m.v), d = document.createElement('div');
  const nm = p => p ? `<span class="${p.tm === 'red' ? 'r' : 'b'}">${esc(p.n)}</span>` : '';
  d.innerHTML = k && m.k !== m.v ? `${nm(k)}<span class="w">${esc(WEAPONS[m.w]?.name || '')}${m.hs ? ' · 헤드샷' : ''}</span>${nm(v)}${m.fr ? `<span class="fr">◆${m.fr}</span>` : ''}` : `${nm(v)}<span class="w">사망</span>`;
  $('feed').prepend(d);
  setTimeout(() => d.remove(), 7000);
  while ($('feed').children.length > 6) $('feed').lastChild.remove();
}
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
let lastDistrict = '', districtT = 0;
function dots(n, kitOn) { return Array.from({ length: BH.frags }, (_, i) => `<i class="${i < n ? 'on' : i < BH.need ? 'need' : ''}"></i>`).join(''); }
function updateHud(dt) {
  const W = WEAPONS[gun];
  $('wName').textContent = W.name; $('ammoN').textContent = reloadEnd > nowS() ? '…' : mag; $('resN').textContent = '/ ' + res;
  $('hpB').style.width = me.hp + '%'; $('hpB').style.background = me.hp < 35 ? '#ff5a4a' : '#5fd36a';
  $('hurt').style.opacity = clamp(1 - (nowS() - me.hurtAt) * 1.5, 0, 1) * 0.8 + (me.hp < 30 && me.alive ? 0.25 : 0);
  if (hitT > 0) { hitT -= dt; if (hitT <= 0) $('hitm').className = ''; }
  $('cross').style.transform = `scale(${1 + bloom * 30})`;
  const k = `${S.sc}|${S.kit}`;
  if (updateHud.k !== k) { updateHud.k = k; $('redDots').innerHTML = dots(S.sc[0]); $('blueDots').innerHTML = dots(S.sc[1]); $('redKit').textContent = S.kit[0] ? '키트 완성' : ''; $('blueKit').textContent = S.kit[1] ? '키트 완성' : ''; }
  $('clock').textContent = fmt(S.tl); $('clock').classList.toggle('low', S.tl <= 60);
  const myKit = S.kit[S.team === 'red' ? 0 : 1];
  $('bombLine').innerHTML = S.bomb ? `폭탄: <b>${myKit ? '위치 표시됨' : '보임'}</b> · ${Math.round(Math.hypot(S.bomb[0] - me.x, S.bomb[2] - me.z))} m` : `폭탄: <b>${esc(sectorName(S.sec))}</b> 구역 어딘가`;
  $('myFr').textContent = S.fr ? `◆ 조각 ${S.fr}개 보유 · 30초마다 상대에게 위치 노출` : '';
  const d = districtAt(me.x, me.z);
  if (d !== lastDistrict) { lastDistrict = d; $('district').textContent = DISTRICTS[d].name; $('district').classList.add('on'); districtT = 3; }
  if (districtT > 0) { districtT -= dt; if (districtT <= 0) $('district').classList.remove('on'); }
  $('net').textContent = `${S.solo ? '연습' : '온라인'} · 핑 ${S.ping} ms`;
  if (!me.alive) $('downT').textContent = `${Math.max(0, Math.ceil(S.rs))}초 뒤 ${TEAM_KO[S.team]} 기지에서 부활`;
  // what I am holding E for
  $('prog').hidden = !S.act;
  if (S.act) { $('progT').textContent = { search: '뒤지는 중…', hack: '해킹 중…', defuse: '폭탄 해체 중…' }[S.act.k]; $('progB').style.width = S.act.p * 100 + '%'; }
  // somebody is defusing: everyone sees it
  $('dfBar').hidden = !S.df;
  if (S.df) { $('dfBar').className = S.df.tm; $('dfT').textContent = `${TEAM_KO[S.df.tm]} 폭탄 해체 중 ${Math.round(S.df.p * 100)}%`; $('dfB').style.width = S.df.p * 100 + '%'; }
  // the edge signal: toward the nearest hidden fragment within 50 m
  $('edge').hidden = !S.hint || !me.alive;
  if (S.hint) {
    const dx = Math.sin(S.hint.a), dz = Math.cos(S.hint.a);
    const fwd = -dx * Math.sin(camYaw) - dz * Math.cos(camYaw), right = dx * Math.cos(camYaw) - dz * Math.sin(camYaw);
    const th = Math.atan2(right, fwd), cx = innerWidth / 2, cy = innerHeight / 2;
    const r = Math.min(cx / Math.max(1e-3, Math.abs(Math.sin(th))), cy / Math.max(1e-3, Math.abs(Math.cos(th)))) - 30;
    const e = $('edge').firstChild;
    e.style.left = cx + Math.sin(th) * r + 'px'; e.style.top = Math.max(118, cy - Math.cos(th) * r) + 'px';   // below the score bar
    e.firstChild.style.transform = `rotate(${th}rad)`;
    e.style.animationDuration = (0.35 + S.hint.d / 50 * 0.9).toFixed(2) + 's';
  }
}
function paintScore() {
  if ($('scoreOv').hidden) return;
  const rows = [...S.roster.values()].sort((a, b) => (a.tm > b.tm) - (a.tm < b.tm) || b.k - a.k);
  $('scoreBody').innerHTML = `<table class="sc"><tr><th>이름</th><th>팀</th><th class="n">킬</th><th class="n">데스</th><th>역할</th></tr>${rows.map(p => `<tr class="${p.tm}${p.id === S.id ? ' me' : ''}"><td>${esc(p.n)}${p.b ? ' (봇)' : ''}</td><td>${TEAM_KO[p.tm]}</td><td class="n">${p.k}</td><td class="n">${p.d}</td><td>${p.b && p.tm === S.team ? { seek: '탐색형', hunt: '사냥형', guard: '수비형' }[p.role] || '' : ''}</td></tr>`).join('')}</table>`;
}

/* ---------------- input ---------------- */
const K = {};
let mdx = 0, mdy = 0, locked = false, eDown = false;
const playing = () => S.phase === 'play';
const anyOverlay = () => !$('mapOv').hidden || !$('endOv').hidden;
canvas.addEventListener('mousedown', e => {
  if (!playing()) return;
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
  if (!locked) { firing = aiming = false; for (const k in K) K[k] = false; releaseE(); }
});
const requestLock = () => { try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* not now */ } };
const lock = () => { if (playing() && !anyOverlay()) requestLock(); };
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.code === 'Tab') { e.preventDefault(); if (playing()) { $('scoreOv').hidden = false; paintScore(); } return; }
  if (e.code === 'KeyM' && playing()) { e.preventDefault(); toggleMap(); return; }
  if (e.code === 'Escape' && !$('mapOv').hidden) { toggleMap(); return; }
  if (e.code === 'F3') { e.preventDefault(); $('stats').hidden = !$('stats').hidden; return; }
  if (!locked) return;
  K[e.code] = true;
  if (e.code === 'KeyE' && !e.repeat) pressE();
  if (e.code === 'KeyR') reload();
  if (e.code === 'Digit1' || e.code === 'Digit2') { const w = GUNS[+e.code.slice(5) - 1]; if (w && w !== gun) { gun = w; reloadEnd = 0; nextFire = nowS() + 0.35; if (model) setWeapon(model, w); send({ t: 'w', w }); } }
  if (e.code === 'KeyC') me.cr = me.cr ? 0 : 1;
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', e => { K[e.code] = false; if (e.code === 'Tab') $('scoreOv').hidden = true; if (e.code === 'KeyE') releaseE(); });

/* ---------------- E ---------------- */
const DOOR_KO = { 'Take the lift to the roof': '리프트 타고 옥상으로', 'Take the lift down': '리프트 타고 내려가기', 'Go down to the tunnel': '지하 통로로 내려가기', 'Go up to the street': '거리로 올라가기' };
function nearDoor() {
  let best = null, bd = 1.9;
  const cx = chunkOf(me.x), cz = chunkOf(me.z);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const c = chunkData(cx + i, cz + j);
    if (c) for (const d of c.doors) { const dd = Math.hypot(d.x - me.x, d.z - me.z); if (dd < bd && Math.abs(d.y - me.y) < 1.5) { bd = dd; best = d; } }
  }
  return best;
}
// The same choice the server makes (server/bombhunt/room.js useTarget), to show the prompt.
function useTarget() {
  const r = BH.reach, myKit = S.kit[S.team === 'red' ? 0 : 1];
  if (myKit && S.bomb && Math.hypot(S.bomb[0] - me.x, S.bomb[2] - me.z) < r + 0.6 && Math.abs(S.bomb[1] - me.y) < 2.2 && !(S.df && S.df.by !== S.id)) return { k: 'defuse', text: `폭탄 해체 (E를 ${BH.defuse}초 누르기)` };
  for (const t of S.terms) if (!t.used && Math.hypot(t.x - me.x, t.z - me.z) < r && Math.abs(t.y - me.y) < 2) return { k: 'hack', text: `정보원 단말기 해킹 (E를 ${BH.hack}초 누르기)` };
  let best = null, bd = r;
  for (const s of spotsNear(me.x, me.z, r)) { const d = Math.hypot(s.x - me.x, s.z - me.z); if (d < bd && Math.abs(s.y - me.y - 0.8) < 1.6 && !S.searched.has(s.id)) { bd = d; best = s; } }
  if (best) return { k: 'search', text: `${SPOT_KO[best.kind]} 뒤지기 (E 누르고 있기)` };
  const door = nearDoor();
  return door ? { k: 'door', door, text: DOOR_KO[door.label] || door.label } : null;
}
function pressE() {
  if (!me.alive) return;
  const u = useTarget();
  if (!u) return;
  if (u.k === 'door') { Object.assign(me, u.door.to, { vx: 0, vy: 0, vz: 0 }); sendInput(); return; }
  eDown = true; send({ t: 'e', on: 1 });
}
function releaseE() { if (eDown) { eDown = false; send({ t: 'e', on: 0 }); } }
function updatePrompt() {
  let text = '';
  if (me.alive && playing() && !anyOverlay() && !S.act) { const u = useTarget(); if (u) text = `<kbd>E</kbd>${esc(u.text)}`; }
  if (updatePrompt.last !== text) { updatePrompt.last = text; $('prompt').innerHTML = text; $('prompt').hidden = !text; }
}
let markT = 0;
function updateMarks(dt) {   // yellow "?" over things nearby that can still be searched
  if ((markT -= dt) > 0) return;
  markT = 0.3;
  const list = playing() && me.alive ? spotsNear(me.x, me.z, 16).filter(s => !S.searched.has(s.id) && Math.abs(s.y - me.y) < 6).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z)) : [];
  marks.forEach((m, i) => { const s = list[i]; m.visible = !!s; if (s) m.position.set(s.x, s.y + 0.9, s.z); });
}

/* ---------------- moving, the camera, shooting ---------------- */
const chunkBoxes = () => { const c = chunkData(chunkOf(me.x), chunkOf(me.z)); return c.col || c.boxes; };
function updatePlayer(dt, t) {
  camYaw -= mdx * 0.0022 * sens * (aiming ? 0.6 : 1); camPitch = clamp(camPitch - mdy * 0.0022 * sens * (aiming ? 0.6 : 1), -1.25, 1.1); mdx = mdy = 0;
  if (!me.alive) { me.vx *= 0.9; me.vz *= 0.9; moveBody(me, 0, 0, 0, dt); return; }
  const busy = !!S.act;   // holding still while searching, hacking, defusing
  const f = busy ? 0 : (K.KeyW ? 1 : 0) - (K.KeyS ? 1 : 0), s = busy ? 0 : (K.KeyD ? 1 : 0) - (K.KeyA ? 1 : 0);
  let ix = -Math.sin(camYaw) * f + Math.cos(camYaw) * s, iz = -Math.cos(camYaw) * f - Math.sin(camYaw) * s;
  const l = Math.hypot(ix, iz); if (l > 1) { ix /= l; iz /= l; }
  const run = K.ShiftLeft && f > 0 && !aiming && !me.cr;
  if (run) me.cr = 0;
  me.cr = fitStance(me, me.cr, chunkBoxes());
  const speed = me.cr ? PHYS.crouch : aiming ? PHYS.ads + 0.6 : run ? 8.2 : PHYS.walk;
  if (K.Space && me.ground && !busy) { me.vy = PHYS.jump; me.ground = false; if (me.cr) me.cr = 0; }
  moveBody(me, ix, iz, speed, dt);
  [me.x, me.z] = clampArena(me.x, me.z);   // the play area has an edge
  const want = aiming || firing || t < nextFire + 0.5 ? camYaw : l > 0.1 ? Math.atan2(-ix, -iz) : me.yaw;
  let dy = want - me.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); me.yaw += dy * Math.min(1, dt * (aiming ? 20 : 10));
  me.pitch = camPitch;
  bloom = Math.max(0, bloom - dt * 0.12);
  if (firing && reloadEnd < t) tryFire(t);
  if (reloadEnd && t >= reloadEnd) { const W = WEAPONS[gun], n = Math.min(W.mag - mag, res); mag += n; res -= n; reloadEnd = 0; }
}
const V = new THREE.Vector3();
function updateCamera(dt) {
  const ay = aiming ? 1 : 0;
  camDist += ((aiming ? 1.9 : 4.3) - camDist) * Math.min(1, dt * 10);
  const piv = [me.x, me.y + (me.cr ? 1.2 : 1.62) + 0.1 * (1 - ay), me.z];
  const d = dirFrom(camYaw, camPitch), rx = Math.cos(camYaw), rz = -Math.sin(camYaw), side = 0.55 + 0.15 * (1 - ay);
  const from = [piv[0] + rx * side * 0.7, piv[1], piv[2] + rz * side * 0.7];
  const to = [piv[0] - d[0] * camDist + rx * side, piv[1] - d[1] * camDist + 0.15, piv[2] - d[2] * camDist + rz * side];
  const v = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], L = Math.hypot(...v), n = v.map(x => x / L);
  const hit = rayWorld(from, n, L + 0.3), k = Math.max(0.25, Math.min(L, hit - 0.3)), cy = from[1] + n[1] * k;
  cam.position.set(from[0] + n[0] * k, from[1] < -1 ? cy : Math.max(cy, heightAt(from[0] + n[0] * k, from[2] + n[2] * k) + 0.3), from[2] + n[2] * k);
  cam.rotation.set(camPitch, camYaw, 0);
  const fov = aiming ? 52 : 70;
  if (Math.abs(cam.fov - fov) > 0.1) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 12); cam.updateProjectionMatrix(); }
  cam.updateMatrixWorld();
  sky.position.copy(cam.position);
  const under = me.y < -3;   // in a tunnel the sky light is dimmer
  hemi.intensity += ((under ? 0.55 : 1.05) - hemi.intensity) * Math.min(1, dt * 4);
  sun.intensity += ((under ? 0.25 : 1.7) - sun.intensity) * Math.min(1, dt * 4);
  sun.position.set(me.x + 120, me.y + 220, me.z + 70); sun.target.position.set(me.x, me.y, me.z); sun.target.updateMatrixWorld();
}
// the nearest enemy hitbox along a ray (only to aim the crosshair point; the server decides the hit)
function rayOthers(o, d, maxT) {
  let best = maxT;
  for (const q of others.values()) if (q.alive && q.model.visible && q.team !== S.team) { const r = hitbox(o, d, q); if (r.t < best) best = r.t; }
  return best;
}
function tryFire(t) {
  const W = WEAPONS[gun];
  if (t < nextFire) return;
  if (mag <= 0) { reload(); if (!W.auto) firing = false; return; }
  nextFire = t + W.rate; mag--; lastShot = t;
  if (!W.auto) firing = false;
  cam.getWorldDirection(V);
  const co = [cam.position.x, cam.position.y, cam.position.z];
  const moving = Math.hypot(me.vx, me.vz) > 1;
  const sp = Math.min(W.spread.max, (aiming ? W.spread.ads : W.spread.hip) + (moving ? W.spread.move * 0.5 : 0) + bloom);
  bloom = Math.min(W.spread.max, bloom + W.spread.bloom);
  const d = [V.x + (Math.random() - 0.5) * sp * 2, V.y + (Math.random() - 0.5) * sp * 2, V.z + (Math.random() - 0.5) * sp * 2], dl = Math.hypot(...d);
  for (let i = 0; i < 3; i++) d[i] /= dl;
  const tAim = rayOthers(co, d, rayWorld(co, d, W.range));
  const aim = [co[0] + d[0] * tAim, co[1] + d[1] * tAim, co[2] + d[2] * tAim];
  // the server shoots from the eye: send the direction from there to the crosshair point
  const eye = eyeOf(me), b = [aim[0] - eye[0], aim[1] - eye[1], aim[2] - eye[2]], bl = Math.hypot(...b) || 1;
  const yaw = Math.atan2(-b[0], -b[2]), pitch = Math.asin(clamp(b[1] / bl, -1, 1));
  me.yaw = yaw;
  sendInput();
  send({ t: 'f', yaw, pitch });
  const muzzle = [me.x + Math.cos(me.yaw) * 0.25 - Math.sin(me.yaw) * 0.6, me.y + (me.cr ? 1.0 : 1.42), me.z - Math.sin(me.yaw) * 0.25 - Math.cos(me.yaw) * 0.6];
  const bd = b.map(x => x / bl), tb = Math.min(rayWorld(eye, bd, bl + 0.5), bl);
  const pt = [eye[0] + bd[0] * tb, eye[1] + bd[1] * tb, eye[2] + bd[2] * tb];
  tracer(muzzle, pt);
  if (tb < W.range - 1) puff(pt);
  camPitch += W.recoil.v * 0.7; camYaw += (Math.random() - 0.5) * W.recoil.h;
  bang(0, W.heavy);
}
function reload() { const W = WEAPONS[gun]; if (reloadEnd || mag >= W.mag || res <= 0) return; send({ t: 'r' }); reloadEnd = nowS() + W.reload; }
let inT = 0;
function sendInput() { send({ t: 'in', x: me.x, y: me.y, z: me.z, yaw: me.yaw, pitch: me.pitch, cr: me.cr, sp: S.sp, mv: Math.hypot(me.vx, me.vz) > 0.5 ? 1 : 0 }); }

/* ---------------- maps ---------------- */
function toggleMap() {
  const o = $('mapOv');
  if (o.hidden) { o.hidden = false; maps.open(me); maps.view.x = 0; maps.view.z = (ARENA.z0 + ARENA.z1) / 2; maps.view.zoom = 1.45; document.exitPointerLock?.(); }
  else { o.hidden = true; maps.close(); lock(); }
}
// what both maps add on top of the city: the play area, sectors, bases, terminals, team, pings, fragments, the bomb
function overlay(full) {
  return (c, place, k) => {
    const t = nowS(), poly = (x0, z0, x1, z1) => { c.beginPath(); [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].forEach(([x, z], i) => { const [px, py] = place(x, z); i ? c.lineTo(px, py) : c.moveTo(px, py); }); c.closePath(); };
    const myKit = S.kit[S.team === 'red' ? 0 : 1];
    // revealed sectors (green), the bomb's sector (red)
    for (const id of S.secs) { const s = sectorById(id); if (!s) continue; poly(s.x0, s.z0, s.x1, s.z1); c.fillStyle = 'rgba(93,255,138,0.16)'; c.fill(); c.strokeStyle = 'rgba(93,255,138,0.8)'; c.lineWidth = 2; c.stroke(); }
    const bs = sectorById(S.sec);
    if (bs && !S.bomb) { poly(bs.x0, bs.z0, bs.x1, bs.z1); c.fillStyle = `rgba(255,60,40,${0.12 + 0.08 * Math.sin(t * 4)})`; c.fill(); c.strokeStyle = 'rgba(255,90,74,0.9)'; c.lineWidth = 2; c.stroke(); }
    if (full) {
      c.strokeStyle = 'rgba(255,255,255,0.18)'; c.lineWidth = 1; c.font = '600 13px Rajdhani, sans-serif'; c.textAlign = 'left'; c.textBaseline = 'top';
      for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { const s = sectorAt(i, j); poly(s.x0, s.z0, s.x1, s.z1); c.stroke(); const [px, py] = place(s.x0, s.z0); c.fillStyle = 'rgba(255,255,255,0.55)'; c.fillText(s.id, px + 4, py + 3); }
    }
    poly(ARENA.x0, ARENA.z0, ARENA.x1, ARENA.z1); c.setLineDash([8, 6]); c.strokeStyle = '#ffd21f'; c.lineWidth = 2.5; c.stroke(); c.setLineDash([]);
    for (const tm of ['red', 'blue']) { const b = BASES[tm], [px, py] = place(b.x, b.z); c.fillStyle = TC[tm]; c.strokeStyle = '#000'; c.lineWidth = 2; c.fillRect(px - 7, py - 7, 14, 14); c.strokeRect(px - 7, py - 7, 14, 14); c.fillStyle = '#fff'; c.font = 'bold 11px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(tm === 'red' ? 'R' : 'B', px, py + 0.5); }
    for (const tr of S.terms) { const [px, py] = place(tr.x, tr.z); c.fillStyle = tr.used ? '#6c7780' : '#3fe0d0'; c.strokeStyle = '#002a26'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(px, py - 6); c.lineTo(px + 6, py); c.lineTo(px, py + 6); c.lineTo(px - 6, py); c.closePath(); c.fill(); c.stroke(); }
    for (const [, x, , z] of S.dropped) { const [px, py] = place(x, z); c.fillStyle = '#5dff8a'; c.strokeStyle = '#003311'; c.lineWidth = 1.5; c.save(); c.translate(px, py); c.rotate(Math.PI / 4); c.fillRect(-5, -5, 10, 10); c.strokeRect(-5, -5, 10, 10); c.restore(); }
    for (const o of others.values()) {
      if (!o.model.visible) continue;
      const mate = o.team === S.team, heard = t - (S.heard.get(o.id) || -9) < 1.6;
      if (!mate && !heard) continue;   // enemies show only right after they fire
      const [px, py] = place(o.x, o.z);
      c.fillStyle = o.alive ? TC[o.team] : '#555'; c.strokeStyle = '#000'; c.lineWidth = 1.5; c.beginPath(); c.arc(px, py, mate ? 5 : 4, 0, 7); c.fill(); c.stroke();
      if (o.fr && mate) { c.strokeStyle = '#5dff8a'; c.lineWidth = 2; c.beginPath(); c.arc(px, py, 8, 0, 7); c.stroke(); }
    }
    S.pings = S.pings.filter(p => p.until > t);
    for (const p of S.pings) { const [px, py] = place(p.x, p.z), a = (p.until - t) / BH.pingShow; c.strokeStyle = `rgba(255,90,74,${a})`; c.lineWidth = 3; c.beginPath(); c.arc(px, py, 6 + (1 - a) * 18, 0, 7); c.stroke(); c.fillStyle = '#ff5a4a'; c.beginPath(); c.arc(px, py, 4, 0, 7); c.fill(); }
    if (S.bomb) { const [px, py] = place(S.bomb[0], S.bomb[2]); c.strokeStyle = '#ff3b30'; c.lineWidth = 4; const r = 7 + Math.sin(t * 6) * 1.5; c.beginPath(); c.moveTo(px - r, py - r); c.lineTo(px + r, py + r); c.moveTo(px + r, py - r); c.lineTo(px - r, py + r); c.stroke(); if (myKit) { c.beginPath(); c.arc(px, py, r + 6, 0, 7); c.stroke(); } }
  };
}
const miniOver = overlay(false), fullOver = overlay(true);

/* ---------------- results ---------------- */
function showEnd(m) {
  S.result = m;
  S.phase = 'end';
  document.exitPointerLock?.();
  releaseE();
  $('endOv').hidden = false; $('hud').hidden = true; $('lobbyOv').hidden = true;
  const mine = m.win === S.team;
  $('enWin').textContent = m.win === 'draw' ? '무승부' : `${TEAM_KO[m.win]} 승리!`;
  $('enWin').className = m.win;
  $('enWhy').textContent = m.why === 'defuse' ? '폭탄 해체' : `시간 종료: 폭탄 폭발 · 조각 레드 ${m.sc.red} : 블루 ${m.sc.blue}`;
  const mvp = m.ps.find(p => p.id === m.mvp);
  $('enMvp').innerHTML = mvp ? `MVP <b>${esc(mvp.n)}</b>${mvp.b ? ' (봇)' : ''} · ${mvp.score}점 (킬 ${mvp.k}, 조각 ${mvp.pu}, 해킹 ${mvp.hk}${mvp.df ? ', 해체' : ''})` : '';
  const rows = m.ps.slice().sort((a, b) => (a.tm > b.tm) - (a.tm < b.tm) || b.score - a.score);
  $('enTable').innerHTML = `<table class="sc"><tr><th>이름</th><th class="n">킬</th><th class="n">데스</th><th class="n">조각</th><th class="n">해킹</th><th class="n">해체</th><th class="n">점수</th></tr>${rows.map(p => `<tr class="${p.tm}${p.id === S.id ? ' me' : ''}"><td>${p.id === m.mvp ? '★ ' : ''}${esc(p.n)}${p.b ? ' (봇)' : ''}</td><td class="n">${p.k}</td><td class="n">${p.d}</td><td class="n">${p.pu}</td><td class="n">${p.hk}</td><td class="n">${p.df}</td><td class="n">${p.score}</td></tr>`).join('')}</table>`;
  drawPaths(m);
  if (m.win !== 'draw') (mine ? SFX.win : SFX.lose)();
  // remember roughly how well I play, so "auto" bots fit me next time
  const p = m.ps.find(q => q.id === S.id);
  if (p) { const perf = clamp(0.5 + (p.k - p.d) * 0.05 + p.pu * 0.06 + p.hk * 0.02 + p.df * 0.12 + (mine ? 0.05 : -0.05), 0.05, 0.95); store.set('bh-skill', (clamp(+store.get('bh-skill', 0.5) || 0.5, 0, 1) * 0.75 + perf * 0.25).toFixed(3)); }
  let left = m.next;
  clearInterval(showEnd.iv);
  $('enNext').textContent = `${left}초 뒤 같은 방에서 다음 판이 시작됩니다.`;
  showEnd.iv = setInterval(() => { left--; $('enNext').textContent = left > 0 ? `${left}초 뒤 같은 방에서 다음 판이 시작됩니다.` : '다음 판을 준비하는 중…'; if (left <= 0) clearInterval(showEnd.iv); }, 1000);
}
function drawPaths(m) {
  const cv = $('enMap'), c = cv.getContext('2d'), W = cv.width, s = maps.scale;
  const sx = maps.toPx(ARENA.x0), sz = maps.toPx(ARENA.z0), sw = (ARENA.x1 - ARENA.x0) * s, sh = (ARENA.z1 - ARENA.z0) * s;
  c.fillStyle = '#1d2a33'; c.fillRect(0, 0, W, W);
  c.drawImage(maps.image, sx, sz, sw, sh, 0, 0, W, W);
  c.fillStyle = 'rgba(10,14,18,0.35)'; c.fillRect(0, 0, W, W);
  const place = (x, z) => [(x - ARENA.x0) / (ARENA.x1 - ARENA.x0) * W, (z - ARENA.z0) / (ARENA.z1 - ARENA.z0) * W];
  for (const tm of ['red', 'blue']) { const [px, py] = place(BASES[tm].x, BASES[tm].z); c.fillStyle = TC[tm]; c.fillRect(px - 6, py - 6, 12, 12); }
  const col = ['#ff5a4a', '#4fa8ff', '#b8c0c6'];
  for (const path of m.paths) {
    c.lineWidth = 3; c.lineCap = 'round';
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], k = a[2] !== 2 ? a[2] : b[2];
      c.strokeStyle = col[k]; c.setLineDash(k === 2 ? [4, 4] : []);
      c.beginPath(); c.moveTo(...place(a[0], a[1])); c.lineTo(...place(b[0], b[1])); c.stroke();
    }
    c.setLineDash([]);
    const [hx, hy] = place(path[0][0], path[0][1]);
    c.strokeStyle = '#5dff8a'; c.lineWidth = 2; c.beginPath(); c.moveTo(hx, hy - 6); c.lineTo(hx + 6, hy); c.lineTo(hx, hy + 6); c.lineTo(hx - 6, hy); c.closePath(); c.stroke();
    const e = path[path.length - 1], [ex, ey] = place(e[0], e[1]);
    c.fillStyle = col[e[2]]; c.beginPath(); c.arc(ex, ey, 4, 0, 7); c.fill();
  }
  const [bx, by] = place(m.bomb[0], m.bomb[1]);
  c.strokeStyle = '#ffd21f'; c.lineWidth = 4; c.beginPath(); c.moveTo(bx - 8, by - 8); c.lineTo(bx + 8, by + 8); c.moveTo(bx + 8, by - 8); c.lineTo(bx - 8, by + 8); c.stroke();
}

/* ---------------- the props, each frame ---------------- */
function updateProps(t) {
  const want = new Set(S.dropped.map(d => d[0]));
  for (const [i, g] of fragObjs) if (!want.has(i)) { scene.remove(g); fragObjs.delete(i); }
  for (const [i, x, y, z] of S.dropped) {
    let g = fragObjs.get(i);
    if (!g) { g = fragMesh(); scene.add(g); fragObjs.set(i, g); }
    g.position.set(x, y, z); g.userData.m.rotation.y = t * 2; g.userData.m.position.y = 0.6 + Math.sin(t * 3) * 0.1;
  }
  bombObj.visible = !!S.bomb && playing();
  if (S.bomb) {
    bombObj.position.set(...S.bomb);
    bombObj.userData.led.visible = Math.sin(t * (S.df ? 18 : 6)) > 0;
    bombObj.userData.b.visible = !!S.kit[S.team === 'red' ? 0 : 1] || !!S.df;
  }
}

/* ---------------- menu ---------------- */
$('nameIn').value = myName;
$('nameIn').addEventListener('change', () => { myName = cleanName($('nameIn').value); $('nameIn').value = myName; saveName(myName); });
$('sensIn').value = sens; $('sensOut').textContent = sens.toFixed(1);
$('sensIn').addEventListener('input', () => { sens = +$('sensIn').value; $('sensOut').textContent = sens.toFixed(1); store.set('velos-sens', sens); });
$('shadowIn').checked = shadows;
$('shadowIn').addEventListener('change', () => { store.set('velos-shadows', $('shadowIn').checked ? '1' : '0'); $('status').textContent = '그림자 설정은 페이지를 새로 고치면 바뀝니다.'; });
$('diffIn').value = store.get('bh-diff', 'auto');
$('diffIn').addEventListener('change', () => store.set('bh-diff', $('diffIn').value));
if (partyOk(urlParty)) { $('partyNote').hidden = false; $('partyNote').textContent = '친구의 초대 링크로 왔습니다. 빠른 시작을 누르면 친구와 같은 팀으로 들어갑니다.'; }
const ready = () => { if (!model && !booted) { $('status').textContent = '도시를 만드는 중… 잠시만요.'; return false; } audio(); return true; };
$('quick').onclick = () => { if (ready()) connect(partyOk(urlParty) ? { party: urlParty } : {}); };
$('solo').onclick = () => { if (ready()) connect({ solo: true }); };
$('inviteBtn').onclick = async () => {
  if (!ready()) return;
  const a = new Uint8Array(10); crypto.getRandomValues(a);
  const code = [...a].map(b => 'abcdefghijkmnpqrstuvwxyz23456789'[b & 31]).join('');
  const link = inviteLink(code);
  try { await navigator.clipboard.writeText(link); $('status').textContent = '초대 링크를 복사했습니다. 친구에게 보내 주세요.'; } catch { $('status').textContent = link; }
  connect({ party: code });
};
$('lbCopy').onclick = async () => { try { await navigator.clipboard.writeText($('lbLink').value); $('lbCopy').textContent = '복사됨'; } catch { $('lbLink').select(); } };
$('lbLeave').onclick = () => leave();
$('enLeave').onclick = () => leave();
$('enStay').onclick = () => { $('enStay').textContent = '다음 판을 기다리는 중…'; };

/* ---------------- the loop ---------------- */
let last = nowS(), fps = 60, statT = 0, miniT = 0, booted = false;
function frame() {
  requestAnimationFrame(frame);
  const t = nowS(), dt = Math.min(0.05, t - last); last = t;
  fps += (1 / Math.max(1e-3, t - (frame.t || t - 1 / 60)) - fps) * 0.05; frame.t = t;
  if (booted) tick(dt, t);
}
function tick(dt, t) {
  const live = playing();
  if (live) updatePlayer(dt, t);
  if (model) { model.visible = live; model.position.set(me.x, me.y, me.z); model.rotation.y = me.yaw; animate(model, dt, me.alive ? Math.hypot(me.vx, me.vz) : 0, me.pitch, !me.alive, me.cr); }
  if (live) updateCamera(dt);
  else { const a = t * 0.03; cam.position.set(Math.sin(a) * 420, 160, Math.cos(a) * 420 - 80); cam.lookAt(0, 0, -80); cam.updateMatrixWorld(); sky.position.copy(cam.position); sun.position.set(cam.position.x + 120, 220, cam.position.z + 70); sun.target.position.set(cam.position.x, 0, cam.position.z); sun.target.updateMatrixWorld(); }
  stream.update(cam);
  updateOthers(dt);
  updateProps(t);
  updateMarks(dt);
  updateFx(dt);
  if (live) {
    updateHud(dt); updatePrompt();
    if ((inT -= dt) <= 0 && me.alive) { inT = 0.05; sendInput(); }
    if ((miniT -= dt) <= 0) {
      miniT = 1 / 30;
      maps.pathTo(me, maps.waypoint, t);
      if ($('mapOv').hidden) maps.drawMini(me, camYaw, [], miniOver); else maps.drawFull(me, camYaw, [], fullOver);
    }
  }
  maps.step(maps.ready() ? 0 : 6);
  R.render(scene, cam);
  if (!$('stats').hidden && (statT -= dt) <= 0) {
    statT = 0.25;
    const s = stream.stats, i = R.info.render;
    $('stats').textContent = `${fps.toFixed(0)} fps · ${i.calls} draw calls · ${(i.triangles / 1000).toFixed(0)}k triangles\nchunks ${s.chunks} loaded, ${s.visible} in view, ${s.queue} waiting · x ${me.x.toFixed(0)} y ${me.y.toFixed(1)} z ${me.z.toFixed(0)}`;
  }
}

// On a local dev server: window.bh for poking at the game from the console (see docs/bomb-hunt.md).
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  window.bh = { me, S, others, stream, maps, keys: K, send, get fps() { return fps; }, tp(x, z, y = heightAt(x, z)) { Object.assign(me, { x, y, z, vx: 0, vy: 0, vz: 0 }); }, look(yaw, pitch = camPitch) { camYaw = yaw; camPitch = pitch; }, fire(on = true) { firing = on; }, pressE, releaseE, useTarget, renderer: R, cam,
    where() { send({ t: 'dev' }); return 'asked the server (needs BH_DEV=1): see bh.S.dev'; } };
}

/* ---------------- start ---------------- */
(async function boot() {
  $('status').textContent = '도시를 만드는 중…';
  await Promise.race([soldierReady, new Promise(r => setTimeout(r, 6000))]).catch(() => {});
  model = makeSoldier('red', kit.gear, gun);
  model.visible = false;
  scene.add(model);
  cam.position.set(0, 160, 340); cam.lookAt(0, 0, -80); cam.updateMatrixWorld();
  stream.warm(cam);
  booted = true;
  requestAnimationFrame(frame);
  $('status').textContent = '';
})();
