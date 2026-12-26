// The land beside the trail: trees, rocks, brush, flowers and fences near the
// caravan, and the mesas, domes, peaks and ridges on the horizon. One set per
// stretch of lib/segments.mjs, after the eight travel paintings.
//
// PROPS are scattered like the grass (grass.mjs): a hash grid in ABSOLUTE trail
// space, so a prop is a pure function of where it stands. The grid is generated
// row by row as the world scrolls and kept until invalidate(). What differs from
// the grass is that each frame writes only the props this camera can see:
// `group` is a THREE.LOD, whose update(camera) the renderer calls just before it
// uploads the children. That is what lets a draw-call and triangle budget sized
// for a phone still fill the frame.
//
// A prop's hash is also its cross-fade: it carries the density at which it
// appears, so as setSegmentBlend moves a stretch's density props grow in and
// shrink away one by one, and a kind both stretches share stays put.
//
// THE BACKDROP is one lit mesh per stretch, centred on the camera like the
// silhouette rings in sky.mjs and standing in front of them. It ignores the fog
// distance (it would be a flat pale wall) and uses the fog COLOUR as haze
// instead, more of it on the farther layers and at the foot of every slope.
//
// Everything is a function of scroll distance, miles and camera. No
// Math.random, no wall clock.

import * as THREE from 'three';
import { createSceneryTextures } from './scenery-textures.mjs';

// ─── Numbers from hashes ─────────────────────────────────────────────────────

function hash(a, b, k) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(k | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function counter(seed) { let i = 0; return () => hash(i++, seed, 977); }

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const DEG = Math.PI / 180;

function noise2(x, y, k) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  return mix(mix(hash(ix, iy, k), hash(ix + 1, iy, k), sx), mix(hash(ix, iy + 1, k), hash(ix + 1, iy + 1, k), sx), sy);
}
function fbm(x, y, k, oct = 4) {
  let s = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) { s += a * noise2(x, y, k + i); n += a; a *= 0.5; x *= 2.03; y *= 2.03; }
  return s / n;
}
function ridged(x, y, k, oct = 4) {
  let s = 0, a = 0.55, n = 0;
  for (let i = 0; i < oct; i++) { const v = 1 - Math.abs(noise2(x, y, k + i) * 2 - 1); s += a * v * v; n += a; a *= 0.5; x *= 2.1; y *= 2.1; }
  return s / n;
}

const _c = new THREE.Color();
/** sRGB 0..255 triple → linear 0..1 triple, the space vertex colours live in. */
const lin = (c) => { _c.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace); return [_c.r, _c.g, _c.b]; };

// ─── Geometry kit ────────────────────────────────────────────────────────────
// Props are drawn in units of the world (the wagon is 2.7 tall), standing on
// y = 0. Vertex colours are shading multipliers on painted props and the actual
// colour on bare ones.

class Kit {
  constructor() { this.p = []; this.n = []; this.t = []; this.c = []; this.i = []; }
  get count() { return this.p.length / 3; }
  vert(p, n, u, v, c) {
    this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.t.push(u, v); this.c.push(c[0], c[1], c[2]);
    return this.count - 1;
  }
  tri(a, b, c) { this.i.push(a, b, c); }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    return g;
  }
}

const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const grey = (v) => [v, v, v];

// A painted card: foot at `o`, `r` its full width, `u` its full height. Its
// normals fan out from `heart` and lean up, so a crown of flat cards is lit as
// one round thing and never shows a card facing away from the sun as black.
function card(k, o, r, u, { heart, up = 1, foot = 1, tip = 1 }) {
  const at = (a, b) => [o[0] + r[0] * a + u[0] * b, o[1] + r[1] * a + u[1] * b, o[2] + r[2] * a + u[2] * b];
  const v = [];
  for (const [a, b] of [[-0.5, 0], [0.5, 0], [0.5, 1], [-0.5, 1]]) {
    const p = at(a, b);
    const n = heart ? norm([p[0] - heart[0], p[1] - heart[1], p[2] - heart[2]]) : [0, 0, 0];
    v.push(k.vert(p, norm([n[0], n[1] + up, n[2]]), a + 0.5, b, grey(b ? tip : foot)));
  }
  k.tri(v[0], v[1], v[2]); k.tri(v[0], v[2], v[3]);
}

// Upright cards crossed around the stem: brush, grass, flowers, far trees.
function crossed(k, n, w, h, { lean = 0, foot = 0.55, tip = 1.05, up = 1.6, heartY = 0, spread = 0 } = {}) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI + 0.3, s = i % 2 ? 1 : -1;
    const out = [-Math.sin(a) * s, 0, Math.cos(a) * s];
    card(k, [out[0] * spread, -0.03 * h, out[2] * spread], [Math.cos(a) * w, 0, Math.sin(a) * w], [out[0] * lean * h, h, out[2] * lean * h], { heart: [0, heartY, 0], up, foot, tip });
  }
}

function tube(k, pts, radii, sides, color, { flat = 1 } = {}) {
  const rings = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const d = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const s = norm(cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), t = cross(s, d);
    const ring = [];
    for (let j = 0; j <= sides; j++) {
      const w = (j / sides) * Math.PI * 2, n = [0, 1, 2].map((q) => s[q] * Math.cos(w) + t[q] * Math.sin(w) * flat);
      const c = typeof color === 'function' ? color(n, i / (pts.length - 1), j) : color;
      ring.push(k.vert([0, 1, 2].map((q) => pts[i][q] + n[q] * radii[i]), norm(n), j / sides, i, c));
    }
    rings.push(ring);
  }
  for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j < sides; j++) {
    k.tri(rings[i][j], rings[i + 1][j], rings[i][j + 1]);
    k.tri(rings[i][j + 1], rings[i + 1][j], rings[i + 1][j + 1]);
  }
  const last = rings[rings.length - 1];
  if (radii[radii.length - 1] > 0.02) for (let j = 1; j + 1 < sides; j++) k.tri(last[0], last[j + 1], last[j]);
}

function box(k, c, half, yaw, pitch, color) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const X = [cy * cp, sp, -sy * cp], Z = [sy, 0, cy], Y = cross(Z, X);
  const faces = [[X, Y, Z], [X, Z, Y], [Y, Z, X]];
  for (const [a, b, n] of faces) for (const s of [-1, 1]) {
    const ha = half[a === X ? 0 : a === Y ? 1 : 2], hb = half[b === X ? 0 : b === Y ? 1 : 2], hn = half[n === X ? 0 : n === Y ? 1 : 2];
    const v = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => k.vert(
      [0, 1, 2].map((q) => c[q] + a[q] * ha * i + b[q] * hb * j + n[q] * hn * s), n.map((q) => q * s), (i + 1) / 2, (j + 1) / 2, color));
    const flip = cross(a, b).reduce((sum, q, i) => sum + q * n[i], 0) * s < 0;
    if (flip) { k.tri(v[0], v[2], v[1]); k.tri(v[0], v[3], v[2]); } else { k.tri(v[0], v[1], v[2]); k.tri(v[0], v[2], v[3]); }
  }
}

// A stone: an icosahedron pushed about by noise, then sliced by a few planes so
// it has faces and edges instead of being a potato.
function stone(k, { seed, detail, size, at = [0, 0, 0], cuts = 7, rough = 0.2, color }) {
  const src = new THREE.IcosahedronGeometry(1, detail), pos = src.getAttribute('position'), r = counter(seed);
  const planes = Array.from({ length: cuts }, () => [norm([r() * 2 - 1, r() * 1.3 - 0.35, r() * 2 - 1]), 0.62 + r() * 0.25]);
  const pts = [];
  for (let i = 0; i < pos.count; i++) {
    let p = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const w = 1 + (noise2(p[0] * 1.7 + 9, p[1] * 1.7 + p[2] * 2.3 + 9, seed) - 0.5) * 2 * rough;
    p = p.map((q) => q * w);
    for (const [n, d] of planes) { const e = p[0] * n[0] + p[1] * n[1] + p[2] * n[2] - d; if (e > 0) p = p.map((q, j) => q - n[j] * e * 0.94); }
    pts.push([p[0] * size[0] + at[0], Math.max(-0.35 * size[1], p[1] * size[1]) + at[1], p[2] * size[2] + at[2]]);
  }
  for (let i = 0; i < pts.length; i += 3) {
    const [a, b, c] = [pts[i], pts[i + 1], pts[i + 2]];
    const n = norm(cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]));
    if (a[1] < at[1] - 0.3 * size[1] && b[1] < at[1] - 0.3 * size[1] && c[1] < at[1] - 0.3 * size[1]) continue; // buried
    const ax = Math.abs(n[1]) > 0.6 ? [0, 2] : Math.abs(n[0]) > Math.abs(n[2]) ? [2, 1] : [0, 1];
    const v = [a, b, c].map((p) => k.vert(p, n, p[ax[0]] * 0.45, p[ax[1]] * 0.45, color(n, (p[1] - at[1]) / size[1], p)));
    k.tri(v[0], v[1], v[2]);
  }
  src.dispose();
}
// Darker at the foot, where a stone meets the ground: cheap contact shade.
const stoneShade = (n, y) => grey(mix(0.66, 1.12, smooth(-0.3, 0.35, y)) * (0.9 + 0.2 * n[1]));
// Something lying on top: moss or snow.
const capped = (cap, from, to, body = stoneShade) => (n, y, p) => {
  const s = smooth(from, to, n[1] + (noise2(p[0] * 2.2 + 40, p[2] * 2.2 + 40, 5) - 0.5) * 0.5);
  return mix3(body(n, y, p), cap, s);
};

// ─── Prop geometry ───────────────────────────────────────────────────────────

function firNear(k) {
  const r = counter(21), H = 10;
  tube(k, [[0, -0.4, 0], [0.03, 3, 0], [0, 9.4, 0]], [0.3, 0.2, 0.03], 6, lin([92, 68, 48]));
  for (let i = 0; i < 12; i++) {
    const v = i / 11, y = mix(1.5, 9.0, Math.pow(v, 0.94)), n = v < 0.6 ? 6 : 5, L0 = 3.05 * Math.pow(1 - v, 0.82) + 0.42;
    for (let j = 0; j < n; j++) {
      const a = ((j + r() * 0.55) / n) * Math.PI * 2 + i * 1.1, L = L0 * (0.82 + r() * 0.34), droop = mix(0.62, 0.12, v) + (r() - 0.5) * 0.2;
      const d = [Math.cos(a), 0, Math.sin(a)], w = L * 0.92, roll = (r() - 0.5) * 0.7;
      card(k, [d[0] * 0.05, y, d[2] * 0.05], [-d[2] * w, roll * w, d[0] * w], [d[0] * L, -droop * L, d[2] * L], { heart: [0, y - 1.6, 0], up: 0.75, foot: mix(0.36, 0.6, v), tip: mix(0.92, 1.18, v) });
    }
  }
  for (let j = 0; j < 2; j++) card(k, [0, 8.5, 0], [Math.cos(j * 1.57) * 0.8, 0, Math.sin(j * 1.57) * 0.8], [0, 1.7, 0], { heart: [0, 7, 0], tip: 1.15 });
  return H;
}

function firFar(k) { crossed(k, 2, 6.3, 10.2, { foot: 0.7, tip: 1.05, up: 1.1, heartY: 4 }); return 10; }

// A trunk that forks, and a crown of leaf cards on a squashed ball.
function broadleaf(k, { seed, H, crown, rx, ry, trunk, bark, cards, size, twist = 0.2, forks = 3 }) {
  const r = counter(seed), top = [twist * 0.8, crown - ry * 0.35, twist * 0.3];
  tube(k, [[0, -0.4, 0], [twist, crown * 0.35, -twist * 0.6], top], [trunk * 1.35, trunk * 0.9, trunk * 0.62], 7, bark);
  for (let i = 0; i < forks; i++) {
    const a = (i / forks) * Math.PI * 2 + r(), e = [Math.cos(a) * rx * 0.62, crown + ry * (0.05 + r() * 0.4), Math.sin(a) * rx * 0.62];
    tube(k, [mix3([twist, crown * 0.35, -twist * 0.6], top, 0.55 + r() * 0.35), [e[0] * 0.45, mix(crown - ry * 0.35, e[1], 0.55), e[2] * 0.45], e], [trunk * 0.55, trunk * 0.36, trunk * 0.12], 5, bark);
  }
  for (let i = 0; i < cards; i++) {
    // Fibonacci points keep the crown evenly covered; the jitter keeps it ragged.
    const y = 1 - ((i + 0.5) / cards) * 1.72, q = Math.sqrt(Math.max(0, 1 - y * y)), a = i * 2.39996 + r() * 0.7, depth = 0.62 + r() * 0.4;
    const d = [Math.cos(a) * q, y, Math.sin(a) * q];
    const c = [d[0] * rx * depth, crown + d[1] * ry * depth, d[2] * rx * depth];
    const face = norm([d[0] + (r() - 0.5) * 1.5, d[1] * 0.6 + (r() - 0.5) * 0.9, d[2] + (r() - 0.5) * 1.5]);
    const right = norm(cross([0, 1, 0], face)), upv = cross(face, right), s = size * (0.8 + r() * 0.45);
    const shade = mix(0.42, 1.12, smooth(-0.95, 0.75, d[1] + (r() - 0.5) * 0.35));
    card(k, [0, 1, 2].map((j) => c[j] - upv[j] * s * 0.5), right.map((j) => j * s), upv.map((j) => j * s), { heart: [0, crown - ry * 0.5, 0], up: 0.55, foot: shade * 0.8, tip: shade });
  }
  return H;
}

