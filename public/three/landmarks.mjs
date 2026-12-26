// Procedural landmark scenes — forts, the named natural wonders, the two
// settlements, Oregon City, and the river-crossing bank dressing.
//
// Each builder draws around its own local origin and says where on the stage it
// stands (world x/z, the wagon being at the origin and the camera behind it
// looking toward -Z). The integrator puts the group there on a levelled pad.
// The stage positions are picked so the landmark fills the band the landmark
// screen leaves clear between its title and its text panel.
//
// Draw calls are the phone budget, so everything is collected into a few
// merged, vertex-coloured meshes: `subject` (the landmark itself), `dressing`
// (ground cover, water, far hills) and, where needed, `smoke` and signs.
//
// Determinism: all jitter is driven by a seeded LCG derived from the `name`
// string. No Math.random() calls anywhere.

import * as THREE from 'three';
import { toonRamp } from './textures.mjs';

function nameHash(name) {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = (Math.imul(h, 0x01000193) >>> 0);
  }
  return h >>> 0;
}

export function makeLcg(seed) {
  let s = seed >>> 0;
  return function () {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const C = {
  log: 0x9a6a3c, logDark: 0x7a4f2c, logLight: 0xb4854f, plank: 0x8a6238,
  trim: 0x4a2f1a, shake: 0x5a4330, roofRed: 0x8e3b2c, roofBlue: 0x4d5a68,
  adobe: 0xe3d3b0, adobeShade: 0xc9b48c, white: 0xf1ead8, brick: 0xa8503a,
  stone: 0x9a938a, stoneDark: 0x6f6861, chimney: 0x8a5a48,
  door: 0x3a2616, glass: 0xf0c46a, canvas: 0xf5e6c8,
  flagRed: 0xc0392b, flagBlue: 0x2b4f8c, flagWhite: 0xf4f0e6,
  sandTan: 0xd8ae72, sandRust: 0xb97a4c, sandPale: 0xeccf98, sandFoot: 0xa89360,
  granite: 0xa99c92, graniteDark: 0x857a74, granitePink: 0xbba096,
  basalt: 0x55504e, basaltLight: 0x716863,
  snow: 0xf4f6fb, peak: 0x6d7690, peakFoot: 0x5d6b52,
  forest: 0x27523a, forestDeep: 0x1f4033, forestBlue: 0x35586a, trunk: 0x5c3d1e,
  leaf: 0x6f9a36, leafLight: 0x93b44a, hill: 0x5f8a3e, hillFar: 0x55785e,
  water: 0x4f9fc4, waterDeep: 0x34789e, foam: 0xe8f6fa,
  mineral: 0xf0e2c4, mineralRust: 0xd08a48, pool: 0x49c4bc, sage: 0x8e9a70,
};

// ── Geometry collector ───────────────────────────────────────────────────────

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

// Collects transformed, coloured triangles into one geometry per bucket.
// `color` is a hex, or a function of the triangle's centre (for strata).
function makeCollector() {
  const buckets = new Map();
  function add(bucket, geo, color, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1, flat = false } = {}) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (geo.index) geo.dispose();
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
    g.applyMatrix4(_m);
    if (flat || !g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 3) {
      if (typeof color === 'function') {
        _c.set(color(
          (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3,
          (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3,
          (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3,
        ));
      } else _c.set(color);
      for (let v = 0; v < 3; v++) col.set([_c.r, _c.g, _c.b], (i + v) * 3);
    }
    let b = buckets.get(bucket);
    if (!b) buckets.set(bucket, b = []);
    b.push({ position: pos.array, normal: g.attributes.normal.array, color: col });
  }
  function build(bucket) {
    const parts = buckets.get(bucket);
    if (!parts) return null;
    const geo = new THREE.BufferGeometry();
    for (const key of ['position', 'normal', 'color']) {
      const all = new Float32Array(parts.reduce((n, p) => n + p[key].length, 0));
      let off = 0;
      for (const p of parts) { all.set(p[key], off); off += p[key].length; }
      geo.setAttribute(key, new THREE.BufferAttribute(all, 3));
    }
    geo.computeBoundingSphere();
    return geo;
  }
  return { add, build };
}

// ── Shapes ───────────────────────────────────────────────────────────────────

// Box standing on y (not centred on it).
function box(col, w, h, d, color, x, y, z, ry = 0, bucket = 'subject') {
  col.add(bucket, new THREE.BoxGeometry(w, h, d), color, { x, y: y + h / 2, z, ry });
}
function cyl(col, rTop, rBot, h, color, x, y, z, seg = 7, bucket = 'subject') {
  col.add(bucket, new THREE.CylinderGeometry(rTop, rBot, h, seg), color, { x, y: y + h / 2, z });
}
function cone(col, r, h, color, x, y, z, seg = 7, bucket = 'subject', ry = 0) {
  col.add(bucket, new THREE.ConeGeometry(r, h, seg), color, { x, y: y + h / 2, z, ry, flat: true });
}

// A lumpy column of rock built from rings [y, rx, rz, dx?, dz?], bottom to top,
// capped at the top. The one primitive behind spires, buttes, domes and peaks.
function stack(col, rng, rings, color, { x = 0, z = 0, sides = 14, rough = 0.1, bucket = 'subject' } = {}) {
  const wob = Array.from({ length: sides }, () => 1 + (rng() - 0.5) * 2 * rough);
  const pts = rings.map(([y, rx, rz, dx = 0, dz = 0]) => wob.map((w, i) => {
    const a = (i / sides) * Math.PI * 2;
    const j = w * (1 + (rng() - 0.5) * rough);
    return [x + dx + Math.cos(a) * rx * j, y, z + dz + Math.sin(a) * rz * j];
  }));
  const tri = [];
  for (let r = 0; r + 1 < pts.length; r++) {
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      tri.push(pts[r][i], pts[r + 1][i], pts[r + 1][j], pts[r][i], pts[r + 1][j], pts[r][j]);
    }
  }
  const top = pts[pts.length - 1];
  const [ty, , , tdx = 0, tdz = 0] = rings[rings.length - 1];
  const mid = [x + tdx, ty, z + tdz];
  for (let i = 0; i < sides; i++) tri.push(top[i], mid, top[(i + 1) % sides]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(tri.flat(), 3));
  col.add(bucket, geo, color, { flat: true });
}

// Sedimentary banding by height.
const strata = (colors, step, phase = 0) => (x, y) => colors[Math.abs(Math.floor((y + phase + Math.sin(x * 0.4) * 0.25) / step)) % colors.length];

function pine(col, x, z, h, color = C.forest, bucket = 'subject', y = 0) {
  cyl(col, h * 0.03, h * 0.04, h * 0.25, C.trunk, x, y, z, 5, bucket);
  cone(col, h * 0.24, h * 0.5, color, x, y + h * 0.18, z, 6, bucket);
  cone(col, h * 0.17, h * 0.45, color, x, y + h * 0.55, z, 6, bucket);
}

function cottonwood(col, rng, x, z, h, bucket = 'subject') {
  cyl(col, h * 0.04, h * 0.07, h * 0.5, C.trunk, x, 0, z, 6, bucket);
  for (let i = 0; i < 4; i++) {
    col.add(bucket, new THREE.IcosahedronGeometry(h * (0.2 + rng() * 0.08), 0), i % 2 ? C.leaf : C.leafLight,
      { x: x + (rng() - 0.5) * h * 0.4, y: h * (0.58 + rng() * 0.28), z: z + (rng() - 0.5) * h * 0.3, flat: true });
  }
}

// Triangular prism roof with the ridge along X.
function gable(col, w, d, rise, color, x, y, z, ry = 0, bucket = 'subject') {
  const a = w / 2, b = d / 2;
  const v = [[-a, 0, b], [a, 0, b], [a, rise, 0], [-a, rise, 0], [-a, 0, -b], [a, 0, -b]];
  const faces = [0, 1, 2, 0, 2, 3, 5, 4, 3, 5, 3, 2, 4, 0, 3, 1, 5, 2];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(faces.flatMap((i) => v[i]), 3));
  col.add(bucket, geo, color, { x, y, z, ry, flat: true });
}

// A house facing +Z: walls, gable roof, door, windows, chimney.
function house(col, { x, z, w = 4, d = 3, h = 2.4, rise = 1.4, wall = C.plank, roof = C.shake, chimney = true, ry = 0, y = 0 }) {
  const cos = Math.cos(ry), sin = Math.sin(ry);
  const at = (lx, lz) => [x + lx * cos + lz * sin, z - lx * sin + lz * cos];
  box(col, w, h, d, wall, x, y, z, ry);
  gable(col, w + 0.45, d + 0.5, rise, roof, x, y + h, z, ry);
  const front = d / 2 + 0.03;
  let [px, pz] = at(0, front);
  box(col, 0.75, 1.45, 0.08, C.door, px, y, pz, ry);
  for (const side of [-1, 1]) {
    [px, pz] = at(side * w * 0.3, front);
    box(col, 0.66, 0.7, 0.07, C.white, px, y + h * 0.42, pz, ry);
    [px, pz] = at(side * w * 0.3, front + 0.04);
    box(col, 0.5, 0.54, 0.06, C.glass, px, y + h * 0.42 + 0.08, pz, ry);
  }
  if (chimney) {
    [px, pz] = at(w * 0.3, 0);
    box(col, 0.5, rise + 0.7, 0.5, C.chimney, px, y + h, pz, ry);
  }
}

function fence(col, x0, z0, x1, z1, color = C.logLight, bucket = 'subject') {
  const dx = x1 - x0, dz = z1 - z0;
  const len = Math.hypot(dx, dz);
  const n = Math.max(1, Math.round(len / 2));
  const ry = -Math.atan2(dz, dx);
  for (let i = 0; i <= n; i++) box(col, 0.14, 1.05, 0.14, color, x0 + dx * i / n, 0, z0 + dz * i / n, 0, bucket);
  for (const y of [0.45, 0.82]) box(col, len, 0.1, 0.08, color, (x0 + x1) / 2, y, (z0 + z1) / 2, ry, bucket);
}

function flag(col, x, y, z, h, field = C.flagRed) {
  cyl(col, 0.06, 0.09, h, C.trim, x, y, z, 5);
  for (let i = 0; i < 4; i++) box(col, 2.3, 0.3, 0.04, i % 2 ? C.flagWhite : C.flagRed, x + 1.2, y + h - 1.35 + i * 0.3, z);
  box(col, 1.0, 0.62, 0.06, field === C.flagRed ? C.flagBlue : field, x + 0.55, y + h - 0.77, z);
}

function barrel(col, x, z, y = 0) {
  cyl(col, 0.28, 0.3, 0.7, C.plank, x, y, z, 8);
  cyl(col, 0.31, 0.31, 0.08, C.trim, x, y + 0.14, z, 8);
  cyl(col, 0.31, 0.31, 0.08, C.trim, x, y + 0.48, z, 8);
}

// A parked, unhitched covered wagon, side-on.
function parkedWagon(col, x, z, ry = 0) {
  const cos = Math.cos(ry), sin = Math.sin(ry);
  box(col, 2.6, 0.55, 1.25, C.plank, x, 0.55, z, ry);
  col.add('subject', new THREE.CylinderGeometry(0.72, 0.72, 2.5, 9, 1, false, 0, Math.PI), C.canvas,
    { x, y: 1.1, z, rz: Math.PI / 2, ry, flat: true });
  for (const lx of [-0.85, 0.85]) {
    for (const lz of [-0.72, 0.72]) {
      col.add('subject', new THREE.TorusGeometry(0.52, 0.08, 4, 10), C.trim,
        { x: x + lx * cos + lz * sin, y: 0.56, z: z - lx * sin + lz * cos, ry });
    }
  }
}

// A flat ribbon along [x, z] points, `width` wide: rivers, streams, paths.
function ribbon(col, points, width, color, y, bucket = 'dressing') {
  const tri = [];
  const edge = points.map(([x, z], i) => {
    const [ax, az] = points[Math.max(0, i - 1)];
    const [bx, bz] = points[Math.min(points.length - 1, i + 1)];
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const nx = -(bz - az) / len * width / 2, nz = (bx - ax) / len * width / 2;
    return [[x + nx, y, z + nz], [x - nx, y, z - nz]];
  });
  for (let i = 0; i + 1 < edge.length; i++) {
    const [a, b] = edge[i], [c, d] = edge[i + 1];
    tri.push(a, c, d, a, d, b);
  }
  // Wind every triangle to face up.
  for (let i = 0; i < tri.length; i += 3) {
    const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]];
    if ((b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]) < 0) { tri[i + 1] = c; tri[i + 2] = b; }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(tri.flat(), 3));
  col.add(bucket, geo, color, { flat: true });
}

