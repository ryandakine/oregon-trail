#!/usr/bin/env node
// Poses the hunted animals for the 2D game's picture sheets, using the game's
// own 3D module on the authored models, and writes one JSON file per sheet.
// scripts/blender/game_sheet.py then photographs each one:
//
//   node scripts/game-sheets.mjs /tmp/sheets
//   for s in deer doe buffalo rabbit; do
//     blender --background --python scripts/blender/game_sheet.py -- /tmp/sheets/$s.json public/assets/game/$s.webp
//   done

import fs from 'node:fs';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PUB = new URL('../public/', import.meta.url).href;
// The game's modules in Node: the importmap from index.html, everything under
// public/ as an ES module, and a canvas that paints nothing (no texture is used).
register('data:text/javascript,' + encodeURIComponent(`
  const PUB = ${JSON.stringify(PUB)};
  export async function resolve(s, c, next) {
    if (s === 'three') return { url: PUB + 'vendor/three/three.module.js', shortCircuit: true, format: 'module' };
    if (s.startsWith('three/addons/')) return { url: PUB + 'vendor/three/jsm/' + s.slice(13), shortCircuit: true, format: 'module' };
    return next(s, c);
  }
  export async function load(u, c, next) { return next(u, u.startsWith(PUB) ? { ...c, format: 'module' } : c); }
`));
const blank = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ addColorStop() {} })), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.self = globalThis;
globalThis.window = { matchMedia: () => ({ matches: false }), location: { search: '' }, addEventListener() {} };
globalThis.document = { createElement: () => ({ width: 1, height: 1, style: {}, getContext: blank }) };

const THREE = await import(PUB + 'vendor/three/three.module.js');
const { GLTFLoader } = await import(PUB + 'vendor/three/jsm/loaders/GLTFLoader.js');
const { createGame } = await import(PUB + 'three/game-animals.mjs');
const { CELL, SHEET, poses } = await import(PUB + 'lib/game-sprites.mjs');

const out = process.argv[2] || '/tmp/sheets';
fs.mkdirSync(out, { recursive: true });
const FILES = { deer: ['deer', 'deer'], doe: ['deer', 'deer'], buffalo: ['bison', 'buffalo'], rabbit: ['rabbit', 'rabbit'] };

for (const [sheet, [file, kind]] of Object.entries(FILES)) {
  const cell = CELL[sheet], game = createGame({ shadow: false, ink: false });
  const bytes = fs.readFileSync(fileURLToPath(PUB + `assets/models/${file}.glb`));
  const gltf = await new Promise((ok, no) => new GLTFLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '', ok, no));
  game.slot(kind).adoptModel(gltf.scene);
  const rest = { kind, doe: sheet === 'doe', gait: 52, state: 'in', dir: 1, face: 1, speed: 0, step: 0, graze: 0, fall: 0, sink: 0, reel: 0 };
  const animals = poses(kind).map((p, id) => ({ ...rest, ...p, id, u: id % SHEET.cols, d: Math.floor(id / SHEET.cols) }));
  // Every pose stands in the middle of its own cell of one wall of cells.
  const place = (u, d) => [(u + 0.5) * cell.w, (SHEET.rows - 1 - d) * cell.h + cell.under, 0];
  game.show({ now: 400, animals }, place, 0);
  game.group.updateMatrixWorld(true);
  const v = new THREE.Vector3(), meshes = [];
  game.group.traverse((m) => {
    if (!m.isSkinnedMesh) return;
    m.skeleton.update();
    const at = [], { position, color } = m.geometry.attributes;
    for (let i = 0; i < position.count; i++) { m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld); at.push(+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)); }
    meshes.push({ at, color: Array.from(color.array, (c) => +c.toFixed(4)), index: Array.from(m.geometry.index.array) });
  });
  fs.writeFileSync(`${out}/${sheet}.json`, JSON.stringify({ wide: SHEET.cols * cell.w, high: SHEET.rows * cell.h, ppm: cell.ppm, meshes }));
  console.log(`${sheet}: ${meshes.length} poses`);
}