const BARK = lin([150, 132, 108]), DARK_BARK = lin([96, 76, 58]);

function pineNear(k) {
  const r = counter(33);
  tube(k, [[0, -0.4, 0], [0.12, 4, 0.05], [0.02, 8.8, 0]], [0.3, 0.2, 0.05], 6, lin([132, 88, 60]));
  for (let i = 0; i < 20; i++) {
    const v = i / 19, y = mix(3.3, 9.0, v), reach = 2.0 * Math.pow(1 - v, 0.65) + 0.2, a = i * 2.39996 + r() * 0.5, s = mix(2.5, 1.5, v) * (0.85 + r() * 0.3);
    const c = [Math.cos(a) * reach, y + (r() - 0.5) * 0.5, Math.sin(a) * reach], f = a + (r() - 0.5) * 1.6;
    card(k, [c[0], c[1] - s * 0.42, c[2]], [-Math.sin(f) * s, (r() - 0.5) * 0.4 * s, Math.cos(f) * s], [Math.cos(f) * s * 0.35, s * 0.85, Math.sin(f) * s * 0.35], { heart: [0, y - 1.4, 0], up: 0.6, foot: mix(0.45, 0.75, v), tip: mix(0.9, 1.15, v) });
  }
  return 9.6;
}

function fernRosette(k) {
  const r = counter(41);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + r() * 0.5, L = 0.72 + r() * 0.35, d = [Math.cos(a), Math.sin(a)], w = 0.17 + r() * 0.05, rise = 0.5 + r() * 0.28;
    let prev = null;
    for (let s = 0; s <= 3; s++) {
      const v = s / 3, out = L * (0.12 + v * 0.95), y = rise * Math.sin(Math.min(1, v * 1.25) * Math.PI * 0.62) - 0.02, c = grey(mix(0.45, 1.15, v)), n = norm([d[0] * 0.5, 1, d[1] * 0.5]);
      const row = [-1, 1].map((q) => k.vert([d[0] * out - d[1] * w * q, y, d[1] * out + d[0] * w * q], n, (q + 1) / 2, v, c));
      if (prev) { k.tri(prev[0], prev[1], row[1]); k.tri(prev[0], row[1], row[0]); }
      prev = row;
    }
  }
  return 0.7;
}

function yucca(k) {
  const r = counter(51), lo = lin([92, 104, 70]), hi = lin([176, 188, 132]);
  for (let i = 0; i < 34; i++) {
    const a = i * 2.39996, el = mix(0.16, 1.45, i / 33), L = 0.62 + r() * 0.22, w = 0.032, d = [Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)], n = norm([d[0], 1.2, d[2]]);
    const v = [k.vert([-Math.sin(a) * w, 0.05, Math.cos(a) * w], n, 0, 0, lo), k.vert([Math.sin(a) * w, 0.05, -Math.cos(a) * w], n, 1, 0, lo), k.vert(d.map((q) => q * L), n, 0.5, 1, hi)];
    k.tri(v[0], v[1], v[2]);
  }
  tube(k, [[0, 0, 0], [0.03, 0.8, 0], [0.05, 1.5, 0.02]], [0.026, 0.022, 0.01], 4, lin([140, 132, 92]));
  for (let i = 0; i < 16; i++) {
    const v = i / 15, a = i * 2.4, y = 0.85 + v * 0.66, s = mix(0.15, 0.06, v), c = lin(i % 3 ? [250, 244, 220] : [222, 208, 168]);
    const o = [0.04 + Math.cos(a) * s * 0.6, y, Math.sin(a) * s * 0.6], n = norm([Math.cos(a), 0.7, Math.sin(a)]);
    k.tri(k.vert([o[0] - Math.sin(a) * s * 0.6, y, o[2] + Math.cos(a) * s * 0.6], n, 0, 0, c), k.vert([o[0] + Math.sin(a) * s * 0.6, y, o[2] - Math.cos(a) * s * 0.6], n, 0, 0, c), k.vert([o[0], y - s * 1.2, o[2]], n, 0, 0, c));
  }
  return 1.5;
}

function pricklyPear(k) {
  const r = counter(61), body = lin([104, 134, 82]), edge = lin([150, 172, 104]), rose = lin([222, 92, 104]);
  const pad = (c, yaw, lean, s, flowers) => {
    const f = [Math.cos(yaw), 0, Math.sin(yaw)], side = [-f[2], 0, f[0]], up = norm([f[0] * lean, 1, f[2] * lean]);
    for (const q of [-1, 1]) {
      const mid = k.vert([0, 1, 2].map((j) => c[j] + up[j] * s + f[j] * 0.13 * s * q), norm([f[0] * q, 0.5, f[2] * q]), 0, 0, body);
      let prev = null;
      for (let i = 0; i <= 9; i++) {
        const a = (i / 9) * Math.PI * 2, x = Math.sin(a) * s * 0.78, y = (1 - Math.cos(a)) * s;
        const v = k.vert([0, 1, 2].map((j) => c[j] + side[j] * x + up[j] * y), norm([f[0] * q + side[0] * x, 0.6 + y, f[2] * q + side[2] * x]), 0, 0, edge);
        if (prev !== null) k.tri(mid, prev, v);
        prev = v;
      }
    }
    for (let i = 0; i < flowers; i++) {
      const a = (i - (flowers - 1) / 2) * 0.5, p = [0, 1, 2].map((j) => c[j] + side[j] * Math.sin(a) * s * 0.76 + up[j] * (1 + Math.cos(a)) * s);
      const v = [[-0.06, 0, 0], [0.06, 0, 0], [0.05, 0.11, 0.05], [-0.05, 0.11, -0.05]].map((o) => k.vert([p[0] + o[0], p[1] + o[1], p[2] + o[2]], [0, 1, 0], 0, 0, rose));
      k.tri(v[0], v[1], v[2]); k.tri(v[0], v[2], v[3]);
    }
    return [0, 1, 2].map((j) => c[j] + up[j] * s * 1.85);
  };
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * 6.28, yaw = a + r(), top = pad([Math.cos(a) * 0.3, -0.05, Math.sin(a) * 0.3], yaw, 0.3, 0.2 + r() * 0.06, i % 2 ? 2 : 0);
    if (i < 4) pad(top, yaw + 0.8 * (r() - 0.5), 0.25 + r() * 0.3, 0.16 + r() * 0.04, 3);
  }
  return 0.8;
}

// Layered red rock: worn slabs stacked with ledges, banded cream and rust.
const outcrop = (detail) => (k) => {
  const bands = [[222, 122, 78], [246, 186, 134], [206, 104, 70], [250, 210, 162]].map(lin);
  const slab = (seed, size, at, band) => stone(k, { seed, detail, size, at, cuts: 9, rough: 0.22, color: (n, y) => bands[band].map((q) => q * mix(0.62, 1.1, smooth(-0.6, 0.6, y)) * (n[1] > 0.7 ? 1.18 : 0.96)) });
  slab(71, [2.9, 0.95, 2.1], [0, 0.35, 0], 0);
  slab(72, [2.5, 0.42, 1.95], [0.25, 1.15, 0.1], 1);
  slab(73, [2.1, 0.8, 1.45], [-0.25, 1.75, -0.1], 2);
  slab(74, [1.75, 0.36, 1.3], [-0.1, 2.45, 0], 3);
  slab(75, [0.9, 0.6, 0.8], [2.5, 0.1, 1.3], 0);
  return 2.75;
};

// Broken basalt columns.
function basalt(k) {
  const r = counter(81);
  for (let i = 0; i < 13; i++) {
    const a = i * 2.39996, d = 0.52 * Math.sqrt(i), R = 0.42 + r() * 0.12, h = Math.max(0.3, 2.1 - d * 0.62 + (r() - 0.5) * 0.9), cx = Math.cos(a) * d * 1.25, cz = Math.sin(a) * d;
    const tilt = [(r() - 0.5) * 0.3 + Math.cos(a) * d * 0.06, (r() - 0.5) * 0.3], f = 0.8 + r() * 0.45, hi = [], lo = [];
    for (let j = 0; j < 6; j++) {
      const w = (j / 6) * Math.PI * 2 + i, x = Math.cos(w) * R, z = Math.sin(w) * R;
      lo.push([cx + x, -0.4, cz + z]); hi.push([cx + x * 0.92 + tilt[0] * h, h + x * (tilt[0] + 0.25) + z * tilt[1] * 1.5, cz + z * 0.92 + tilt[1] * h]);
    }
    for (let j = 0; j < 6; j++) {
      const q = (j + 1) % 6, w = ((j + 0.5) / 6) * Math.PI * 2 + i, n = [Math.cos(w), 0, Math.sin(w)], c = grey(f * 0.9), b = grey(f * 0.5);
      const v = [k.vert(lo[j], n, 0, 0, b), k.vert(lo[q], n, 0.3, 0, b), k.vert(hi[q], n, 0.3, h * 0.4, c), k.vert(hi[j], n, 0, h * 0.4, c)];
      k.tri(v[0], v[2], v[1]); k.tri(v[0], v[3], v[2]);
    }
    const lid = hi.map((p) => k.vert(p, [0, 1, 0], p[0] * 0.5, p[2] * 0.5, grey(f * 1.35)));
    for (let j = 1; j < 5; j++) k.tri(lid[0], lid[j + 1], lid[j]);
  }
  return 2.1;
}

function fallenLog(k, body, top) {
  const r = counter(91), tint = (n, v, j) => mix3(body.map((q) => q * (0.72 + hash(j, 3, 92) * 0.5)), top, smooth(0.25, 0.85, n[1]) * (0.45 + hash(j, (v * 6) | 0, 93) * 0.55));
  tube(k, [[-2.3, 0.3, 0.1], [-1.2, 0.26, 0], [0.2, 0.24, -0.12], [1.4, 0.3, 0], [2.4, 0.42, 0.22]], [0.36, 0.29, 0.25, 0.19, 0.11], 7, tint);
  for (const [x, a, L] of [[-0.6, 0.5, 0.9], [0.6, -0.7, 1.1], [1.3, 0.9, 0.8], [-1.5, -0.4, 0.6]]) {
    tube(k, [[x, 0.35, 0], [x + 0.25 * L, 0.35 + L * 0.5, Math.sin(a) * L * 0.6], [x + 0.6 * L, 0.35 + L * 0.95, Math.sin(a) * L]], [0.085, 0.055, 0.012], 4, tint);
  }
  for (let i = 0; i < 6; i++) { // torn roots
    const a = (i / 6) * Math.PI * 2 + r() * 0.5;
    tube(k, [[-2.2, 0.32, 0.1], [-2.55, 0.32 + Math.sin(a) * 0.4, 0.1 + Math.cos(a) * 0.42], [-2.75, 0.34 + Math.sin(a) * 0.72, 0.1 + Math.cos(a) * 0.75]], [0.14, 0.08, 0.015], 4, tint);
  }
  return 1.2;
}

const FENCE_SPAN = 3.4;
function railFence(k) {
  const r = counter(101);
  for (let i = 0; i < 4; i++) {
    const c = lin(mix3([150, 132, 108], [196, 180, 152], r()));
    box(k, [(r() - 0.5) * 0.1, 0.22 + i * 0.28, 0], [0.05, 0.06, FENCE_SPAN * 0.54], (i % 2 ? 1 : -1) * 0.09, 0, c);
  }
  for (const s of [-1, 1]) box(k, [s * 0.16, 0.62, -FENCE_SPAN / 2], [0.045, 0.74, 0.05], 0, s * 0.24, lin([132, 114, 92]));
  return 1.4;
}

function cabin(k) {
  const log = lin([132, 96, 64]), dark = lin([92, 64, 42]), roof = lin([112, 98, 84]);
  for (let i = 0; i < 6; i++) box(k, [0, 0.2 + i * 0.4, 0], [2.3, 0.2, 1.7], 0, 0, i % 2 ? log : lin([148, 110, 74]));
  box(k, [0.4, 0.9, 1.72], [0.42, 0.9, 0.04], 0, 0, dark); box(k, [-1.2, 1.35, 1.72], [0.32, 0.3, 0.04], 0, 0, lin([246, 206, 118]));
  box(k, [2.55, 1.9, 0], [0.4, 2.2, 0.5], 0, 0, lin([146, 138, 130]));
  for (const s of [-1, 1]) {
    const n = norm([0, 1, s * 0.9]), v = [[-2.6, 2.5, s * 2.05], [2.6, 2.5, s * 2.05], [2.6, 4.1, 0], [-2.6, 4.1, 0]].map((p, i) => k.vert(p, n, 0, 0, i < 2 ? roof.map((q) => q * 0.8) : roof));
    if (s > 0) { k.tri(v[0], v[1], v[2]); k.tri(v[0], v[2], v[3]); } else { k.tri(v[0], v[2], v[1]); k.tri(v[0], v[3], v[2]); }
    const g = [[s * 2.3, 2.5, -1.7], [s * 2.3, 2.5, 1.7], [s * 2.3, 3.85, 0]].map((p) => k.vert(p, [s, 0, 0], 0, 0, log));
    if (s > 0) k.tri(g[0], g[2], g[1]); else k.tri(g[0], g[1], g[2]);
  }
  return 4.1;
}