// A river with pale banks. `rise` stacks crossing streams cleanly.
function river(col, points, width, rise = 0) {
  ribbon(col, points, width + 1.1, C.sandPale, 0.04 + rise);
  ribbon(col, points, width, C.water, 0.07 + rise);
  ribbon(col, points, width * 0.45, C.waterDeep, 0.1 + rise);
}

function puffs(col, x, y, z, n, size, drift = 0.55) {
  for (let i = 0; i < n; i++) {
    col.add('smoke', new THREE.IcosahedronGeometry(size * (0.6 + i * 0.28), 1), C.white,
      { x: x + i * drift * size * 2, y: y + i * size * 1.3, z });
  }
}

// ── Forts ────────────────────────────────────────────────────────────────────

const ADOBE_FORTS = /laramie|hall|boise/;

function buildFort(col, rng, name) {
  const adobe = ADOBE_FORTS.test(name.toLowerCase());
  const post = /bridger/.test(name.toLowerCase()); // Jim Bridger's rough trading post
  const hw = post ? 8.5 : 10;
  const wallH = post ? 3.1 : 3.8;
  const depth = 12;

  const logWall = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.round(len / 0.5);
    for (let i = 0; i <= n; i++) {
      const x = x0 + (x1 - x0) * i / n, z = z0 + (z1 - z0) * i / n;
      const h = wallH + (rng() - 0.5) * (post ? 0.8 : 0.25);
      const tone = [C.log, C.logLight, C.logDark][(i + Math.floor(rng() * 2)) % 3];
      cyl(col, 0.25, 0.27, h, tone, x, 0, z, 6);
      cone(col, 0.25, 0.45, C.logLight, x, h, z, 6);
    }
  };
  const adobeWall = (x0, z0, x1, z1) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ry = -Math.atan2(z1 - z0, x1 - x0);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    box(col, len + 0.3, wallH, 0.8, C.adobe, cx, 0, cz, ry);
    box(col, len + 0.34, 0.6, 0.84, C.adobeShade, cx, 0, cz, ry);
    for (let t = 0.6; t < len - 0.3; t += 1.2) {
      box(col, 0.6, 0.45, 0.86, C.adobe, x0 + (x1 - x0) * t / len, wallH, z0 + (z1 - z0) * t / len, ry);
    }
  };
  const wall = adobe ? adobeWall : logWall;

  wall(-hw, 0, -2.3, 0);
  wall(2.3, 0, hw, 0);
  wall(-hw, 0, -hw, -depth);
  wall(hw, 0, hw, -depth);
  wall(-hw, -depth, hw, -depth);

  // Gatehouse: posts, lintel, a small pitched cover and two doors swung open.
  for (const s of [-1, 1]) {
    box(col, 0.75, 5.4, 0.9, adobe ? C.adobeShade : C.logDark, s * 2.45, 0, 0);
    col.add('subject', new THREE.BoxGeometry(1.8, 3.4, 0.2), C.plank, { x: s * 2.7, y: 1.7, z: 1.0, ry: s * 1.05 });
  }
  box(col, 5.8, 1.0, 1.1, adobe ? C.adobe : C.log, 0, 4.4, 0);
  gable(col, 6.4, 2.0, 1.1, C.shake, 0, 5.4, 0);
  box(col, 2.6, 0.55, 0.1, C.white, 0, 4.6, 0.62);

  // Corner towers: the silhouette that says "fort" from far off.
  const towers = post ? [-hw] : [-hw, hw];
  for (const tx of towers) {
    const body = adobe ? C.adobe : C.log;
    box(col, 2.8, 5.4, 2.8, body, tx, 0, 0);
    box(col, 3.5, 2.0, 3.5, adobe ? C.white : C.logLight, tx, 5.4, 0);
    box(col, 3.6, 0.22, 3.6, C.trim, tx, 5.4, 0);
    cone(col, 2.9, 2.2, adobe ? C.roofRed : C.shake, tx, 7.4, 0, 4, 'subject', Math.PI / 4);
    for (const s of [-0.75, 0.75]) box(col, 0.38, 0.6, 0.1, C.door, tx + s, 6.0, 1.78);
    box(col, 0.38, 0.8, 0.1, C.door, tx, 2.8, 1.42);
  }

  // Roofs showing over the wall.
  house(col, { x: -hw * 0.5, z: -depth + 2.6, w: 5.6, d: 3.6, h: 4.0, rise: 2.0, wall: adobe ? C.white : C.plank, roof: C.shake });
  house(col, { x: hw * 0.5, z: -depth + 3.0, w: 5.0, d: 3.4, h: 3.8, rise: 1.8, wall: adobe ? C.adobe : C.logLight, roof: C.roofRed });

  flag(col, 0.4, 0, -5.5, post ? 9 : 10.6);

  for (const [x, z] of [[-4.4, 1.4], [-5.1, 1.1], [-4.8, 2.0]]) barrel(col, x, z);
  for (const [x, z, s] of [[4.2, 1.2, 0.8], [5.0, 0.9, 0.6], [4.5, 1.1, 0.5]]) box(col, s, s, s, C.logLight, x, s === 0.5 ? 0.8 : 0, z, rng());
  parkedWagon(col, hw - 3.4, 3.2, 0.15);
  if (/laramie/.test(name.toLowerCase())) {
    // Lodges camped outside the walls.
    for (const [x, z, h] of [[-hw - 0.5, 4.5, 3.4], [-hw + 2.4, 5.5, 2.6]]) {
      cone(col, h * 0.42, h, C.canvas, x, 0, z, 9);
      cone(col, 0.2, 0.8, C.trim, x, h - 0.25, z, 4);
    }
  }
  if (post) {
    fence(col, hw + 0.6, 0, hw + 4.5, 0);
    fence(col, hw + 4.5, 0, hw + 4.5, -6);
    house(col, { x: hw + 2.6, z: -4, w: 2.8, d: 2.4, h: 2.0, rise: 1.0, wall: C.logDark });
  }
  return { x: -11, z: -23, radius: 16 };
}

