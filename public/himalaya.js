// How Himalaya Strike looks: snow terraces, a monastery and prayer flags, a terror camp at the pass, and a ring of
// giant peaks that the jets fly between. Nothing in this file decides what gets hit.
import * as THREE from 'three';
import { rnd, smooth, ctex, dots, groundMesh } from './frontkit.js';
import { part, box, limb, cylG, ballG, mat, bake } from './models.js';
import { peakHeight } from './shared/himalaya.js';

const SNOW = 0xeef3f6, ROCK = 0x6d6a66, DARK = 0x2a2b2c;
const KINDS = new Set(['stupa', 'mast', 'flags', 'pad', 'radar', 'fuel']);
export const isPeakKind = k => KINDS.has(k);
const FLAG = [0x2f6fd0, 0xf2f2ee, 0xc23b2a, 0x3c9a4a, 0xe8c23a];

let M = null;
function materials() {
  if (M) return M;
  const std = o => new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, ...o });
  return (M = {
    whitewash: std({ map: ctex(128, (g, S) => { g.fillStyle = '#ece7dc'; g.fillRect(0, 0, S, S); dots(g, S, 900, ['#ddd6c8', '#f6f2ea', '#c9c1b2'], 3); }) }),
    flag: new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, vertexColors: true, roughness: 0.9 }),
    pad: new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, roughness: 0.9, map: ctex(256, (g, S) => {
      g.fillStyle = 'rgba(70,72,74,.92)'; g.beginPath(); g.arc(S / 2, S / 2, S * 0.48, 0, 7); g.fill();
      g.strokeStyle = '#e8e2c8'; g.lineWidth = 10; g.beginPath(); g.arc(S / 2, S / 2, S * 0.4, 0, 7); g.stroke();
      g.fillStyle = '#e8e2c8'; g.font = '700 120px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('H', S / 2, S / 2 + 6);
    }, false) }),
    tank: std({ color: 0x4f5650, roughness: 0.6, metalness: 0.4 }),
  });
}

