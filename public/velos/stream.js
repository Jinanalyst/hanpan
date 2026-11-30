// Streams Velos City around the camera. Each 160 m chunk is drawn at one of three levels of detail:
//   0 (near, ~250 m): every part, layered road paint, props, trees     — about 6 draw calls
//   1 (mid,  ~580 m): buildings, stairs and roof caps, a 4 m colour grid for the ground — 3 draw calls
//   2 (far,  ~1 km):  building blocks only, an 8-16 m ground grid       — 2-3 draw calls
// Chunks outside the camera's view are hidden before Three.js looks at their meshes (one box test per chunk),
// and new meshes are built a few milliseconds per frame so walking never stalls on a big district.
import * as THREE from 'three';
import { WORLD, DISTRICTS, chunkData, chunkKey, heightAt, roadAt, mountainness } from '../shared/velos/world.js';

const C = WORLD.chunk, H = WORLD.half;
// distance in chunks from the camera to a chunk's middle -> level; a little slack stops flicking back and forth
const LEVELS = [1.6, 3.6, 6.4], SLACK = 0.35, BUDGET_MS = 5;

function windowTexture() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const g = cv.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64);
  const gr = g.createLinearGradient(0, 14, 0, 50); gr.addColorStop(0, '#5d6f82'); gr.addColorStop(1, '#2a3442');
  g.fillStyle = '#c9c9c9'; g.fillRect(9, 13, 46, 38);
  g.fillStyle = gr; g.fillRect(11, 15, 42, 34);
  g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(11, 15, 42, 6);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