// ── Natural landmarks ────────────────────────────────────────────────────────

// A lone spire on a broad conical base: visible for days before you reach it.
function buildChimneyRock(col, rng) {
  const color = (x, y) => (y < 2.6 ? C.sandFoot : strata([C.sandTan, C.sandPale, C.sandTan, C.sandRust], 0.75)(x, y));
  stack(col, rng, [
    [-1.5, 15, 12], [0.8, 11, 9], [2.6, 7.4, 6.2], [4.6, 4.4, 3.8], [6.2, 2.6, 2.3], [7.4, 1.65, 1.55],
    [8.4, 1.3, 1.25], [11.5, 1.15, 1.1, 0.1], [14.4, 0.95, 0.95, 0.2], [15.6, 1.1, 1.0, 0.25], [16.8, 0.45, 0.5, 0.45],
  ], color, { sides: 16, rough: 0.09 });
  // Fluted buttresses down the cone.
  for (const [a, r] of [[0.5, 5.2], [2.2, 5.8], [4.4, 5.0]]) {
    stack(col, rng, [[-1, 3.4, 3.0], [2.4, 1.8, 1.6], [4.2, 0.4, 0.4]], color,
      { x: Math.cos(a) * r, z: Math.sin(a) * r, sides: 8, rough: 0.15 });
  }
  // Low badlands either side, for scale.
  for (const [x, z, s] of [[-19, -6, 1], [17, -9, 0.8], [23, -4, 0.55]]) {
    stack(col, rng, [[-1, 6 * s, 4 * s], [2.2 * s, 4 * s, 2.6 * s], [3.4 * s, 3.4 * s, 2.2 * s]], color, { x, z, sides: 10, rough: 0.18 });
  }
  return { x: -9, z: -44, radius: 20 };
}

