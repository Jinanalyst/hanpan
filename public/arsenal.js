// Weapon and equipment models. The same gun is used in your hands, on other soldiers and on the character page.
// The barrel points to -z. buildGun returns { g, muzzle, hip, ads, left, right }: left and right are the hand positions.
// Guns are built from side profiles (pushed out sideways with rounded edges) and turned parts, not plain boxes,
// so they read as real firearms: curved magazines, angled grips, rails, muzzle brakes and a tube scope.
import * as THREE from 'three';
import { box, part, cylG, ballG, mat, camoMat, CAMO } from './models.js';

const METAL = mat(0x5f656c, 0.4, 0.6), DARK = mat(0x202326, 0.6, 0.2), POLY = mat(0x383b3f, 0.7, 0.05);
const STEEL = mat(0x8a9098, 0.32, 0.75), PAD = mat(0x141516, 0.95, 0);
const RED = new THREE.MeshBasicMaterial({ color: 0xff2a2a }), GREEN = new THREE.MeshBasicMaterial({ color: 0x5fff6a });
const HOOD = mat(0x26292c, 0.45, 0.5, { side: THREE.DoubleSide });
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FINISH = { tan: 0xb39a6c, olive: 0x59633c, snow: 0xe2e7ea };
const FIN_CAMO = { woodland: 'woodland', tiger: 'tiger', pixel: 'pixel', ember: 'ember' };
// Coloured parts of the gun: its own colour, or the chosen finish.
function paint(finish, own) {
  if (FIN_CAMO[finish] && CAMO[FIN_CAMO[finish]]) return camoMat(FIN_CAMO[finish], 2.4, 0.75, 0.1);
  return mat(FINISH[finish] ?? own, 0.62, 0.12);
}

/* ---- shapes ---- */
const cache = new Map();
const keep = (key, make) => { let g = cache.get(key); if (!g) { g = make(); g.userData.shared = true; cache.set(key, g); } return g; };
// A side profile, given as [z, y] points along the gun (['q', cz, cy, z, y] for a curve), pushed out to width w with rounded edges.
function profG(pts, w, bev = 0.0035) {
  return keep('P' + w + bev + JSON.stringify(pts), () => {
    const s = new THREE.Shape(), [z0, y0] = pts[0];
    s.moveTo(-z0, y0);
    for (const p of pts.slice(1)) {
      if (p[0] === 'q') s.quadraticCurveTo(-p[1], p[2], -p[3], p[4]);
      else s.lineTo(-p[0], p[1]);
    }
    const b = Math.min(bev, w * 0.3), depth = Math.max(0.001, w - b * 2);
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: b, bevelSize: b * 0.8, bevelSegments: 2, curveSegments: 8 });
    g.rotateY(Math.PI / 2); g.translate(-depth / 2, 0, 0);
    return g;
  });
}
const prof = (g, pts, w, m, x = 0, bev) => part(g, profG(pts, w, bev), m, x);
// A turned part along the barrel axis: [radius, z] pairs from back to front.
function lathe(g, rz, m, y = 0, seg = 18) {
  const geo = keep('L' + seg + JSON.stringify(rz), () => {
    const pts = rz[0][1] > rz.at(-1)[1] ? [...rz].reverse() : rz;   // low z first, so the faces point outward
    const l = new THREE.LatheGeometry(pts.map(([r, z]) => new THREE.Vector2(r, z)), seg);
    l.rotateX(Math.PI / 2);   // the lathe's height becomes z
    return l;
  });
  return part(g, geo, m, 0, y, 0);
}
const tube = (g, r, z0, z1, y, m, seg = 16) => part(g, cylG(r, r, Math.abs(z1 - z0), seg), m, 0, y, (z0 + z1) / 2, Math.PI / 2);
const vp = (g, w, h, d, x, y, z, m, rx = 0) => box(g, w, h, d, x, y, z, m, Math.min(w, h, d) > 0.02 ? 0.005 : 0, rx);

