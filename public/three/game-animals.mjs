// The hunted animals in 3D: deer, bison and jackrabbit.
//
// One kit per kind holds the model: a skinned mesh whose bones are the model's
// named parts, so an animal is ONE draw call however many joints it has. The
// authored .glb files (scripts/blender/deer.py and its neighbours) come in
// through adoptModel(root); until they do, or if they never do, a stand-in built
// from plain shapes with the same part names is used by the same code.
//
// pose(animal, t) is a pure function of one animal in lib/hunt-field.mjs and the
// field's clock: nothing is remembered from the frame before.

import * as THREE from 'three';
import { toonRamp } from './textures.mjs';
import { createContactShadow, outlineMaterial } from './models.mjs';
import { KINDS, runShare } from '../lib/hunt-field.mjs';

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const ease = (v) => { const t = clamp(v); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const frac = (v) => v - Math.floor(v);

// Part -> the part it hangs from. A rabbit has no neck and no shins.
const LEGS = ['fl', 'fr', 'hl', 'hr'];
const FOUR = Object.fromEntries(LEGS.flatMap((l) => [[`leg_${l}`, 'body'], [`shin_${l}`, `leg_${l}`]]));
const PARTS = {
  deer: { body: null, neck: 'body', head: 'neck', antlers: 'head', tail: 'body', ...FOUR },
  buffalo: { body: null, neck: 'body', head: 'neck', tail: 'body', ...FOUR },
  rabbit: { body: null, head: 'body', ...Object.fromEntries(LEGS.map((l) => [`leg_${l}`, 'body'])) },
};

// How each kind carries itself. Angles are radians, positive lifts the nose.
// `on` is the share of a stride a foot is down, walking and running.
const MANNER = {
  deer: {
    on: [0.62, 0.36], lift: [0.10, 0.24], bounce: 0.17, rock: 0.13, crouch: 0.03,
    neck: { graze: -1.42, run: -0.38, hurt: -0.75 }, head: { graze: -0.30, run: 0.34 }, dip: -0.19,
    tail: -2.35, flank: 0.17, shade: [1.9, 0.9, 0.36],
  },
  buffalo: {
    on: [0.66, 0.42], lift: [0.10, 0.20], bounce: 0.10, rock: 0.10, crouch: 0.03,
    neck: { graze: -0.55, run: -0.12, hurt: -0.35 }, head: { graze: -0.12, run: 0.10 }, dip: -0.05,
    tail: -1.7, flank: 0.38, shade: [3.1, 1.6, 0.40],
  },
  rabbit: { hop: [0.11, 0.23], sit: 0.62, flank: 0.12, shade: [0.82, 0.44, 0.34] },
};
// When each foot comes down, in strides: a four-beat walk, then a bound.
const BEAT = { hl: [0, 0], hr: [0.5, 0.93], fl: [0.25, 0.46], fr: [0.75, 0.55] };

// ── Turning a model's named parts into one skinned mesh ──
const meshesOf = (o) => { const out = []; o.traverse((m) => { if (m.isMesh) out.push(m); }); return out; };

function kitFrom(root, kind) {
  const parts = PARTS[kind], names = Object.keys(parts);
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const joints = {}, data = { position: [], normal: [], color: [] }, skin = [], index = [];
  const sole = {};
  const v = new THREE.Vector3(), m4 = new THREE.Matrix4(), m3 = new THREE.Matrix3();
  const box = new THREE.Box3();
  names.forEach((name, bone) => {
    const node = root.getObjectByName(name);
    if (!node) throw new Error(`${kind} model is missing ${name}`);
    joints[name] = new THREE.Vector3().setFromMatrixPosition(m4.multiplyMatrices(toRoot, node.matrixWorld));
    // This part's own meshes: not those of a named part below it.
    const own = [];
    (function walk(o) {
      if (o !== node && names.includes(o.name)) return;
      if (o.isMesh) own.push(o);
      o.children.forEach(walk);
    })(node);
    if (!own.length) throw new Error(`${kind} model: ${name} is empty`);
    let low = Infinity, sum = 0, n = 0;
    for (const mesh of own) {
      const g = mesh.geometry, { position, normal, color } = g.attributes;
      if (!color || !normal || !g.index) throw new Error(`${kind} model: ${name} is not painted by vertex`);
      m4.multiplyMatrices(toRoot, mesh.matrixWorld);
      m3.getNormalMatrix(m4);
      const base = data.position.length / 3;
      for (const i of g.index.array) index.push(base + i);
      for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i).applyMatrix4(m4);
        box.expandByPoint(v);
        if (v.y < low) low = v.y;
        if (v.y < 0.03) { sum += v.x; n++; }
        data.position.push(v.x, v.y, v.z);
        v.fromBufferAttribute(normal, i).applyMatrix3(m3).normalize();
        data.normal.push(v.x, v.y, v.z);
        data.color.push(color.getX(i), color.getY(i), color.getZ(i));
        skin.push(bone, 0, 0, 0);
      }
    }
    const leg = name.slice(-2), foot = parts[`shin_${leg}`] ? `shin_${leg}` : `leg_${leg}`;
    if (name === foot) {
      if (!(Math.abs(low) < 0.03) || !n) throw new Error(`${kind} model: ${name} does not stand on the ground`);
      sole[leg] = [sum / n, 0];
    }
  });
  const size = box.getSize(v);
  if (Math.abs(size.x / KINDS[kind].long - 1) > 0.25) throw new Error(`${kind} model is ${size.x.toFixed(2)} m long, not ${KINDS[kind].long}`);

  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(index);
  for (const [k, list] of Object.entries(data)) geometry.setAttribute(k, new THREE.Float32BufferAttribute(list, 3));
  geometry.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(skin, 4));
  const weight = new Uint8Array(skin.length);
  for (let i = 0; i < weight.length; i += 4) weight[i] = 255;
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4, true));

  // Each leg in the plane it swings in: hip, knee, sole.
  const legs = LEGS.map((l) => {
    const hip = joints[`leg_${l}`], knee = joints[`shin_${l}`];
    if (!knee) return { l, hip };
    const a = [knee.x - hip.x, knee.y - hip.y], b = [sole[l][0] - knee.x, -knee.y];
    return { l, hip, foot: sole[l][0], a: Math.atan2(a[1], a[0]), b: Math.atan2(b[1], b[0]), l1: Math.hypot(...a), l2: Math.hypot(...b), knee: l[0] === 'f' ? 1 : -1 };
  });
  return { geometry, joints, legs, names };
}