// A great layered promontory, split by Mitchell Pass.
function buildScottsBluff(col, rng) {
  const color = (x, y) => (y < 3.4 ? C.sandFoot : strata([C.sandTan, C.sandRust, C.sandPale, C.sandTan], 1.1)(x, y));
  const butte = (x, z, rx, rz, h) => stack(col, rng, [
    [-1.5, rx * 1.55, rz * 1.6], [h * 0.3, rx * 1.12, rz * 1.15], [h * 0.36, rx, rz],
    [h * 0.74, rx * 0.9, rz * 0.9], [h * 0.77, rx * 0.8, rz * 0.82], [h, rx * 0.72, rz * 0.72],
  ], color, { x, z, sides: 18, rough: 0.12 });
  butte(-9, -2, 9, 6, 15);
  butte(-16, 2, 4.5, 4, 10);
  butte(9, 0, 5.5, 4.5, 11.5);
  butte(17, -3, 4, 4, 7.5);
  stack(col, rng, [[9, 2.0, 2.0], [13.4, 1.4, 1.4], [14.2, 0.6, 0.6]], color, { x: -4.5, z: -1, sides: 9, rough: 0.15 });
  for (let i = 0; i < 22; i++) pine(col, -22 + rng() * 44, 7.5 + rng() * 3, 0.9 + rng() * 0.8, C.forestDeep);
  return { x: -11, z: -50, radius: 27 };
}

// A long, low granite whaleback — "like a beached whale".
function buildIndependenceRock(col, rng) {
  const granite = (x, y, z) => {
    const n = Math.abs(Math.sin(x * 1.7 + z * 0.9) * Math.cos(y * 2.3 + x * 0.6));
    return n > 0.6 ? C.graniteDark : n > 0.25 ? C.granite : C.granitePink;
  };
  const dome = (x, z, rx, rz, h, sides) => {
    const rings = [];
    for (let i = 0; i <= 8; i++) {
      const t = (i / 8) * 0.985;
      const k = Math.pow(1 - t * t, 0.42);
      rings.push([-0.8 + (h + 0.8) * t, rx * k, rz * k]);
    }
    stack(col, rng, rings, granite, { x, z, sides, rough: 0.07 });
  };
  dome(-1.5, 0, 15.5, 7.5, 8.2, 26);
  dome(10, 1.5, 8.5, 5.5, 5.4, 18);
  dome(-13, 2, 6, 4.5, 4.0, 14);
  for (let i = 0; i < 18; i++) {
    const x = -19 + rng() * 38;
    stack(col, rng, [[-0.3, 0.9, 0.8], [0.4 + rng() * 0.6, 0.5, 0.45]], C.graniteDark, { x, z: 8 + rng() * 3, sides: 7, rough: 0.25 });
  }
  // The Sweetwater runs past its foot.
  river(col, [[-34, 15], [-16, 12], [0, 13.5], [16, 11], [30, 12.5]], 2.2);
  return { x: -12, z: -36, radius: 21 };
}

function peaks(col, rng, list) {
  for (const [x, z, r, h] of list) {
    const color = (px, py) => (py > h * 0.62 + Math.sin(px * 1.9) * 0.8 ? C.snow : py < h * 0.22 ? C.peakFoot : C.peak);
    stack(col, rng, [[-2, r * 1.3, r], [h * 0.22, r * 0.85, r * 0.62], [h * 0.5, r * 0.52, r * 0.4, rng() - 0.5],
      [h * 0.64, r * 0.36, r * 0.28], [h * 0.84, r * 0.16, r * 0.13], [h, 0.12, 0.12, rng() - 0.5]], color, { x, z, sides: 11, rough: 0.2 });
  }
}

function sagebrush(col, rng, n, x0, x1, z0, z1, bucket = 'subject') {
  for (let i = 0; i < n; i++) {
    const r = 0.25 + rng() * 0.35;
    col.add(bucket, new THREE.IcosahedronGeometry(r, 0), rng() > 0.5 ? C.sage : C.sandFoot,
      { x: x0 + rng() * (x1 - x0), y: r * 0.5, z: z0 + rng() * (z1 - z0), sy: 0.75, flat: true });
  }
}

// A broad, gentle saddle between snow ranges.
function buildSouthPass(col, rng) {
  peaks(col, rng, [[-25, -2, 13, 20], [-33, 6, 9, 13], [-17, -8, 9, 14], [28, -4, 12, 15], [39, 4, 9, 10], [18, -10, 8, 10]]);
  stack(col, rng, [[-1.5, 15, 7], [1.6, 11, 4.5], [2.6, 6, 2.5]], C.sandFoot, { x: -16, z: 10, sides: 14 });
  stack(col, rng, [[-1.5, 13, 7], [1.4, 9, 4.5], [2.2, 5, 2.5]], C.sandFoot, { x: 18, z: 11, sides: 14 });
  sagebrush(col, rng, 80, -24, 26, 10, 44);
  // The stone cairn and flag at the summit of the pass.
  stack(col, rng, [[-0.2, 3.6, 3.2], [2.0, 2.5, 2.3], [4.2, 1.4, 1.3], [5.4, 0.4, 0.4]], strata([C.stone, C.stoneDark], 0.55), { x: 1, z: 30, sides: 9, rough: 0.22 });
  flag(col, 1, 5.0, 30, 4.4, C.flagBlue);
  return { x: -10, z: -66, radius: 40 };
}

// Dark timbered ridges, one behind the other.
function buildBlueMountains(col, rng) {
  const ridge = (z, baseX, list, color, pines, pineColor) => {
    for (const [x, rx, h] of list) {
      stack(col, rng, [[-2, rx * 1.25, rx * 0.6], [h * 0.45, rx * 0.8, rx * 0.38], [h * 0.8, rx * 0.45, rx * 0.22], [h, rx * 0.1, rx * 0.08]],
        color, { x: baseX + x, z, sides: 14, rough: 0.14 });
      for (let i = 0; i < pines; i++) {
        const t = rng() * 0.85, a = 0.15 + rng() * (Math.PI - 0.3);
        const k = t < 0.45 ? 1.25 - t : t < 0.8 ? 0.8 - (t - 0.45) : 0.45 - (t - 0.8) * 1.75;
        pine(col, baseX + x + Math.cos(a) * rx * k, z + Math.sin(a) * rx * 0.55 * k, 1.8 + rng() * 1.4, pineColor, 'subject', h * t - 0.4);
      }
    }
  };
  ridge(-18, 0, [[-24, 15, 17], [2, 16, 14], [27, 14, 16]], C.forestBlue, 30, C.forestBlue);
  ridge(-2, 0, [[-32, 12, 9], [-11, 13, 11], [15, 14, 8.5], [34, 10, 10]], C.forestDeep, 42, C.forestDeep);
  for (let i = 0; i < 90; i++) {
    const x = -34 + rng() * 68, z = 10 + rng() * 18;
    if (Math.abs(x - 2) > 5) pine(col, x, z, 2 + rng() * 2.2, rng() > 0.5 ? C.forest : C.forestDeep);
  }
  return { x: -10, z: -58, radius: 34 };
}