function drift(k) {
  const N = 5, id = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const x = i / N - 0.5, z = j / N - 0.5, d = Math.min(1, Math.hypot(x, z) * 2);
    id.push(k.vert([x * 5, 0.3 * (1 - d * d) - 0.06, z * 5], norm([x * 0.5, 1, z * 0.5]), i / N, j / N, grey(mix(1.08, 0.92, d))));
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i; k.tri(a, a + N + 1, a + 1); k.tri(a + 1, a + N + 1, a + N + 2); }
  return 0.25;
}

const MOSS = lin([104, 128, 48]), SNOW = lin([238, 243, 252]);
const HORROR_GAIN = 0.6;
const rounded = (detail, color, cuts = 6) => (k) => { stone(k, { seed: 7, detail, size: [1.15, 0.8, 0.95], cuts, rough: 0.16, color }); return 0.72; };
const blocky = (detail) => (k) => {
  stone(k, { seed: 17, detail, size: [1.3, 0.85, 0.95], cuts: 12, rough: 0.34, color: stoneShade });
  stone(k, { seed: 23, detail: 1, size: [0.55, 0.42, 0.5], at: [1.25, 0, 0.55], cuts: 9, rough: 0.3, color: stoneShade });
  return 0.78;
};

// ─── Prop kinds ──────────────────────────────────────────────────────────────
//   near / far   geometry builders returning the height; `far` takes over past
//                `lod` units (scaled by the tier)
//   map, farMap  texture names in scenery-textures.mjs
//   leafy        cards: alpha-tested, lit softly from every side
//   cell         hash-grid pitch; one candidate per cell
//   reach        how far from the camera it is drawn
//   grove        size of the noise that gathers it into groves (0 = even)
//   verge        how much thicker it stands along the trail
//   wide         footprint radius at scale 1, kept off the trail and clearings
//   sway         wind, as a share of its height
//   lie          follows the slope instead of standing up

const flower = (name) => ({ near: (k) => { crossed(k, 3, 1.25, 0.8, { foot: 0.6, tip: 1.12, up: 2.4, lean: 0.12, spread: 0.12 }); return 0.75; }, map: `flower_${name}`, leafy: true, cell: 1.3, reach: 66, grove: 9, verge: 1.4, wide: 0.45, sway: 0.05 });
const KINDS = {
  fir: { near: firNear, map: 'firBough', far: firFar, farMap: 'firTree', lod: 46, leafy: true, cell: 4.2, reach: 235, grove: 34, wide: 1.2, sway: 0.004, shadow: true },
  snow_fir: { near: firNear, map: 'firBoughSnow', far: firFar, farMap: 'firTreeSnow', lod: 46, leafy: true, cell: 4.2, reach: 235, grove: 34, wide: 1.2, sway: 0.004, shadow: true },
  pine: { near: pineNear, map: 'needleClump', far: firFar, farMap: 'firTree', lod: 46, leafy: true, cell: 5, reach: 200, grove: 30, wide: 1, sway: 0.004, shadow: true },
  cottonwood: { near: (k) => broadleaf(k, { seed: 201, H: 10.4, crown: 6.6, rx: 3.5, ry: 3.6, trunk: 0.34, bark: BARK, cards: 46, size: 3.0 }), map: 'leafClump', far: (k) => { crossed(k, 2, 9.4, 10.6, { foot: 0.8, tip: 1.05, up: 1.1, heartY: 5 }); return 10.4; }, farMap: 'roundTree', lod: 50, leafy: true, cell: 6, reach: 215, grove: 30, wide: 1.4, sway: 0.006, shadow: true },
  oak: { near: (k) => broadleaf(k, { seed: 211, H: 8.6, crown: 5.4, rx: 4.6, ry: 2.9, trunk: 0.46, bark: DARK_BARK, cards: 50, size: 3.1, twist: 0.35, forks: 4 }), map: 'leafClump', far: (k) => { crossed(k, 2, 10.6, 8.8, { foot: 0.8, tip: 1.05, up: 1.1, heartY: 4 }); return 8.6; }, farMap: 'roundTree', lod: 50, leafy: true, cell: 7, reach: 215, grove: 36, wide: 1.6, sway: 0.005, shadow: true },
  orchard: { near: (k) => broadleaf(k, { seed: 221, H: 4.2, crown: 2.7, rx: 1.75, ry: 1.35, trunk: 0.15, bark: DARK_BARK, cards: 20, size: 1.65, twist: 0.12 }), map: 'leafClump', far: (k) => { crossed(k, 2, 4.4, 4.3, { foot: 0.8, tip: 1.05, up: 1.1, heartY: 2 }); return 4.2; }, farMap: 'roundTree', lod: 42, leafy: true, cell: 5.6, reach: 170, wide: 1, sway: 0.006, rows: true, shadow: true },
  juniper: { near: (k) => broadleaf(k, { seed: 231, H: 3.3, crown: 2.0, rx: 1.95, ry: 1.15, trunk: 0.24, bark: lin([142, 116, 94]), cards: 22, size: 1.7, twist: 0.42, forks: 4 }), map: 'needleClump', leafy: true, cell: 5.4, reach: 150, grove: 26, wide: 1, sway: 0.003, shadow: true },
  shrub: { near: (k) => broadleaf(k, { seed: 241, H: 1.5, crown: 0.72, rx: 0.95, ry: 0.72, trunk: 0.05, bark: DARK_BARK, cards: 13, size: 1.0, twist: 0.05 }), map: 'leafClump', leafy: true, cell: 3, reach: 120, grove: 18, wide: 0.8, sway: 0.01, shadow: true },
  sagebrush: { near: (k) => { crossed(k, 5, 1.55, 1.12, { foot: 0.42, tip: 1.12, up: 0.9, lean: 0.2, spread: 0.1, heartY: 0.1 }); return 1.05; }, map: 'sage', leafy: true, cell: 2.3, reach: 125, grove: 14, verge: 1.1, wide: 0.6, sway: 0.02, shadow: true },
  tallgrass: { near: (k) => { crossed(k, 3, 1.75, 0.95, { foot: 0.5, tip: 1.12, up: 2.4, lean: 0.14, spread: 0.16 }); return 0.9; }, map: 'tallGrass', leafy: true, cell: 1.12, reach: 80, grove: 12, verge: 1.7, wide: 0.5, sway: 0.09 },
  gold_flowers: flower('gold'), daisies: flower('daisy'), lupine: flower('lupine'), paintbrush: flower('paintbrush'), trillium: flower('trillium'),
  sunflowers: { ...flower('sunflower'), near: (k) => { crossed(k, 3, 1.4, 1.3, { foot: 0.55, tip: 1.12, up: 2, lean: 0.1, spread: 0.14 }); return 1.2; }, cell: 2 },
  fern: { near: fernRosette, map: 'fern', leafy: true, cell: 1.5, reach: 62, grove: 12, verge: 1.2, wide: 0.6, sway: 0.03 },
  winter_brush: { near: (k) => { crossed(k, 3, 1.5, 1.05, { foot: 0.6, tip: 1.1, up: 1.4, lean: 0.12 }); return 0.95; }, map: 'twigs', leafy: true, cell: 2.6, reach: 80, grove: 12, wide: 0.5, sway: 0.015 },
  yucca: { near: yucca, bare: true, cell: 2.6, reach: 80, grove: 14, wide: 0.5, sway: 0 },
  prickly_pear: { near: pricklyPear, bare: true, cell: 3, reach: 62, grove: 12, wide: 0.5, sway: 0 },
  boulder: { near: rounded(2, stoneShade), far: rounded(1, stoneShade), lod: 24, map: 'stone', cell: 3.1, reach: 130, grove: 16, verge: 4, wide: 0.9, sway: 0, sink: 0.16, shadow: true },
  mossy_boulder: { near: rounded(2, capped(MOSS, 0.1, 0.75)), far: rounded(1, capped(MOSS, 0.1, 0.75)), lod: 24, map: 'stone', cell: 3.1, reach: 110, grove: 16, verge: 4, wide: 0.9, sway: 0, sink: 0.16, shadow: true },
  snowy_rock: { near: rounded(2, capped(SNOW, 0.05, 0.5), 9), far: rounded(1, capped(SNOW, 0.05, 0.5), 9), lod: 24, map: 'stone', cell: 3.4, reach: 140, grove: 18, verge: 4, wide: 0.9, sway: 0, sink: 0.16, shadow: true },
  lava_rock: { near: blocky(2), far: blocky(1), lod: 24, map: 'stone', cell: 3.4, reach: 130, grove: 16, verge: 4, wide: 0.9, sway: 0, sink: 0.16, shadow: true },
  basalt_columns: { near: basalt, map: 'stone', cell: 7, reach: 170, grove: 30, wide: 2, sway: 0, sink: 0.1, shadow: true },
  red_outcrop: { near: outcrop(1), far: outcrop(0), lod: 48, map: 'stone', cell: 9, reach: 190, grove: 40, wide: 2.8, sway: 0, sink: 0.2, shadow: true },
  deadfall: { near: (k) => fallenLog(k, lin([104, 78, 56]), MOSS), bare: true, cell: 6, reach: 90, grove: 0, wide: 1.6, sway: 0, lie: true, shadow: true },
  driftwood: { near: (k) => fallenLog(k, lin([158, 136, 112]), lin([206, 190, 166])), bare: true, cell: 7, reach: 90, grove: 0, wide: 1.6, sway: 0, lie: true, shadow: true },
  snow_drift: { near: drift, map: 'snowDrift', leafy: true, cell: 3.2, reach: 130, grove: 0, wide: 2.5, sway: 0, lie: true },
  split_rail: { near: railFence, bare: true, cell: FENCE_SPAN, reach: 120, wide: 0.3, sway: 0, fence: true, shadow: true },
  cabin: { near: cabin, bare: true, cell: 26, reach: 180, wide: 3, sway: 0, shadow: true },
};

// ─── What grows where ────────────────────────────────────────────────────────
// d = props per square unit where the grove noise is average; s = scale range;
// c = the two ends of its colour (multiplies the paint). `low` keeps a kind on
// the low tier, which can afford about six kinds and one mesh each. out = keep
// this far to either side, so the open stretches stay open to the horizon.