export function createStream(scene, { shadows = true } = {}) {
  const tex = windowTexture();
  const M = {
    box: new THREE.MeshLambertMaterial({ vertexColors: true, map: tex }),
    far: new THREE.MeshLambertMaterial({ vertexColors: true }),
    grid: new THREE.MeshLambertMaterial({ vertexColors: true }),
    layer: [0, 1, 2, 3].map(i => new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: i > 0, polygonOffsetFactor: -i, polygonOffsetUnits: -i * 3 })),
    tree: new THREE.MeshLambertMaterial({ vertexColors: true }),
  };
  const TREES = { pine: [treeGeo('pine', 8), treeGeo('pine', 5)], round: [treeGeo('round', 1), treeGeo('round', 0)] };
  const chunks = new Map();    // key -> { cx, cz, box, levels: [Group?], shown, want, group }
  const queue = [];
  const frustum = new THREE.Frustum(), pm = new THREE.Matrix4();
  const stats = { chunks: 0, built: 0, visible: 0, queue: 0 };

  function entry(cx, cz) {
    const k = chunkKey(cx, cz);
    let e = chunks.get(k);
    if (!e) {
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      scene.add(group);
      e = { cx, cz, k, levels: [null, null, null], shown: -1, want: -1, group, box: new THREE.Box3(new THREE.Vector3(-H + cx * C, -10, -H + cz * C), new THREE.Vector3(-H + (cx + 1) * C, 40, -H + (cz + 1) * C)) };
      chunks.set(k, e);
    }
    return e;
  }
  function show(e, lvl) {
    for (let i = 0; i < 3; i++) if (e.levels[i]) e.levels[i].visible = i === lvl;
    e.shown = lvl;
  }
  function drop(e, i) {
    const g = e.levels[i];
    if (!g) return;
    e.group.remove(g);
    g.traverse(o => { if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); });
    e.levels[i] = null;
  }
  function unload(e) {
    for (let i = 0; i < 3; i++) drop(e, i);
    scene.remove(e.group);
    chunks.delete(e.k);
  }

  function build(e, lvl) {
    const c = chunkData(e.cx, e.cz);
    e.box.max.y = Math.max(40, c.top + 4);
    if (c.district === 'mountains') e.box.max.y = Math.max(e.box.max.y, 220);
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    const add = (geo, mat, cast) => {
      if (!geo) return;
      const m = new THREE.Mesh(geo, mat);
      m.matrixAutoUpdate = false;
      m.receiveShadow = shadows && lvl === 0;
      m.castShadow = shadows && cast && lvl === 0;
      g.add(m);
    };
    add(partsGeo(c, lvl), lvl === 2 ? M.far : M.box, true);
    if (c.district === 'mountains') add(terrainGeo(c, [4, 8, 16][lvl]), M.grid, false);
    else if (c.district !== 'sea') {
      if (lvl === 0) for (let L = 0; L < 4; L++) add(paintGeo(c, L), M.layer[L], false);
      else add(flatGridGeo(c, lvl === 1 ? 4 : 8), M.grid, false);
    }
    const trees = c.trees.filter((t, i) => lvl < 2 || c.district === 'mountains' || i % 3 === 0);
    for (const kind of ['pine', 'round']) {
      const list = trees.filter(t => t.k === kind);
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(TREES[kind][lvl === 2 ? 1 : 0], M.tree, list.length), m4 = new THREE.Matrix4();
      list.forEach((t, i) => { m4.makeScale(t.s, t.s, t.s).setPosition(t.x, t.y, t.z); im.setMatrixAt(i, m4); });
      im.castShadow = shadows && lvl === 0; im.receiveShadow = false;
      im.computeBoundingSphere();
      g.add(im);
    }
    g.updateMatrixWorld(true);
    e.group.add(g);
    e.levels[lvl] = g;
    stats.built++;
  }

  // Call once a frame with the camera (its world matrix up to date).
  function update(cam) {
    const t0 = performance.now(), px = cam.position.x, pz = cam.position.z;
    const ccx = (px + H) / C - 0.5, ccz = (pz + H) / C - 0.5, R = Math.ceil(LEVELS[2] + 1);
    const lo = v => Math.max(0, Math.floor(v - R)), hi = v => Math.min(WORLD.n - 1, Math.ceil(v + R));
    for (let cx = lo(ccx); cx <= hi(ccx); cx++) for (let cz = lo(ccz); cz <= hi(ccz); cz++) {
      if (cz === 14) continue;   // open sea: the water plane is enough
      const d = Math.hypot(cx - ccx, cz - ccz);
      if (d > LEVELS[2] + SLACK) continue;
      const e = entry(cx, cz);
      let w = LEVELS.findIndex(l => d <= l);
      if (e.want >= 0 && w !== e.want && Math.abs(d - LEVELS[Math.min(w, e.want)]) < SLACK) w = e.want;   // inside the slack: keep the old level
      e.want = w;
      e.d = d;
    }
    for (const e of chunks.values()) {
      const d = Math.hypot(e.cx - ccx, e.cz - ccz);
      if (d > LEVELS[2] + SLACK * 2) { unload(e); continue; }
      e.d = d;
    }
    // build what is missing, nearest first, until this frame's time is spent
    queue.length = 0;
    for (const e of chunks.values()) if (e.want >= 0 && !e.levels[e.want]) queue.push(e);
    queue.sort((a, b) => a.d - b.d);
    for (const e of queue) {
      if (performance.now() - t0 > BUDGET_MS && e.shown >= 0) break;   // a chunk with nothing on screen yet is always built
      build(e, e.want);
    }
    // show the wanted level once it exists; free levels that are not needed any more
    for (const e of chunks.values()) {
      if (e.want >= 0 && e.levels[e.want] && e.shown !== e.want) show(e, e.want);
      for (let i = 0; i < 3; i++) if (i !== e.shown && e.levels[i] && i !== e.want) drop(e, i);
    }
    // frustum culling, one box per chunk
    pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pm);
    let vis = 0;
    for (const e of chunks.values()) { e.group.visible = e.shown >= 0 && frustum.intersectsBox(e.box); vis += e.group.visible; }
    stats.chunks = chunks.size; stats.visible = vis; stats.queue = queue.filter(e => !e.levels[e.want]).length;
  }
  // Builds every chunk near (x, z) at once, before the first frame.
  function warm(cam) { const b = Date.now(); while (Date.now() - b < 4000) { update(cam); if (!stats.queue) break; } }

  return { update, warm, stats, materials: M };
}

/* ---------------- geometry ---------------- */
function rgb(c, k = 1) { return [((c >> 16) & 255) / 255 * k, ((c >> 8) & 255) / 255 * k, (c & 255) / 255 * k]; }