// White and rust mineral cones, green-blue pools and Steamboat Spring's jet.
function buildSodaSprings(col, rng) {
  const crust = strata([C.mineral, C.mineral, C.mineralRust, C.sandPale], 0.34);
  const cone_ = (x, z, r, h) => {
    stack(col, rng, [[-0.3, r, r * 0.85], [h * 0.35, r * 0.82, r * 0.7], [h * 0.4, r * 0.66, r * 0.56], [h * 0.7, r * 0.55, r * 0.47], [h * 0.74, r * 0.4, r * 0.34], [h, r * 0.34, r * 0.29]],
      crust, { x, z, sides: 16, rough: 0.07 });
    cyl(col, r * 0.27, r * 0.27, 0.12, C.pool, x, h - 0.04, z, 16);
  };
  cone_(-1, -2, 5.0, 3.4);
  cone_(7, 1, 3.4, 2.1);
  cone_(-8.5, 1.5, 3.0, 1.6);
  for (const [x, z, r] of [[1.5, 6, 2.6], [-5, 7, 1.7], [8.5, 6.5, 1.5]]) {
    cyl(col, r, r * 1.12, 0.3, C.mineral, x, 0, z, 16);
    cyl(col, r * 0.78, r * 0.78, 0.08, C.pool, x, 0.3, z, 16);
  }
  // The jet.
  stack(col, rng, [[3.2, 0.5, 0.5], [5.4, 0.28, 0.28], [7.0, 0.55, 0.55], [7.5, 0.2, 0.2]], C.foam, { x: -1, z: -2, sides: 8, rough: 0.3 });
  puffs(col, -0.5, 8.1, -2, 3, 0.55);
  puffs(col, 7, 2.8, 1, 3, 0.4);
  for (const [x, z] of [[-13, -4], [12, -5], [-12, 5], [14, 1], [3, -10], [-7, -9]]) pine(col, x, z, 3 + rng() * 2);
  return { x: -10, z: -18, radius: 16 };
}

// A limestone grotto, a cascade and a shaded pool.
function buildAlcoveSpring(col, rng) {
  const lime = strata([C.sandPale, C.stone, C.adobeShade], 0.7);
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI * (1 + i / 10); // back half-circle
    const mid = i === 5;
    const h = 4.2 + Math.sin((i / 10) * Math.PI) * 3.0 + rng() * 0.6;
    stack(col, rng, [[-0.5, 2.3, 2.0], [h * 0.45, 1.9, 1.7], [h * 0.5, 2.25, 2.0], [h, 1.9, 1.7]], lime,
      { x: Math.cos(a) * 8, z: Math.sin(a) * 5, sides: 9, rough: mid ? 0.05 : 0.2 });
    cyl(col, 1.6, 2.0, 0.45, C.leaf, Math.cos(a) * 8, h, Math.sin(a) * 5, 8);
  }
  box(col, 1.7, 7.0, 0.3, C.foam, 0, 0.1, -2.9);
  box(col, 0.7, 7.0, 0.32, C.water, 0.1, 0.1, -2.86);
  cyl(col, 5.2, 5.4, 0.16, C.waterDeep, 0, 0, 0.6, 20);
  cyl(col, 3.6, 3.6, 0.2, C.water, 0, 0, 0.2, 18);
  puffs(col, -0.3, 0.6, -2.4, 2, 0.6, 0.3);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    stack(col, rng, [[-0.2, 0.8, 0.7], [0.3 + rng() * 0.4, 0.45, 0.4]], C.stone, { x: Math.cos(a) * 5.7, z: 0.6 + Math.sin(a) * 4.6, sides: 6, rough: 0.3 });
  }
  river(col, [[1, 5], [4, 10], [2, 15], [7, 21]], 1.1);
  for (const [x, z, h] of [[-11, -2, 8], [11, -3, 9], [-9, 5, 5.5], [13, 4, 6], [-4, -8, 9], [6, -8, 8]]) cottonwood(col, rng, x, z, h);
  return { x: -10, z: -20, radius: 16 };
}

// The parting of the ways: a creek joins the Snake and a signpost splits the road.
function buildRaftRiver(col, rng, name, signs) {
  river(col, [[-40, -8], [-20, -5], [-4, -7], [12, -4], [30, -7]], 4.6);
  river(col, [[-22, -30], [-14, -20], [-12, -12], [-9, -6]], 2.0, 0.08);
  // Two roads leave the signpost.
  ribbon(col, [[2, 22], [1, 10], [0, 4]], 2.2, C.sandFoot, 0.14);
  ribbon(col, [[0, 4], [-6, 1], [-13, -2.4]], 1.8, C.sandFoot, 0.15);
  ribbon(col, [[0, 4], [7, 1], [15, -1.6]], 1.8, C.sandFoot, 0.16);
  box(col, 0.4, 5.6, 0.4, C.logDark, 0, 0, 3);
  signs.push({ text: 'OREGON', x: 1.9, y: 4.9, z: 3.25, w: 4.0, h: 1.05, point: 1 });
  signs.push({ text: 'CALIFORNIA', x: -1.9, y: 3.6, z: 3.25, w: 4.0, h: 1.05, point: -1 });
  stack(col, rng, [[-0.2, 1.3, 1.2], [0.8, 0.85, 0.8], [1.6, 0.35, 0.35]], strata([C.stone, C.stoneDark], 0.4), { x: 0, z: 3.6, sides: 9, rough: 0.25 });
  for (const [x, z, h] of [[-12, -11, 6], [-16, -2, 4.5], [10, -10, 5.5], [13, -9, 4], [-6, -12, 5]]) cottonwood(col, rng, x, z, h);
  const bench = strata([C.basaltLight, C.sandFoot, C.basalt], 1.0);
  for (const [x, rx, h] of [[-22, 9, 7], [-4, 11, 5], [17, 8, 6.5]]) {
    stack(col, rng, [[-1, rx * 1.3, 4], [h * 0.4, rx, 3], [h, rx * 0.85, 2.4]], bench, { x, z: -22, sides: 16, rough: 0.14 });
  }
  sagebrush(col, rng, 40, -18, 18, -2, 12);
  return { x: -9.5, z: -17, radius: 18 };
}

