// Painted prop textures for scenery.mjs: leaf clumps, fir boughs, sage, tall
// grass, flowers, ferns, bare twigs, stone and snow.
//
// Every texture is painted on a 2D canvas from a seeded generator (never
// Math.random), so a frame is the same pixels every run. The result is copied
// into a DataTexture instead of being uploaded as a canvas: a canvas forgets
// the colour under a fully transparent pixel, and the mipmaps would then bleed
// black into every leaf edge. bleed() gives those pixels the paint's own
// average colour first.
//
// Paint that several stretches share (leaves, stone, grass) is close to white,
// so the per-instance tint decides its colour. Paint with colours of its own
// (flowers, firs) carries them here.

import * as THREE from 'three';

function rngFrom(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (c, m = 1) => `rgb(${Math.min(255, c[0] * m) | 0},${Math.min(255, c[1] * m) | 0},${Math.min(255, c[2] * m) | 0})`;
const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function bleed(px) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
  }
  if (!n) return;
  r /= n; g /= n; b /= n;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] >= 24) continue;
    px[i] = r; px[i + 1] = g; px[i + 2] = b;
  }
}

function toTexture(data, w, h, { repeat = false } = {}) {
  // Canvas rows run top-down, texture rows bottom-up.
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(data.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
  const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

function paint(w, h, seed, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.lineCap = 'round';
  g.lineJoin = 'round';
  draw(g, rngFrom(seed), w, h);
  const img = g.getImageData(0, 0, w, h);
  bleed(img.data);
  return toTexture(img.data, w, h);
}

function stroke(g, color, width, pts) {
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(pts[0], pts[1]);
  if (pts.length === 6) g.quadraticCurveTo(pts[2], pts[3], pts[4], pts[5]);
  else for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
  g.stroke();
}

function dab(g, color, x, y, rx, ry, rot) {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  g.fill();
}

// A ragged puff of leaves, light on top and dark underneath. Near-white: tinted.
function leafClump(g, r, w, h) {
  const dark = [104, 108, 78], mid = [178, 184, 142], light = [255, 252, 206];
  for (let i = 0; i < 520; i++) {
    const layer = i / 520;
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * (0.45 - layer * 0.07);
    const x = w / 2 + Math.cos(a) * d * w, y = h / 2 + Math.sin(a) * d * h * 0.94;
    const up = 1 - y / h;
    const lit = Math.max(0, Math.min(1, layer * 0.75 + (up - 0.5) * 0.85 + (r() - 0.5) * 0.35));
    const c = lit < 0.5 ? mixc(dark, mid, lit * 2) : mixc(mid, light, lit * 2 - 1);
    dab(g, rgb(c), x, y, 4.5 + r() * 6.5, 3 + r() * 3.4, r() * Math.PI);
  }
}

// Bursts of needles: juniper and pine foliage. Near-white: tinted.
function needleClump(g, r, w, h) {
  const dark = [92, 100, 78], light = [246, 250, 206];
  for (let i = 0; i < 74; i++) {
    const layer = i / 74;
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.33;
    const x = w / 2 + Math.cos(a) * d * w * 1.1, y = h / 2 + Math.sin(a) * d * h * 0.8 + 8;
    for (let k = 0; k < 17; k++) {
      const na = -Math.PI / 2 + (r() - 0.5) * 3.7, len = 14 + r() * 17;
      const lit = Math.max(0, Math.min(1, layer * 0.7 + (0.55 - y / h) * 0.8 + (r() - 0.4) * 0.4));
      stroke(g, rgb(mixc(dark, light, lit)), 3.1, [x, y, x + Math.cos(na) * len, y + Math.sin(na) * len]);
    }
  }
}

// One flat fir bough, trunk end at the bottom, tip at the top.
function firBough(snow) {
  return (g, r, w, h) => {
    const dark = [38, 66, 46], mid = [78, 118, 66], light = [156, 182, 100];
    stroke(g, 'rgb(62,46,32)', 7, [w / 2, h, w / 2 + 3, h * 0.12]);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < 30; i++) {
        const v = i / 29, y = h * (0.97 - v * 0.86), reach = w * 0.47 * Math.pow(1 - v * 0.9, 0.72) * (0.8 + r() * 0.25);
        for (const s of [-1, 1]) {
          const ex = w / 2 + s * reach, ey = y - reach * (0.42 + r() * 0.2);
          const n = Math.max(4, (reach / 7) | 0);
          for (let k = 0; k <= n; k++) {
            const f = k / n, x = w / 2 + (ex - w / 2) * f, yy = y + (ey - y) * f;
            const len = (15 - f * 5) * (0.75 + r() * 0.5);
            const lit = Math.max(0, Math.min(1, 0.12 + f * 0.6 + pass * 0.22 + (r() - 0.5) * 0.45));
            const c = lit < 0.5 ? mixc(dark, mid, lit * 2) : mixc(mid, light, lit * 2 - 1);
            stroke(g, rgb(c), 3.4, [x, yy, x + s * len * 0.6, yy - len * 0.72]);
            if (!pass) stroke(g, rgb(c, 0.85), 3.4, [x, yy, x + s * len * 0.75, yy + len * 0.35]);
          }
        }
      }
    }
    if (snow) {
      for (let i = 0; i < 210; i++) {
        const v = r(), half = w * 0.4 * Math.pow(1 - v * 0.9, 0.72);
        const x = w / 2 + (r() - 0.5) * 2 * half, y = h * (0.95 - v * 0.84) - Math.abs(x - w / 2) * 0.5;
        dab(g, rgb(mixc([196, 208, 232], [255, 255, 255], r())), x, y, 5 + r() * 10, 3 + r() * 5, (r() - 0.5) * 1.2);
      }
    }
  };
}