const STRAW = [[214, 176, 96], [240, 204, 120]], MEADOW = [[134, 164, 74], [190, 200, 96]], PLAIN = [[255, 255, 255], [226, 230, 222]];
const PLANTING = {
  arc_prairie: {
    tallgrass: { d: 0.42, s: [0.75, 1.3], c: STRAW, low: true },
    cottonwood: { d: 0.005, s: [0.4, 0.72], out: 50, c: [[118, 142, 62], [172, 172, 76]], low: true },
    pine: { d: 0.004, s: [0.4, 0.75], out: 46, c: [[176, 196, 128], [220, 226, 150]] },
    sagebrush: { d: 0.018, s: [0.7, 1.15], c: PLAIN },
    boulder: { d: 0.012, s: [0.35, 1.05], c: [[186, 138, 104], [206, 176, 146]], low: true },
    gold_flowers: { d: 0.12, s: [0.65, 1.0], c: PLAIN, low: true },
    lupine: { d: 0.08, s: [0.7, 1.1], c: PLAIN },
  },
  arc_platte: {
    tallgrass: { d: 0.24, s: [0.65, 1.1], c: MEADOW, low: true },
    cottonwood: { d: 0.009, s: [0.6, 1.1], out: 40, c: [[98, 142, 60], [158, 178, 78]], low: true },
    shrub: { d: 0.018, s: [0.7, 1.5], c: [[108, 146, 68], [162, 182, 92]] },
    boulder: { d: 0.012, s: [0.35, 0.95], c: [[160, 158, 146], [196, 190, 174]], low: true },
    daisies: { d: 0.075, s: [0.6, 0.95], c: PLAIN, low: true },
    lupine: { d: 0.07, s: [0.75, 1.2], c: PLAIN },
  },
  arc_bluffs: {
    red_outcrop: { d: 0.0034, s: [0.55, 1.5], c: PLAIN, low: true },
    sagebrush: { d: 0.036, s: [0.7, 1.25], c: PLAIN, low: true },
    juniper: { d: 0.0045, s: [0.65, 1.1], c: [[112, 126, 72], [150, 152, 92]], low: true },
    yucca: { d: 0.03, s: [0.7, 1.1], c: PLAIN },
    prickly_pear: { d: 0.028, s: [0.7, 1.15], c: PLAIN },
    boulder: { d: 0.018, s: [0.3, 1.15], c: [[196, 98, 62], [222, 138, 94]], low: true },
    tallgrass: { d: 0.1, s: [0.55, 0.9], c: [[222, 172, 100], [240, 200, 132]] },
    driftwood: { d: 0.0022, s: [0.6, 1.0], c: PLAIN },
  },
  arc_sweetwater: {
    sagebrush: { d: 0.052, s: [0.75, 1.3], c: PLAIN, low: true },
    boulder: { d: 0.022, s: [0.35, 1.9], c: [[204, 190, 168], [232, 220, 200]], low: true },
    juniper: { d: 0.0055, s: [0.8, 1.35], c: [[98, 122, 66], [138, 152, 82]], low: true },
    tallgrass: { d: 0.2, s: [0.6, 1.0], c: [[176, 176, 90], [222, 204, 116]], low: true },
    gold_flowers: { d: 0.085, s: [0.65, 1.0], c: PLAIN },
    lupine: { d: 0.06, s: [0.7, 1.1], c: PLAIN },
  },
  arc_divide: {
    snow_drift: { d: 0.1, s: [0.7, 1.7], c: [[222, 228, 240], [200, 212, 234]], low: true },
    snow_fir: { d: 0.011, s: [0.4, 1.0], out: 27, c: PLAIN, low: true },
    snowy_rock: { d: 0.02, s: [0.4, 1.7], c: [[176, 168, 166], [208, 200, 198]], low: true },
    winter_brush: { d: 0.05, s: [0.6, 1.1], c: PLAIN, low: true },
    pine: { d: 0.0022, s: [0.3, 0.5], c: [[196, 210, 196], [226, 232, 214]] },
  },
  arc_snake: {
    lava_rock: { d: 0.022, s: [0.35, 1.35], c: [[112, 84, 80], [148, 112, 102]], low: true },
    basalt_columns: { d: 0.0038, s: [0.6, 1.4], c: [[98, 80, 80], [128, 102, 98]], low: true },
    sagebrush: { d: 0.05, s: [0.7, 1.2], c: PLAIN, low: true },
    tallgrass: { d: 0.26, s: [0.6, 1.1], c: [[222, 164, 88], [246, 196, 116]], low: true },
    gold_flowers: { d: 0.022, s: [0.55, 0.8], c: PLAIN },
  },
  arc_blue_mtns: {
    fir: { d: 0.019, s: [0.7, 1.9], out: 24, c: PLAIN, low: true },
    fern: { d: 0.17, s: [0.9, 1.7], c: PLAIN, low: true },
    mossy_boulder: { d: 0.016, s: [0.4, 1.3], c: [[186, 184, 170], [218, 214, 200]], low: true },
    deadfall: { d: 0.0055, s: [0.7, 1.3], c: PLAIN, low: true },
    trillium: { d: 0.07, s: [0.6, 0.9], c: PLAIN },
    shrub: { d: 0.012, s: [0.6, 1.1], c: [[94, 134, 60], [140, 168, 76]] },
  },
  arc_willamette: {
    orchard: { d: 0.02, s: [0.85, 1.15], out: 21, c: [[142, 154, 62], [206, 176, 72]], low: true },
    oak: { d: 0.0042, s: [0.7, 1.15], out: 36, c: [[190, 150, 56], [226, 128, 52]], low: true },
    split_rail: { d: 1, s: [1, 1], c: PLAIN, low: true },
    fir: { d: 0.003, s: [0.6, 1.15], out: 48, c: PLAIN },
    tallgrass: { d: 0.22, s: [0.6, 1.0], c: [[182, 180, 78], [226, 204, 106]], low: true },
    sunflowers: { d: 0.03, s: [0.6, 0.85], c: PLAIN },
    fern: { d: 0.03, s: [0.8, 1.3], c: PLAIN },
    cabin: { d: 0.0006, out: 30, s: [0.9, 1.05], c: PLAIN },
  },
};
for (const set of Object.values(PLANTING)) for (const [name, p] of Object.entries(set)) {
  p.lin = p.c.map(lin);
  // The thickest a kind ever stands: grid cells past this never hold one.
  KINDS[name].most = Math.max(KINDS[name].most || 0, p.d);
}

// triangles: a ceiling for the whole layer. A wide window at a thick spot can
// see more than the budget; cull() then thins everything evenly to fit.
const TIERS = {
  high: { density: 1, reach: 1, lod: 1, columns: 720, rows: 1, shadows: true, only: false, triangles: 112000 },
  low: { density: 0.62, reach: 0.72, lod: 0, columns: 420, rows: 0.6, shadows: false, only: true, triangles: 36000 },
};

// ─── Where props may stand ───────────────────────────────────────────────────

const TRAIL_CLEAR = 2.95; // the caravan is 2.6 wide either side of the trail
const BAND = 88;          // the terrain mesh ends at 90
const HALTED_CONE = 38;   // how far ahead a halted screen's subjects stand

// Tallest prop allowed at `rel` units right (+) or left (-) of the trail. The
// travel camera stands 7 left looking right and back across the wagon: whatever
// is on its side must stay below the wheels, and the slope of the other side
// keeps the halted screens' cameras (4 to 11 right) out of the branches.
function tallestAt(rel) {
  return rel > 0
    ? (rel < 5 ? 0.62 : rel < 15 ? mix(0.7, 2.4, (rel - 5) / 10) : rel < 18 ? mix(2.4, 7, (rel - 15) / 3) : 99)
    : (rel > -12 ? 0.62 : rel > -17 ? mix(0.62, 2.4, (-rel - 12) / 5) : rel > -20 ? mix(2.4, 7, (-rel - 17) / 3) : 99);
}

// One frame's share of the work when a re-seed is spread out: grid cells looked
// at while planting (a prop found costs PROP_COST more), points of backdrop.
const JOB_CELLS = 10000, PROP_COST = 12;
const JOB_POINTS = 3000;

const STRIDE = 17; // x y absZ need m0..m8 height radius shade | see plantRow