// Picatinny rail: a base with cross teeth.
function rail(g, z0, z1, y, w = 0.022) {
  vp(g, w, 0.007, z0 - z1, 0, y + 0.0035, (z0 + z1) / 2, METAL);
  for (let z = z0 - 0.006; z > z1 + 0.004; z -= 0.0105) box(g, w + 0.002, 0.0028, 0.0055, 0, y + 0.0084, z, METAL);
}
// Holographic sight: an open round hood on a mount, so the world stays visible when aiming. The dot sits on the aim line at y = sy.
function sight(g, dotMat, sz = -0.02, sy = 0.09, base = 0.052) {
  vp(g, 0.03, sy - 0.028 - base, 0.07, 0, (sy - 0.028 + base) / 2, sz, METAL);
  part(g, cylG(0.029, 0.029, 0.04, 24, true), HOOD, 0, sy, sz - 0.008, Math.PI / 2);
  part(g, new THREE.TorusGeometry(0.029, 0.0025, 6, 28), METAL, 0, sy, sz - 0.028);
  vp(g, 0.012, 0.012, 0.03, 0.033, sy - 0.012, sz, METAL);   // brightness knob
  part(g, cylG(0.0016, 0.0016, 0.0005, 10), dotMat, 0, sy, sz - 0.02, Math.PI / 2);
}
// Magazine: a curved box (straight when bend is 0) hanging from y = top, centred on z.
function magazine(g, w, h, d, z, top, bend, m) {
  const f = z - d / 2, b = z + d / 2, k = bend * h;
  prof(g, [[b, top], [f, top], ['q', f - k * 0.3, top - h * 0.55, f - k, top - h], [b - k + 0.004, top - h - 0.006], ['q', b - k * 0.3, top - h * 0.5, b, top]], w, m, 0, 0.003);
  vp(g, w + 0.004, 0.012, d + 0.008, 0, top - h - 0.002, z - k, DARK);   // base plate
}
function grip(g, z, top, m, len = 0.13, w = 0.034) {
  prof(g, [[z - 0.03, top], [z + 0.03, top], ['q', z + 0.04, top - len * 0.5, z + 0.06, top - len], [z + 0.012, top - len - 0.004], ['q', z - 0.02, top - len * 0.5, z - 0.03, top]], w, m);
}
function triggerGroup(g, z, y) {
  part(g, new THREE.TorusGeometry(0.024, 0.004, 6, 14, Math.PI), METAL, 0, y, z, 0, Math.PI / 2, Math.PI);
  vp(g, 0.006, 0.022, 0.006, 0, y - 0.008, z + 0.002, STEEL, 0.25);
}