// ── One animal ──
let _coat = null;
const coat = () => (_coat ||= new THREE.MeshToonMaterial({ color: 0xffffff, vertexColors: true, gradientMap: toonRamp() }));
const BOUNDS = new THREE.Sphere(new THREE.Vector3(0, 0.8, 0), 2.6); // any pose of any kind, lying down included

function createRig(kind, kit, { shadow, ink }) {
  const how = MANNER[kind], is = KINDS[kind];
  const group = new THREE.Group(); // stands on the ground, turned the way it faces
  const roll = new THREE.Group();  // rolls over when it drops
  group.add(roll);
  const blob = createContactShadow(...how.shade);
  blob.position.y = 0.05;
  group.add(blob);
  let mesh = null, hull = null, bones = {}, now = kit, inked = ink;

  function dress(next) {
    if (mesh) { roll.remove(mesh, bones.body); mesh.skeleton.dispose(); }
    now = next;
    bones = {};
    for (const name of now.names) {
      const b = bones[name] = new THREE.Bone();
      const up = PARTS[kind][name];
      b.position.copy(now.joints[name]);
      if (up) { b.position.sub(now.joints[up]); bones[up].add(b); }
      b.userData.rest = b.position.clone();
    }
    mesh = new THREE.SkinnedMesh(now.geometry, coat());
    mesh.name = `game:${kind}`;
    roll.add(bones.body, mesh);
    group.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(now.names.map((n) => bones[n])));
    mesh.boundingSphere = BOUNDS.clone();
    mesh.receiveShadow = true;
    hull = null;
    setLook({ shadow, ink: inked });
  }

  // High tier: a real shadow and an ink line. Low tier: a dark patch on the grass.
  function setLook(look) {
    shadow = look.shadow; inked = look.ink;
    mesh.castShadow = shadow;
    blob.visible = !shadow;
    if (inked && !hull) {
      hull = new THREE.SkinnedMesh(now.geometry, outlineMaterial(is.long * 0.012, true));
      hull.name = 'ink';
      hull.bind(mesh.skeleton, mesh.bindMatrix);
      hull.boundingSphere = BOUNDS.clone();
      mesh.add(hull);
    }
    if (hull) hull.visible = inked;
  }

  // Bend a leg so its sole lands at (x, y), side on, given where its hip is now.
  function reach(leg, hx, hy, x, y, pitch) {
    let dx = x - hx, dy = y - hy;
    const len = clamp(Math.hypot(dx, dy), Math.abs(leg.l1 - leg.l2) + 0.02, (leg.l1 + leg.l2) * 0.9995);
    const at = Math.atan2(dy, dx);
    const open = Math.acos(clamp((leg.l1 ** 2 + len ** 2 - leg.l2 ** 2) / (2 * leg.l1 * len), -1, 1));
    const up = at + leg.knee * open;
    dx = Math.cos(at) * len - Math.cos(up) * leg.l1; dy = Math.sin(at) * len - Math.sin(up) * leg.l1;
    const upTurn = up - leg.a;
    bones[`leg_${leg.l}`].rotation.z = upTurn - pitch;
    bones[`shin_${leg.l}`].rotation.z = Math.atan2(dy, dx) - leg.b - upTurn;
  }

  // Tip the body about a point of it, `rise` metres up.
  function seatBody(cx, cy, pitch, rise) {
    const c = Math.cos(pitch), s = Math.sin(pitch);
    bones.body.rotation.z = pitch;
    bones.body.position.set(cx - (cx * c - cy * s), cy - (cx * s + cy * c) + rise, 0);
    return (x, y) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c + rise];
  }

  function poseFourLegs(a, t, fall) {
    const run = runShare(kind, a.speed), go = clamp(a.speed / 0.45), p = a.step;
    const graze = a.graze * (1 - go), reel = a.reel;
    const buckle = ease(fall / 0.5);
    const bound = run * go;
    const pitch = bound * how.rock * Math.sin(2 * Math.PI * (p - 0.1)) + graze * how.dip - reel * 0.10 - buckle * 0.12 * (1 - ease(fall));
    const rise = bound * how.bounce * (0.5 + 0.5 * Math.cos(2 * Math.PI * (p - 0.45))) - how.crouch * go
      - buckle * is.tall * 0.16 + (1 - go) * 0.004 * Math.sin(t * 2.2 + a.id);
    const hip = now.joints.leg_hl, shoulder = now.joints.leg_fl;
    // It grazes by letting its front end down; everything else is about the middle.
    const at = seatBody(lerp((hip.x + shoulder.x) / 2, hip.x, graze), hip.y, pitch, rise);
    for (const leg of now.legs) {
      const on = lerp(...how.on, run), stride = lerp(...is.stride, run);
      const sweep = Math.min(stride * on, (leg.l1 + leg.l2) * 0.85) * go;
      const q = frac(p + lerp(...BEAT[leg.l], run));
      const f = q < on ? 0.5 - q / on : -0.5 + ease((q - on) / (1 - on));
      const up = q < on ? 0 : lerp(...how.lift, run) * go * Math.sin((Math.PI * (q - on)) / (1 - on));
      const [hx, hy] = at(leg.hip.x, leg.hip.y);
      const wide = reel * 0.05 * Math.sin(t * 9 + leg.hip.x * 7 + leg.hip.z * 20);
      // Lying down, the legs fold a little instead of standing stiff.
      const x = lerp(leg.foot + f * sweep + wide, leg.foot + (leg.l[0] === 'f' ? 0.22 : 0.16) * leg.l1, buckle);
      reach(leg, hx, hy, x, lerp(up, leg.l1 * 0.42, buckle), pitch);
    }
    const look = (1 - go) * (1 - a.graze) * (1 - fall);
    const { neck, head, tail } = bones;
    neck.rotation.z = graze * how.neck.graze + bound * how.neck.run + reel * how.neck.hurt - pitch * 0.7 * (1 - graze) - ease(fall) * 0.35;
    neck.rotation.y = look * 0.45 * Math.sin(t * 0.8 + a.id * 1.7);
    head.rotation.z = graze * (how.head.graze + 0.06 * Math.sin(t * 6 + a.id)) + bound * how.head.run;
    tail.rotation.z = how.tail * Math.max(bound, reel * 0.4) * (1 - fall);
    tail.rotation.x = (1 - bound) * (1 - fall) * 0.35 * Math.max(0, Math.sin(t * 1.3 + a.id)) * Math.sin(t * 11);
  }

  function poseRabbit(a, t, fall) {
    const run = runShare(kind, a.speed), go = clamp(a.speed / 0.35);
    const p = frac(a.step), air = p < 0.62 ? Math.sin((Math.PI * p) / 0.62) : 0;
    const swing = p < 0.62 ? Math.cos((Math.PI * p) / 0.62) : -Math.cos((Math.PI * (p - 0.62)) / 0.38); // 1 taking off, -1 landing
    const sit = how.sit * (1 - go) * (1 - a.graze) * (1 - fall);
    const pitch = go * swing * lerp(0.20, 0.30, run) + sit - a.graze * (1 - go) * 0.12;
    const hip = now.joints.leg_hl;
    seatBody(hip.x, hip.y, pitch, go * air * lerp(...how.hop, run));
    const back = go * (swing * -0.75 - 0.15) * (0.6 + 0.4 * run);
    for (const l of ['hl', 'hr']) bones[`leg_${l}`].rotation.z = -pitch + back * (swing > 0 ? 1 : 0.55);
    for (const l of ['fl', 'fr']) bones[`leg_${l}`].rotation.z = -pitch * (1 - go) * 0.35 + go * (-swing * 0.7) + (l === 'fl' ? 0.08 : -0.02);
    bones.head.rotation.z = -pitch * 0.55 - a.graze * (1 - go) * (0.62 + 0.05 * Math.sin(t * 8 + a.id)) - fall * 0.3;
    bones.head.rotation.y = (1 - go) * (1 - a.graze) * (1 - fall) * 0.5 * Math.sin(t * 1.1 + a.id * 1.7);
  }

  /** Stand it as the field has it. The caller places `group` and turns it. */
  function pose(a, t) {
    const fall = clamp(a.fall);
    if (bones.antlers) bones.antlers.scale.setScalar(a.doe ? 1e-3 : 1);
    if (kind === 'rabbit') poseRabbit(a, t, fall); else poseFourLegs(a, t, fall);
    // Over on its side, feet to the hunter, resting on its flank.
    const over = ease((fall - 0.2) / 0.8), side = a.dir >= 0 ? -1 : 1;
    const turn = over * 1.5 + a.reel * 0.10 * Math.sin(t * 7);
    roll.rotation.x = side * turn;
    roll.position.set(0, how.flank * Math.sin(over * 1.5) - a.sink * (how.flank * 2.4), -side * over * is.tall * 0.3);
    blob.material.opacity = how.shade[2] * (1 - a.sink);
    blob.scale.y = 1 + over * 0.5;
  }

  dress(kit);
  return { group, kind, dress, setLook, pose, dispose() { mesh.skeleton.dispose(); blob.geometry.dispose(); blob.material.dispose(); } };
}