// `textures` is part of the shared factory shape; the props paint their own.
export function createScenery({ terrain, textures, lowDetail = false } = {}) {
  const group = new THREE.LOD(); // for its update(camera) hook, see the header
  group.name = 'scenery';
  const paints = createSceneryTextures();
  let tier = lowDetail ? 'low' : 'high';
  let clearings = [];
  let scroll = 0;
  let blend = { a: 'arc_prairie', b: 'arc_prairie', t: 0 };
  let active = new Map();  // kind → { d, s, c0, c1 }
  let stale = true;        // something other than the camera moved since the last cull
  let toneGain = 1;        // the horror tone drains the props along with the land
  const wind = { value: 0 };
  const plots = new Map(); // kind → { rows: Map(gz → Float32Array), near, far }
  const work = terrain.work || { scenery: 0 };
  let planted = 0;         // cells looked at since the last job was counted
  let view = null;         // what the last cull saw: how far each way rows are needed
  const warm = new Set();  // meshes to put before the renderer once, empty (see grow)

  // ── Materials ──
  function propMaterial(kind, map) {
    const mat = new THREE.MeshLambertMaterial({
      map: map ? paints.get(map) : null,
      vertexColors: true,
      alphaTest: kind.leafy ? 0.42 : 0,
      side: kind.leafy || kind.bare ? THREE.DoubleSide : THREE.FrontSide,
    });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uWind = wind;
      if (kind.sway) {
        // Bends from the foot, further up more, phase by place: a gust crosses
        // the field instead of the whole field nodding together.
        sh.vertexShader = `uniform float uWind;\n${sh.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
          vec3 at = instanceMatrix[3].xyz;
          float gust = sin(uWind * 1.5 + at.x * 0.35 + (at.z + uWind) * 0.22) + 0.5 * sin(uWind * 2.7 + at.x);
          transformed.xz += gust * ${kind.sway.toFixed(4)} * max(0.0, transformed.y);`);
      }
      // Light by the normal as built, from both sides, leaning toward the sky: the
      // travel camera often looks into the sun, and a face turned from it would
      // otherwise go black in a world with one lamp and a dim sky.
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', `
          vec3 normal = normalize(normalize(vNormal) + viewMatrix[1].xyz * ${kind.leafy ? '0.55' : '0.7'});
          vec3 nonPerturbedNormal = normal;`);
      // Fogged like the ground, but never quite lost in it: the hills behind are
      // hazed by layer, not distance, and a wood paler than the hills beyond it
      // reads as ghosts. A storm that pulls the fog in still swallows it whole.
      sh.fragmentShader = sh.fragmentShader.replace('#include <fog_fragment>', `
        #ifdef FOG_EXP2
          float veil = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          float sight = 2.6 / max(fogDensity, 1e-4);
        #else
          float veil = smoothstep(fogNear, fogFar, vFogDepth);
          float sight = fogFar;
        #endif
        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, veil * mix(1.0, 0.5, smoothstep(90.0, 210.0, sight)));`);
      if (kind.leafy) {
        sh.fragmentShader = sh.fragmentShader
          // Mipmaps average the gaps between leaves into the alpha, so foliage
          // thins to nothing with distance. Pay the lost coverage back.
          .replace('#include <alphatest_fragment>', `
          vec2 texel = vMapUv * vec2(textureSize(map, 0));
          float mip = 0.5 * log2(max(1.0, max(dot(dFdx(texel), dFdx(texel)), dot(dFdy(texel), dFdy(texel)))));
          diffuseColor.a *= 1.0 + mip * 0.28;
          #include <alphatest_fragment>`);
      }
    };
    mat.customProgramCacheKey = () => `scenery:${kind.sway}:${!!kind.leafy}`;
    return mat;
  }

  function propMesh(kind, build, map) {
    const kit = new Kit(), height = build(kit), geo = kit.geometry();
    const cap = 256;
    const mesh = new THREE.InstancedMesh(geo, propMaterial(kind, map), cap);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false; // culled prop by prop in cull()
    mesh.count = 0;
    mesh.visible = false;
    mesh.userData = { height, cap, triangles: geo.getIndex().count / 3 };
    group.add(mesh);
    return mesh;
  }

  function plot(name) {
    let p = plots.get(name);
    if (!p) {
      work.scenery++;
      const kind = KINDS[name];
      p = { name, kind, rows: new Map(), near: propMesh(kind, kind.near, kind.map), far: null };
      if (kind.far) p.far = propMesh(kind, kind.far, kind.farMap || kind.map);
      p.near.name = name;
      if (p.far) p.far.name = `${name}:far`;
      p.height = p.near.userData.height;
      // Fixed drawing order. Left alone, three sorts by bounds measured on
      // whichever frame came first, and where two cards tie for a pixel the
      // winner would depend on the road travelled to get here.
      const place = 1 + Object.keys(KINDS).indexOf(name);
      for (const mesh of [p.near, p.far]) if (mesh) { mesh.renderOrder = place * 0.001; mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 300); mesh.material.color.setScalar(toneGain); }
      plots.set(name, p);
    }
    return p;
  }

  // Room for more props than the mesh was made with. Doubles, so it settles.
  function ensure(mesh, n) {
    const u = mesh.userData;
    if (n < u.cap) return;
    u.cap *= 2;
    const m = new Float32Array(u.cap * 16), c = new Float32Array(u.cap * 3);
    m.set(mesh.instanceMatrix.array); c.set(mesh.instanceColor.array);
    mesh.dispose(); // frees the old instance buffers only
    mesh.instanceMatrix = new THREE.InstancedBufferAttribute(m, 16);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(c, 3);
  }

  // ── Planting ──
  function blocked(x, absZ, r) {
    if (terrain.carveDepthAt(absZ) > 0 || terrain.carveDepthAt(absZ - r) > 0.05 || terrain.carveDepthAt(absZ + r) > 0.05) return true;
    if (terrain.padWeightAt(x, absZ) > 0) return true;
    for (const c of clearings) if (Math.hypot(x - c.x, absZ - c.absZ) < c.radius + r) return true;
    return false;
  }

  // One grid row of one kind, as packed floats. `need` is the density at which
  // the prop appears; everything else about it never changes.
  function plantRow(p, gz) {
    const { kind, name } = p, seed = name.length * 131 + name.charCodeAt(0) * 17 + name.charCodeAt(2), cell = kind.cell, out = [];
    const half = Math.min(BAND, kind.reach + 8), n = kind.fence ? 1 : Math.ceil(half / cell);
    for (let gx = kind.fence ? 0 : -n; gx < n + (kind.fence ? 1 : 0); gx++) {
      let x = (gx + hash(gx, gz, seed + 1)) * cell, absZ = (gz + hash(gx, gz, seed + 2)) * cell;
      let need = hash(gx, gz, seed) / (cell * cell);
      if (!kind.fence && !kind.rows && need > kind.most * Math.max(kind.grove ? 2 : 1, kind.verge || 1)) continue;
      let yaw = hash(gx, gz, seed + 3) * Math.PI * 2;
      if (kind.fence) {
        // Runs of rail beside the trail, with gaps, on the right then the left.
        const run = Math.floor(gz / 9), side = gx ? -1 : 1;
        if (hash(run, side, seed) < (side > 0 ? 0.2 : 0.45) || (gz % 9 + 9) % 9 === 8) continue;
        absZ = gz * cell; x = terrain.trailXAt(absZ) + (side > 0 ? 9.5 : -15.5); need = hash(run, side, seed + 5) * 0.5;
        yaw = Math.atan2(terrain.trailXAt(absZ + 1) - terrain.trailXAt(absZ - 1), 2);
      } else if (kind.rows) {
        // An orchard: straight rows in blocks, with lanes between the blocks.
        const block = hash(Math.floor(gx / 6), Math.floor(gz / 8), seed + 7);
        if (block < 0.42 || (gz % 8 + 8) % 8 === 7) continue;
        x = (gx + 0.5) * cell; absZ = (gz + 0.5) * cell; need = block * 0.01;
      } else if (kind.grove) {
        const g = noise2(x / kind.grove + 31, absZ / kind.grove + 57, seed) * 0.7 + noise2(x / kind.grove * 2.7, absZ / kind.grove * 2.7, seed + 9) * 0.3;
        const f = clamp01((g - 0.36) * 3.4) * 2;
        if (f <= 0.01 && !kind.verge) continue;
        need /= Math.max(f, 1e-3);
      }
      if (Math.abs(x) > BAND) continue;
      const rel = x - terrain.trailXAt(absZ);
      // The strip along the trail is the picture's foreground: keep it full.
      if (kind.verge && Math.abs(rel) < 13) need = Math.min(need, hash(gx, gz, seed) / (cell * cell) / kind.verge);
      if (need > kind.most) continue;
      const clear = TRAIL_CLEAR + kind.wide * 0.3;
      if (Math.abs(rel) < clear || blocked(x, absZ, kind.wide)) continue;
      const v = hash(gx, gz, seed + 4), tallest = Math.min(tallestAt(rel) / p.height, (Math.abs(rel) - TRAIL_CLEAR) / (kind.wide * 0.8));
      // Ground slope over the footprint: sit into it, or lie along it.
      const e = Math.max(0.6, kind.wide * 0.8), y0 = terrain.heightAt(x, absZ);
      const sx = (terrain.heightAt(x + e, absZ) - terrain.heightAt(x - e, absZ)) / (2 * e), sz = (terrain.heightAt(x, absZ + e) - terrain.heightAt(x, absZ - e)) / (2 * e);
      let up = [0, 1, 0];
      if (kind.lie || kind.fence) up = norm([-sx, 1, -sz]);
      else if (kind.sink) up = norm([-sx * 0.6, 1, -sz * 0.6]);
      else up = norm([(hash(gx, gz, seed + 5) - 0.5) * 0.1, 1, (hash(gx, gz, seed + 6) - 0.5) * 0.1]);
      const fwd = norm(cross([Math.cos(yaw), 0, -Math.sin(yaw)], up)), right = cross(up, fwd);
      const drop = (kind.sink || 0.03) + (kind.lie || kind.fence ? 0 : Math.min(0.6, Math.hypot(sx, sz) * kind.wide * 0.5));
      out.push(x, y0, absZ, need, right[0], right[1], right[2], up[0], up[1], up[2], fwd[0], fwd[1], fwd[2], v, tallest, drop, hash(gx, gz, seed + 8));
    }
    planted += (2 * n + 1) + (out.length / STRIDE) * PROP_COST;
    return Float32Array.from(out);
  }

  // First and last grid row of a kind the last camera can reach.
  function span(kind) {
    const { cz, ahead, behind, fog } = view, reach = Math.min(kind.reach * TIERS[tier].reach, fog);
    return [Math.floor((scroll + cz - reach * ahead - 14) / kind.cell), Math.floor((scroll + cz + reach * behind + 14) / kind.cell)];
  }

  // ── Who is on screen ──
  const _f = new THREE.Vector3(), _seen = new Float32Array(33);
  function cull(camera) {
    // Same camera, same world: the buffers already hold this frame.
    const e = camera.matrixWorld.elements, pe = camera.projectionMatrix.elements;
    let same = !stale;
    for (let i = 0; i < 16; i++) { if (_seen[i] !== Math.fround(e[i]) || _seen[16 + i] !== Math.fround(pe[i])) same = false; _seen[i] = e[i]; _seen[16 + i] = pe[i]; }
    let fog = Infinity;
    for (let n = group; n; n = n.parent) if (n.fog) { fog = n.fog.isFogExp2 ? 2.6 / Math.max(n.fog.density, 1e-4) : n.fog.far; break; }
    if (_seen[32] !== Math.fround(fog)) same = false;
    _seen[32] = fog;
    if (same) return;
    stale = false;

    const T = TIERS[tier];
    const cx = e[12], cz = e[14];
    camera.getWorldDirection(_f);
    const flat = Math.hypot(_f.x, _f.z) || 1, fx = _f.x / flat, fz = _f.z / flat, rx = -fz, rz = fx;
    const tanH = 1 / pe[0], tanV = 1 / pe[5], widen = Math.sqrt(1 + tanH * tanH);
    // Pitch swings the corners of the frame out sideways.
    const side = tanH / Math.max(0.35, flat - Math.abs(_f.y) * tanV);
    // The halted screens (river, hunt, fort, grave, arrival) look ahead up the
    // trail; travel looks back. Ahead is where the deer and the forts stand, so
    // nothing tall may grow there.
    const halted = fz < -0.35;

    // The strip of trail the frame can reach, so rows out of sight are not planted.
    const az = Math.atan2(fx, fz), half = Math.atan(side), sees = (dir) => Math.cos(Math.min(Math.PI, Math.max(0, Math.abs(wrap(az - dir)) - half)));
    view = { cz, ahead: Math.max(0, sees(Math.PI)), behind: Math.max(0, sees(0)), fog };

    // The backdrop is drawn whatever it costs, and two of them cross-fading in a
    // wide window can take the whole budget. The ground keeps a quarter of it
    // regardless, or a phone crosses a border over bare earth.
    const room = Math.max(T.triangles * 0.25, T.triangles - horizon.place(camera, az, half, scroll));
    planted = 0;
    const drawn = scatter(1);
    if (drawn > room) scatter(room / drawn);
    work.scenery += Math.floor(planted / JOB_CELLS); // the odd row as the land scrolls by is no job
    for (const mesh of warm) mesh.visible = true;
    warm.clear();

    function scatter(thin) {
      let triangles = 0;
      for (const p of plots.values()) {
        const want = active.get(p.name), density = want ? want.d * thin : 0;
        if (density <= 0) { hideMesh(p.near); if (p.far) hideMesh(p.far); continue; }
        const { kind } = p, reach = Math.min(kind.reach * T.reach, fog), lod = p.far ? kind.lod * T.lod : Infinity;
        const [g0, g1] = span(kind);
        for (const gz of p.rows.keys()) if (gz < g0 - 24 || gz > g1 + 24) p.rows.delete(gz);
        let nNear = 0, nFar = 0;
        for (let gz = g0; gz <= g1; gz++) {
          let row = p.rows.get(gz);
          if (!row) p.rows.set(gz, row = plantRow(p, gz));
          // The whole row against the frame, before any prop in it.
          for (let o = 0; o < row.length; o += STRIDE) {
            const need = row[o + 3];
            if (need >= density) continue;
            const x = row[o]; if (want.out && Math.abs(x) < want.out) continue;
            const z = row[o + 2] - scroll, dx = x - cx, dz = z - cz;
            const depth = dx * fx + dz * fz, R = 1.5 + p.height * 0.75 * want.s1;
            if (depth < -R) continue;
            const lat = dx * rx + dz * rz;
            if (Math.abs(lat) > depth * side + R * widen) continue;
            const dist = Math.hypot(dx, dz);
            if (dist > reach) continue;
            let s = mix(want.s0, want.s1, row[o + 13] * row[o + 13]);
            const cap = row[o + 14];
            if (s > cap) { if (s > cap * 2.4 && p.height > 1.6) continue; s = cap; }
            if (halted && dist < HALTED_CONE && Math.abs(lat) < depth * tanH * 0.94 + 1.5) {
              const room = mix(0.5, 14, smooth(HALTED_CONE * 0.8, HALTED_CONE, dist)) / p.height;
              if (s > room) { if (p.height > 1.6 && s > room * 2.4) continue; s = room; }
            }
            // Grow in with the stretch, shrink away at the edge of sight, and
            // never stand right against the lens.
            const k = Math.min(1, 0.3 + (density - need) / (density * 0.18)) * smooth(reach, reach * 0.86, dist) * smooth(0.6, 2.4 + p.height * s * 0.5, dist);
            if (k < 0.06) continue;
            s *= k;
            const isFar = dist > lod, mesh = isFar ? p.far : p.near, n = isFar ? nFar++ : nNear++;
            ensure(mesh, n);
            const m = mesh.instanceMatrix.array, i = n * 16;
            m[i] = row[o + 4] * s; m[i + 1] = row[o + 5] * s; m[i + 2] = row[o + 6] * s; m[i + 3] = 0;
            m[i + 4] = row[o + 7] * s; m[i + 5] = row[o + 8] * s; m[i + 6] = row[o + 9] * s; m[i + 7] = 0;
            m[i + 8] = row[o + 10] * s; m[i + 9] = row[o + 11] * s; m[i + 10] = row[o + 12] * s; m[i + 11] = 0;
            m[i + 12] = x; m[i + 13] = row[o + 1] - row[o + 15] * s; m[i + 14] = z; m[i + 15] = 1;
            const c = mesh.instanceColor.array, q = row[o + 16], b = 0.86 + 0.26 * ((q * 7.3) % 1), j = n * 3;
            c[j] = mix(want.c0[0], want.c1[0], q) * b; c[j + 1] = mix(want.c0[1], want.c1[1], q) * b; c[j + 2] = mix(want.c0[2], want.c1[2], q) * b;
          }
        }
        const shade = T.shadows && !!kind.shadow;
        show(p.near, nNear, shade);
        triangles += nNear * p.near.userData.triangles * (shade ? 2 : 1);
        if (p.far) { show(p.far, nFar, false); triangles += nFar * p.far.userData.triangles; }
      }
      return triangles;
    }
  }

  function hideMesh(mesh) { mesh.count = 0; mesh.visible = false; }
  function show(mesh, n, shadow) {
    mesh.count = n;
    mesh.visible = n > 0;
    mesh.castShadow = shadow;
    if (!n) return;
    for (const [a, size] of [[mesh.instanceMatrix, 16], [mesh.instanceColor, 3]]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * size);
      a.needsUpdate = true;
    }
  }

  // ── The horizon ──
  const horizon = createHorizon(group, work);

  // ── Blend ──
  // What grows at a blend: kind → { d, s, c0, c1 }.
  function mixAt(blend) {
    const T = TIERS[tier], A = PLANTING[blend.a] || PLANTING.arc_prairie, B = PLANTING[blend.b] || A, t = blend.a === blend.b ? 0 : blend.t;
    const active = new Map();
    for (const name of new Set([...Object.keys(A), ...Object.keys(B)])) {
      const a = A[name], b = B[name], pa = a || b, pb = b || a;
      if (T.only && !(pa.low || pb.low)) continue;
      // The kinds of the leaving stretch are gone by two thirds of the way and
      // the arriving ones start after one third, so the two sets overlap thinly.
      const wa = a && (!T.only || a.low) ? a.d * (b ? 1 - t : clamp01(1 - t * 1.5)) : 0, wb = b && (!T.only || b.low) ? b.d * (a ? t : clamp01(t * 1.5 - 0.5)) : 0;
      const d = (wa + wb) * (KINDS[name].fence || KINDS[name].rows ? 1 : T.density);
      if (d <= 0) continue;
      active.set(name, { d, s0: mix(pa.s[0], pb.s[0], t), s1: mix(pa.s[1], pb.s[1], t), out: mix(pa.out || 0, pb.out || 0, t), c0: mix3(pa.lin[0], pb.lin[0], t), c1: mix3(pa.lin[1], pb.lin[1], t) });
    }
    return active;
  }

  function resolve() {
    active = mixAt(blend);
    for (const name of active.keys()) plot(name);
    horizon.blend(blend.a, blend.b, blend.a === blend.b ? 0 : blend.t, TIERS[tier]);
    stale = true;
  }

  function blendOf(a, b, t) { return { a: a.id, b: (b || a).id, t: clamp01(t || 0) }; }

  function uproot() { for (const p of plots.values()) { p.rows.clear(); p.next = null; } stale = true; }

  // The meshes of new kinds and the backdrops of `ids`, one heavy job per turn.
  function* make(kinds, ids) {
    const T = TIERS[tier];
    for (const name of kinds) {
      if (plots.has(name)) continue;
      const p = plot(name);
      // Drawn with no props in it, a mesh costs no draw call, but its shader is
      // compiled and its texture uploaded: now, not all together at the swap.
      for (const mesh of [p.near, p.far]) if (mesh) { mesh.castShadow = T.shadows && !!p.kind.shadow && mesh === p.near; warm.add(mesh); }
      stale = true;
      yield;
    }
    for (const id of ids) yield* horizon.grow(id, T);
  }

  /** Get the stretch ahead ready in idle frames, so its border costs only the
   *  planting. One heavy job per turn; nothing on screen changes. */
  function* lookAhead(segment) {
    horizon.keep(segment.id);
    yield* make([...mixAt(blendOf(segment, segment, 0)).keys()], [segment.id]);
  }

  // Everything the blend (a, b, t) will need and does not have yet, one heavy job
  // per turn: the meshes of kinds new to the trail, the new stretch's backdrop,
  // and every kind planted on the ground it will stand on. Nothing on screen
  // changes; the invalidate() and setSegmentBlend() that follow only swap it in.
  function* grow(a, b, t) {
    const to = blendOf(a, b, t), kinds = [...mixAt(to).keys()], ground = terrain.stagedGround;
    yield* make(kinds, horizon.needs(to.a, to.b, to.t));
    if (!view) return;
    planted = 0;
    for (const name of kinds) {
      const p = plots.get(name), [g0, g1] = span(p.kind), slack = Math.ceil(3 / p.kind.cell);
      if (ground && p.next?.ground !== ground) p.next = { ground, rows: new Map() };
      const rows = ground ? p.next.rows : p.rows;
      for (let gz = g0 - slack; gz <= g1 + slack; gz++) {
        if (rows.has(gz)) continue;
        rows.set(gz, terrain.onStaged ? terrain.onStaged(() => plantRow(p, gz)) : plantRow(p, gz));
        if (planted >= JOB_CELLS) { work.scenery++; yield; planted = 0; }
      }
    }
    if (planted > 0) { work.scenery++; yield; }
  }
  // True when setSegmentBlend(a, b, t) has nothing heavy to make first.
  function ready(a, b, t) {
    const to = blendOf(a, b, t);
    return [...mixAt(to).keys()].every((name) => active.has(name)) && horizon.needs(to.a, to.b, to.t).every((id) => horizon.has(id, TIERS[tier]));
  }

  // Read-only facts for tests and the screenshot script.
  group.userData.stats = () => {
    const o = {};
    for (const p of plots.values()) { const n = p.near.count + (p.far ? p.far.count : 0); if (n) o[p.name] = n; }
    return o;
  };
  group.userData.instances = () => {
    const list = [];
    for (const p of plots.values()) for (const mesh of [p.near, p.far]) if (mesh) for (let n = 0; n < mesh.count; n++) {
      const m = mesh.instanceMatrix.array, i = n * 16, s = Math.hypot(m[i + 4], m[i + 5], m[i + 6]);
      list.push({ kind: p.name, x: m[i + 12], y: m[i + 13], z: m[i + 14], absZ: m[i + 14] + scroll, height: p.height * s, scale: s });
    }
    return list;
  };

  group.update = cull;
  resolve();

  return {
    group,
    update(scrollZ) {
      if (scrollZ !== scroll) { scroll = scrollZ; stale = true; }
      wind.value = scrollZ;
    },
    setSegmentBlend(a, b, t) {
      const next = blendOf(a, b, t);
      if (next.a === blend.a && next.b === blend.b && next.t === blend.t) return;
      blend = next;
      resolve();
    },
    /** The ground moved under the props (river, pad, new hills): plant again. */
    invalidate() {
      for (const p of plots.values()) {
        p.rows = p.next && p.next.ground === terrain.ground ? p.next.rows : new Map();
        p.next = null;
      }
      stale = true;
    },
    grow,
    lookAhead,
    ready,
    setQuality(q) {
      const next = q === 'low' ? 'low' : 'high';
      if (next === tier) return;
      tier = next;
      resolve();
    },
    setClearing(list) { clearings = Array.isArray(list) ? list.slice() : []; uproot(); },
    /** The horror tone ('high') keeps pale props (snow, blossom, bleached grass)
     *  from glowing in its dark: every prop reflects less. */
    setTone(tone) {
      toneGain = tone === 'high' ? HORROR_GAIN : 1;
      for (const p of plots.values()) for (const mesh of [p.near, p.far]) if (mesh) mesh.material.color.setScalar(toneGain);
    },
    dispose() {
      for (const p of plots.values()) for (const mesh of [p.near, p.far]) if (mesh) { mesh.geometry.dispose(); mesh.material.dispose(); mesh.dispose(); }
      plots.clear();
      horizon.dispose();
      paints.dispose();
      group.clear();
    },
  };
}