/* ---- long guns ---- */
// One builder for every rifle-type gun. P: body (receiver length), guard, barrel, stock, color, mag [w, h, d, rake, z], grip.
function longGun(f, P) {
  const g = new THREE.Group(), col = paint(f, P.color), poly = f === 'factory' ? POLY : col;
  const B = P.body, rz = B / 2, front = -rz - P.guard, gz = P.grip ?? B * 0.3, mag = P.mag, mz = mag ? (mag[4] ?? -0.06) : 0;
  // upper receiver with a chamfered nose and the lower with its magazine well
  prof(g, [[rz, -0.012], [rz, 0.034], [rz - 0.01, 0.042], [-rz + 0.01, 0.042], [-rz, 0.03], [-rz, -0.012]], 0.058, METAL);
  prof(g, [[rz - 0.02, -0.01], [rz - 0.02, -0.03], [rz - 0.05, -0.048], [-rz + 0.03, -0.048], [-rz + 0.01, -0.03], [-rz + 0.01, -0.01]], 0.054, METAL);
  if (mag && mag[0] < 0.1) vp(g, mag[0] + 0.014, 0.026, mag[2] + 0.014, 0, -0.058, mz, METAL);   // magazine well
  vp(g, 0.004, 0.018, Math.min(0.08, B * 0.25), 0.03, 0.012, -0.02, DARK);   // ejection port
  vp(g, 0.024, 0.008, 0.03, 0, 0.038, rz + 0.012, METAL);   // charging handle
  part(g, cylG(0.007, 0.007, 0.02, 10), METAL, 0.032, 0.022, Math.min(rz - 0.04, 0.12), 0, 0, Math.PI / 2);   // forward assist
  // handguard: an eight-sided tube with vent slots
  part(g, cylG(0.033, 0.033, P.guard, 8), col, 0, 0.008, -rz - P.guard / 2, Math.PI / 2, Math.PI / 8, 0);
  for (let z = -rz - 0.03; z > front + 0.03; z -= 0.045) for (const s of [-1, 1]) vp(g, 0.004, 0.009, 0.028, s * 0.0305, 0.004, z, DARK);
  rail(g, rz - 0.01, front + 0.01, 0.042);
  // barrel, gas block and muzzle brake
  tube(g, 0.0115, front + 0.02, front - P.barrel + 0.05, 0.008, STEEL);
  vp(g, 0.03, 0.03, 0.026, 0, 0.012, front - 0.03, METAL);
  const mz0 = front - P.barrel + 0.055;
  lathe(g, [[0, mz0], [0.016, mz0], [0.017, mz0 - 0.01], [0.017, mz0 - 0.05], [0.014, mz0 - 0.06], [0.008, mz0 - 0.06], [0, mz0 - 0.06]], METAL, 0.008);
  for (const s of [-1, 1]) vp(g, 0.003, 0.008, 0.03, s * 0.0165, 0.008, mz0 - 0.03, DARK);
  // magazine, grip, trigger
  if (mag) {
    if (mag[0] > 0.1) box(g, mag[0], mag[1], mag[2], 0, -0.05 - mag[1] / 2, mz, poly, 0.02);   // box magazine of a machine gun
    else magazine(g, mag[0], mag[1], mag[2], mz, -0.05, mag[3] || 0, f === 'factory' ? POLY : METAL);
  }
  grip(g, gz, -0.04, poly);
  triggerGroup(g, gz - 0.055, -0.058);
  // stock: buffer tube and an adjustable butt
  if (P.stock > 0.1) {
    tube(g, 0.016, rz, rz + P.stock * 0.6, 0.006, METAL);
    const s0 = rz + P.stock * 0.25, s1 = rz + P.stock;
    prof(g, [[s0, 0.026], [s1 - 0.012, 0.03], [s1, 0.026], [s1, -0.075], [s1 - 0.025, -0.08], ['q', s0 + 0.07, -0.03, s0, -0.012]], 0.042, col);
    prof(g, [[s0 + 0.03, 0.026], [s1 - 0.03, 0.03], [s1 - 0.035, 0.044], [s0 + 0.05, 0.04]], 0.03, col);   // cheek rest
    vp(g, 0.046, 0.108, 0.014, 0, -0.024, s1 + 0.004, PAD);
  } else if (P.stock) vp(g, 0.056, 0.1, 0.02, 0, -0.02, rz + 0.01, PAD);
  if (P.sight !== false) sight(g, P.dot || GREEN);
  if (P.extra) P.extra(g, col);
  return { g, muzzle: V(0, 0.008, front - P.barrel), hip: V(0.17, -0.16, -0.4), ads: V(0, -0.09, -0.3), left: [0, -0.05, front + P.guard * 0.45], right: [0, -0.1, gz] };
}
function rifle(f) {
  const v = longGun(f, { body: 0.42, guard: 0.3, barrel: 0.27, stock: 0.22, color: 0x34363a, mag: [0.03, 0.17, 0.075, 0.45, -0.075], grip: 0.12, dot: RED });
  vp(v.g, 0.012, 0.026, 0.01, 0, 0.069, -0.47, METAL);   // folded front sight, under the aim line
  return Object.assign(v, { hip: V(0.17, -0.16, -0.42), ads: V(0, -0.09, -0.3), left: [0, -0.05, -0.36], right: [0, -0.1, 0.1] });
}
function sniper(f) {
  const v = longGun(f, { body: 0.5, guard: 0.3, barrel: 0.57, stock: 0.26, color: 0x3d4a2f, mag: [0.034, 0.08, 0.09, 0, -0.05], grip: 0.15, sight: false });
  const g = v.g;
  // scope: eyepiece, tube, turrets and objective bell
  lathe(g, [[0, 0.12], [0.022, 0.12], [0.024, 0.09], [0.017, 0.06], [0.016, 0.04], [0.016, -0.14], [0.019, -0.18], [0.031, -0.22], [0.032, -0.25], [0, -0.25]], METAL, 0.095, 24);
  part(g, cylG(0.011, 0.011, 0.03, 14), METAL, 0, 0.122, -0.05);
  part(g, cylG(0.011, 0.011, 0.03, 14), METAL, 0.026, 0.095, -0.05, 0, 0, Math.PI / 2);
  for (const z of [-0.12, 0.03]) { vp(g, 0.024, 0.034, 0.022, 0, 0.066, z, METAL); part(g, new THREE.TorusGeometry(0.018, 0.004, 6, 18), METAL, 0, 0.095, z); }
  // bolt handle
  part(g, cylG(0.005, 0.005, 0.05, 8), STEEL, 0.045, 0.02, 0.12, 0, 0, Math.PI / 2 - 0.3);
  part(g, ballG(0.01, 1, 10), STEEL, 0.07, 0.008, 0.12);
  return Object.assign(v, { muzzle: V(0, 0.008, -1.07), hip: V(0.17, -0.17, -0.45), ads: V(0, -0.095, -0.28), left: [0, -0.06, -0.38], right: [0, -0.1, 0.13] });
}
const LONG = {
  smg: { body: 0.3, guard: 0.14, barrel: 0.1, stock: 0.12, color: 0x7a5a2a, mag: [0.032, 0.22, 0.045, 0.06] },
  shotgun: { body: 0.36, guard: 0.3, barrel: 0.2, stock: 0.24, color: 0x6b4226, extra: (g, col) => { tube(g, 0.016, -0.2, -0.62, -0.035, METAL); part(g, cylG(0.032, 0.032, 0.16, 12), col, 0, -0.035, -0.36, Math.PI / 2); for (let z = -0.3; z > -0.43; z -= 0.022) part(g, new THREE.TorusGeometry(0.032, 0.003, 4, 16), DARK, 0, -0.035, z); } },
  dmr: { body: 0.44, guard: 0.3, barrel: 0.36, stock: 0.28, color: 0x4d5a3c, mag: [0.034, 0.12, 0.08, 0.05] },
  lmg: { body: 0.48, guard: 0.26, barrel: 0.3, stock: 0.22, color: 0x3e4a52, mag: [0.15, 0.15, 0.16], extra: g => { for (const s of [-1, 1]) part(g, cylG(0.006, 0.005, 0.17, 8), METAL, s * 0.035, -0.09, -0.5, 0, 0, s * 0.28); } },
  battle: { body: 0.46, guard: 0.28, barrel: 0.26, stock: 0.26, color: 0x5a4630, mag: [0.036, 0.17, 0.1, 0.1], extra: g => { vp(g, 0.012, 0.05, 0.02, 0, 0.074, -0.46, METAL); } },
  bullpup: { body: 0.52, guard: 0.16, barrel: 0.16, stock: 0.06, color: 0x4a5560, mag: [0.034, 0.16, 0.07, -0.08, 0.14], grip: -0.04,
    extra: (g, col) => { prof(g, [[0.28, 0.0], [0.28, -0.085], [0.04, -0.085], ['q', 0.02, -0.04, 0.04, 0.0]], 0.064, col); prof(g, [[-0.1, -0.03], [-0.2, -0.03], ['q', -0.22, -0.08, -0.19, -0.11], [-0.15, -0.11]], 0.034, col); } },
};