// ── Stand-ins ── plain shapes under the same names, for when no file came.
function standIn(kind) {
  const nodes = {};
  const root = new THREE.Group();
  const add = (name, up, x, y, z = 0) => {
    const n = nodes[name] = new THREE.Group();
    n.name = name;
    n.userData.at = [x, y, z];
    const [px, py, pz] = up ? nodes[up].userData.at : [0, 0, 0];
    n.position.set(x - px, y - py, z - pz);
    (up ? nodes[up] : root).add(n);
  };
  // A rounded shape between two points of the whole animal, hung on one part.
  const bar = (name, from, to, r0, r1, color, seg = 7) => {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to), d = b.clone().sub(a);
    const g = r0 === r1 ? new THREE.CapsuleGeometry(r0, d.length(), 3, seg) : new THREE.CylinderGeometry(r1, r0, d.length(), seg);
    const c = new THREE.Color(color), n = g.attributes.position.count;
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n * 3 }, (_, i) => c.toArray()[i % 3]), 3));
    if (!g.index) g.setIndex(Array.from({ length: n }, (_, i) => i));
    const m = new THREE.Mesh(g);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    m.position.copy(a).add(b).multiplyScalar(0.5).sub(new THREE.Vector3(...nodes[name].userData.at));
    nodes[name].add(m);
  };
  if (kind === 'rabbit') {
    const fur = 0xa8845c;
    add('body', null, 0, 0); add('head', 'body', 0.27, 0.40);
    bar('body', [-0.18, 0.25, 0], [0.12, 0.26, 0], 0.14, 0.14, fur, 9);
    bar('body', [-0.34, 0.29, 0], [-0.32, 0.29, 0], 0.07, 0.07, 0xf4efe4);
    bar('body', [0.12, 0.27, 0], [0.32, 0.43, 0], 0.10, 0.06, fur);
    bar('head', [0.33, 0.44, 0], [0.42, 0.42, 0], 0.075, 0.075, fur);
    for (const s of [-1, 1]) bar('head', [0.31, 0.50, s * 0.04], [0.23, 0.86, s * 0.09], 0.045, 0.02, 0x7e5e42, 5);
    for (const l of LEGS) {
      const s = l[1] === 'l' ? -1 : 1, x = l[0] === 'f' ? 0.20 : -0.20, z = s * (l[0] === 'f' ? 0.055 : 0.12);
      add(`leg_${l}`, 'body', x, 0.22, z);
      bar(`leg_${l}`, [x, 0.24, z], [x + 0.04, 0, z], 0.05, 0.035, fur, 6);
    }
    nodes.body.scale.setScalar(0.86); // as in rabbit.py
    return root;
  }
  const deer = kind === 'deer';
  const c = deer ? { body: 0x9c6b3f, front: 0x9c6b3f, leg: 0x7d5230, pale: 0xf5f0e8, horn: 0xc8a870 } : { body: 0x6b4828, front: 0x43301f, leg: 0x3a281b, pale: 0x3a281b, horn: 0xcdbd9a };
  add('body', null, 0, 0);
  if (deer) {
    add('neck', 'body', 0.44, 1.00); add('head', 'neck', 0.66, 1.36); add('antlers', 'head', 0.68, 1.46); add('tail', 'body', -0.58, 0.98);
    bar('body', [-0.36, 0.88, 0], [0.30, 0.88, 0], 0.20, 0.20, c.body, 9);
    bar('neck', [0.38, 0.92, 0], [0.66, 1.36, 0], 0.12, 0.08, c.body);
    bar('head', [0.70, 1.39, 0], [0.86, 1.33, 0], 0.07, 0.07, c.body);
    for (const s of [-1, 1]) {
      bar('head', [0.65, 1.46, s * 0.06], [0.61, 1.56, s * 0.24], 0.045, 0.01, 0x6b4020, 5);
      bar('antlers', [0.68, 1.46, s * 0.04], [0.63, 1.76, s * 0.22], 0.025, 0.02, c.horn, 5);
      bar('antlers', [0.63, 1.76, s * 0.22], [0.80, 1.92, s * 0.20], 0.02, 0.006, c.horn, 5);
    }
    bar('tail', [-0.60, 0.98, 0], [-0.67, 0.78, 0], 0.055, 0.02, c.pale, 6);
  } else {
    add('neck', 'body', 0.72, 1.18); add('head', 'neck', 1.04, 1.08); add('tail', 'body', -1.13, 1.22);
    bar('body', [-0.75, 1.08, 0], [0.10, 1.10, 0], 0.37, 0.37, c.body, 10);
    bar('body', [0.28, 1.02, 0], [0.32, 1.44, 0], 0.46, 0.46, c.front, 10);
    bar('neck', [0.80, 1.12, 0], [1.00, 1.04, 0], 0.30, 0.30, c.front, 9);
    bar('head', [1.14, 1.06, 0], [1.38, 0.68, 0], 0.17, 0.17, c.front, 8);
    for (const s of [-1, 1]) bar('head', [1.14, 1.20, s * 0.18], [1.14, 1.46, s * 0.38], 0.07, 0.01, c.horn, 6);
    bar('tail', [-1.15, 1.20, 0], [-1.25, 0.60, 0], 0.035, 0.05, c.front, 5);
  }
  const r = deer ? 0.05 : 0.10, up = deer ? [0.30, 0.80, 0.42] : [0.56, 0.92, 0.46], hind = deer ? [-0.36, 0.84, -0.50, 0.44, -0.45] : [-0.78, 0.96, -0.95, 0.48, -0.88];
  for (const l of LEGS) {
    const s = (l[1] === 'l' ? -1 : 1) * (deer ? 0.10 : 0.21);
    const [hx, hy, kx, ky, fx] = l[0] === 'f' ? [up[0], up[1], up[0] + 0.01, up[2], up[0]] : hind;
    add(`leg_${l}`, 'body', hx, hy, s); add(`shin_${l}`, `leg_${l}`, kx, ky, s);
    bar(`leg_${l}`, [hx, hy + 0.05, s], [kx, ky, s], r * 1.6, r, l[0] === 'f' ? c.front : c.body);
    bar(`shin_${l}`, [kx, ky, s], [fx, 0, s], r * 0.95, r * 0.8, c.leg);
  }
  return root;
}

