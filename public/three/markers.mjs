// Trailside grave for the DEATH scene: a headstone or a wooden cross carrying
// the name, on a small rise with a fresh-turned plot in front.
//
// All jitter is seeded from the grave name via a fast integer hash so the
// same name renders identically across frames — no Math.random().
//
// The marker faces local +Z; the integrator turns it toward the camera.

import * as THREE from 'three';
import { toonRamp } from './textures.mjs';

const C = {
  woodDark: 0x5a3a20,
  wood: 0x8b5a2d,
  stone: 0xb4b2a8,
  dirt: 0x6b4a2c,
  dirtDark: 0x4a321f,
  pebble: 0x8a887e,
  grass: 0x6a7a3c,
  flower: 0xf2ead2,
  stem: 0x55672f,
  posy: 0xc9563f,
};

// The top of the rise the marker stands on.
export const RISE = 0.34;

function toon(color, opts = {}) {
  return new THREE.MeshToonMaterial({ color, gradientMap: toonRamp(), ...opts });
}

// Fast deterministic hash → float in [0, 1). No Math.random().
function hash(str, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (Math.imul(h, 16777619)) >>> 0;
  }
  return (h >>> 0) / 4294967296;
}
function seeded(name) {
  let idx = 0;
  return () => hash(name, idx++);
}

function wrap(g, text, width) {
  const lines = [''];
  for (const word of text.split(' ')) {
    const next = lines[lines.length - 1] ? `${lines[lines.length - 1]} ${word}` : word;
    if (g.measureText(next).width > width && lines[lines.length - 1]) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  return lines;
}

// The carved face: name large, then date and cause when the stone has room.
function inscription({ name, date, cause }, { w, h, ink, ground, cross }) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = Math.round(512 * h / w);
  const g = canvas.getContext('2d');
  g.fillStyle = ground;
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = ink;
  const write = (text, y, size, weight = 'bold') => {
    g.font = `${weight} ${size}px Georgia, serif`;
    g.fillText(text, 256, y, 468);
  };
  const lines = [];
  if (date) lines.push([date, 46]);
  if (cause) {
    g.font = 'bold 44px Georgia, serif';
    const wrapped = wrap(g, `Died of ${cause}`, 450);
    lines.push(...wrapped.slice(0, 2).map((t, i) => [wrapped.length > 2 && i === 1 ? `${t}…` : t, 44]));
  }
  // Centre the block on the face.
  const height = 104 + lines.length * 56;
  let y = Math.max(8, (canvas.height - height) / 2) + 46;
  write(name, y, Math.min(96, Math.max(54, Math.floor(820 / Math.max(5, name.length)))));
  if (!cross) g.fillRect(150, y + 56, 212, 5);
  y += 100;
  for (const [text, size] of lines) { write(text, y, size); y += 56; }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

// A carved face stays legible in the grave's flat overcast light: part of the
// picture is emitted, so it never drops into the darkest toon band.
function faceMaterial(map) {
  return toon(0xffffff, { map, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.28 });
}

// One geometry from several placed ones: draw calls are the phone budget.
function merge(parts) {
  const flat = parts.map(([geo, x = 0, y = 0, z = 0, color]) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.translate(x, y, z);
    if (color !== undefined) {
      const c = new THREE.Color(color);
      const n = g.attributes.position.count;
      g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => [c.r, c.g, c.b][i % 3]), 3));
    }
    return g;
  });
  const out = new THREE.BufferGeometry();
  for (const [key, size] of [['position', 3], ['normal', 3], ['uv', 2], ['color', 3]]) {
    if (!flat.every((g) => g.attributes[key])) continue;
    const all = new Float32Array(flat.reduce((n, g) => n + g.attributes[key].array.length, 0));
    let off = 0;
    for (const g of flat) { all.set(g.attributes[key].array, off); off += g.attributes[key].array.length; }
    out.setAttribute(key, new THREE.BufferAttribute(all, size));
  }
  return out;
}