// ─── Backdrop shapes ─────────────────────────────────────────────────────────
// Built around the camera in polar form: `az` runs from +Z (behind the wagon,
// where the travel camera looks) toward +X, heights are given as the angle they
// rise above the eye. Each stretch's one big landmark stands where the travel
// camera frames it, right of the wagon, and again on the far side for the
// screens that look ahead.

const HERO = [27 * DEG, 211 * DEG];
const FLOOR = -9; // every layer's foot, in degrees: under any ground in front

const wrap = (a) => { a %= Math.PI * 2; return a > Math.PI ? a - Math.PI * 2 : a < -Math.PI ? a + Math.PI * 2 : a; };
const rise = (deg, R) => Math.tan(deg * DEG) * R;

// Typed buffers that double, not arrays: a stretch is some 50,000 vertices, and
// it is built while the player is travelling.
const grown = (a) => { const b = new a.constructor(a.length * 2); b.set(a); return b; };
const BINS = 360;

class Horizon {
  constructor(columns, rowScale) {
    this.columns = columns; this.rowScale = rowScale;
    this.nv = 0; this.p = new Float32Array(3 << 15); this.c = new Float32Array(3 << 15); this.x = new Float32Array(3 << 15);
    this.nt = 0; this.t = new Uint32Array(1 << 17); // a, b, c, direction bin
    this.points = 0;
  }
  // The shapes below are generators: a turn ends when this says a job is full.
  full(n = 1) { this.points += n; if (this.points < JOB_POINTS) return false; this.points = 0; return true; }
  vert(az, R, y, c, haze, drift, glow = 0) {
    const i = this.nv * 3;
    if (i >= this.p.length) { this.p = grown(this.p); this.c = grown(this.c); this.x = grown(this.x); }
    this.p[i] = Math.sin(az) * R; this.p[i + 1] = y; this.p[i + 2] = Math.cos(az) * R;
    this.c[i] = c[0]; this.c[i + 1] = c[1]; this.c[i + 2] = c[2];
    this.x[i] = haze; this.x[i + 1] = drift; this.x[i + 2] = glow;
    return this.nv++;
  }
  tri(a, b, c, az) {
    const i = this.nt++ * 4, turn = az / (Math.PI * 2);
    if (i >= this.t.length) this.t = grown(this.t);
    this.t[i] = a; this.t[i + 1] = b; this.t[i + 2] = c;
    this.t[i + 3] = Math.min(BINS - 1, Math.floor((turn - Math.floor(turn)) * BINS));
  }

  // A strip of country all the way round. `shape(az, v, x, z)` gives the height
  // in degrees at depth v (0 near, 1 far); `paint(info)` its sRGB colour. Paint
  // with s (distance along the horizon) and h, not x and z: these slopes face
  // the eye, and a pattern laid flat on the ground smears down them.
  // `beds` draws level rock layers in the shader, finer than the mesh.
  *land({ near, far, rows, haze, drift, beds = 0, shape, paint }) {
    const N = this.columns, M = Math.max(3, Math.round(rows * this.rowScale)), deg = new Float32Array((N + 1) * (M + 1)), id = [];
    for (let j = 0; j <= M; j++) for (let i = 0; i <= N; i++) {
      const v = j / M, az = ((i % N) / N) * Math.PI * 2, R = mix(near, far, v);
      deg[j * (N + 1) + i] = shape(az, v, Math.sin(az) * R, Math.cos(az) * R);
      if (this.full()) yield;
    }
    for (let j = 0; j <= M; j++) for (let i = 0; i <= N; i++) {
      const v = j / M, az = (i / N) * Math.PI * 2, R = mix(near, far, v), h = deg[j * (N + 1) + i];
      const l = deg[j * (N + 1) + ((i + N - 1) % N)], r = deg[j * (N + 1) + ((i + 1) % N)];
      const back = deg[Math.min(M, j + 1) * (N + 1) + i] - deg[Math.max(0, j - 1) * (N + 1) + i];
      const x = Math.sin(az) * R, z = Math.cos(az) * R;
      id.push(this.vert(az, R, rise(h, R), lin(paint({ az, v, h, x, z, s: wrap(az - 2.1) * R, across: (r - l) * N / 720, back: back * M / 10 })), haze, drift, -beds));
      if (this.full()) yield;
    }
    for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
      const a = j * (N + 1) + i, b = a + 1, c = a + N + 1, d = c + 1, az = ((i + 0.5) / N) * Math.PI * 2;
      this.tri(id[a], id[b], id[c], az); this.tri(id[b], id[d], id[c], az);
    }
    this.at = (az, v) => shape(az, v, Math.sin(az) * mix(near, far, v), Math.cos(az) * mix(near, far, v));
    this.span = { near, far, haze, drift };
  }

  // Trees standing on the strip just laid, too far to be more than a shape:
  // two flat halves, one lit, one shaded.
  *trees({ per, size, light, dark, round = false, seed, where = () => 1, from = 0.1, to = 1 }) {
    const { near, far, haze, drift } = this.span, n = Math.round(360 * per * (this.rowScale < 1 ? 0.55 : 1)), L = lin(light), D = lin(dark);
    for (let i = 0; i < n; i++) {
      if (this.full()) yield;
      const az = hash(i, 1, seed) * Math.PI * 2, v = mix(from, to, hash(i, 2, seed)), R = mix(near, far, v);
      if (hash(i, 3, seed) > where(az, v)) continue;
      const y = rise(this.at(az, v), R) - 0.4, s = size * (0.6 + hash(i, 4, seed) * 0.8), w = (s * (round ? 0.52 : 0.24)) / R, f = 0.75 + hash(i, 5, seed) * 0.5;
      const l = L.map((q) => q * f), d = D.map((q) => q * f), put = (a, h, c) => this.vert(az + a * w, R - 1.5, y + h * s, c, haze, drift);
      if (round) {
        for (let q = 0; q < 3; q++) { // three ragged puffs, the top one in the light
          const cx = [-0.42, 0.45, 0][q], cy = [0.36, 0.34, 0.64][q], rr = 0.36 + hash(i, 6 + q, seed) * 0.16, o = [];
          for (let k = 0; k < 7; k++) { const t = (k / 7) * 6.283 + i, e = rr * (0.78 + hash(i * 7 + k, q, seed) * 0.44); o.push(put(cx + Math.cos(t) * e * 1.25, cy + Math.sin(t) * e, mix3(d, l, smooth(-0.5, 0.7, Math.sin(t) - Math.cos(t) * 0.6 + (q - 1) * 0.5)))); }
          for (let k = 1; k < 6; k++) this.tri(o[0], o[k], o[k + 1], az);
        }
      } else {
        this.tri(put(-1, 0, d), put(0, 0, l), put(0, 1, l), az); this.tri(put(0, 0, d), put(1, 0, d), put(0, 1, d), az);
      }
    }
  }

  // Water winding up a strip toward the horizon, narrowing as it goes.
  *river({ at, width, bends, swing, seed, from = 0, to = 0.97, strands = 1 }) {
    const { near, far, haze, drift } = this.span, S = 64, c = lin([104, 156, 204]);
    for (const a0 of at) for (let s = 0; s < strands; s++) {
      let prev = null;
      for (let i = 0; i <= S; i++) {
        const v = mix(from, to, i / S), R = mix(near, far, v), narrow = Math.pow(1 - v * 0.86, 1.25);
        const bend = Math.sin(v * bends * 6.28 + seed) * swing * narrow + Math.sin(v * bends * 14.1 + seed * 2) * swing * 0.25 * narrow;
        const az = a0 + (bend + (s - (strands - 1) / 2) * width * 1.9 * narrow * (1 + 0.6 * Math.sin(v * 19 + s * 2.1))) * DEG, w = width * narrow * (0.8 + 0.3 * Math.sin(v * 23 + s)) * 0.5 * DEG;
        if (this.full(2)) yield;
        const row = [az - w, az + w].map((a) => this.vert(a, R - 0.8, rise(this.at(a, v), R) + 0.35, c, haze * 0.6, drift, 1));
        if (prev) { this.tri(prev[0], prev[1], row[0], az); this.tri(prev[1], row[1], row[0], az); }
        prev = row;
      }
    }
  }

  // A solid of revolution with its own fine mesh: the spire, the snow cone.
  *spun({ at, R, haze, drift, beds = 0, rings, sides, profile, paint, wobble = 0, seed }) {
    for (const a0 of at) {
      const id = [];
      for (let j = 0; j <= rings; j++) for (let i = 0; i <= sides; i++) {
        const v = j / rings, [r, deg] = profile(v), t = ((i % sides) / sides) * Math.PI * 2;
        const w = 1 + (noise2(Math.cos(t) * 2.4 + 20, Math.sin(t) * 2.4 + v * 5 + 20, seed) - 0.5) * 2 * wobble * (1 - v * 0.55);
        // Flattened toward the eye, or its skirt would reach in front of the hills.
        const along = Math.sin(t) * r * w, deep = Math.cos(t) * r * w * 0.22, x = Math.sin(a0) * (R + deep) + Math.cos(a0) * along, z = Math.cos(a0) * (R + deep) - Math.sin(a0) * along;
        id.push(this.vert(Math.atan2(x, z), Math.hypot(x, z), rise(deg, R), lin(paint(v, t, w)), haze, drift, -beds));
        if (this.full()) yield;
      }
      for (let j = 0; j < rings; j++) for (let i = 0; i < sides; i++) {
        const a = j * (sides + 1) + i;
        // Each face under its own direction, not the landmark's middle: Mt. Hood
        // is 35 degrees wide, and it must stay while any part of it is in frame.
        for (const f of [[id[a], id[a + 1], id[a + sides + 1]], [id[a + 1], id[a + sides + 2], id[a + sides + 1]]]) {
          let x = 0, z = 0;
          for (const q of f) { x += this.p[q * 3]; z += this.p[q * 3 + 2]; }
          this.tri(...f, Math.atan2(x, z));
        }
      }
    }
  }

  // Triangles sorted by direction and the list written twice, so any slice of
  // the horizon the camera faces is one run of the index buffer.
  build() {
    const B = BINS, { t, nt } = this, start = new Uint32Array(B * 2 + 1), sizes = new Uint32Array(B);
    for (let i = 0; i < nt; i++) sizes[t[i * 4 + 3]] += 3;
    for (let q = 0; q < B * 2; q++) start[q + 1] = start[q] + sizes[q % B];
    const idx = new Uint32Array(nt * 6), at = start.slice(0, B), half = nt * 3;
    for (let i = 0; i < nt; i++) {
      const o = at[t[i * 4 + 3]];
      idx[o] = t[i * 4]; idx[o + 1] = t[i * 4 + 1]; idx[o + 2] = t[i * 4 + 2];
      at[t[i * 4 + 3]] += 3;
    }
    idx.copyWithin(half, 0, half);
    const n = this.nv * 3, attribute = (a) => new THREE.BufferAttribute(a.slice(0, n), 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', attribute(this.p));
    g.setAttribute('color', attribute(this.c));
    g.setAttribute('aAux', attribute(this.x));
    g.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(n), 3)); // unused; the shader makes its own
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.userData = { start, B };
    return g;
  }
}