// A whole fir from the side, for the ones too far off to build bough by bough.
function firTree(snow) {
  return (g, r, w, h) => {
    const dark = [34, 60, 42], mid = [70, 108, 62], light = [142, 168, 94];
    stroke(g, 'rgb(66,48,34)', 7, [w / 2, h, w / 2, h * 0.1]);
    const tiers = 30;
    for (let i = 0; i < tiers; i++) {
      const v = i / (tiers - 1), y0 = h * (0.03 + v * 0.84);
      const half = w * 0.47 * Math.pow(0.03 + v * 0.97, 0.8) * (0.76 + r() * 0.34);
      const n = 6 + ((v * 24) | 0);
      for (let k = 0; k < n; k++) {
        const f = (k / (n - 1)) * 2 - 1, reach = half * Math.abs(f), s = Math.sign(f) || 1;
        const x = w / 2 + s * reach, y = y0 + reach * 0.42 + r() * 5;
        for (let j = 0; j < 4; j++) {
          const lit = Math.max(0, Math.min(1, 0.3 + Math.abs(f) * 0.34 - j * 0.1 + (r() - 0.45) * 0.5));
          const c = lit < 0.5 ? mixc(dark, mid, lit * 2) : mixc(mid, light, lit * 2 - 1);
          stroke(g, rgb(c), 3, [x - s * 4, y - 5, x + s * (3 + r() * 7), y + 5 + r() * 8]);
        }
        if (snow && r() < 0.62) dab(g, rgb(mixc([200, 212, 236], [255, 255, 255], r())), x, y - 4, 4 + r() * 5, 2 + r() * 2.4, s * 0.35);
      }
    }
  };
}

// A whole broadleaf tree from the side. The crown is near-white and tinted.
function roundTree(g, r, w, h) {
  const trunk = [118, 104, 84];
  stroke(g, rgb(trunk), 12, [w / 2, h, w / 2 + 3, h * 0.45]);
  stroke(g, rgb(trunk, 0.9), 6, [w / 2, h * 0.72, w * 0.36, h * 0.6, w * 0.27, h * 0.44]);
  stroke(g, rgb(trunk, 0.9), 6, [w / 2, h * 0.68, w * 0.64, h * 0.56, w * 0.73, h * 0.4]);
  const puffs = [[0.5, 0.3, 0.27], [0.28, 0.42, 0.2], [0.72, 0.4, 0.21], [0.4, 0.2, 0.17], [0.62, 0.2, 0.17], [0.2, 0.55, 0.12], [0.8, 0.54, 0.13], [0.5, 0.5, 0.2]];
  const dark = [98, 102, 74], mid = [176, 182, 138], light = [255, 250, 200];
  for (let i = 0; i < 900; i++) {
    const layer = i / 900, p = puffs[(r() * puffs.length) | 0];
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * p[2] * (1 - layer * 0.1);
    const x = (p[0] + Math.cos(a) * d) * w, y = (p[1] + Math.sin(a) * d * 0.82) * h;
    const lit = Math.max(0, Math.min(1, layer * 0.55 + (p[1] - y / h) / p[2] * 0.4 + 0.18 + (r() - 0.5) * 0.3));
    const c = lit < 0.5 ? mixc(dark, mid, lit * 2) : mixc(mid, light, lit * 2 - 1);
    dab(g, rgb(c), x, y, 3 + r() * 4.5, 2.4 + r() * 2.6, r() * Math.PI);
  }
}