// Adds one box of the land to g. Same arguments as drawFrontBox.
export function drawPeakBox(g, b, w, h, d, x, z) {
  const m = materials(), o = new THREE.Group(), y0 = b.min[1];
  o.position.set(x, y0, z);
  let cast = true;
  switch (b.kind) {
    case 'stupa': {   // white dome on steps, a gilded spire
      const gold = mat(0xc7a03c, 0.4, 0.6);
      box(o, w, 0.5, d, 0, 0.25, 0, m.whitewash); box(o, w * 0.8, 0.45, d * 0.8, 0, 0.72, 0, m.whitewash);
      part(o, ballG(w * 0.36, 0.5, 20), m.whitewash, 0, 0.95, 0).scale.y = 1.15;
      box(o, w * 0.28, 0.4, d * 0.28, 0, 1.95, 0, mat(0xb03a2a));
      part(o, cylG(0.08, w * 0.12, h - 2.2, 10), gold, 0, 2.15 + (h - 2.2) / 2, 0);
      part(o, ballG(0.12, 1, 10), gold, 0, h, 0);
      for (const s of [-1, 1]) box(o, 0.3, 0.16, 0.06, s * w * 0.12, 1.98, -d * 0.14 - 0.01, mat(0x1d1d1d));   // the painted eyes
      break;
    }
    case 'mast': {   // radio relay: a lattice mast, dishes and a red light
      const st = mat(0x8c9196, 0.5, 0.5), r = 0.28;
      for (const [a, c] of [[-r, -r], [r, -r], [0, r]]) part(o, cylG(0.04, 0.05, h, 6), st, a, h / 2, c);
      for (let y = 0.6; y < h; y += 0.9) { limb(o, [-r, y, -r], [r, y + 0.45, -r], 0.02, st); limb(o, [r, y + 0.45, -r], [0, y + 0.9, r], 0.02, st); }
      part(o, cylG(0.45, 0.05, 0.2, 14), mat(0xdedede, 0.5, 0.2), 0.35, h * 0.7, 0, 0, 0, Math.PI / 2);
      part(o, cylG(0.35, 0.05, 0.18, 14), mat(0xdedede, 0.5, 0.2), -0.3, h * 0.55, 0.1, Math.PI / 2, 0, 0);
      part(o, ballG(0.12, 1, 8), new THREE.MeshBasicMaterial({ color: 0xff3020 }), 0, h + 0.1, 0);
      box(o, 1.2, 0.9, 0.8, 0.9, 0.45, 0.6, mat(0x5b6152, 0.7, 0.2), 0.05);   // the radio box
      break;
    }
    case 'flags': {   // a sagging line of coloured cloth squares between two poles
      const along = w > d, L = Math.max(w, d), pole = mat(0x6b5a44);
      for (const s of [-1, 1]) part(o, cylG(0.05, 0.07, h, 6), pole, along ? s * L / 2 : 0, h / 2, along ? 0 : s * L / 2);
      const n = Math.floor(L / 0.45), pos = [], col = [], c = new THREE.Color();
      for (let i = 0; i < n; i++) {
        const k = (i + 0.5) / n, u = (k - 0.5) * L, sag = h - 0.05 - Math.sin(k * Math.PI) * 0.45, q = [[0, 0], [0.3, 0], [0.3, -0.32], [0, -0.32]];
        c.set(FLAG[i % 5]);
        const P = q.map(([a, e]) => along ? [u + a - 0.15, sag + e, Math.sin(i) * 0.04] : [Math.sin(i) * 0.04, sag + e, u + a - 0.15]);
        for (const t of [0, 1, 2, 0, 2, 3]) { pos.push(...P[t]); col.push(c.r, c.g, c.b); }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); geo.computeVertexNormals();
      o.add(new THREE.Mesh(geo, m.flag));
      cast = false;
      break;
    }
    case 'pad': part(o, new THREE.CircleGeometry(w / 2, 32), m.pad, 0, 0.03, 0, -Math.PI / 2); cast = false; break;
    case 'radar': {   // dish on a trailer
      const olive = mat(0x4d5237, 0.8, 0.15);
      box(o, w, 0.5, d * 0.6, 0, 0.55, 0, olive, 0.05);
      for (const s of [-1, 1]) part(o, cylG(0.35, 0.35, 0.2, 12), mat(DARK), s * w * 0.45, 0.35, 0, 0, 0, Math.PI / 2);
      part(o, cylG(0.1, 0.12, 1.4, 8), olive, 0, 1.5, 0);
      const dish = part(o, new THREE.SphereGeometry(1.4, 18, 8, 0, Math.PI * 2, 0, 0.9), mat(0xb9bdb6, 0.6, 0.3, { side: THREE.DoubleSide }), 0, 2.6, 0.3, -1.1, 0, 0);
      dish.scale.y = 0.45;
      break;
    }
    case 'fuel': {   // fuel tank on legs
      const t = part(o, cylG(w / 2, w / 2, h * 0.75, 18), m.tank, 0, h * 0.25 + h * 0.375, 0);
      t.castShadow = true;
      part(o, ballG(w / 2, 0.5, 18), m.tank, 0, h, 0).scale.y = 0.25;
      for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + 0.6; part(o, cylG(0.08, 0.08, h * 0.25, 6), mat(DARK), Math.cos(a) * w * 0.4, h * 0.125, Math.sin(a) * w * 0.4); }
      box(o, 0.5, 0.3, 0.06, 0, h * 0.6, -w / 2 - 0.01, mat(0xd9a531));   // warning sign
      break;
    }
  }
  o.traverse(q => { if (q.isMesh) { q.castShadow = cast; q.receiveShadow = true; } });
  o.traverse(q => { if (q.isMesh && q.geometry.userData.shared) q.geometry = q.geometry.clone(); });
  g.add(o);
}