// Foot at the floor, up to `peak` at depth `mid`, back down behind.
const fold = (v, peak, mid = 0.6) => mix(FLOOR, peak, v < mid ? smooth(0, 1, v / mid) : mix(1, 0.55, (v - mid) / (1 - mid)));
const near = (az, heroes, w) => { let b = 0; for (const h of heroes) b = Math.max(b, 1 - Math.abs(wrap(az - h)) / (w * DEG)); return Math.max(0, b); };
const hills = (peak, vary, scale, seed, mid = 0.6) => (az, v, x, z) => fold(v, peak + (fbm(x / scale, z / scale, seed) - 0.5) * 2 * vary, mid);

// Flat-topped rock: a long skirt of scree, a cliff, a level cap.
function mesaField(list, seed) {
  return (az, v, x, z) => {
    let h = FLOOR;
    for (const [a, w, top] of list) {
      const s = wrap(az - a * DEG) / (w * DEG), r = (v - 0.55) / 0.5, rag = (fbm(x / 13, z / 13, seed) - 0.5) * 0.5;
      const q = 1 - Math.hypot(s, r) + rag;
      const p = q <= 0 ? 0 : q < 0.34 ? 0.56 * (q / 0.34) : q < 0.4 ? mix(0.56, 0.97, (q - 0.34) / 0.06) : 0.97 + 0.03 * noise2(x / 9, z / 9, seed + 3);
      h = Math.max(h, mix(FLOOR * 0.35, top, p) + (p > 0 ? 0 : FLOOR));
    }
    return h;
  };
}

const shadeBy = (c, f) => [c[0] * f, c[1] * f, c[2] * f];
/** Level beds of rock, a little warped, with the grain of the weathering on top. */
const strata = (h, bands, step, s, seed = 88) => {
  const q = h / step + noise2(s / 46, 3.5, seed) * 1.1 + (noise2(s / 4, h * 3, seed + 1) - 0.5) * 0.35, i = Math.floor(q), n = bands.length;
  return shadeBy(mix3(bands[((i % n) + n) % n], bands[(((i + 1) % n) + n) % n], smooth(0.72, 1, q - i)), 0.82 + 0.36 * noise2(s / 2.6, h * 1.6, seed + 2));
};
/** Fields and slopes: broad level patches of two colours. */
const patches = (a, b, seed, wide = 22) => ({ s, h }) => shadeBy(mix3(a, b, smooth(0.36, 0.66, fbm(s / wide, h * 1.5, seed))), 0.88 + 0.24 * noise2(s / 3, h * 5, seed + 5));

const snowPeaks = ({ peak, vary, hero = 0, rock, scale = 30, line = 0.35, seed }) => ({
  shape: (az, v, x, z) => {
    const crest = peak + hero * smooth(0, 1, near(az, HERO, 24)) + (fbm(x / 60, z / 60, seed) - 0.5) * 3 * vary;
    const env = v < 0.62 ? Math.pow(v / 0.62, 0.85) : mix(1, 0.5, (v - 0.62) / 0.38);
    return mix(FLOOR * 0.4, crest, env * (0.42 + 0.7 * ridged(x / scale, z / scale, seed + 5, 5)));
  },
  paint: ({ h, s, across }) => {
    // Snow lies in the gullies and on the lit side; ribs of rock break through.
    const rib = ridged(s / 13, h * 0.5 + s / 40, seed + 9, 4), rough = noise2(s / 3, h * 2.4, seed + 10);
    const bare = smooth(0.3, 0.5, rib + across * 0.2 + (rough - 0.5) * 0.45), low = smooth(line - 1.3, line + 1.2, h + (rough - 0.5) * 1.6);
    return mix3(shadeBy(rock, 0.72 + rough * 0.6), [240, 245, 255], low * (1 - bare * 0.92));
  },
});

const BACKDROPS = {
  arc_prairie(b) {
    b.land({ near: 288, far: 308, rows: 5, haze: 0.5, drift: 1.5, shape: hills(3.3, 2.2, 46, 301), paint: patches([92, 104, 156], [116, 122, 166], 302) });
    b.land({ near: 262, far: 284, rows: 14, haze: 0.26, drift: 2.5, beds: 0.6, shape: mesaField([[25, 12, 5.8], [44, 7, 3.4], [68, 9, 4.0], [118, 11, 4.4], [170, 9, 3.4], [211, 14, 5.4], [258, 8, 3.8], [318, 12, 4.6]], 311), paint: ({ h, s }) => strata(h, [[178, 90, 62], [212, 134, 92], [160, 78, 60], [222, 158, 114]], 1.0, s) });
    b.land({ near: 240, far: 260, rows: 7, haze: 0.2, drift: 4, shape: hills(2.7, 2.6, 44, 341), paint: patches([198, 154, 84], [150, 136, 84], 342) });
    b.trees({ per: 6, size: 2.6, light: [92, 100, 62], dark: [58, 66, 50], seed: 343, from: 0.25, to: 0.62, where: (az, v) => smooth(0.48, 0.62, noise2(az * 11, v * 3, 344)) });
    b.land({ near: 208, far: 238, rows: 8, haze: 0.1, drift: 6, shape: hills(1.7, 1.5, 40, 321, 0.85), paint: patches([218, 168, 78], [172, 152, 74], 322) });
    b.river({ at: [36 * DEG, 64 * DEG, 226 * DEG], width: 3.4, bends: 1.4, swing: 7, seed: 1.2, from: 0.35, to: 0.84 });
    b.trees({ per: 9, size: 3.4, light: [112, 118, 58], dark: [58, 70, 42], round: true, seed: 331, from: 0.45, to: 0.88, where: (az, v) => smooth(0.48, 0.62, noise2(az * 14, v * 4, 332)) });
  },
  arc_platte(b) {
    b.land({ near: 288, far: 312, rows: 12, haze: 0.42, drift: 1.5, ...snowPeaks({ peak: 5.4, vary: 1.6, hero: 1.4, rock: [88, 110, 152], line: 3.4, seed: 401 }) });
    b.land({ near: 262, far: 284, rows: 9, haze: 0.24, drift: 3, shape: (az, v, x, z) => fold(v, 2.3 + 1.6 * smooth(0.44, 0.54, fbm(x / 40, z / 40, 411)) + 0.4 * noise2(x / 6, z / 6, 412), 0.5), paint: ({ h, s }) => mix3(strata(h, [[214, 194, 146], [186, 170, 122]], 0.7, s, 413), [138, 156, 86], smooth(0.4, 0.62, fbm(s / 14, h * 0.9, 416))) });
    b.trees({ per: 10, size: 3.4, light: [84, 120, 70], dark: [48, 78, 54], seed: 414, from: 0.15, to: 0.5, where: (az, v) => smooth(0.45, 0.6, noise2(az * 9, v * 3, 415)) });
    b.land({ near: 200, far: 256, rows: 7, haze: 0.1, drift: 7, shape: (az, v, x, z) => mix(-5, 2.0, v) + (noise2(x / 30, z / 30, 421) - 0.5) * 0.5, paint: patches([126, 158, 70], [196, 184, 104], 422, 30) });
    b.river({ at: [27 * DEG, 63 * DEG, 206 * DEG, 238 * DEG], width: 4.2, bends: 1.1, swing: 8, seed: 0.4, from: 0.42, to: 0.99, strands: 3 });
    b.trees({ per: 13, size: 4, light: [134, 164, 70], dark: [62, 94, 48], round: true, seed: 431, from: 0.6, to: 1, where: (az, v) => smooth(0.52, 0.64, noise2(az * 12, v * 3, 432)) });
  },
  arc_bluffs(b) {
    b.land({ near: 288, far: 310, rows: 12, haze: 0.44, drift: 1.5, beds: 0.6, shape: mesaField([[10, 9, 4.2], [46, 12, 5.0], [72, 9, 4.0], [100, 14, 4.6], [150, 12, 4.2], [190, 13, 4.8], [235, 12, 4.4], [272, 9, 3.6], [320, 13, 4.8]], 501), paint: ({ h, s }) => strata(h, [[176, 112, 104], [206, 146, 126], [160, 98, 98]], 1.0, s) });
    b.spun({ at: HERO, R: 272, haze: 0.14, drift: 3, beds: 0.9, rings: 44, sides: 48, seed: 511, wobble: 0.34,
      // Wide banded skirt, shoulder, then the chimney.
      profile: (v) => (v < 0.72 ? [mix(80, 7.5, Math.pow(v / 0.72, 0.62)), mix(FLOOR * 0.5, 4.8, Math.pow(v / 0.72, 1.1))] : v < 0.76 ? [mix(7.5, 4.2, (v - 0.72) / 0.04), mix(4.8, 5.3, (v - 0.72) / 0.04)] : v < 0.97 ? [mix(4.2, 2.7, (v - 0.76) / 0.21), mix(5.3, 8.5, (v - 0.76) / 0.21)] : [mix(2.7, 0.3, (v - 0.97) / 0.03), 8.7]),
      paint: (v, t, w) => shadeBy(mix3([216, 110, 70], [232, 158, 112], noise2(t * 3, v * 9, 512)), 0.66 + (w - 0.7) * 0.8 + noise2(t * 9, v * 14, 513) * 0.2) });
    b.land({ near: 218, far: 256, rows: 14, haze: 0.08, drift: 6, beds: 0.85, shape: mesaField([[4, 11, 2.1], [38, 8, 1.6], [62, 14, 3.0], [92, 11, 2.2], [130, 15, 2.8], [172, 12, 2.4], [205, 9, 1.5], [236, 14, 2.9], [280, 13, 2.4], [325, 14, 2.8]], 521), paint: ({ h, s }) => strata(h, [[214, 112, 72], [206, 100, 64], [226, 138, 94]], 0.9, s) });
  },
  arc_sweetwater(b) {
    b.land({ near: 292, far: 312, rows: 12, haze: 0.44, drift: 1.5, ...snowPeaks({ peak: 4.4, vary: 1.1, rock: [108, 120, 164], line: 2.4, scale: 22, seed: 601 }) });
    const dome = [214, 200, 184];
    b.land({ near: 258, far: 288, rows: 18, haze: 0.16, drift: 3, shape: (az, v, x, z) => {
      let h = fold(v, 1.9 + (fbm(x / 34, z / 34, 611) - 0.5) * 2.8);
      for (const [a, w, top] of [[25, 14, 7.4], [44, 8, 3.6], [8, 6, 2.8], [211, 16, 7], [232, 7, 3.4], [120, 11, 4.4], [300, 12, 4.8]]) {
        const s = wrap(az - a * DEG) / (w * DEG), q = 1 - s * s - Math.pow((v - 0.55) / 0.5, 2);
        if (q > 0) h = Math.max(h, mix(-2, top, Math.pow(q, 0.52)) - ridged(x / 13, z / 13, 612, 3) * 0.9);
      }
      return h;
    }, paint: ({ h, s, v }) => {
      const seam = smooth(0.8, 0.95, ridged(s / 15 + h * 0.35, h * 0.45, 613, 2)), stain = noise2(s / 2.2, h * 0.7, 615);
      return mix3([140, 150, 100], shadeBy(dome, (0.82 + 0.3 * stain) * (1 - seam * 0.3)), smooth(1.3, 2.5, h + (noise2(s / 5, h * 2, 614) - 0.4) * 1.8 + v * 0.3));
    } });
    b.trees({ per: 4, size: 2.2, light: [96, 112, 68], dark: [62, 76, 56], round: true, seed: 616, from: 0.1, to: 0.4, where: (az, v) => (b.at(az, v) < 1.8 ? 1 : 0) });
    b.land({ near: 210, far: 254, rows: 8, haze: 0.08, drift: 6.5, shape: (az, v, x, z) => mix(-5, 1.6, v) + (noise2(x / 26, z / 26, 621) - 0.5) * 0.9, paint: patches([134, 152, 76], [190, 180, 112], 622, 26) });
    b.river({ at: [60 * DEG, 234 * DEG], width: 2.8, bends: 1.7, swing: 8, seed: 2, from: 0.45, to: 0.98 });
    b.trees({ per: 8, size: 2.6, light: [108, 126, 70], dark: [60, 76, 50], round: true, seed: 631, from: 0.6, to: 1, where: (az, v) => smooth(0.5, 0.64, noise2(az * 12, v * 4, 632)) });
  },
  arc_divide(b) {
    b.land({ near: 284, far: 312, rows: 22, haze: 0.22, drift: 1.5, ...snowPeaks({ peak: 7.4, vary: 2.0, hero: 2.2, rock: [66, 72, 102], line: 0.9, seed: 701 }) });
    b.land({ near: 254, far: 280, rows: 9, haze: 0.2, drift: 3.5, shape: hills(3.4, 2.6, 44, 711), paint: ({ s, h }) => shadeBy(mix3([70, 84, 104], [214, 222, 240], smooth(0.5, 0.62, fbm(s / 11, h * 0.9, 712))), 0.86 + noise2(s / 3, h * 4, 715) * 0.24) });
    b.trees({ per: 34, size: 3.4, light: [92, 110, 122], dark: [44, 58, 76], seed: 713, from: 0.15, to: 0.68, where: (az, v) => smooth(0.4, 0.55, noise2(az * 11, v * 4, 714)) });
    b.land({ near: 214, far: 250, rows: 8, haze: 0.06, drift: 7, shape: hills(1.8, 1.8, 38, 721, 0.8), paint: patches([240, 245, 255], [204, 212, 232], 722, 18) });
    b.trees({ per: 15, size: 4.6, light: [84, 104, 104], dark: [36, 52, 62], seed: 731, from: 0.35, to: 0.85, where: (az, v) => smooth(0.5, 0.62, noise2(az * 10, v * 3, 732)) });
  },
  arc_snake(b) {
    b.land({ near: 290, far: 310, rows: 10, haze: 0.4, drift: 1.5, shape: mesaField([[8, 14, 3.6], [50, 15, 4.2], [84, 12, 3.4], [126, 14, 3.6], [168, 12, 3.2], [196, 14, 3.8], [240, 14, 3.6], [290, 15, 3.8], [338, 12, 3.2]], 801), paint: ({ h, s }) => strata(h, [[136, 96, 144], [158, 110, 150]], 1.2, s) });
    b.land({ near: 262, far: 286, rows: 15, haze: 0.2, drift: 3, beds: 0.6, shape: mesaField([[25, 14, 5.8], [44, 6, 3.6], [66, 9, 3.6], [110, 13, 4.6], [160, 9, 3.4], [211, 18, 5.2], [252, 8, 3.2], [310, 15, 4.8]], 811), paint: ({ h, s }) => strata(h, [[158, 86, 88], [192, 118, 100], [134, 72, 86]], 1.1, s) });
    b.land({ near: 236, far: 258, rows: 7, haze: 0.18, drift: 4.5, shape: hills(1.9, 2.0, 60, 841), paint: patches([186, 128, 92], [140, 96, 92], 842) });
    b.land({ near: 200, far: 232, rows: 12, haze: 0.08, drift: 6.5, shape: (az, v, x, z) => mix(-5, 0.4, v) + smooth(0.52, 0.58, fbm(x / 32, z / 32, 821) + (v - 0.5) * 0.24) * 1.2 + noise2(x / 4, z / 4, 822) * 0.35,
      paint: ({ h, v, s }) => mix3([214, 154, 86], shadeBy([98, 70, 72], 0.7 + 0.6 * noise2(s / 1.8, h * 1.2, 823)), smooth(0.35, 0.8, h - mix(-5, 0.4, v))) });
  },
  arc_blue_mtns(b) {
    b.land({ near: 296, far: 318, rows: 16, haze: 0.34, drift: 1, ...snowPeaks({ peak: 7.0, vary: 1.5, hero: 1.0, rock: [78, 102, 150], line: 3.6, seed: 901 }) });
    // A valley opens where the travel camera looks past the wagon.
    const ridge = (n, f, peak, vary, dip, haze, drift, a, c, seed, per, size) => {
      const lie = hills(peak, vary, 52, seed);
      b.land({ near: n, far: f, rows: 7, haze, drift, shape: (az, v, x, z) => lie(az, v, x, z) - dip * smooth(0, 1, near(az, [29 * DEG, 205 * DEG], 15)) * smooth(0, 0.6, v), paint: patches(a, c, seed + 1) });
      b.trees({ per, size, light: c, dark: shadeBy(a, 0.72), seed: seed + 2, from: 0.12, to: 0.68 });
    };
    ridge(274, 292, 5.2, 2.6, 0.6, 0.4, 2.5, [64, 100, 122], [96, 134, 142], 911, 26, 2.8);
    ridge(248, 268, 4.0, 2.6, 1.6, 0.26, 4.5, [48, 90, 82], [92, 132, 98], 921, 30, 3.6);
    b.river({ at: [30 * DEG, 206 * DEG], width: 9, bends: 0.5, swing: 5, seed: 2.4, from: 0.1, to: 0.6 });
    ridge(212, 238, 2.8, 2.6, 2.6, 0.1, 8, [42, 80, 50], [100, 134, 64], 931, 30, 5);
  },
  arc_willamette(b) {
    b.land({ near: 296, far: 314, rows: 7, haze: 0.42, drift: 1, shape: hills(3.6, 1.8, 40, 1001), paint: patches([84, 108, 158], [108, 128, 166], 1002) });
    b.spun({ at: HERO, R: 286, haze: 0.18, drift: 1.5, rings: 36, sides: 84, seed: 1011, wobble: 0.26,
      profile: (v) => [mix(92, 2.4, Math.pow(v, 0.72)), mix(FLOOR * 0.3, 8.6, Math.pow(v, 1.12))],
      paint: (v, t) => { const rib = ridged(t * 3.2, v * 1.4, 1012, 3); return mix3(shadeBy([92, 108, 146], 0.8 + rib * 0.4), [246, 249, 255], smooth(0.4, 0.62, v + (0.5 - rib) * 0.75)); } });
    b.land({ near: 252, far: 278, rows: 8, haze: 0.24, drift: 3.5, shape: hills(2.9, 2.0, 44, 1021), paint: patches([74, 104, 84], [136, 142, 86], 1022) });
    b.trees({ per: 26, size: 3, light: [106, 128, 80], dark: [54, 80, 66], seed: 1023, from: 0.15, to: 0.68 });
    b.land({ near: 206, far: 246, rows: 8, haze: 0.08, drift: 7, shape: hills(1.7, 1.2, 40, 1031, 0.9), paint: patches([206, 188, 84], [134, 154, 70], 1032) });
    b.river({ at: [62 * DEG, 232 * DEG], width: 4.6, bends: 0.9, swing: 8, seed: 0.9, from: 0.45, to: 0.88 });
    b.trees({ per: 18, size: 3.4, light: [226, 166, 66], dark: [120, 112, 50], round: true, seed: 1041, from: 0.45, to: 0.92, where: (az, v) => smooth(0.47, 0.6, noise2(az * 13, v * 4, 1042)) });
  },
};