// Sagebrush: a fan of silvery fronds from a dark woody base.
function sage(g, r, w, h) {
  for (let i = 0; i < 26; i++) {
    const a = (r() - 0.5) * 2.0;
    stroke(g, rgb([98, 82, 64], 0.6 + r() * 0.5), 3.5, [w / 2 + (r() - 0.5) * 26, h, w / 2 + Math.sin(a) * w * 0.2, h * 0.75, w / 2 + Math.sin(a) * w * 0.37, h * (0.8 - Math.cos(a) * 0.42)]);
  }
  const dark = [78, 88, 72], mid = [142, 156, 132], light = [220, 230, 204];
  for (let i = 0; i < 330; i++) {
    const layer = i / 330, a = (r() - 0.5) * 2.75, d = 0.3 + Math.sqrt(r()) * 0.66;
    const x = w / 2 + Math.sin(a) * d * w * 0.47, y = h * 0.97 - Math.cos(a) * d * h * 0.86;
    const len = 13 + r() * 18, ta = a * 0.75 + (r() - 0.5) * 0.7;
    const lit = Math.max(0, Math.min(1, (d - 0.35) * 1.05 + layer * 0.28 + (r() - 0.5) * 0.35));
    const c = lit < 0.5 ? mixc(dark, mid, lit * 2) : mixc(mid, light, lit * 2 - 1);
    stroke(g, rgb(c), 4.2, [x, y, x + Math.sin(ta) * len, y - Math.cos(ta) * len]);
  }
}

// Tall seeding grass. Near-white straw: tinted.
function tallGrass(g, r, w, h) {
  // Rooted near the middle and fanned out, so a card never shows its corners.
  for (let i = 0; i < 88; i++) {
    const layer = i / 88, f = (r() + r() + r()) / 1.5 - 1; // -1..1, crowded at 0
    const x = w * (0.5 + f * 0.27), lean = f * w * 0.24 + (r() - 0.5) * 44;
    const top = h * (0.04 + Math.abs(f) * 0.42 + r() * 0.34) + (1 - layer) * 14;
    const c = mixc([132, 122, 86], [255, 246, 200], Math.min(1, layer * 0.8 + r() * 0.3));
    stroke(g, rgb(c), 3.3 + r() * 1.5, [x, h, x + lean * 0.2, h * 0.55, x + lean, top]);
    if (r() < 0.46) for (let k = 0; k < 6; k++) dab(g, rgb(c, 1.08), x + lean - lean * 0.05 * k + (r() - 0.5) * 5, top + k * 6, 2.6, 5, lean * 0.006);
  }
}

function stems(g, r, w, h, n, green, eachTop) {
  const tops = [];
  for (let i = 0; i < n; i++) {
    const x = w * (0.13 + (0.74 * (i + 0.2 + r() * 0.6)) / n), top = h * (0.1 + r() * 0.34), lean = (r() - 0.5) * 30;
    stroke(g, rgb(green, 0.7 + r() * 0.4), 3.6, [x, h, x + lean * 0.2, h * 0.6, x + lean, top]);
    tops.push([x + lean, top]);
  }
  for (let i = 0; i < 62; i++) {
    const x = w * (0.08 + r() * 0.84), y = h * (0.66 + r() * 0.32), a = (r() - 0.5) * 2.4, len = 16 + r() * 24;
    stroke(g, rgb(green, 0.55 + r() * 0.75), 5, [x, y, x + Math.sin(a) * len, y - Math.cos(a) * len]);
  }
  for (const [x, y] of tops) eachTop(x, y);
}