/* ---------------- the mountains ---------------- */
export function buildHimalaya(map) {
  const g = new THREE.Group(), [hx, hz] = map.size, H = (x, z) => peakHeight(x, z, hx, hz);
  const C = { snow: 0xeef3f6, blue: 0xc9d6e2, rock: 0x6f6a64, rock2: 0x55514d, scree: 0x8f877b, grass: 0x7b7a5e, road: 0x8d8473 };
  for (const k in C) C[k] = new THREE.Color(C[k]);
  const q = new THREE.Color();
  g.add(groundMesh(map, H, (c, x, z, n, n2) => {
    const d = Math.max(Math.abs(x) - hx, Math.abs(z) - hz), y = H(x, z);
    c.copy(C.snow).lerp(C.blue, n * 0.5 + 0.5);
    if (d < 0) {   // inside: trodden snow, the valley road, scree
      const road = Math.abs(x + Math.sin(z * 0.06) * 6 - 2) - 3;
      c.lerp(C.scree, smooth(0.1, 0.9, n2) * 0.45);
      c.lerp(C.road, (1 - smooth(-1, 1.5, road + n)) * 0.7);
      return;
    }
    // outside: rock on the steep parts, snow higher up
    const steep = Math.abs(H(x + 2, z) - y) + Math.abs(H(x, z + 2) - y);
    q.copy(C.rock).lerp(C.rock2, n * 0.5 + 0.5);
    c.lerp(q, smooth(0.6, 2.5, steep) * (1 - smooth(90, 150, y + n2 * 20)) * 0.85);
    c.lerp(C.grass, (1 - smooth(4, 18, y)) * smooth(0, 0.6, n2) * 0.4);
  }));
  g.traverse(o => { if (o.isMesh) o.receiveShadow = true; });

  // the highest peaks, far away: snow caps on dark rock
  const far = new THREE.Group(), rock = mat(0x5b5853), snow = mat(SNOW, 0.8);
  for (let i = 0; i < 26; i++) {
    const a = i / 26 * Math.PI * 2 + rnd(-0.08, 0.08), r = rnd(380, 470), h = rnd(140, 300) * (i % 5 === 0 ? 1.35 : 1), w = rnd(90, 160);
    const x = Math.cos(a) * r, z = Math.sin(a) * r, base = Math.max(0, H(x, z) - 20);
    part(far, cylG(0.5, w, h, 7), rock, x, base + h / 2, z, rnd(-0.05, 0.05), rnd(0, 3), rnd(-0.05, 0.05));
    part(far, cylG(0.4, w * 0.42, h * 0.42, 7), snow, x, base + h * 0.79, z, 0, rnd(0, 3), 0);
  }
  g.add(bake(far, false));

  // pines on the lower slopes, boulders, cairns
  const O = new THREE.Object3D(), many = (model, n, place) => {
    const src = bake(model, false), spots = [];
    for (let i = 0; i < n; i++) if (place(i)) { O.updateMatrix(); spots.push(O.matrix.clone()); }
    for (const c of src.children) { const im = new THREE.InstancedMesh(c.geometry, c.material, spots.length); spots.forEach((s, k) => im.setMatrixAt(k, s)); im.frustumCulled = false; g.add(im); }
  };
  const tree = new THREE.Group();
  part(tree, cylG(0.1, 0.22, 5, 5, true), mat(0x3a2f26), 0, 2.5, 0);
  for (const [k, r, t] of [[0.45, 1.7, 1.6], [0.68, 1.3, 1.4], [0.9, 0.85, 1.2]]) { part(tree, cylG(0.1, r, t, 7), mat(0x2b3f31), 0, 5 * k, 0); part(tree, cylG(0.08, r * 0.75, t * 0.6, 7, true), mat(0xdfe7ec), r * 0.05, 5 * k + t * 0.25, 0); }
  many(tree, 700, () => {
    const a = rnd(0, 6.283), r = 4 + Math.random() ** 1.5 * 160, e = Math.max(Math.abs(Math.cos(a)) / (hx + r), Math.abs(Math.sin(a)) / (hz + r)), x = Math.cos(a) / e, z = Math.sin(a) / e, y = H(x, z);
    if (y < 1.5 || y > 70) return false;
    O.position.set(x, y - 0.2, z); O.rotation.set(rnd(-0.05, 0.05), rnd(0, 6), rnd(-0.05, 0.05)); O.scale.setScalar(rnd(0.8, 1.8));
    return true;
  });
  const stone = new THREE.Group();
  part(stone, new THREE.DodecahedronGeometry(1, 0), mat(0x75716b));
  part(stone, new THREE.DodecahedronGeometry(0.7, 0), mat(SNOW), 0.1, 0.55, 0).scale.y = 0.4;
  many(stone, 260, () => {
    const a = rnd(0, 6.283), r = rnd(2, 120), e = Math.max(Math.abs(Math.cos(a)) / (hx + r), Math.abs(Math.sin(a)) / (hz + r)), x = Math.cos(a) / e, z = Math.sin(a) / e;
    O.position.set(x, H(x, z) + 0.2, z); O.rotation.set(rnd(0, 3), rnd(0, 3), rnd(0, 3)); const s = rnd(0.8, 4); O.scale.set(s, s * rnd(0.5, 0.9), s * rnd(0.7, 1.2));
    return true;
  });
  // snow drifts on the open floor of the land, away from the bases
  const drift = new THREE.Group(), white = mat(SNOW, 0.95);
  for (let i = 0; i < 70; i++) { const x = rnd(-hx, hx), z = rnd(-hz + 12, hz - 12); part(drift, ballG(1, 0.5, 12), white, x, -0.05, z, 0, rnd(0, 3), 0).scale.set(rnd(1.5, 3.5), rnd(0.12, 0.3), rnd(1, 2.4)); }
  const dd = bake(drift, false); dd.traverse(o => { if (o.isMesh) { o.receiveShadow = true; o.castShadow = false; } }); g.add(dd);
  g.userData.update = () => {};
  return g;
}
export const himalayaHeight = (x, z, map) => peakHeight(x, z, ...map.size);