// Bounded, so a landmark drifts across the frame and back, never out of it.
const DRIFT_SPAN = 900;

function createHorizon(group, work) {
  const cache = new Map();
  let ahead = null; // the stretch being made ready, not on screen yet
  const slots = [0, 1].map((i) => {
    const uniforms = { uDrift: { value: 0 }, uRise: { value: 1 } };
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = `attribute vec3 aAux;\nuniform float uDrift;\nuniform float uRise;\nvarying vec3 vAux;\n${sh.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
        float turn = aAux.y * uDrift, ct = cos(turn), st = sin(turn);
        transformed.xz = vec2(transformed.x * ct - transformed.z * st, transformed.x * st + transformed.z * ct);
        transformed.y = transformed.y * uRise - (1.0 - uRise) * 24.0;
        vAux = vec3(aAux.x, transformed.y / length(transformed.xz), aAux.z);`);
      // fog_fragment normally fades by distance. Here it is haze by layer, a
      // mist at the foot of the slopes, and weather: when a storm or the horror
      // tier pulls the fog in, the far country goes with it.
      sh.fragmentShader = `varying vec3 vAux;\n${sh.fragmentShader}`
        // Painted light: relief comes from a lamp fixed high on the viewer's
        // left, brightness from the scene's own sun and sky falling on level
        // ground. Lit truly, a range with the sun behind it is a black wall.
        .replace('#include <normal_fragment_begin>', `
        vec3 facet = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
        float relief = 0.34 + 0.95 * pow(max(0.0, dot(facet, normalize(vec3(-0.78, 0.5, 0.38)))), 1.15);
        diffuseColor.rgb *= mix(relief, 1.0, max(0.0, vAux.z));
        float bed = vAux.y * 104.0 + sin(vAux.y * 61.0) * 0.8, lie = floor(bed);
        float pale = mix(fract(sin(lie * 12.9898) * 43758.5453), fract(sin((lie + 1.0) * 12.9898) * 43758.5453), smoothstep(0.8, 1.0, bed - lie));
        diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.74, 0.6, 0.54), vec3(1.22, 1.2, 1.12), pale), max(0.0, -vAux.z));
        vec3 normal = normalize(viewMatrix[1].xyz);
        vec3 nonPerturbedNormal = normal;`)
        .replace('#include <fog_fragment>', `
        #ifdef FOG_EXP2
          float sight = 2.6 / max(fogDensity, 1e-4);
        #else
          float sight = fogFar;
        #endif
        float haze = vAux.x * 0.72 + 0.2 * (1.0 - smoothstep(-0.02, 0.05, vAux.y)) * (1.0 - vAux.x);
        haze = mix(haze, 1.0, 0.94 * (1.0 - smoothstep(55.0, 200.0, sight)));
        vec3 water = mix(gl_FragColor.rgb, fogColor * 1.1, 0.34);
        gl_FragColor.rgb = mix(mix(gl_FragColor.rgb, water, max(0.0, vAux.z)), fogColor, haze);`);
    };
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    mesh.name = `backdrop:${i}`;
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = -6 - i * 0.1; // after the sky and its rings, before the ground
    group.add(mesh);
    return { mesh, uniforms };
  });

  // The sky's silhouette rings stand 110 and 160 from the camera and write
  // depth, which would cut off everything beyond. Push that depth back; their
  // colour stays as the farthest haze.
  const reset = new THREE.Mesh(
    new THREE.CylinderGeometry(430, 430, 330, 32, 1, true),
    new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide, depthFunc: THREE.AlwaysDepth, fog: false }),
  );
  reset.name = 'backdrop:depth';
  reset.renderOrder = -9;
  reset.frustumCulled = false;
  group.add(reset);

  const keyOf = (id, T) => `${id}:${T.columns}`;

  // Builds one stretch's backdrop, a job per turn, and keeps it.
  function* grow(id, T) {
    const key = keyOf(id, T);
    if (cache.has(key)) return;
    const h = new Horizon(T.columns, T.rows), shapes = [], b = { at: (az, v) => h.at(az, v) };
    for (const kind of ['land', 'trees', 'river', 'spun']) b[kind] = (o) => shapes.push([kind, o]);
    (BACKDROPS[id] || BACKDROPS.arc_prairie)(b);
    for (const [kind, o] of shapes) for (const _ of h[kind](o)) { work.scenery++; yield; }
    work.scenery++;
    yield;
    // Two builders of one stretch can overlap (the idle look-ahead and a border
    // crossing). The first to finish may be on screen already: keep that one.
    if (!cache.has(key)) cache.set(key, h.build());
    work.scenery++;
    yield;
  }
  function geometry(id, T) {
    for (const _ of grow(id, T)) { /* all of it, now */ }
    return cache.get(keyOf(id, T));
  }
  const needs = (a, b, t) => (a === b || t <= 0 ? [a] : t >= 1 ? [b] : [a, b]);

  return {
    grow, needs,
    keep(id) { ahead = id; },
    has: (id, T) => cache.has(keyOf(id, T)),
    blend(a, b, t, T) {
      // One sinks into the haze as the other comes up out of it.
      const want = a === b || t <= 0 ? [[a, 1]] : t >= 1 ? [[b, 1]] : [[a, 1 - t], [b, t]];
      slots.forEach((s, i) => {
        s.mesh.visible = !!want[i];
        if (!want[i]) return;
        s.mesh.geometry = geometry(want[i][0], T);
        s.uniforms.uRise.value = want.length > 1 ? smooth(0, 0.85, want[i][1]) : 1;
      });
      // The trail only goes one way: a stretch left behind gives its memory back.
      for (const [key, g] of cache) if (key !== keyOf(ahead, T) && !slots.some((s) => s.mesh.visible && s.mesh.geometry === g)) { g.dispose(); cache.delete(key); }
    },
    /** Follow the camera; returns the triangles it will draw. */
    place(camera, az, half, scroll) {
      let triangles = 64;
      const p = camera.matrixWorld.elements, turn = Math.sin(scroll / DRIFT_SPAN) * DEG;
      // This runs inside the renderer's own walk of the scene, after it has
      // already worked out every object's place for the frame. Without the
      // explicit update the backdrop would be drawn where the camera stood one
      // frame ago: unseen while travelling, but a frozen frame would then
      // depend on the frame before it.
      reset.position.set(p[12], p[13], p[14]);
      reset.updateMatrixWorld(true);
      for (const s of slots) {
        if (!s.mesh.visible) continue;
        s.mesh.position.set(p[12], p[13], p[14]);
        s.mesh.updateMatrixWorld(true);
        s.uniforms.uDrift.value = turn;
        const { start, B } = s.mesh.geometry.userData, width = Math.min(B - 1, Math.ceil((half * 2) / DEG) + 12 + 16);
        const from = (((Math.round(az / DEG) - (width >> 1)) % B) + B) % B;
        s.mesh.geometry.setDrawRange(start[from], start[from + width] - start[from]);
        triangles += (start[from + width] - start[from]) / 3;
      }
      return triangles;
    },
    dispose() {
      for (const g of cache.values()) g.dispose();
      cache.clear();
      for (const s of slots) s.mesh.material.dispose();
      reset.geometry.dispose();
      reset.material.dispose();
    },
  };
}