function petals(g, r, x, y, n, len, wide, color, heart, heartR) {
  const squash = 0.72 + r() * 0.28;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2 + r() * 0.2;
    dab(g, rgb(color, 0.82 + r() * 0.22), x + Math.cos(a) * len * 0.6, y + Math.sin(a) * len * 0.6 * squash, len * 0.52, wide, Math.atan2(Math.sin(a) * squash, Math.cos(a)));
  }
  dab(g, rgb(heart), x, y, heartR, heartR * squash, 0);
}

const GREEN = [92, 122, 58];
const FLOWERS = {
  gold: (g, r, w, h) => stems(g, r, w, h, 9, GREEN, (x, y) => petals(g, r, x, y, 10, 25, 5.4, [255, 196, 38], [96, 56, 22], 7.5)),
  daisy: (g, r, w, h) => stems(g, r, w, h, 10, GREEN, (x, y) => petals(g, r, x, y, 11, 21, 4.6, [255, 253, 244], [240, 190, 50], 6.5)),
  sunflower: (g, r, w, h) => stems(g, r, w, h, 5, [98, 128, 54], (x, y) => petals(g, r, x, y + 16, 15, 41, 7, [255, 188, 26], [84, 50, 22], 17)),
  trillium: (g, r, w, h) => {
    for (let i = 0; i < 8; i++) {
      const x = w * (0.14 + i * 0.105), y = h * (0.42 + r() * 0.3);
      stroke(g, rgb([70, 104, 56]), 4, [x, h, x, y]);
      for (let k = 0; k < 3; k++) { const a = -Math.PI / 2 + (k * Math.PI * 2) / 3 + 0.5; dab(g, rgb([58, 104, 56], 0.8 + r() * 0.5), x + Math.cos(a) * 17, y + 17 + Math.sin(a) * 9, 21, 9, a); }
      for (let k = 0; k < 3; k++) { const a = -Math.PI / 2 + (k * Math.PI * 2) / 3; dab(g, rgb([255, 252, 246], 0.92 + r() * 0.08), x + Math.cos(a) * 11, y + Math.sin(a) * 11, 13, 7.5, a); }
      dab(g, 'rgb(240,206,92)', x, y, 4, 4, 0);
    }
  },
  lupine: (g, r, w, h) => stems(g, r, w, h, 7, [84, 116, 66], (x, y) => {
    for (let k = 0; k < 17; k++) {
      const v = k / 16, half = 4 + v * 12;
      for (let j = 0; j < 4; j++) dab(g, rgb(mixc([196, 176, 250], [96, 70, 190], Math.min(1, v * 0.75 + r() * 0.35))), x + (r() - 0.5) * 2 * half, y + v * h * 0.42 + r() * 4, 6.4, 5, r());
    }
  }),
  paintbrush: (g, r, w, h) => stems(g, r, w, h, 9, [112, 118, 72], (x, y) => {
    for (let k = 0; k < 20; k++) { const a = (r() - 0.5) * 1.5, len = 14 + r() * 16, b = y + 26 + r() * 20; stroke(g, rgb(mixc([208, 48, 40], [255, 124, 92], r())), 5.5, [x, b, x + Math.sin(a) * len, b - Math.cos(a) * len * 1.5]); }
  }),
};

function fernFrond(g, r, w, h) {
  const dark = [44, 78, 34], light = [150, 188, 74];
  stroke(g, 'rgb(96,116,54)', 5, [w / 2, h, w / 2, h * 0.03]);
  for (let i = 0; i < 34; i++) {
    const v = i / 33, y = h * (0.94 - v * 0.9), len = w * 0.48 * Math.sin(Math.min(1, (1 - v) * 1.25 + 0.06) * Math.PI * 0.5) * (v < 0.12 ? 0.6 + v * 3.3 : 1);
    for (const s of [-1, 1]) {
      const n = Math.max(3, (len / 6) | 0);
      for (let k = 0; k < n; k++) {
        const f = k / n;
        dab(g, rgb(mixc(dark, light, Math.min(1, 0.2 + f * 0.5 + v * 0.25 + r() * 0.2))), w / 2 + s * len * f, y - len * f * 0.36, 5.5, 5.4 * (1 - f * 0.62), s * -0.36);
      }
    }
  }
}