// All the boxes and cylinders of a chunk at one level, merged into one mesh.
function partsGeo(c, lvl) {
  const P = [], N = [], Cl = [], U = [], I = [];
  const quad = (a, b, cc, d, n, col, uv) => {
    const i = P.length / 3;
    P.push(...a, ...b, ...cc, ...d); for (let k = 0; k < 4; k++) { N.push(...n); Cl.push(...col); }
    U.push(...uv); I.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const FLAT = [0.04, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04, 0.04];
  for (const p of c.parts) {
    if (p.lod < lvl) continue;
    const [x0, y0, z0, x1, y1, z1] = p.b;
    if (lvl === 2 && y1 - y0 < 1.5 && x1 - x0 < 6 && z1 - z0 < 6) continue;   // small things vanish far away
    const col = rgb(p.c), top = rgb(p.c, 0.9), w = lvl < 2 ? p.w : 0;
    const wu = (a, b, ya, yb) => (w ? [a / w, ya / 3.2, b / w, ya / 3.2, b / w, yb / 3.2, a / w, yb / 3.2] : FLAT);
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], col, wu(x0, x1, y0, y1));     // south
    quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], col, wu(-x1, -x0, y0, y1));  // north
    quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], col, wu(z1 * -1, -z0, y0, y1));   // east
    quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], col, wu(z0, z1, y0, y1));    // west
    quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], top, FLAT);                    // top
    if (y0 > 0.3 || y0 < -0.3) quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], rgb(p.c, 0.6), FLAT);
  }
  for (const q of c.cyl) {
    if (q.lod < lvl) continue;
    const seg = lvl === 2 ? 6 : 12, col = rgb(q.c), top = rgb(q.c, 0.88);
    for (let s = 0; s < seg; s++) {
      const a = s / seg * Math.PI * 2, b = (s + 1) / seg * Math.PI * 2, m = (a + b) / 2;
      const ax = q.x + Math.cos(a) * q.r, az = q.z + Math.sin(a) * q.r, bx = q.x + Math.cos(b) * q.r, bz = q.z + Math.sin(b) * q.r;
      quad([bx, q.y0, bz], [ax, q.y0, az], [ax, q.y1, az], [bx, q.y1, bz], [Math.cos(m), 0, Math.sin(m)], col, FLAT);
      const i = P.length / 3;
      P.push(q.x, q.y1, q.z, bx, q.y1, bz, ax, q.y1, az); for (let k = 0; k < 3; k++) { N.push(0, 1, 0); Cl.push(...top); } U.push(0.04, 0.04, 0.04, 0.04, 0.04, 0.04);
      I.push(i, i + 1, i + 2);
    }
  }
  if (!I.length) return null;
  return geo(P, N, Cl, U, I);
}
function geo(P, N, Cl, U, I) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(Cl, 3));
  if (U) g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(I, 1) : new THREE.Uint16BufferAttribute(I, 1));
  g.computeBoundingSphere();
  return g;
}