/* ---- handguns ---- */
function slide(g, z0, z1, y0, y1, w, m) {
  prof(g, [[z0, y0], [z0, y1 - 0.005], [z0 - 0.008, y1], [z1 + 0.006, y1], [z1, y1 - 0.007], [z1, y0]], w, m, 0, 0.003);
  for (let z = z0 - 0.008; z > z0 - 0.045; z -= 0.007) for (const s of [-1, 1]) vp(g, 0.002, (y1 - y0) * 0.7, 0.003, s * w / 2, (y0 + y1) / 2 + 0.002, z, DARK);   // grip serrations
  vp(g, w * 0.55, 0.003, 0.04, 0.004, y1, (z0 + z1) / 2 + 0.01, DARK);   // ejection port
}
function frame(g, z0, z1, y, c, len = 0.115) {
  prof(g, [[z0, y], [z1, y], [z1, y - 0.016], [z0 - 0.07, y - 0.02], [z0 - 0.02, y - 0.016]], 0.034, c, 0, 0.003);
  prof(g, [[z0 + 0.012, y - 0.01], [z0 - 0.032, y - 0.01], ['q', z0 - 0.034, y - len * 0.5, z0 - 0.024, y - len], [z0 + 0.024, y - len - 0.004], ['q', z0 + 0.024, y - len * 0.5, z0 + 0.012, y - 0.01]], 0.034, c);
  triggerGroup(g, z0 - 0.055, y - 0.028);
}
function pistol(f) {
  const g = new THREE.Group(), c = paint(f, 0x34363a);
  slide(g, 0.055, -0.155, 0.014, 0.0575, 0.036, METAL);
  tube(g, 0.008, -0.15, -0.165, 0.035, STEEL, 10);
  frame(g, 0.045, -0.13, 0.016, c);
  vp(g, 0.006, 0.012, 0.006, 0, 0.063, -0.15, METAL); vp(g, 0.014, 0.012, 0.006, 0, 0.063, 0.05, METAL);
  return { g, muzzle: V(0, 0.035, -0.17), hip: V(0.14, -0.15, -0.36), ads: V(0, -0.069, -0.34), left: [-0.03, -0.07, 0.03], right: [0.01, -0.07, 0.05] };
}
function revolver(f) {
  const g = new THREE.Group(), c = paint(f, 0x5a3a24);
  tube(g, 0.012, -0.05, -0.27, 0.042, STEEL); vp(g, 0.014, 0.012, 0.2, 0, 0.056, -0.16, STEEL);   // barrel and top rib
  vp(g, 0.018, 0.024, 0.2, 0, 0.022, -0.15, STEEL);   // ejector rod housing
  part(g, cylG(0.03, 0.03, 0.07, 6), STEEL, 0, 0.025, -0.01, Math.PI / 2);   // fluted cylinder
  for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2 + Math.PI / 6; part(g, cylG(0.006, 0.006, 0.072, 8), DARK, Math.cos(a) * 0.029, 0.025 + Math.sin(a) * 0.029, -0.01, Math.PI / 2); }
  prof(g, [[0.09, 0.06], [0.03, 0.06], [0.03, -0.01], [0.09, -0.012]], 0.03, STEEL, 0, 0.003);   // frame
  prof(g, [[0.09, 0.0], [0.06, -0.005], ['q', 0.055, -0.07, 0.07, -0.12], [0.115, -0.12], ['q', 0.11, -0.05, 0.1, 0.01]], 0.034, c);   // wooden grip
  triggerGroup(g, 0.03, -0.02);
  vp(g, 0.01, 0.03, 0.02, 0, 0.057, 0.075, STEEL, -0.4);   // hammer, kept under the sight line
  vp(g, 0.006, 0.018, 0.02, 0, 0.066, -0.25, METAL);
  return { g, muzzle: V(0, 0.042, -0.29), hip: V(0.14, -0.15, -0.38), ads: V(0, -0.075, -0.36), left: [-0.03, -0.07, 0.06], right: [0.01, -0.07, 0.08] };
}
function mpistol(f) {
  const g = new THREE.Group(), c = paint(f, 0x2f3336);
  slide(g, 0.07, -0.17, 0.008, 0.06, 0.042, METAL);
  tube(g, 0.012, -0.17, -0.22, 0.035, METAL);
  frame(g, 0.055, -0.14, 0.01, c, 0.1);
  magazine(g, 0.026, 0.17, 0.034, 0.05, -0.07, 0, METAL);
  tube(g, 0.006, 0.07, 0.2, 0.035, METAL, 8); vp(g, 0.012, 0.06, 0.012, 0, 0.005, 0.2, METAL);   // folding stock rod
  vp(g, 0.006, 0.014, 0.006, 0, 0.067, -0.16, METAL); vp(g, 0.014, 0.014, 0.006, 0, 0.067, 0.06, METAL);
  return { g, muzzle: V(0, 0.035, -0.23), hip: V(0.14, -0.15, -0.37), ads: V(0, -0.074, -0.34), left: [-0.03, -0.08, 0.02], right: [0.01, -0.07, 0.04] };
}
const BUILD = { rifle, sniper, pistol, revolver, mpistol };
export function buildGun(id, finish = 'factory') {
  return BUILD[id] ? BUILD[id](finish) : longGun(finish, LONG[id] || LONG.battle);
}