// Any other natural landmark: a flat-topped butte with a companion pinnacle.
function buildButte(col, rng) {
  const color = strata([C.sandTan, C.sandRust, C.sandPale], 0.9);
  stack(col, rng, [[-1, 11, 8], [3, 7, 5], [3.5, 5.8, 4.2], [9.5, 5, 3.6], [11, 4.4, 3.1]], color, { x: -2, sides: 16, rough: 0.14 });
  stack(col, rng, [[-1, 4, 3.5], [3, 1.9, 1.7], [8, 1.1, 1.0], [8.8, 0.5, 0.5]], color, { x: 11, z: 2, sides: 10, rough: 0.14 });
  sagebrush(col, rng, 30, -18, 18, 6, 14);
  return { x: -10, z: -38, radius: 18 };
}

function buildNatural(col, rng, name, signs) {
  const n = name.toLowerCase();
  if (n.includes('chimney')) return buildChimneyRock(col, rng);
  if (n.includes('scott')) return buildScottsBluff(col, rng);
  if (n.includes('independence')) return buildIndependenceRock(col, rng);
  if (n.includes('south pass')) return buildSouthPass(col, rng);
  if (n.includes('blue mountain')) return buildBlueMountains(col, rng);
  if (n.includes('soda')) return buildSodaSprings(col, rng);
  if (n.includes('alcove') || n.includes('spring')) return buildAlcoveSpring(col, rng);
  if (n.includes('raft') || n.includes('junction')) return buildRaftRiver(col, rng, name, signs);
  return buildButte(col, rng);
}

// ── Towns ────────────────────────────────────────────────────────────────────

// Independence: courthouse square, false-fronted outfitters, wagons waiting.
function buildIndependenceTown(col, rng) {
  // Courthouse with a cupola.
  box(col, 6.4, 4.2, 4.6, C.brick, 0, 0, -5);
  box(col, 6.8, 0.35, 5.0, C.white, 0, 4.2, -5);
  gable(col, 6.8, 5.0, 1.7, C.shake, 0, 4.55, -5);
  box(col, 1.9, 2.2, 1.9, C.white, 0, 5.4, -5);
  cone(col, 1.6, 1.7, C.roofBlue, 0, 7.6, -5, 8);
  cyl(col, 0.05, 0.05, 1.2, C.trim, 0, 9.2, -5, 4);
  for (const x of [-2.2, -0.9, 0.9, 2.2]) {
    box(col, 0.7, 0.9, 0.08, C.glass, x, 2.6, -2.68);
    box(col, 0.7, 0.9, 0.08, C.glass, x, 0.9, -2.68);
  }
  box(col, 1.0, 1.7, 0.1, C.door, 0, 0, -2.66);
  // Storefronts with false fronts.
  for (const [x, z, wall] of [[-9.5, -2, C.plank], [-6.0, 0.4, C.white], [6.2, 0.2, C.logLight], [9.8, -2.4, C.roofBlue]]) {
    house(col, { x, z, w: 3.2, d: 3.2, h: 2.7, rise: 1.1, wall, chimney: false });
    box(col, 3.4, 1.7, 0.18, wall, x, 2.7, z + 1.7);
    box(col, 3.6, 0.18, 0.26, C.trim, x, 4.4, z + 1.7);
    box(col, 2.4, 0.55, 0.08, C.canvas, x, 3.2, z + 1.83);
    box(col, 3.4, 0.14, 1.2, C.shake, x, 2.1, z + 2.2);
  }
  parkedWagon(col, -3.6, 3.6, 0.2);
  parkedWagon(col, 3.8, 4.2, -0.3);
  fence(col, -12, 4.6, -6.6, 4.6);
  fence(col, 6.6, 4.6, 12, 4.6);
  for (const [x, z] of [[-1.6, 2.2], [-1.0, 2.6], [1.8, 1.8]]) barrel(col, x, z);
  for (const [x, z, h] of [[-13, -5, 5], [13.5, -6, 5.5], [-5, -10, 6], [6, -10, 5]]) cottonwood(col, rng, x, z, h);
  return { x: -11, z: -24, radius: 17 };
}

// The Dalles: the Columbia forced between basalt walls, a mission, rafts.
function buildDalles(col, rng) {
  const rock = strata([C.basalt, C.basaltLight, C.basalt, C.stoneDark], 1.3);
  const cliff = (x0, x1, z, h) => {
    for (let x = x0; x <= x1; x += 1.9) {
      const top = h * (0.72 + rng() * 0.34);
      stack(col, rng, [[-1, 1.5, 2.2], [top * 0.3, 1.2, 1.7], [top, 1.05, 1.5]], rock, { x, z: z + rng() * 1.4, sides: 6, rough: 0.08 });
      cyl(col, 1.0, 1.15, 0.3, C.sandFoot, x, top, z + 0.4, 6);
    }
  };
  cliff(-21, -3, -12, 13);
  cliff(6, 21, -13, 11);
  // The river comes out of the gap and widens toward the viewer.
  river(col, [[2, -30], [1, -14], [-3, -4], [-12, 1], [-26, 3]], 7);
  river(col, [[1, -14], [3, -3], [14, 2], [28, 2]], 5.5, 0.08);
  house(col, { x: 9, z: 6, w: 5, d: 3.4, h: 2.6, rise: 1.8, wall: C.logLight });
  house(col, { x: 14.5, z: 4.5, w: 3, d: 2.8, h: 2.0, rise: 1.1, wall: C.plank });
  box(col, 0.14, 1.2, 0.14, C.white, 9, 4.4, 6);
  box(col, 0.6, 0.14, 0.14, C.white, 9, 5.2, 6);
  // Rafts and a canoe.
  for (const [x, z, ry] of [[-6, -2, 0.5], [-13, 1, 0.2]]) {
    for (let i = -2; i <= 2; i++) box(col, 3.0, 0.28, 0.36, C.log, x + Math.sin(ry) * i * 0.4, 0.12, z + Math.cos(ry) * i * 0.4, ry);
    box(col, 0.8, 0.7, 0.8, C.canvas, x, 0.4, z, ry);
  }
  col.add('subject', new THREE.SphereGeometry(1, 8, 5), C.trim, { x: -2, y: 0.2, z: -9, sx: 0.5, sy: 0.25, sz: 1.8, ry: 0.4 });
  for (let i = 0; i < 16; i++) pine(col, (i < 8 ? -20 : 8) + rng() * 13, -18 - rng() * 4, 6 + rng() * 6);
  return { x: -15, z: -32, radius: 23 };
}