function add(group, geo, mat, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

// ── Variant: rounded headstone ──
function makeHeadstone(text) {
  const marker = new THREE.Group();
  const w = 0.98, h = 1.2, d = 0.18, r = w / 2;
  const shape = new THREE.Shape();
  shape.moveTo(-r, 0);
  shape.lineTo(r, 0);
  shape.lineTo(r, h - r * 0.7);
  shape.absellipse(0, h - r * 0.7, r, r * 0.7, 0, Math.PI, false);
  shape.lineTo(-r, 0);
  add(marker, merge([
    [new THREE.ExtrudeGeometry(shape, { depth: d, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 1, curveSegments: 14 }), 0, 0, -d / 2],
    [new THREE.BoxGeometry(w + 0.22, 0.14, d + 0.2), 0, 0.05, 0],
  ]), toon(C.stone));
  const faceW = w - 0.1, faceH = h - 0.34;
  const map = inscription(text, { w: faceW, h: faceH, ink: '#26241f', ground: '#b4b2a8' });
  add(marker, new THREE.PlaneGeometry(faceW, faceH), faceMaterial(map), 0, faceH / 2 + 0.06, d / 2 + 0.035).castShadow = false;
  return marker;
}

// ── Variant: wooden cross with a name board ──
function makeCross(text) {
  const marker = new THREE.Group();
  const w = 1.08, h = 0.76;
  add(marker, merge([
    [new THREE.BoxGeometry(0.15, 1.5, 0.12), 0, 0.75, -0.08, C.woodDark],
    [new THREE.BoxGeometry(0.86, 0.14, 0.12), 0, 1.27, -0.08, C.woodDark],
    [new THREE.BoxGeometry(w + 0.07, h + 0.07, 0.07), 0, 0.68, 0, C.wood],
  ]), toon(0xffffff, { vertexColors: true }));
  const map = inscription(text, { w, h, ink: '#2a1808', ground: '#c99d63', cross: true });
  add(marker, new THREE.PlaneGeometry(w, h), faceMaterial(map), 0, 0.68, 0.041).castShadow = false;
  return marker;
}

// The rise, the fresh earth, stones, wildflowers and tufts around the grave.
function makePlot(name) {
  const plot = new THREE.Group();
  const s = seeded(`${name}_plot`);
  const dome = (rx, ry, rz, color, x, y, z) => {
    const geo = new THREE.SphereGeometry(1, 20, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    geo.scale(rx, ry, rz);
    geo.computeVertexNormals();
    return [geo, x, y, z, color];
  };
  add(plot, merge([
    dome(2.5, RISE, 2.1, C.grass, 0, -0.01, 0.1),
    dome(0.62, 0.17, 1.0, C.dirt, 0, RISE - 0.08, 0.92),
  ]), toon(0xffffff, { vertexColors: true })).castShadow = false;

  // Tufts are one instanced mesh; pebbles, flowers and the posy share another,
  // told apart by instance colour.
  const scatter = (count, geo, color, place) => {
    const mesh = new THREE.InstancedMesh(geo, toon(color), count);
    const o = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      place(o, i);
      o.updateMatrix();
      mesh.setMatrixAt(i, o.matrix);
    }
    mesh.receiveShadow = true;
    plot.add(mesh);
    return mesh;
  };
  const riseAt = (x, z) => RISE * Math.sqrt(Math.max(0, 1 - (x / 2.5) ** 2 - ((z - 0.1) / 2.1) ** 2));
  const ring = (o, min, max) => {
    const a = s() * Math.PI * 2, d = min + s() * (max - min);
    const x = Math.cos(a) * d, z = Math.sin(a) * d * 0.9;
    // Keep the ground between the camera and the carved face open.
    const front = z > 0.2 && Math.abs(x) < 0.9;
    const px = front ? x + (x < 0 ? -1 : 1) : x;
    o.position.set(px, riseAt(px, z), z);
  };
  const PEBBLES = 22, FLOWERS = 34, POSY = 5;
  const tint = new THREE.Color();
  const bits = scatter(PEBBLES + FLOWERS + POSY, new THREE.OctahedronGeometry(0.06, 0), 0xffffff, (o, i) => {
    o.rotation.set(0, 0, 0);
    if (i < PEBBLES) { // ringing the fresh earth
      const a = (i / PEBBLES) * Math.PI * 2;
      const x = Math.cos(a) * 0.72 + (s() - 0.5) * 0.1, z = 0.92 + Math.sin(a) * 1.12;
      o.position.set(x, riseAt(x, z) + 0.03, z);
      o.rotation.set(s() * 3, s() * 3, 0);
      o.scale.setScalar(0.8 + s());
    } else if (i < PEBBLES + FLOWERS) {
      ring(o, 0.7, 2.6);
      o.position.y += 0.16;
      o.scale.setScalar(0.55 + s() * 0.45);
    } else { // a posy laid on the plot
      o.position.set((s() - 0.5) * 0.3, RISE + 0.12, 0.55 + (s() - 0.5) * 0.3);
      o.scale.setScalar(1);
    }
  });
  for (let i = 0; i < bits.count; i++) {
    bits.setColorAt(i, tint.set(i < PEBBLES ? C.pebble : i < PEBBLES + FLOWERS ? C.flower : C.posy));
  }
  scatter(420, new THREE.ConeGeometry(0.035, 0.26, 3), C.stem, (o) => {
    ring(o, 0.75, 6.5);
    o.position.y += 0.08;
    o.rotation.set((s() - 0.5) * 0.7, s() * 6, (s() - 0.5) * 0.7);
    o.scale.setScalar(0.5 + s() * 0.9);
  });
  return plot;
}

const VARIANTS = ['headstone', 'cross'];

// ── Public API ──

/**
 * createTombstone({ name, date, cause, variant })
 *
 * Returns { group, subject, dispose() }. `subject` is the marker itself, used to
 * frame it; `group.userData` carries the words it was cut with. `date` and
 * `cause` are display strings and may be empty.
 */
export function createTombstone({ name = 'Unknown', date = '', cause = '', variant } = {}) {
  const v = variant || VARIANTS[Math.floor(hash(name, 99) * VARIANTS.length)];
  const group = new THREE.Group();
  group.name = 'gravemarker';
  group.userData = { name, date, cause, variant: v };

  const subject = (v === 'cross' ? makeCross : makeHeadstone)({ name, date, cause });
  subject.name = 'subject';
  subject.position.y = RISE - 0.04;
  subject.rotation.z = (hash(name, 3) - 0.5) * 0.07; // settled a little
  group.add(subject, makePlot(name));

  function dispose() {
    group.traverse((o) => {
      o.geometry?.dispose();
      o.material?.map?.dispose();
      o.material?.dispose();
      if (o.isInstancedMesh) o.dispose(); // frees the per-instance buffers
    });
  }

  return { group, subject, dispose };
}