export function buildEquip(id) {
  const g = new THREE.Group();
  if (id === 'frag') {
    const body = mat(0x46522f, 0.7, 0.1);
    part(g, ballG(0.045), body).scale.set(1, 1.2, 1);
    for (const y of [-0.02, 0.005, 0.03]) part(g, cylG(0.046, 0.046, 0.006), mat(0x39432a, 0.8), 0, y, 0);
    part(g, cylG(0.014, 0.02, 0.03), METAL, 0, 0.06, 0);
    vp(g, 0.014, 0.07, 0.008, 0.03, 0.045, 0, METAL); vp(g, 0.034, 0.008, 0.012, 0.014, 0.078, 0, METAL);
  } else if (id === 'smoke') {
    part(g, cylG(0.036, 0.036, 0.13), mat(0x8d9399, 0.7, 0.1));
    part(g, cylG(0.037, 0.037, 0.022), mat(0xe6e2d4, 0.8), 0, 0.02, 0);
    part(g, cylG(0.014, 0.022, 0.03), METAL, 0, 0.08, 0);
    vp(g, 0.014, 0.08, 0.008, 0.034, 0.05, 0, METAL); vp(g, 0.036, 0.008, 0.012, 0.016, 0.096, 0, METAL);
  } else if (id === 'flash') {
    part(g, cylG(0.032, 0.032, 0.12), mat(0x2d3034, 0.6, 0.3));
    for (const y of [-0.03, 0, 0.03]) part(g, cylG(0.033, 0.033, 0.012), mat(0x9fc6e8, 0.5), 0, y, 0);
    for (const y of [-0.065, 0.065]) part(g, cylG(0.037, 0.037, 0.016, 6), METAL, 0, y, 0);
    part(g, cylG(0.014, 0.02, 0.03), METAL, 0, 0.085, 0); vp(g, 0.014, 0.08, 0.008, 0.032, 0.055, 0, METAL);
  } else if (id === 'fire') {
    part(g, cylG(0.04, 0.04, 0.12), mat(0x8a3a1c, 0.35, 0.1)); part(g, cylG(0.016, 0.038, 0.04), mat(0x8a3a1c, 0.35, 0.1), 0, 0.08, 0); part(g, cylG(0.016, 0.016, 0.05), mat(0x8a3a1c, 0.35, 0.1), 0, 0.12, 0);
    box(g, 0.026, 0.07, 0.026, 0.005, 0.165, 0, mat(0xe8dcc2, 1), 0.006, 0, 0, 0.2); part(g, cylG(0.041, 0.041, 0.05), mat(0xd8b45a, 0.8), 0, -0.01, 0);
  } else if (id === 'charge') {
    box(g, 0.22, 0.07, 0.15, 0, 0, 0, mat(0x6f6a4a, 0.9), 0.015);
    for (const x of [-0.06, 0.06]) box(g, 0.025, 0.076, 0.156, x, 0, 0, mat(0x23261f, 0.9));
    box(g, 0.07, 0.03, 0.06, 0, 0.045, 0, METAL, 0.006); part(g, ballG(0.012, 1, 8), RED, 0.02, 0.066, 0); part(g, cylG(0.003, 0.003, 0.1, 6), METAL, -0.025, 0.1, 0);
  } else {
    box(g, 0.2, 0.14, 0.07, 0, 0, 0, mat(0x4a5638, 0.9), 0.015);
    for (const s of [1, -1]) { box(g, 0.07, 0.022, 0.004, 0, 0, s * 0.037, mat(0xf1efe6, 0.8)); box(g, 0.022, 0.07, 0.004, 0, 0, s * 0.037, mat(0xf1efe6, 0.8)); }
    box(g, 0.21, 0.018, 0.075, 0, 0.035, 0, mat(0x2f3626, 0.9));
  }
  return g;
}