function buildCabins(col, rng) {
  house(col, { x: -5, z: -2, w: 5, d: 3.5, h: 2.8, rise: 1.6, wall: C.logLight });
  house(col, { x: 4, z: -4, w: 4.2, d: 3, h: 2.5, rise: 1.4, wall: C.plank, roof: C.roofRed });
  if (rng() > 0.4) house(col, { x: -0.5, z: -9, w: 4, d: 3, h: 2.4, rise: 1.2, wall: C.logDark });
  fence(col, -10, 3, -2.5, 3);
  fence(col, 2.5, 3, 10, 3);
  parkedWagon(col, 8.5, 0, -0.4);
  cyl(col, 0.65, 0.72, 0.8, C.stone, 0.5, 0, 0.5, 10);
  for (const s of [-0.55, 0.55]) box(col, 0.12, 1.2, 0.12, C.log, 0.5 + s, 0.7, 0.5);
  gable(col, 1.6, 1.0, 0.45, C.shake, 0.5, 1.85, 0.5);
  barrel(col, -1.8, 1.8);
  for (const [x, z, h] of [[-10, -6, 5.5], [9, -8, 6], [1.5, -13, 7]]) cottonwood(col, rng, x, z, h);
  return { x: -10, z: -19, radius: 15 };
}

// Oregon City: a town in a green valley under the falls of the Willamette.
function buildOregonCity(col, rng, view) {
  // Church with a steeple, the tallest thing in town.
  house(col, { x: -3.5, z: -3, w: 4.4, d: 4.2, h: 3.4, rise: 2.2, wall: C.white, roof: C.roofBlue, chimney: false });
  box(col, 1.8, 6.4, 1.8, C.white, -3.5, 0, -0.6);
  box(col, 2.1, 0.25, 2.1, C.trim, -3.5, 6.4, -0.6);
  box(col, 1.3, 1.2, 1.3, C.white, -3.5, 6.65, -0.6);
  cone(col, 1.15, 3.4, C.roofBlue, -3.5, 7.85, -0.6, 4, 'subject', Math.PI / 4);
  box(col, 0.09, 0.9, 0.09, C.trim, -3.5, 11.1, -0.6);
  box(col, 0.5, 0.09, 0.09, C.trim, -3.5, 11.6, -0.6);
  box(col, 0.8, 1.6, 0.1, C.door, -3.5, 0, 0.35);
  box(col, 0.6, 0.8, 0.1, C.door, -3.5, 4.4, 0.35);

  for (const h of [
    { x: -10.5, z: 0, w: 3.6, d: 3, h: 2.4, wall: C.brick, roof: C.shake },
    { x: -8.5, z: -6, w: 4.2, d: 3, h: 3.2, wall: C.plank, roof: C.roofRed },
    { x: 2.5, z: -5.5, w: 3.8, d: 3, h: 2.6, wall: C.logLight, roof: C.roofRed },
    { x: 2.0, z: 1.5, w: 3.4, d: 2.6, h: 2.2, wall: C.white, roof: C.roofRed },
    { x: 7.5, z: -1.5, w: 4.0, d: 3.2, h: 3.4, wall: C.white, roof: C.shake },
    { x: 8.0, z: -8, w: 3.2, d: 2.8, h: 2.4, wall: C.brick, roof: C.roofBlue },
    { x: -2, z: -10, w: 3.6, d: 2.8, h: 2.8, wall: C.adobe, roof: C.roofRed },
    { x: -12.5, z: -9, w: 3.2, d: 2.6, h: 2.2, wall: C.white, roof: C.shake },
  ]) house(col, { ...h, rise: 1.5 });

  // Mill on the bank with its wheel in the race.
  house(col, { x: 12.5, z: 2.5, w: 4.4, d: 3.6, h: 4.2, rise: 1.9, wall: C.plank, roof: C.roofRed, chimney: false });
  const wx = 9.9, wy = 1.7, wz = 3.4;
  col.add('subject', new THREE.TorusGeometry(1.6, 0.16, 5, 16), C.trim, { x: wx, y: wy, z: wz, ry: Math.PI / 2 });
  for (let i = 0; i < 8; i++) {
    col.add('subject', new THREE.BoxGeometry(0.5, 3.3, 0.14), C.logDark, { x: wx, y: wy, z: wz, rx: (i / 8) * Math.PI });
  }

  // River, the trail's bridge over it, and the falls upstream.
  const riverZ = 7;
  river(col, [[-40, riverZ + 3], [-22, riverZ], [-6, riverZ + 1.2], [8, riverZ - 1.4], [13, riverZ - 3], [13.5, -6], [17, -16], [20, -26]], 3.6);
  stack(col, rng, [[-1, 6, 4], [3.2, 4.6, 3], [3.6, 4.0, 2.6]], strata([C.basalt, C.basaltLight], 0.8), { x: 20.5, z: -29, sides: 14, rough: 0.14 });
  box(col, 3.4, 3.7, 0.4, C.foam, 20, 0, -25.6);
  box(col, 1.0, 3.7, 0.42, C.water, 20.8, 0, -25.55);
  puffs(col, 19, 0.6, -25, 3, 0.7, 0.4);
  const bridgeX = view === 'arrival' ? -7.5 : -1;
  box(col, 2.6, 0.22, 5.4, C.logLight, bridgeX, 0.3, riverZ + 0.6);
  for (const s of [-1.25, 1.25]) fence(col, bridgeX + s, riverZ - 2, bridgeX + s, riverZ + 3.2, C.log);
  ribbon(col, [[bridgeX, riverZ - 2], [-3.5, 1.4]], 1.8, C.sandFoot, 0.12);

  // Fenced fields and orchard rows.
  fence(col, -14, 3.6, -8, 3.6);
  fence(col, -0.5, 4.2, 6.5, 4.2);
  fence(col, -14, 3.6, -14, -4);
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 5; i++) {
      const x = -12 + i * 2.4 + row, z = -13 - row * 2.4;
      cyl(col, 0.1, 0.13, 0.7, C.trunk, x, 0, z, 5);
      col.add('subject', new THREE.IcosahedronGeometry(0.85, 0), row % 2 ? C.leaf : C.leafLight, { x, y: 1.3, z, flat: true });
    }
  }
  flag(col, 4.6, 0, -1, 6.5);
  for (const [x, y, z] of [[-9.3, 4.6, 0], [3.6, 4.7, -5.5], [8.7, 5.6, -1.5]]) puffs(col, x, y, z, 4, 0.34);

  // The valley: firs behind, green hills, the snow cone of Mount Hood.
  for (let i = 0; i < 70; i++) {
    const x = -34 + rng() * 68, z = -21 - rng() * 12;
    if (Math.abs(x - 20) > 7) pine(col, x, z, 2.5 + rng() * 2.5, rng() > 0.5 ? C.forest : C.forestDeep, 'dressing');
  }
  for (const [x, z, rx, h, color] of [[-48, -40, 26, 10, C.hill], [-14, -52, 30, 8, C.hillFar], [30, -46, 26, 11, C.hill], [56, -34, 22, 9, C.hillFar]]) {
    stack(col, rng, [[-2, rx * 1.3, rx * 0.5], [h * 0.55, rx * 0.8, rx * 0.3], [h * 0.9, rx * 0.4, rx * 0.16], [h, 1, 1]], color, { x, z, sides: 16, bucket: 'dressing' });
  }
  stack(col, rng, [[-2, 30, 14], [8, 16, 8], [13, 9.5, 5], [20, 1, 1]], (x, y) => (y > 10.5 + Math.sin(x * 0.9) ? C.snow : C.forestBlue),
    { x: 6, z: -68, sides: 16, rough: 0.1, bucket: 'dressing' });
  return view === 'arrival' ? { x: 10, z: -32, radius: 22 } : { x: -15, z: -31, radius: 22 };
}

