// The minimap (turns with the camera), the full map on M, waypoints, and a GPS line along the arterial roads.
// The city picture is painted once from the same world data the streamer draws, a few chunks per frame.
import { WORLD, DISTRICTS, LANDMARKS, chunkData, districtOf, roadAt, heightAt, mountainness } from '../shared/velos/world.js';

const H = WORLD.half, SIZE = WORLD.half * 2, PX = 1100;   // picture size: about 2.2 m per pixel
const S = PX / SIZE;
const toPx = v => (v + H) * S;

export function createMaps({ mini, full, fullWrap, coords }) {
  const img = document.createElement('canvas'); img.width = img.height = PX;
  const g = img.getContext('2d');
  // ground: district colours, mountain shading, water
  const bg = g.createImageData(PX, PX);
  for (let j = 0; j < PX; j++) for (let i = 0; i < PX; i++) {
    const x = i / S - H, z = j / S - H, d = z > WORLD.shore ? 'sea' : districtOf(Math.floor(i / S / WORLD.chunk), Math.floor(j / S / WORLD.chunk));
    let col = hex(DISTRICTS[d].map);
    if (d === 'mountains' || mountainness(x, z) > 0) {
      const h = heightAt(x, z), k = Math.min(1, h / 170);
      col = h > 150 ? [222, 226, 230] : [85 + 60 * k, 105 + 40 * k, 63 + 50 * k];
      if (roadAt(x, z) === 1) col = [70, 70, 72];
    }
    const o = (j * PX + i) * 4;
    bg.data[o] = col[0]; bg.data[o + 1] = col[1]; bg.data[o + 2] = col[2]; bg.data[o + 3] = 255;
  }
  g.putImageData(bg, 0, 0);
  let next = 0;   // next chunk to paint
  function paintChunk(k) {
    const c = chunkData(Math.floor(k / WORLD.n), k % WORLD.n);
    if (!c || c.district === 'mountains') { if (c) drawBuildings(c); return; }
    for (const p of c.paint) {
      if (p.layer === 0 || p.lod === 0) continue;
      g.fillStyle = css(p.c, p.layer === 1 ? 0.85 : 1);
      g.fillRect(toPx(p.r[0]), toPx(p.r[1]), Math.max(0.6, (p.r[2] - p.r[0]) * S), Math.max(0.6, (p.r[3] - p.r[1]) * S));
    }
    drawBuildings(c);
  }
  function drawBuildings(c) {
    for (const b of c.buildings) {
      const k = Math.min(1, b.h / 120);
      g.fillStyle = `rgb(${200 - 70 * k},${196 - 70 * k},${190 - 60 * k})`;
      g.fillRect(toPx(b.x0), toPx(b.z0), (b.x1 - b.x0) * S, (b.z1 - b.z0) * S);
      g.strokeStyle = 'rgba(40,40,40,0.35)'; g.lineWidth = 0.5;
      g.strokeRect(toPx(b.x0), toPx(b.z0), (b.x1 - b.x0) * S, (b.z1 - b.z0) * S);
    }
    for (const p of c.parts) if (p.c === 0xb03a2e || p.c === 0x2f5f9a || p.c === 0x3f7f4a || p.c === 0xd0802a) {   // containers show as colour
      g.fillStyle = css(p.c); g.fillRect(toPx(p.b[0]), toPx(p.b[2]), (p.b[3] - p.b[0]) * S, (p.b[5] - p.b[2]) * S);
    }
  }
  const ready = () => next >= WORLD.n * WORLD.n;

  /* ---------------- GPS along the arterial grid ---------------- */
  const LINES = Array.from({ length: WORLD.n - 1 }, (_, i) => -H + (i + 1) * WORLD.chunk);
  const node = (i, j) => ({ x: LINES[i], z: LINES[j] });
  const linked = (a, b) => { const x = (a.x + b.x) / 2, z = (a.z + b.z) / 2; return roadAt(x, z) === 1 && roadAt((a.x + x) / 2, (a.z + z) / 2) === 1 && roadAt((b.x + x) / 2, (b.z + z) / 2) === 1; };
  const nearest = (x, z) => {
    let best = null, bd = Infinity;
    for (let i = 0; i < LINES.length; i++) for (let j = 0; j < LINES.length; j++) {
      const n = node(i, j);
      if (roadAt(n.x, n.z) !== 1) continue;
      const d = Math.hypot(n.x - x, n.z - z);
      if (d < bd) { bd = d; best = [i, j]; }
    }
    return best;
  };
  function route(from, to) {
    const a = nearest(from.x, from.z), b = nearest(to.x, to.z);
    if (!a || !b) return [from, to];
    const key = ([i, j]) => i * 32 + j, open = [[0, a]], cost = new Map([[key(a), 0]]), prev = new Map();
    while (open.length) {
      open.sort((p, q) => p[0] - q[0]);
      const [, cur] = open.shift();
      if (cur[0] === b[0] && cur[1] === b[1]) break;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = [cur[0] + di, cur[1] + dj];
        if (n[0] < 0 || n[1] < 0 || n[0] >= LINES.length || n[1] >= LINES.length || !linked(node(...cur), node(...n))) continue;
        const c = cost.get(key(cur)) + WORLD.chunk;
        if (c < (cost.get(key(n)) ?? Infinity)) {
          cost.set(key(n), c); prev.set(key(n), cur);
          const nn = node(...n), bn = node(...b);
          open.push([c + Math.abs(nn.x - bn.x) + Math.abs(nn.z - bn.z), n]);
        }
      }
    }
    if (!cost.has(key(b))) return [from, to];
    const path = [];
    for (let p = b; p; p = prev.get(key(p))) path.unshift(node(...p));
    return [from, ...path, to];
  }

  /* ---------------- drawing ---------------- */
  const view = { x: 0, z: 0, zoom: 1, open: false, drag: null, hover: null };
  let waypoint = null, gps = null, gpsFor = '', gpsAt = 0;
  function setWaypoint(p) { waypoint = p ? { x: Math.round(p.x), z: Math.round(p.z) } : null; gpsFor = ''; }
  function pathTo(me, target, t) {
    const k = target ? `${target.x},${target.z}` : '';
    if (!target) { gps = null; gpsFor = ''; return; }
    if (k !== gpsFor || t - gpsAt > 2) { gps = route({ x: me.x, z: me.z }, target); gpsFor = k; gpsAt = t; }
    else if (gps) gps[0] = { x: me.x, z: me.z };
  }

  // marks: [{ x, z, kind: 'mission'|'objective'|'party'|'enemy'|'item', label }]
  // extra(ctx, place, metresToPx): optional, draws more on top of the city (bomb hunt uses it)
  function drawMini(me, yaw, marks, extra) {
    const c = mini.getContext('2d'), W = mini.width, R = W / 2, scale = W / 320;   // 320 m across
    c.save();
    c.clearRect(0, 0, W, W);
    c.beginPath(); c.arc(R, R, R - 2, 0, Math.PI * 2); c.clip();
    c.fillStyle = '#25313a'; c.fillRect(0, 0, W, W);
    c.translate(R, R); c.rotate(yaw); c.scale(scale / S, scale / S); c.translate(-toPx(me.x), -toPx(me.z));
    c.drawImage(img, 0, 0);
    c.setTransform(1, 0, 0, 1, 0, 0);
    const place = (x, z) => {
      const dx = (x - me.x) * scale, dz = (z - me.z) * scale, cs = Math.cos(yaw), sn = Math.sin(yaw);
      return [R + dx * cs - dz * sn, R + dx * sn + dz * cs];
    };
    if (extra) { c.save(); extra(c, place, scale); c.restore(); }
    if (gps && gps.length > 1) {
      c.strokeStyle = 'rgba(200,90,230,0.9)'; c.lineWidth = 3; c.beginPath();
      gps.forEach((p, i) => { const [x, y] = place(p.x, p.z); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke();
    }
    for (const m of marks) {
      let [x, y] = place(m.x, m.z);
      const dx = x - R, dy = y - R, d = Math.hypot(dx, dy), edge = d > R - 10;
      if (edge && (m.kind === 'enemy' || m.kind === 'item')) continue;
      if (edge) { x = R + dx / d * (R - 10); y = R + dy / d * (R - 10); }
      pin(c, x, y, m.kind, edge);
    }
    if (waypoint) { let [x, y] = place(waypoint.x, waypoint.z); const dx = x - R, dy = y - R, d = Math.hypot(dx, dy); if (d > R - 10) { x = R + dx / d * (R - 10); y = R + dy / d * (R - 10); } pin(c, x, y, 'waypoint'); }
    // you, pointing up (the map turns instead)
    c.fillStyle = '#fff'; c.strokeStyle = '#111'; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(R, R - 8); c.lineTo(R + 6, R + 6); c.lineTo(R, R + 3); c.lineTo(R - 6, R + 6); c.closePath(); c.fill(); c.stroke();
    // north
    const [nx, ny] = [R - Math.sin(-yaw) * (R - 12), R - Math.cos(-yaw) * (R - 12)];
    c.fillStyle = '#e8e8e8'; c.font = 'bold 12px Rajdhani, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('N', nx, ny);
    c.restore();
    c.strokeStyle = 'rgba(255,255,255,0.6)'; c.lineWidth = 2; c.beginPath(); c.arc(R, R, R - 2, 0, Math.PI * 2); c.stroke();
  }

  function drawFull(me, yaw, marks, extra) {
    const W = full.width = fullWrap.clientWidth, Hh = full.height = fullWrap.clientHeight, c = full.getContext('2d');
    const fit = Math.min(W, Hh) / PX * view.zoom;
    c.fillStyle = '#1d2a33'; c.fillRect(0, 0, W, Hh);
    const sx = W / 2 - toPx(view.x) * fit, sy = Hh / 2 - toPx(view.z) * fit;
    c.imageSmoothingEnabled = view.zoom < 2.5;
    c.drawImage(img, sx, sy, PX * fit, PX * fit);
    const place = (x, z) => [sx + toPx(x) * fit, sy + toPx(z) * fit];
    c.font = '600 15px Rajdhani, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const labels = [['mountains', 0, -1050], ['slums', -720, -160], ['downtown', 0, -330], ['industrial', 760, -160], ['harbor', 300, 800], ['sea', 400, 1060]];
    for (const [d, x, z] of labels) { const [px, py] = place(x, z); c.fillStyle = 'rgba(0,0,0,0.55)'; c.fillText(DISTRICTS[d].name.toUpperCase(), px + 1, py + 1); c.fillStyle = '#f2efe6'; c.fillText(DISTRICTS[d].name.toUpperCase(), px, py); }
    c.font = '500 12px Rajdhani, sans-serif';
    for (const k of ['square', 'station', 'lighthouse']) { const L = LANDMARKS[k], [px, py] = place(L.x, L.z); c.fillStyle = '#fff'; c.fillRect(px - 2, py - 2, 4, 4); c.fillText(L.name, px, py + 11); }
    if (extra) { c.save(); extra(c, place, fit * S); c.restore(); }
    if (gps && gps.length > 1) { c.strokeStyle = 'rgba(200,90,230,0.95)'; c.lineWidth = 3; c.beginPath(); gps.forEach((p, i) => { const [x, y] = place(p.x, p.z); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke(); }
    for (const m of marks) { if (m.kind === 'enemy') continue; const [x, y] = place(m.x, m.z); pin(c, x, y, m.kind); if (m.label && m.kind === 'mission') { c.fillStyle = '#ffe14d'; c.fillText(m.label, x, y - 16); } }
    if (waypoint) { const [x, y] = place(waypoint.x, waypoint.z); pin(c, x, y, 'waypoint'); }
    const [px, py] = place(me.x, me.z);
    c.save(); c.translate(px, py); c.rotate(-yaw); c.fillStyle = '#fff'; c.strokeStyle = '#111'; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(0, -9); c.lineTo(7, 7); c.lineTo(0, 3); c.lineTo(-7, 7); c.closePath(); c.fill(); c.stroke(); c.restore();
    if (view.hover) coords.textContent = `x ${Math.round(view.hover.x)}, z ${Math.round(view.hover.z)} · ${DISTRICTS[view.hover.z > WORLD.shore ? 'sea' : districtOf(Math.floor((view.hover.x + H) / WORLD.chunk), Math.floor((view.hover.z + H) / WORLD.chunk))].name}`;
  }
  function fromScreen(e) {
    const r = full.getBoundingClientRect(), fit = Math.min(full.width, full.height) / PX * view.zoom;
    const sx = full.width / 2 - toPx(view.x) * fit, sy = full.height / 2 - toPx(view.z) * fit;
    return { x: (e.clientX - r.left - sx) / fit / S - H, z: (e.clientY - r.top - sy) / fit / S - H };
  }
  full.addEventListener('wheel', e => { e.preventDefault(); const a = fromScreen(e); view.zoom = Math.max(1, Math.min(8, view.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2))); const b = fromScreen(e); view.x += a.x - b.x; view.z += a.z - b.z; }, { passive: false });
  full.addEventListener('pointerdown', e => { view.drag = { x: e.clientX, y: e.clientY, vx: view.x, vz: view.z, moved: false, b: e.button }; full.setPointerCapture(e.pointerId); });
  full.addEventListener('pointermove', e => {
    view.hover = fromScreen(e);
    const d = view.drag;
    if (!d) return;
    const fit = Math.min(full.width, full.height) / PX * view.zoom / S;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = true;
    if (d.moved) { view.x = d.vx - (e.clientX - d.x) / fit; view.z = d.vz - (e.clientY - d.y) / fit; }
  });
  full.addEventListener('pointerup', e => {
    const d = view.drag; view.drag = null;
    if (!d || d.moved) return;
    if (d.b === 2) setWaypoint(null);
    else { const p = fromScreen(e); if (Math.abs(p.x) < H && Math.abs(p.z) < H) setWaypoint(p); }
  });
  full.addEventListener('contextmenu', e => e.preventDefault());

  return {
    // paint a few more chunks of the city picture; true once it is finished
    step(n = 6) { for (let i = 0; i < n && next < WORLD.n * WORLD.n; i++) paintChunk(next++); return ready(); },
    ready, drawMini, drawFull, setWaypoint, pathTo, route, image: img, toPx, scale: S, view,
    get waypoint() { return waypoint; },
    open(me) { view.open = true; view.x = me.x; view.z = me.z; view.zoom = 2; },
    close() { view.open = false; },
    get isOpen() { return view.open; },
  };
}

function pin(c, x, y, kind, edge) {
  c.save();
  c.translate(x, y);
  if (kind === 'mission') { c.fillStyle = '#ffd21f'; c.strokeStyle = '#3a2a00'; c.lineWidth = 2; c.beginPath(); c.arc(0, 0, edge ? 5 : 7, 0, Math.PI * 2); c.fill(); c.stroke(); if (!edge) { c.fillStyle = '#3a2a00'; c.font = 'bold 10px sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('!', 0, 0.5); } }
  else if (kind === 'objective') { c.fillStyle = '#ffe14d'; c.strokeStyle = '#000'; c.lineWidth = 1.5; c.rotate(Math.PI / 4); c.fillRect(-5, -5, 10, 10); c.strokeRect(-5, -5, 10, 10); }
  else if (kind === 'waypoint') { c.fillStyle = '#d04fe8'; c.strokeStyle = '#2a0033'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(0, 0); c.lineTo(-6, -10); c.arc(0, -11, 6, Math.PI, 0); c.closePath(); c.fill(); c.stroke(); }
  else if (kind === 'party') { c.fillStyle = '#4fb8ff'; c.strokeStyle = '#002033'; c.lineWidth = 1.5; c.beginPath(); c.arc(0, 0, 5, 0, Math.PI * 2); c.fill(); c.stroke(); }
  else if (kind === 'player') { c.fillStyle = '#e8e8e8'; c.beginPath(); c.arc(0, 0, 3, 0, Math.PI * 2); c.fill(); }
  else if (kind === 'enemy') { c.fillStyle = '#ff3b30'; c.beginPath(); c.arc(0, 0, 3.5, 0, Math.PI * 2); c.fill(); }
  else if (kind === 'item') { c.fillStyle = '#5dff8a'; c.strokeStyle = '#003311'; c.lineWidth = 1.5; c.fillRect(-4, -4, 8, 8); c.strokeRect(-4, -4, 8, 8); }
  c.restore();
}
const hex = s => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const css = (c, a = 1) => `rgba(${(c >> 16) & 255},${(c >> 8) & 255},${c & 255},${a})`;