// ── The meadow's animals ──
export function createGame({ shadow = true, ink = true } = {}) {
  const kits = {}, models = {};
  const rigs = new Map(); // herd id -> rig, only while a hunt is on
  const look = { shadow, ink };
  const kitOf = (kind) => (kits[kind] ||= kitFrom(standIn(kind), kind));
  const group = new THREE.Group();
  group.name = 'game';

  return {
    group,
    /** The adopting end of one kind, for the loader. Throws and changes nothing
     *  when the file is not the model we expect. */
    slot: (kind) => ({
      adoptModel(root) {
        const kit = kitFrom(root, kind), old = kits[kind];
        kits[kind] = kit;
        models[kind] = 'glb';
        for (const rig of rigs.values()) if (rig.kind === kind) rig.dress(kit);
        old?.geometry.dispose();
      },
    }),
    get models() { return { deer: 'procedural', buffalo: 'procedural', rabbit: 'procedural', ...models }; },
    /** Draw a field: `place(u, d)` gives world [x, y, z], `heading` is the world
     *  angle of an animal that faces the hunter's right. */
    show(field, place, heading) {
      const t = field.now / 1000;
      for (const a of field.animals) {
        const here = a.state === 'in' || a.state === 'down';
        let rig = rigs.get(a.id);
        if (!rig && here) { rig = createRig(a.kind, kitOf(a.kind), look); rigs.set(a.id, rig); group.add(rig.group); }
        if (!rig) continue;
        rig.group.visible = here;
        if (!here) continue;
        rig.group.position.set(...place(a.u, a.d));
        // Side on when it moves; at rest, quartered a little to or from the lens.
        const rest = (1 - clamp(a.speed / 0.5)) * (1 - a.fall) * ((a.gait % 5) - 2) * 0.17;
        rig.group.rotation.y = heading - ((1 - a.face) / 2) * Math.PI + rest;
        rig.pose(a, t);
      }
    },
    setLook(next) { Object.assign(look, next); for (const r of rigs.values()) r.setLook(look); },
    clear() { for (const r of rigs.values()) { group.remove(r.group); r.dispose(); } rigs.clear(); },
  };
}