// Near ground: road paint in layers, each drawn a little in front of the one below.
function paintGeo(c, layer) {
  const P = [], N = [], Cl = [], I = [];
  for (const p of c.paint) {
    if (p.layer !== layer) continue;
    const [x0, z0, x1, z1] = p.r, col = rgb(p.c), i = P.length / 3;
    P.push(x0, 0, z1, x1, 0, z1, x1, 0, z0, x0, 0, z0);
    for (let k = 0; k < 4; k++) { N.push(0, 1, 0); Cl.push(...col); }
    I.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  return I.length ? geo(P, N, Cl, null, I) : null;
}
// Mid and far ground: one flat colour per cell, taken from the top paint at the cell's middle.
function flatGridGeo(c, cell) {
  const n = C / cell, P = [], N = [], Cl = [], I = [];
  const sorted = c.paint.filter(p => p.lod >= 1).sort((a, b) => a.layer - b.layer);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x0 = c.x0 + i * cell, z0 = c.z0 + j * cell, mx = x0 + cell / 2, mz = z0 + cell / 2;
    let col = DISTRICTS[c.district].ground;
    for (const p of sorted) if (mx >= p.r[0] && mx <= p.r[2] && mz >= p.r[1] && mz <= p.r[3]) col = p.c;
    const k = P.length / 3, cc = rgb(col);
    P.push(x0, 0, z0 + cell, x0 + cell, 0, z0 + cell, x0 + cell, 0, z0, x0, 0, z0);
    for (let q = 0; q < 4; q++) { N.push(0, 1, 0); Cl.push(...cc); }
    I.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  return geo(P, N, Cl, null, I);
}
// Mountain ground: a height grid coloured by height, slope and road, with skirts so levels of detail never show gaps.
function terrainGeo(c, cell) {
  const n = C / cell + 1, P = [], Cl = [], I = [];
  const at = (i, j) => [c.x0 + i * cell, c.z0 + j * cell];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const [x, z] = at(i, j), y = heightAt(x, z);
    P.push(x, y, z);
    const s = Math.abs(heightAt(x + 2, z) - heightAt(x - 2, z)) + Math.abs(heightAt(x, z + 2) - heightAt(x, z - 2));
    const r = roadAt(x, z), m = mountainness(x, z);
    let col = r === 1 ? [0.25, 0.25, 0.26] : r === 2 ? [0.55, 0.54, 0.5] : y > 150 ? [0.9, 0.92, 0.94] : s > 5 ? [0.42, 0.4, 0.36] : y > 120 ? [0.45, 0.5, 0.36] : [0.27 + 0.06 * (1 - m), 0.4, 0.22];
    if (z > WORLD.shore - 4 && !r) col = [0.62, 0.58, 0.47];   // sand and rock at the water
    Cl.push(...col);
  }
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i; I.push(a, a + n, a + 1, a + 1, a + n, a + n + 1); }
  // skirts: a strip hanging 4 m down from each edge
  const edge = idx => idx.forEach((v, k) => {
    if (!k) return;
    const a = idx[k - 1], b = v, s = P.length / 3;
    P.push(P[a * 3], P[a * 3 + 1] - 4, P[a * 3 + 2], P[b * 3], P[b * 3 + 1] - 4, P[b * 3 + 2]);
    Cl.push(Cl[a * 3], Cl[a * 3 + 1], Cl[a * 3 + 2], Cl[b * 3], Cl[b * 3 + 1], Cl[b * 3 + 2]);
    I.push(a, s, b, b, s, s + 1, a, b, s, b, s + 1, s);
  });
  const row = j => Array.from({ length: n }, (_, i) => j * n + i), col = i => Array.from({ length: n }, (_, j) => j * n + i);
  edge(row(0)); edge(row(n - 1)); edge(col(0)); edge(col(n - 1));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(Cl, 3));
  g.setIndex(I);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}
// A low-poly tree: trunk and crown in one geometry, coloured per vertex.
function treeGeo(kind, seg) {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.16, 0.22, kind === 'pine' ? 2 : 2.6, 5); trunk.translate(0, kind === 'pine' ? 1 : 1.3, 0);
  parts.push([trunk, 0x5a4330]);
  if (kind === 'pine') {
    const a = new THREE.ConeGeometry(1.9, 4.2, seg); a.translate(0, 3.6, 0); parts.push([a, 0x2f5a35]);
    if (seg > 5) { const b = new THREE.ConeGeometry(1.4, 3.2, seg); b.translate(0, 5.6, 0); parts.push([b, 0x386840]); }
  } else {
    const a = new THREE.IcosahedronGeometry(1.8, seg); a.translate(0, 3.8, 0); parts.push([a, 0x4f7f3a]);
  }
  const P = [], N = [], Cl = [];
  for (const [g0, col] of parts) {
    const g = g0.toNonIndexed(), p = g.attributes.position, n = g.attributes.normal, cc = rgb(col);
    for (let i = 0; i < p.count; i++) { P.push(p.getX(i), p.getY(i), p.getZ(i)); N.push(n.getX(i), n.getY(i), n.getZ(i)); Cl.push(...cc); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(Cl, 3));
  g.userData.shared = true;
  return g;
}