// Bank dressing only: mooring posts, a rope and a raft. Water is water.mjs's.
function buildRiverCrossing(col, rng) {
  for (const sx of [-2, 2]) {
    cyl(col, 0.12, 0.14, 1.8, C.logLight, sx + (rng() - 0.5) * 0.3, 0, 0.6, 7);
    col.add('subject', new THREE.TorusGeometry(0.26, 0.045, 5, 12), C.sandPale, { x: sx, y: 0.05, z: 0.9, rx: Math.PI / 2 });
  }
  box(col, 4.5, 0.06, 0.06, C.sandPale, 0, 1.52, 0.6);
  box(col, 4.5, 0.18, 1.6, C.log, 0, -0.04, -1);
  for (const sx of [-1.8, 0, 1.8]) box(col, 0.18, 0.22, 1.65, C.trim, sx, 0, -1);
  return { x: 0, z: -16, radius: 5 };
}

// ── Ground cover ─────────────────────────────────────────────────────────────

// The levelled pad carries no grass of its own (grass.mjs skips pads), so the
// landmark brings tufts, pebbles and flowers for the ground it stands on.
function groundCover(col, rng, stage, ground, keepOff) {
  const base = new THREE.Color(ground);
  const tints = [1.3, 1.1, 1.6].map((k) => base.clone().multiplyScalar(k).getHex());
  const blade = () => {
    const geo = new THREE.BufferGeometry();
    // Both windings with up normals: a double-sided material would light the
    // back face from below and turn half the tufts into dark spikes.
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.035, 0, 0, 0.035, 0, 0, 0, 1, 0, 0.035, 0, 0, -0.035, 0, 0, 0, 1, 0], 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(Array(6).fill([0, 1, 0]).flat(), 3));
    return geo;
  };
  for (let i = 0; i < 1500; i++) {
    const wx = -44 + rng() * 68, wz = -52 + rng() * 74;
    const tint = tints[i % 3], h = 0.18 + rng() * 0.3, yaw = rng() * Math.PI, flower = rng();
    if (keepOff?.(wx, wz)) continue;
    const x = wx - stage.x, z = wz - stage.z;
    for (const lean of [-0.45, 0, 0.45]) col.add('dressing', blade(), tint, { x: x + lean * 0.25, z, ry: yaw, rz: -lean, sy: h });
    if (flower > 0.93) {
      col.add('dressing', new THREE.OctahedronGeometry(0.09, 0), flower > 0.965 ? C.flagWhite : C.glass, { x, y: h, z });
    }
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

function signMesh({ text, w, h, x, y, z, point }) {
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = Math.round(384 * h / w);
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, tip = 46;
  g.beginPath();
  // A pointing board.
  const pts = [[0, 0], [W - tip, 0], [W, H / 2], [W - tip, H], [0, H]];
  pts.forEach(([px, py], i) => g[i ? 'lineTo' : 'moveTo'](point > 0 ? px : W - px, py));
  g.closePath();
  g.fillStyle = '#e8d3a2';
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = '#4a2f1a';
  g.stroke();
  g.fillStyle = '#2b1a0c';
  g.font = 'bold 50px Georgia, serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, W / 2, H / 2 + 3, W - tip * 2);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map, transparent: true, color: 0xd8d8d8 }));
  mesh.position.set(x, y, z);
  return mesh;
}

/**
 * createLandmark({ type, name, view, ground, keepOff })
 *
 * view    — 'landmark' (default) or 'arrival': where Oregon City is staged.
 * ground  — hex colour for the ground cover; omit for none.
 * keepOff — (worldX, worldZ) => true where ground cover must not grow.
 *
 * Returns { group, subject, stage: {x, z, radius}, dispose() }. The group is
 * built around its local origin; place it at (stage.x, groundY, stage.z).
 */
export function createLandmark({ type = 'fort', name = '', view = 'landmark', ground, keepOff } = {}) {
  const group = new THREE.Group();
  group.name = 'landmark';
  const rng = makeLcg(nameHash(name || type));
  const col = makeCollector();
  const signs = [];

  let stage;
  switch (type) {
    case 'natural': stage = buildNatural(col, rng, name, signs); break;
    case 'settlement':
      stage = /independence/i.test(name) ? buildIndependenceTown(col, rng)
        : /dalles/i.test(name) ? buildDalles(col, rng)
          : buildCabins(col, rng);
      break;
    case 'destination': stage = buildOregonCity(col, rng, view); break;
    case 'river_crossing': stage = buildRiverCrossing(col, rng); break;
    default: stage = buildFort(col, rng, name); break;
  }
  if (ground !== undefined) groundCover(col, makeLcg(nameHash(`${name}|ground`)), stage, ground, keepOff);

  const materials = {
    subject: () => new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonRamp() }),
    dressing: () => new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toonRamp() }),
    smoke: () => new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false }),
  };
  let subject = null;
  for (const [bucket, material] of Object.entries(materials)) {
    const geo = col.build(bucket);
    if (!geo) continue;
    const mesh = new THREE.Mesh(geo, material());
    mesh.name = bucket;
    mesh.castShadow = bucket === 'subject';
    mesh.receiveShadow = bucket !== 'smoke';
    group.add(mesh);
    if (bucket === 'subject') subject = mesh;
  }
  for (const s of signs) {
    const mesh = signMesh(s);
    mesh.name = 'sign';
    group.add(mesh);
  }

  function dispose() {
    group.traverse((o) => {
      o.geometry?.dispose();
      o.material?.map?.dispose();
      o.material?.dispose();
    });
  }

  return { group, subject, stage, dispose };
}