// Bare winter brush.
function twigs(g, r, w, h) {
  const branch = (x, y, a, len, width, depth) => {
    const ex = x + Math.sin(a) * len, ey = y - Math.cos(a) * len;
    stroke(g, rgb(mixc([92, 54, 46], [176, 118, 98], r())), width, [x, y, ex, ey]);
    if (depth <= 0) return;
    for (let k = 0; k < 3; k++) branch(x + (ex - x) * (0.55 + k * 0.22), y + (ey - y) * (0.55 + k * 0.22), a + (r() - 0.5) * 1.5, len * (0.5 + r() * 0.2), Math.max(2.2, width * 0.72), depth - 1);
  };
  for (let i = 0; i < 9; i++) branch(w / 2 + (r() - 0.5) * 34, h, (i / 8 - 0.5) * 1.9, h * (0.3 + r() * 0.12), 5, 3);
}

// A wind-shaped drift seen from above, ragged at the edge.
function snowDrift(g, r, w, h) {
  for (let i = 0; i < 260; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 0.37;
    dab(g, rgb(mixc([222, 230, 246], [255, 255, 255], r())), w / 2 + Math.cos(a) * d * w, h / 2 + Math.sin(a) * d * h, 14 + r() * 26, 8 + r() * 14, (r() - 0.5) * 0.9);
  }
}

// Mottled, lichen-spotted stone that tiles. Near-white: tinted.
function stoneTexture() {
  const N = 128, px = new Uint8Array(N * N * 4), r = rngFrom(0x57a11);
  const grids = [4, 8, 16, 32].map((n) => ({ n, v: Float32Array.from({ length: n * n }, () => r()) }));
  const noise = ({ n, v }, x, y) => {
    const fx = (x / N) * n, fy = (y / N) * n, ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
    const at = (i, j) => v[((j + n) % n) * n + ((i + n) % n)];
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    return (at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx) * (1 - sy) + (at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx) * sy;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const f = noise(grids[0], x, y) * 0.4 + noise(grids[1], x, y) * 0.28 + noise(grids[2], x, y) * 0.2 + noise(grids[3], x, y) * 0.12;
    const crack = Math.abs(noise(grids[1], y, x) - 0.5) < 0.018 ? 0.66 : 1;
    const lichen = noise(grids[2], y, x) > 0.76 ? 1.14 : 1;
    const v = Math.min(255, (146 + f * 134) * crack * lichen), i = (y * N + x) * 4;
    px[i] = v; px[i + 1] = v * 0.985; px[i + 2] = v * (lichen > 1 ? 0.88 : 0.96); px[i + 3] = 255;
  }
  return toTexture(px, N, N, { repeat: true });
}

const PAINTERS = {
  leafClump: () => paint(256, 256, 11, leafClump),
  needleClump: () => paint(256, 256, 12, needleClump),
  firBough: () => paint(192, 256, 13, firBough(false)),
  firBoughSnow: () => paint(192, 256, 13, firBough(true)),
  firTree: () => paint(192, 384, 14, firTree(false)),
  firTreeSnow: () => paint(192, 384, 14, firTree(true)),
  roundTree: () => paint(256, 256, 15, roundTree),
  sage: () => paint(256, 256, 16, sage),
  tallGrass: () => paint(256, 256, 17, tallGrass),
  fern: () => paint(128, 256, 18, fernFrond),
  twigs: () => paint(256, 256, 19, twigs),
  snowDrift: () => paint(256, 256, 20, snowDrift),
  stone: stoneTexture,
  ...Object.fromEntries(Object.entries(FLOWERS).map(([k, fn], i) => [`flower_${k}`, () => paint(256, 256, 30 + i, fn)])),
};

/** Paints each texture the first time a stretch needs it, and frees them together. */
export function createSceneryTextures() {
  const made = new Map();
  return {
    get(name) {
      if (!made.has(name)) made.set(name, PAINTERS[name]());
      return made.get(name);
    },
    dispose() {
      for (const t of made.values()) t.dispose();
      made.clear();
    },
  };
}
