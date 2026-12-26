// Procedural hero models: covered wagon, oxen, pioneers (M1).
//
// Translates the 2D vocabulary of public/lib/draw.mjs (drawWagon/drawOx/
// drawPioneer) into lit, shadowed 3D. Per THREEJS_REBUILD_PLAN DEC-A these are
// the procedural baseline. Each rig also has adoptModel(root), which swaps in an
// authored .glb (scripts/blender/*.py) behind the same contract; the procedural
// parts stay on screen whenever that file is missing or not what we expect.
//
// Animation model (§3.1): everything animates IN PLACE — wheel spin and gait
// phase advance from distance traveled (speed * dt), never from wall-clock, so
// freezeAt-style determinism holds: pose(phase) is a pure function.

import * as THREE from 'three';
import { toHex } from '../lib/palette.mjs';
import { toonRamp, oxHideMaps, homespunMaps } from './textures.mjs';

// PALETTE anchors from public/lib/palette.mjs (shared with 2D).
const C = {
  wood: toHex('wood'), woodLight: toHex('woodLight'), woodDark: toHex('woodDark'),
  canvas: toHex('canvas'), iron: 0x2b2620, rut: toHex('rut'),
  oxBrown: toHex('oxBrown'), oxCream: toHex('oxCream'), oxDark: toHex('oxDark'),
  skin: toHex('skin'), shirt: toHex('shirt'), vest: toHex('vest'), trousers: toHex('trousers'),
  hatFelt: toHex('hatFelt'), bonnet: toHex('bonnet'), dressBlue: toHex('dressBlue'),
  lanternGlow: 0xffaa22,
  ironGlint: 0x40280c, // warm bounce baked into wheel tyres so bloom has a daytime target
  outline: 0x3a2a1a,   // warm-dark ink; pure black would punch a hole in the palette
};

// Lantern emissive endpoints (§A7). Day is a dull unlit-glass warmth; night is
// well above the bloom threshold. setLantern(level) blends between them, so the
// integrator can drive it straight off the sky's dusk keyframes.
const LANTERN_DAY = 0.35;
const LANTERN_NIGHT = 3.4;

// Toon (§A3): 3-4 hard bands off the one shared ramp read as deliberate style;
// smooth PBR falloff on primitive geometry reads as unfinished plastic.
// Deliberate: no normalMap on any toon material — perturbing the normal at a
// band boundary shreds the hard terminator into sawtooth (verified by
// screenshot on the bonnet). Albedo maps carry all surface detail.
function toon(color, opts = {}) {
  return new THREE.MeshToonMaterial({ color, gradientMap: toonRamp(), ...opts });
}

// Fresnel rim light (§5a #5): view-angle emissive rim so hero silhouettes pop
// off the terrain. Patches the emissive chunk — works on Standard + Lambert.
function addRim(mat, color = [0.5, 0.6, 0.8], strength = 0.12) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      totalEmissiveRadiance += vec3(${color[0]}, ${color[1]}, ${color[2]}) * ${strength.toFixed(3)} *
        pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);`,
    );
  };
  return mat;
}

// Baked contact shadow (§5a #2): a soft dark radial decal under each
// ground-contact object — the cheap AO stand-in that grounds wagon wheels and
// hooves without SSAO (which is off the no-pmndrs build).
let _contactTex = null;
function contactShadowTexture() {
  if (_contactTex) return _contactTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 64);
  // alphaMap reads the green channel, not alpha: fade to black, not to clear,
  // or the decal is a hard-edged disc.
  g.addColorStop(0, '#fff');
  g.addColorStop(0.55, '#777');
  g.addColorStop(1, '#000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  _contactTex = new THREE.CanvasTexture(c);
  return _contactTex;
}

export function createContactShadow(width, length, peak = 0.42) {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, length),
    new THREE.MeshBasicMaterial({
      color: 0x141008, // warm near-black, not pure black
      transparent: true,
      opacity: peak,
      alphaMap: contactShadowTexture(),
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.renderOrder = 1; // above terrain
  return mesh;
}

function shadowed(mesh) {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// Inverted-hull outline (§A10): a BackSide twin of the same geometry pushed out
// along the vertex normal. Added as a CHILD so it inherits every animated
// transform for free. Silhouette masses only — thin details (spokes, horns,
// eyes) are thinner than the hull width and would be swallowed by it.
// The hull is unlit, so a fixed color would stay the same brightness at
// midnight as at noon — cold grey rings around firelit wheels. Scaling it by
// the scene's own light uniforms keeps the ink dark at night and warm at dusk
// with nothing for the integrator to wire up.
const OUTLINE_WIDTH = 0.035;
const _outlineMats = new Map(); // width → material
function outlineMaterial(width) {
  if (_outlineMats.has(width)) return _outlineMats.get(width);
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.lights,
      { uWidth: { value: width }, uColor: { value: new THREE.Color(C.outline) } },
    ]),
    vertexShader: `
      uniform float uWidth;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix *
          vec4(position + normalize(normal) * uWidth, 1.0);
      }`,
    fragmentShader: `
      #include <common>
      #include <lights_pars_begin>
      uniform vec3 uColor;
      void main() {
        vec3 lit = ambientLightColor;
        #if NUM_HEMI_LIGHTS > 0
          lit += hemisphereLights[0].skyColor * 0.6 + hemisphereLights[0].groundColor * 0.4;
        #endif
        #if NUM_DIR_LIGHTS > 0
          lit += directionalLights[0].color * 0.35;
        #endif
        #if NUM_POINT_LIGHTS > 0
          lit += pointLights[0].color * 0.04;
        #endif
        gl_FragColor = vec4(uColor * clamp(lit, vec3(0.25), vec3(1.5)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    lights: true,
  });
  _outlineMats.set(width, mat);
  return mat;
}

// Marks a mesh as inkable and, when `on`, gives it its hull. A mesh marked with
// the ink off gets its hull later, the first time setOutline(true) asks.
function outlined(mesh, on = true, width = OUTLINE_WIDTH) {
  mesh.userData.ink = width;
  if (on && !mesh.userData.hull) {
    const hull = new THREE.Mesh(mesh.geometry, outlineMaterial(width));
    hull.name = 'ink';
    mesh.userData.hull = hull;
    mesh.add(hull);
  }
  return mesh;
}

// Run-time ink switch: the low tier drops the hulls without a reload.
function setInk(root, on) {
  const meshes = [];
  root.traverse((o) => { if (o.userData.ink) meshes.push(o); });
  for (const m of meshes) {
    outlined(m, on, m.userData.ink);
    if (m.userData.hull) m.userData.hull.visible = on;
  }
}

// ── Spoked wheel: iron tyre + hub + spokes, ironwork dark, wood spokes ──
// The tyre carries a warm emissive floor and the hub a small brass cap (§A7):
// the only surfaces on the wagon bright enough to give the bloom pass work
// before dusk, without reading as neon.
function makeWheel(radius, outline = true) {
  const g = new THREE.Group();
  const rim = outlined(shadowed(new THREE.Mesh(
    new THREE.TorusGeometry(radius, radius * 0.09, 8, 24),
    toon(C.iron, { emissive: C.ironGlint, emissiveIntensity: 0.9 }),
  )), outline);
  g.add(rim);
  const hub = outlined(shadowed(new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.16, radius * 0.16, radius * 0.22, 10), toon(C.woodDark),
  )), outline);
  hub.rotation.x = Math.PI / 2;
  g.add(hub);
  const capMat = toon(0xd9b26a, { emissive: 0xffcf7a, emissiveIntensity: 1.4 });
  const capGeo = new THREE.SphereGeometry(radius * 0.06, 8, 6);
  for (const s of [-1, 1]) {
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.z = s * radius * 0.13; // clear of the hub barrel, or it is buried
    g.add(cap);
  }
  const spokeMat = toon(C.woodLight);
  for (let i = 0; i < 10; i++) {
    const spoke = shadowed(new THREE.Mesh(
      new THREE.BoxGeometry(radius * 0.07, radius * 0.92, radius * 0.05), spokeMat,
    ));
    spoke.rotation.z = (i / 10) * Math.PI * 2;
    spoke.position.set(
      Math.sin(spoke.rotation.z) * radius * 0.46 * -1,
      Math.cos(spoke.rotation.z) * radius * 0.46,
      0,
    );
    g.add(spoke);
  }
  return g;
}

// ── Covered wagon ──
// Layout along +X (direction of travel is -Z visually, but the wagon group is
// yawed by the integrator); here: bed long axis = X, wheels at ±X, tongue at -X.
export function createWagon({ textures, outline = true } = {}) {
  const group = new THREE.Group();
  const plank = textures ? textures.plankMaps() : null;
  const cloth = textures ? textures.canvasClothMaps() : null;

  const woodMat = plank ? toon(0xffffff, { map: plank.map }) : toon(C.wood);
  const clothMat = cloth ? toon(0xffffff, { map: cloth.map }) : toon(C.canvas);
  addRim(clothMat, [0.55, 0.6, 0.75], 0.10); // soft sky rim sells the bonnet's curve

  // Bed box + side boards rising slightly outward
  const bed = outlined(shadowed(new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.9, 1.7), woodMat)), outline);
  bed.position.y = 1.35;
  group.add(bed);
  const boardMat = toon(C.woodDark);
  for (const s of [-1, 1]) {
    const rail = shadowed(new THREE.Mesh(new THREE.BoxGeometry(3.5, 0.1, 0.08), boardMat));
    rail.position.set(0, 1.84, s * 0.88);
    group.add(rail);
  }

  // Canvas bonnet: open half-cylinder, slightly flared at both ends (classic
  // prairie-schooner silhouette), seams from the cloth texture's stitch lines.
  const bonnet = shadowed(new THREE.Mesh(
    new THREE.CylinderGeometry(1.02, 1.02, 3.3, 22, 4, true, 0, Math.PI), clothMat,
  ));
  bonnet.rotation.z = Math.PI / 2;
  bonnet.scale.set(1, 1, 1.12); // gentle bulge
  bonnet.position.y = 1.95;
  bonnet.material.side = THREE.DoubleSide;
  group.add(bonnet);
  // Dark interior discs at the openings so you don't see through the wagon.
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x14100a });
  for (const s of [-1, 1]) {
    const cap = new THREE.Mesh(new THREE.CircleGeometry(0.92, 18, 0, Math.PI), holeMat);
    cap.position.set(s * 1.64, 1.95, 0);
    cap.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2;
    group.add(cap);
  }

  // Undercarriage: two axles + reach beam
  const axleMat = toon(C.woodDark);
  for (const x of [-1.25, 1.25]) {
    const axle = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.0, 8), axleMat));
    axle.rotation.x = Math.PI / 2;
    axle.position.set(x, 0.62, 0);
    group.add(axle);
  }
  const reach = shadowed(new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.09, 0.12), axleMat));
  reach.position.y = 0.62;
  group.add(reach);

  // Tongue socket. The tongue is hinged here and rises or falls with the team,
  // so the pole and the yoke belong to createOxTeam (see hitchPoint).
  const tongue = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.09, 0.12), axleMat));
  tongue.position.set(-1.62, 0.6, 0);
  group.add(tongue);

  // Side barrel + rear lantern (emissive — bloom supplies the glow).
  const barrel = shadowed(new THREE.Mesh(
    new THREE.CylinderGeometry(0.22, 0.26, 0.55, 12),
    textures
      ? toon(0xffffff, { map: textures.plankMaps().map })
      : toon(C.woodLight),
  ));
  barrel.position.set(0.7, 1.45, 0.98);
  group.add(barrel);
  const lantern = new THREE.Mesh(
    new THREE.SphereGeometry(0.1, 10, 10),
    toon(0xffcc55, { emissive: C.lanternGlow, emissiveIntensity: LANTERN_NIGHT }),
  );
  lantern.position.set(1.78, 1.7, 0.6);
  group.add(lantern);

  // Wheels: rear pair large (r=.72) front pair small (r=.55), period-correct.
  const wheels = [];
  for (const [x, z, r] of [[1.25, 1.02, 0.72], [1.25, -1.02, 0.72], [-1.25, 1.02, 0.55], [-1.25, -1.02, 0.55]]) {
    const w = makeWheel(r, outline);
    w.position.set(x, r, z);
    group.add(w);
    wheels.push({ node: w, r });
  }

  const builtIn = [...group.children];
  let inkOn = outline;
  let rollPhase = 0;
  let modelBody = null; // set once an authored model has been adopted
  group.rotation.order = 'YZX'; // the caller owns the heading (y); the ground owns z and x

  // Stand the four wheels on the ground. ground(x, z) is the height at a point
  // in the parent's space; the wagon's length (local X) lies along the parent's Z.
  function settle(ground) {
    const [rl, rr, fl, fr] = [[1.25, 1.02], [1.25, -1.02], [-1.25, 1.02], [-1.25, -1.02]].map(([x, z]) => ground(group.position.x - z, group.position.z + x));
    group.position.y = (rl + rr + fl + fr) / 4;
    group.rotation.z = Math.atan2(rl + rr - fl - fr, 5.0);
    group.rotation.x = Math.atan2(rr + fr - rl - fl, 4.08);
  }

  function pose(phase) {
    for (const { node, r } of wheels) node.rotation.z = -phase / r;
    // Body rock: small, derived from wheel phase so it freezes deterministically.
    const rock = Math.sin(phase * 1.7) * 0.008 + Math.sin(phase * 0.9) * 0.006;
    if (modelBody) { modelBody.rotation.x = rock; return; }
    bed.rotation.x = rock;
    bonnet.rotation.x = rock * 1.4;
    bonnet.position.y = 1.95 + Math.sin(phase * 1.3) * 0.012;
  }

  // Swap an authored model in for the primitives. Contract (scripts/blender/wagon.py):
  // same layout as above (long axis X, tongue toward -X, ground at y=0), four
  // nodes named wheel_* with their origin on the hub and their axle along
  // local Z, and one node named `body` holding everything that rocks. Motion
  // stays a pure function of distance: the model carries no clips. Throws
  // before touching the scene if the model does not meet the contract, so a
  // bad file leaves the procedural wagon exactly as it was.
  function adoptModel(root) {
    const body = root.getObjectByName('body');
    // Exact names: a wheel with several materials loads as a group whose child
    // meshes are called wheel_rl_1, wheel_rl_2 and so on.
    const found = ['wheel_rl', 'wheel_rr', 'wheel_fl', 'wheel_fr'].map((n) => root.getObjectByName(n)).filter(Boolean);
    if (!body || found.length !== 4) throw new Error('wagon model needs a `body` node and four `wheel_*` nodes');
    const box = new THREE.Box3();
    const size = new THREE.Vector3();
    const next = found.map((node) => ({ node, r: box.setFromObject(node).getSize(size).y / 2 }));
    if (next.some((w) => !(w.r > 0))) throw new Error('wagon model has a wheel with no size');
    if (!(box.setFromObject(body).getSize(size).length() > 0)) throw new Error('wagon model has an empty `body`');
    // Collect first: outlined() adds a hull child, and traversing while adding
    // would walk into that hull and overwrite its ink material.
    const meshes = meshesOf(root);
    const restyle = (src, hasUv) => {
      const name = src.name || '';
      if (name.startsWith('canvas')) return clothMat;
      if (name.startsWith('plank') && hasUv) return woodMat;
      if (name.startsWith('iron')) return toon(C.iron, { emissive: C.ironGlint, emissiveIntensity: 0.9 });
      return toon(src.color ? src.color.getHex() : C.wood, { side: src.side });
    };
    for (const o of meshes) {
      const hasUv = !!o.geometry.attributes.uv;
      const src = [].concat(o.material);
      o.material = Array.isArray(o.material) ? src.map((m) => restyle(m, hasUv)) : restyle(o.material, hasUv);
      shadowed(o);
      // Ink the plank masses only; the cloth is double-sided, and a hull
      // around an open shell shows through from the inside.
      if (src.every((m) => (m.name || '').startsWith('plank'))) outlined(o, inkOn);
    }
    for (const child of builtIn) if (child !== lantern) child.visible = false;
    group.add(root);
    wheels.length = 0;
    wheels.push(...next);
    modelBody = body;
    pose(rollPhase);
  }

  return {
    group,
    lantern,
    adoptModel,
    get model() { return modelBody ? 'glb' : 'procedural'; },
    // speed in world-units/sec; phase advances by distance so wheels never slide.
    update(dt, speed) { rollPhase += speed * dt; pose(rollPhase); },
    setPhase(p, { ground } = {}) { rollPhase = p; if (ground) settle(ground); pose(p); },
    // Where the team's pole hooks on, in the parent's space.
    hitchPoint(out) { group.updateMatrix(); return out.set(-1.95, 0.6, 0).applyMatrix4(group.matrix); },
    setOutline(on) { inkOn = on; setInk(group, on); },
    // level 0 = daylight (unlit glass), 1 = burning. Defaults to burning so
    // callers that never touch it keep the night camp's glow.
    setLantern(level) {
      const l = Math.min(1, Math.max(0, level));
      lantern.material.emissiveIntensity = LANTERN_DAY + (LANTERN_NIGHT - LANTERN_DAY) * l;
    },
    dispose() { group.traverse((o) => { o.geometry?.dispose?.(); }); },
  };
}

// ── Authored animals and people ──────────────────────────────────────────────
// The .glb files carry shapes and joints, never motion: limbs are posed here, as
// a pure function of distance, by placing each foot and bending the leg to reach
// it. Everything below works in the walker's own side view, [forward, up].

const flat = () => 0;
const turn2 = ([f, u], a) => [f * Math.cos(a) - u * Math.sin(a), f * Math.sin(a) + u * Math.cos(a)];
const angleOf = ([f, u]) => Math.atan2(f, -u); // 0 = straight down, + = swung forward
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function meshesOf(root) {
  const out = [];
  root.traverse((o) => { if (o.isMesh) out.push(o); });
  return out;
}

// Named nodes, or a throw that lists what is missing.
function needNodes(root, what, names) {
  const nodes = {};
  for (const n of names) nodes[n] = root.getObjectByName(n);
  const missing = names.filter((n) => !nodes[n]);
  if (missing.length) throw new Error(`${what} model is missing ${missing.join(', ')}`);
  if (!meshesOf(nodes.body).some((m) => m.geometry.attributes.position?.count > 0)) throw new Error(`${what} model has an empty \`body\``);
  return nodes;
}

// Read a two-bone leg off the rest pose. forward(v) picks the forward coordinate
// and `axis` is the rotation that swings a hanging limb forward when positive.
// The lower segment must stand on y = 0: that is what puts feet on the ground.
function measureLeg(root, upper, lower, forward, axis, what) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const v = new THREE.Vector3();
  const at = (o) => { const p = o.getWorldPosition(v).applyMatrix4(toRoot); return [forward(p), p.y, p]; };
  const [hf, hu, hp] = at(upper);
  const side = axis === 'x' ? hp.x : hp.z;
  const [kf, ku] = at(lower);
  let low = Infinity;
  const sole = [];
  for (const m of meshesOf(lower)) {
    const pos = m.geometry.attributes.position;
    const mat = new THREE.Matrix4().multiplyMatrices(toRoot, m.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mat);
      low = Math.min(low, v.y);
      if (v.y < 0.02) sole.push(forward(v));
    }
  }
  if (!(Math.abs(low) < 0.03)) throw new Error(`${what} model: ${lower.name} does not stand on the ground`);
  const heel = Math.min(...sole);
  const toe = Math.max(...sole);
  const foot = (heel + toe) / 2;
  const a = [kf - hf, ku - hu];
  const b = [foot - kf, -ku];
  if (!(Math.hypot(...a) > 0.05 && Math.hypot(...b) > 0.05)) throw new Error(`${what} model: ${upper.name} has no length`);
  return {
    upper, lower, axis, side, hip: [hf, hu], foot, a, b, l1: Math.hypot(...a), l2: Math.hypot(...b),
    heel: [heel - kf, -ku], toe: [toe - kf, -ku], halfSole: (toe - heel) / 2, restF: upper.position[axis === 'x' ? 'z' : 'x'],
  };
}

// Bend one leg so its sole centre reaches `foot`. `knee` is +1 when the joint
// folds forward, -1 when it folds back (a hock). Returns the lower segment's tilt.
function reachLeg(leg, hip, foot, knee, bodyPitch) {
  const d = [foot[0] - hip[0], foot[1] - hip[1]];
  const len = clamp(Math.hypot(...d), Math.abs(leg.l1 - leg.l2) + 0.01, (leg.l1 + leg.l2) * 0.9995);
  const open = Math.acos(clamp((leg.l1 ** 2 + len ** 2 - leg.l2 ** 2) / (2 * leg.l1 * len), -1, 1));
  const up = angleOf(d) + knee * open;
  const at = angleOf(d);
  const low = angleOf([len * Math.sin(at) - leg.l1 * Math.sin(up), -len * Math.cos(at) + leg.l1 * Math.cos(up)]);
  const upTurn = up - angleOf(leg.a);
  const lowTurn = low - angleOf(leg.b);
  leg.upper.rotation[leg.axis] = upTurn - bodyPitch;
  leg.lower.rotation[leg.axis] = lowTurn - upTurn;
  return lowTurn;
}

// How far the hips must sink before the leg can reach that foot.
function shortfall(leg, hip, foot) {
  const reach = (leg.l1 + leg.l2) * 0.998;
  const df = foot[0] - hip[0];
  return hip[1] - foot[1] - Math.sqrt(Math.max(reach * reach - df * df, 0));
}

// One toon material for the whole figure: the colour is in the vertices. A model
// without vertex colour keeps its own flat colour, as the wagon's plain parts do.
function dressFigure(root, inkWidth, inkOn, recolor) {
  const made = new Map();
  for (const m of meshesOf(root)) {
    const src = [].concat(m.material)[0];
    const painted = !!m.geometry.attributes.color;
    const key = `${src.uuid}:${painted}`;
    if (!made.has(key)) made.set(key, painted ? toon(0xffffff, { vertexColors: true }) : toon(src.color ? src.color.getHex() : C.oxBrown));
    m.material = made.get(key);
    if (recolor && painted) m.geometry = recolor(m.geometry);
    shadowed(m);
    outlined(m, inkOn, inkWidth);
  }
}

// Yoked teams were rarely matched: turn the red coat to a pale dun and leave the
// cream alone. Shares every other attribute with the first ox.
function paleCoat(geometry) {
  const src = geometry.attributes.color;
  const out = new Float32Array(src.count * 3);
  for (let i = 0; i < src.count; i++) {
    const [r, g, b] = [src.getX(i), src.getY(i), src.getZ(i)];
    const w = clamp((1 - b / Math.max(r, 1e-4) - 0.62) / 0.25, 0, 1);
    const k = r / 0.39; // brightness against the coat's own red
    out.set([r + (0.60 * k - r) * w, g + (0.30 * k - g) * w, b + (0.115 * k - b) * w], i * 3);
  }
  const next = new THREE.BufferGeometry();
  next.setIndex(geometry.index);
  for (const [name, attr] of Object.entries(geometry.attributes)) next.setAttribute(name, attr);
  next.setAttribute('color', new THREE.BufferAttribute(out, 3));
  next.boundingSphere = geometry.boundingSphere;
  return next;
}

// ── Yoked ox team: two oxen, the yoke across their necks, and the pole back to
// the wagon. Forward = -Z (the caravan's travel direction); the caller positions
// the group ahead of the wagon. Yoked oxen walk nearly in step (slight desync).
export function createOxTeam({ outline = true } = {}) {
  const group = new THREE.Group();
  const oxen = [createOx({ tint: 0, outline }), createOx({ tint: 1, outline })];
  oxen[0].group.position.x = -0.62;
  oxen[1].group.position.x = 0.62;
  for (const ox of oxen) {
    ox.group.rotation.y = Math.PI / 2; // ox model forward (+X, head) → -Z
    group.add(ox.group);
  }
  // Built-in yoke: beam along local Z with a bow under each neck.
  let yoke = new THREE.Group();
  yoke.add(shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.13, 1.9), toon(C.woodDark))));
  for (const s of [-1, 1]) {
    const bow = shadowed(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.035, 6, 12, Math.PI), toon(C.woodLight)));
    bow.position.set(0, -0.02, s * 0.62);
    bow.rotation.set(Math.PI, Math.PI / 2, 0); // open side up, loop under the neck
    yoke.add(bow);
  }
  group.add(yoke);
  // Built-in pole: runs +X from the wagon's hitch.
  let pole = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 1.75, 8), toon(C.woodLight)));
  pole.geometry.rotateZ(-Math.PI / 2).translate(0.875, 0, 0);
  group.add(pole);
  let neck = [0.42, 1.28]; // where the beam rests on an ox, [forward, up]
  let ringDrop = 0.12; // from the beam to where the pole hangs
  let poleLength = 1.75;

  let adopted = false;
  let last = [0, {}];
  const _hitch = new THREE.Vector3();
  const _ends = [new THREE.Vector3(), new THREE.Vector3()];
  const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
  const _m = new THREE.Matrix4();
  const FORWARD = new THREE.Vector3(1, 0, 0);

  // ground(x, z): height at a point in the parent's space. hitch: the wagon's
  // hitchPoint, same space. still: stand square instead of mid-stride.
  function pose(d, { ground, hitch, still = false } = {}) {
    last = [d, { ground, hitch, still }];
    const o = group.position;
    oxen.forEach((ox, i) => {
      const x0 = ox.group.position.x;
      const under = ground ? (f, side) => ground(o.x + x0 + side, o.z - f) - o.y : flat;
      ox.setPhase(d + i * 0.25, { ground: under, still });
      const [f, u] = ox.neckAt(neck);
      _ends[i].set(x0, u, -f);
    });
    _z.subVectors(_ends[1], _ends[0]).normalize();
    _x.crossVectors(_y.set(0, 1, 0), _z).normalize();
    _y.crossVectors(_z, _x);
    yoke.quaternion.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
    yoke.position.addVectors(_ends[0], _ends[1]).multiplyScalar(0.5);
    if (hitch) _hitch.copy(hitch).sub(o); else _hitch.set(0, 0.6, 1.05);
    pole.position.copy(_hitch);
    _x.copy(yoke.position).addScaledVector(_y, -ringDrop).sub(_hitch);
    // Where the trail dips between wagon and team the ring is further off than
    // the pole is long; draw it out so the two never come apart.
    pole.scale.x = Math.max(1, (_x.length() + 0.12) / poleLength);
    pole.quaternion.setFromUnitVectors(FORWARD, _x.normalize());
  }

  // Swap the authored ox in for both animals. Contract: scripts/blender/ox.py.
  // Checks everything first and throws before touching the scene, so a bad file
  // leaves the built-in team exactly as it was.
  function adoptModel(root) {
    const parts = {};
    for (const n of ['yoke', 'pole']) {
      parts[n] = root.getObjectByName(n);
      if (!parts[n] || !meshesOf(parts[n]).length) throw new Error(`ox model is missing ${n}`);
    }
    const box = new THREE.Box3().setFromObject(parts.yoke);
    const seat = [parts.yoke.position.x, parts.yoke.position.y];
    const drop = seat[1] - box.min.y - 0.075; // the middle of the ring
    if (!(drop > 0 && drop < 1)) throw new Error('ox model has no ring under its yoke');
    const reach = box.setFromObject(parts.pole).max.x;
    if (!(reach > 1)) throw new Error('ox model has a pole that does not run forward from its origin');
    const rigs = oxen.map((ox) => {
      const own = root.clone(true);
      for (const n of ['yoke', 'pole']) own.getObjectByName(n).removeFromParent();
      return ox.readModel(own);
    });
    const ink = oxen[0].inkOn;
    oxen.forEach((ox, i) => ox.useModel(rigs[i]));
    for (const old of [yoke, pole]) group.remove(old);
    ({ yoke, pole } = parts);
    neck = seat;
    ringDrop = drop;
    poleLength = reach;
    for (const p of [yoke, pole]) { p.removeFromParent(); dressFigure(p, OX_INK, ink); group.add(p); }
    adopted = true;
    pose(...last);
  }

  pose(0);
  return {
    group,
    adoptModel,
    get model() { return adopted ? 'glb' : 'procedural'; },
    update(dt, speed) { pose(last[0] + speed * dt, last[1]); },
    setPhase(d, opts) { pose(d, opts); },
    setOutline(on) { for (const ox of oxen) ox.setOutline(on); setInk(group, on); },
    dispose() { group.traverse((o) => { o.geometry?.dispose?.(); }); },
  };
}

// ── Ox: draft silhouette (hump, dewlap, long muzzle, thick horns, short legs) ──
const OX_INK = 0.02;

export function createOx({ tint = 0, outline = true } = {}) {
  const group = new THREE.Group();
  const hide = oxHideMaps();
  // Yoked teams were rarely matched. A visibly paler second ox reads as two
  // animals; the old 0.04 lightness step just made one brown mass twice.
  const bodyColor = new THREE.Color(C.oxBrown).offsetHSL(0, -0.10 * tint, tint * 0.13);
  // §A4: the hide map is near-neutral, so these palette colors still set hue —
  // it only supplies the mottling and hair the flat single-hex material lacked.
  const hideOpts = { map: hide.map };
  const bodyMat = toon(bodyColor, hideOpts);
  const darkMat = toon(C.oxDark, hideOpts);
  const creamMat = toon(C.oxCream, hideOpts);

  // Longer barrel, lower to ground — draft proportions not dairy sausage.
  const body = outlined(shadowed(new THREE.Mesh(new THREE.CapsuleGeometry(0.48, 1.08, 6, 12), bodyMat)), outline);
  body.rotation.z = Math.PI / 2;
  body.position.y = 0.88;
  group.add(body);
  // Shoulder hump — the silhouette cue that says draft ox, not generic cow.
  const hump = outlined(shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.40, 10, 8), bodyMat)), outline);
  hump.scale.set(1.05, 0.95, 0.95);
  hump.position.set(0.42, 1.22, 0);
  group.add(hump);
  // Cream belly patch
  const belly = shadowed(new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.88, 5, 10), creamMat));
  belly.rotation.z = Math.PI / 2;
  belly.position.y = 0.68;
  group.add(belly);
  // Dewlap under neck — mass that reads at distance
  const dewlap = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), bodyMat));
  dewlap.scale.set(1.4, 0.7, 0.55);
  dewlap.position.set(0.72, 0.72, 0);
  group.add(dewlap);

  // Neck bridging shoulder to head — heads floating off bodies read broken.
  const neck = outlined(shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.34, 0.28), bodyMat)), outline);
  neck.position.set(0.78, 0.98, 0);
  neck.rotation.z = -0.38;
  group.add(neck);

  // Head: longer muzzle, ear nubs, eye pits, cream blaze, thick curved horns.
  const head = new THREE.Group();
  const skull = outlined(shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.34, 0.30), bodyMat)), outline);
  head.add(skull);
  const muzzle = outlined(shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.22, 0.24), creamMat)), outline);
  muzzle.position.set(0.30, -0.08, 0);
  head.add(muzzle);
  // Face blaze (tint variants keep cream)
  if (tint === 0) {
    const blaze = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.22, 0.08), creamMat));
    blaze.position.set(0.06, 0.06, 0);
    head.add(blaze);
  }
  // Eye pits
  for (const s of [-1, 1]) {
    const eye = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.035, 6, 6), toon(0x1a120c)));
    eye.position.set(0.12, 0.06, s * 0.14);
    head.add(eye);
  }
  // Ear nubs
  for (const s of [-1, 1]) {
    const ear = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 6), bodyMat));
    ear.scale.set(0.6, 1.1, 0.5);
    ear.position.set(-0.02, 0.14, s * 0.18);
    ear.rotation.z = s * 0.4;
    head.add(ear);
  }
  const hornMat = toon(0xd8cfb8);
  for (const s of [-1, 1]) {
    // Thick base → taper, outward-up curve (readable horns, not pin cones)
    const horn = shadowed(new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.42, 8), hornMat));
    horn.position.set(-0.02, 0.28, s * 0.16);
    horn.rotation.z = s * -0.55;
    horn.rotation.x = s * -0.55;
    head.add(horn);
  }
  head.position.set(1.05, 0.92, 0);
  head.rotation.z = -0.32;
  group.add(head);

  // Tail with tuft
  const tail = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.65, 6), darkMat));
  tail.position.set(-0.95, 0.78, 0);
  tail.rotation.z = 0.4;
  group.add(tail);
  const tuft = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 6), darkMat));
  tuft.position.set(-1.18, 0.52, 0);
  group.add(tuft);

  // Legs: shorter, thicker draft legs; diagonal pairs (FL+RR vs FR+RL).
  const legs = [];
  for (const [x, z, pairPhase] of [
    [0.48, 0.24, 0], [-0.52, -0.24, 0],
    [0.48, -0.24, Math.PI], [-0.52, 0.24, Math.PI],
  ]) {
    const leg = new THREE.Group();
    const upper = outlined(shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.08, 0.36, 8), bodyMat)), outline);
    upper.position.y = -0.18;
    leg.add(upper);
    const lower = new THREE.Group();
    const shin = outlined(shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.055, 0.32, 8), darkMat)), outline);
    shin.position.y = -0.16;
    lower.add(shin);
    const hoof = shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.15), toon(0x241a10)));
    hoof.position.y = -0.34;
    lower.add(hoof);
    lower.position.y = -0.34;
    leg.add(lower);
    leg.position.set(x, 0.78, z);
    group.add(leg);
    legs.push({ leg, lower, pairPhase });
  }

  const builtIn = new THREE.Group();
  builtIn.add(...group.children);
  group.add(builtIn);
  const shadow = createContactShadow(2.2, 0.95, 0.40);
  shadow.rotation.order = 'ZXY'; // lie flat first, then lean with the slope
  group.add(shadow);

  let inkOn = outline;
  let rig = null; // set once an authored model has been adopted
  const STRIDE = 1.35;
  const MAX_SWING = 0.38;
  let last = [0, {}];
  let bodyAt = { f: 0, u: 0, pitch: 0 };

  function poseBuiltIn(dist, ground, still) {
    const cycle = (dist / STRIDE) * Math.PI * 2;
    for (const { leg, lower, pairPhase } of legs) {
      const swing = still ? 0 : Math.sin(cycle + pairPhase) * MAX_SWING;
      leg.rotation.z = swing;
      lower.rotation.z = Math.max(0, -swing) * 0.9;
    }
    head.position.y = 0.92 + Math.sin(cycle * 2) * 0.025;
    body.position.y = 0.88 + Math.abs(Math.sin(cycle)) * 0.02;
    const front = ground(0.48, 0);
    const back = ground(-0.52, 0);
    bodyAt = { f: 0, u: (front + back) / 2, pitch: Math.atan2(front - back, 1) };
    builtIn.position.y = bodyAt.u;
    builtIn.rotation.z = bodyAt.pitch;
  }

  // The authored ox: a four-beat lateral walk (hind, fore, other hind, other
  // fore). Each hoof stays planted while the body passes over it, then lifts
  // and swings through; the legs are bent to fit, so hooves neither slide nor
  // hang in the air on a slope.
  const WALK = { stride: 1.36, planted: 0.63, lift: 0.13 };
  const BEAT = { hl: 0, fl: 0.23, hr: 0.5, fr: 0.73 };
  const STANCE = { hl: -0.05, fl: 0.03, hr: 0.06, fr: -0.04 }; // standing still, never square
  const PIVOT = 0.95; // the trunk tips about its own middle, not about the ground
  function poseModel(dist, ground, still) {
    const { body: trunk, head: skull, tail: rope, legs: feet, mirror } = rig;
    const cycle = dist / WALK.stride;
    const reach = WALK.stride * WALK.planted; // ground covered while a hoof is down
    const mean = (a, b) => (ground(a.foot, a.side * mirror) + ground(b.foot, b.side * mirror)) / 2;
    const front = mean(feet.fl, feet.fr);
    const back = mean(feet.hl, feet.hr);
    const span = feet.fl.foot - feet.hl.foot;
    const pitch = clamp(Math.atan2(front - back, span), -0.6, 0.6);
    const mid = (feet.fl.foot + feet.hl.foot) / 2;
    const [pf, pu] = turn2([mid, PIVOT], pitch);
    let u = (front + back) / 2 + PIVOT - pu + (still ? 0 : Math.sin(cycle * Math.PI * 4) * 0.010);
    const f = mid - pf;

    const plan = Object.entries(feet).map(([tag, leg]) => {
      const p = (((cycle - BEAT[tag]) % 1) + 1) % 1;
      let step = STANCE[tag];
      let lift = 0;
      if (!still) {
        if (p < WALK.planted) step = reach * (0.5 - p / WALK.planted);
        else {
          const q = (p - WALK.planted) / (1 - WALK.planted);
          step = reach * (q * q * (3 - 2 * q) - 0.5);
          lift = WALK.lift * Math.sin(Math.PI * Math.pow(q, 0.8));
        }
      }
      // The shoulder blade and hip glide a little with the step, as they do.
      const glide = step * 0.22;
      leg.upper.position.x = leg.restF + glide;
      const [hf, hu] = turn2([leg.hip[0] + glide, leg.hip[1]], pitch);
      const at = leg.foot + step;
      return { leg, knee: tag[0] === 'f' ? 1 : -1, hip: [f + hf, hu], foot: [at, ground(at, leg.side * mirror) + lift], lift };
    });
    const hipAt = (s) => [s.hip[0], s.hip[1] + u];
    // A tilted hoof stands on its toe or its heel, whichever meets the hill first.
    for (const s of plan) {
      const tilt = reachLeg(s.leg, hipAt(s), s.foot, s.knee, pitch);
      const [df, du] = [s.leg.halfSole * Math.cos(tilt), s.leg.halfSole * Math.sin(tilt)];
      const z = s.leg.side * mirror;
      s.foot[1] = s.lift + Math.max(ground(s.foot[0] + df, z) - du, ground(s.foot[0] - df, z) + du);
    }
    u -= clamp(Math.max(...plan.map((s) => shortfall(s.leg, hipAt(s), s.foot))), 0, 0.35);
    for (const s of plan) reachLeg(s.leg, hipAt(s), s.foot, s.knee, pitch);

    trunk.position.set(f, u, 0);
    trunk.rotation.z = pitch;
    bodyAt = { f, u, pitch };
    const nod = still ? 0 : Math.sin((cycle * 2 + 0.1) * Math.PI * 2);
    skull.rotation.z = -0.05 - pitch * 0.45 + nod * 0.045;
    skull.rotation.y = Math.sin(dist * 0.7) * 0.04;
    rope.rotation.x = Math.sin(dist * 1.9) * 0.20;
    rope.rotation.z = -0.05 - pitch * 0.7 + Math.sin(dist * 2.7) * 0.05;
  }

  function pose(dist, { ground = flat, still = false } = {}) {
    last = [dist, { ground, still }];
    (rig ? poseModel : poseBuiltIn)(dist, ground, still);
    shadow.position.y = ground(0, 0) + 0.04;
    shadow.rotation.set(-Math.PI / 2 - Math.atan2(ground(0, 0.25) - ground(0, -0.25), 0.5), 0, Math.atan2(ground(0.6, 0) - ground(-0.6, 0), 1.2));
  }

  return {
    group,
    get inkOn() { return inkOn; },
    // Check an authored ox and measure its joints; throws if it is off-contract.
    readModel(root) {
      const nodes = needNodes(root, 'ox', ['body', 'head', 'tail', ...['fl', 'fr', 'hl', 'hr'].flatMap((t) => [`leg_${t}`, `shin_${t}`])]);
      const feet = {};
      for (const t of ['fl', 'fr', 'hl', 'hr']) feet[t] = measureLeg(root, nodes[`leg_${t}`], nodes[`shin_${t}`], (v) => v.x, 'z', 'ox');
      return { root, body: nodes.body, head: nodes.head, tail: nodes.tail, legs: feet, mirror: tint ? -1 : 1 };
    },
    useModel(next) {
      dressFigure(next.root, OX_INK, inkOn, tint ? paleCoat : null);
      next.root.scale.z = next.mirror; // the pair shows the camera two different flanks
      builtIn.visible = false;
      group.add(next.root);
      rig = next;
      pose(...last);
    },
    // Where a point on the resting trunk stands now, [forward, up].
    neckAt(p) { const [f, u] = turn2(p, bodyAt.pitch); return [f + bodyAt.f, u + bodyAt.u]; },
    update(dt, speed) { pose(last[0] + speed * dt, last[1]); },
    setPhase(d, opts) { pose(d, opts); },
    setOutline(on) { inkOn = on; setInk(group, on); },
    dispose() { group.traverse((o) => { o.geometry?.dispose?.(); }); },
  };
}

// ── Pioneer: shoulders, neck, hat/skirt mass — not stick figure ──
const FOLK_INK = 0.014;

// A walking person's hip and knee through one stride, in degrees, sampled every
// tenth from heel strike (standard gait-lab curves, hip opened up a little so the
// stride reads at the travel camera's distance).
const HIP_CURVE = [27, 23, 14, 4, -6, -13, -8, 11, 25, 30];
const KNEE_CURVE = [3, 14, 15, 9, 5, 11, 36, 61, 50, 16];
const radians = (deg) => (deg * Math.PI) / 180;

// Smooth periodic read of a ten-point curve at phase p.
function gaitCurve(curve, p) {
  const x = (((p % 1) + 1) % 1) * curve.length;
  const i = Math.floor(x);
  const t = x - i;
  const [a, b, c, d] = [-1, 0, 1, 2].map((k) => curve[(i + k + curve.length) % curve.length]);
  return radians(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3));
}

export function createPioneer({ hat = 'felt', dress = false, outline = true } = {}) {
  const group = new THREE.Group();
  // §A4: homespun weave under every cloth surface — the second untextured hero
  // class. Near-neutral map, so the palette colors below still carry the hue.
  const spun = homespunMaps();
  const clothOpts = { map: spun.map };
  const shirtMat = toon(C.shirt, clothOpts);
  const vestMat = toon(dress ? C.dressBlue : C.vest, clothOpts);
  const legMat = toon(dress ? C.dressBlue : C.trousers, clothOpts);
  const skinMat = toon(C.skin);

  // Wider shoulders than hips
  const torso = outlined(shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.22), vestMat)), outline);
  torso.position.y = 1.18;
  group.add(torso);
  const chest = outlined(shadowed(new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.16, 0.24), shirtMat)), outline);
  chest.position.y = 1.38;
  group.add(chest);
  // Neck stump
  const neck = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.1, 8), skinMat));
  neck.position.y = 1.50;
  group.add(neck);

  if (dress) {
    // Skirt volume (not two sticks under torso)
    const skirtMat = toon(C.dressBlue, { ...clothOpts, side: THREE.DoubleSide });
    const skirt = outlined(shadowed(new THREE.Mesh(new THREE.ConeGeometry(0.40, 1.02, 10, 1, true), skirtMat)), outline);
    skirt.position.y = 0.55; // hem just clear of the ground
    group.add(skirt);
  }

  const headG = new THREE.Group();
  const head = outlined(shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 10), skinMat)), outline);
  headG.add(head);
  // Small nose for silhouette
  const nose = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.03, 6, 6), skinMat));
  nose.position.set(0.12, -0.02, 0);
  headG.add(nose);
  if (hat === 'felt') {
    const brim = outlined(shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.028, 14), toon(C.hatFelt))), outline);
    brim.position.y = 0.09;
    headG.add(brim);
    const crown = outlined(shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.18, 12), toon(C.hatFelt))), outline);
    crown.position.y = 0.20;
    headG.add(crown);
  } else if (hat === 'straw') {
    const brim = outlined(shadowed(new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.02, 14), toon(0xdebe7a))), outline);
    brim.position.y = 0.08;
    headG.add(brim);
    const crown = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), toon(0xdebe7a)));
    crown.position.y = 0.08;
    headG.add(crown);
  } else { // bonnet — side flares for thumbnail read
    const hood = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.65), toon(C.bonnet)));
    hood.position.y = 0.05;
    hood.rotation.x = -0.35;
    headG.add(hood);
    for (const s of [-1, 1]) {
      const wing = shadowed(new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 6), toon(C.bonnet)));
      wing.scale.set(0.5, 1.1, 0.7);
      wing.position.set(0.02, 0.0, s * 0.14);
      headG.add(wing);
    }
  }
  headG.position.y = 1.62;
  group.add(headG);

  const limbs = [];
  // arms
  for (const x of [-0.26, 0.26]) {
    const limb = shadowed(new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.045, 0.44, 8),
      shirtMat,
    ));
    limb.geometry.translate(0, -0.22, 0);
    outlined(limb, outline);
    limb.position.set(x, 1.40, 0);
    group.add(limb);
    limbs.push({ limb, phase: (x < 0 ? 0 : Math.PI) + Math.PI, amp: 0.45 });
  }
  // legs (or under-skirt stubs if dress)
  if (!dress) {
    for (const x of [-0.12, 0.12]) {
      const limb = shadowed(new THREE.Mesh(
        new THREE.CylinderGeometry(0.075, 0.060, 0.92, 8),
        legMat,
      ));
      limb.geometry.translate(0, -0.46, 0);
      outlined(limb, outline);
      limb.position.set(x, 0.92, 0);
      group.add(limb);
      limbs.push({ limb, phase: x < 0 ? 0 : Math.PI, amp: 0.55 });
    }
  }

  const builtIn = new THREE.Group();
  builtIn.add(...group.children);
  group.add(builtIn);
  const shadow = createContactShadow(0.85, 0.85, 0.36);
  shadow.rotation.order = 'ZXY';
  shadow.position.y = 0.04;
  group.add(shadow);

  let inkOn = outline;
  let rig = null;
  const STRIDE = 1.5;
  let last = [0, {}];

  // The caller owns group.position (it stands the walker on the terrain), so
  // the bob goes on the inner node.
  function poseBuiltIn(dist, ground, still) {
    const cycle = still ? 0 : (dist / STRIDE) * Math.PI * 2;
    for (const { limb, phase, amp } of limbs) limb.rotation.x = still ? 0 : Math.sin(cycle + phase) * amp;
    // Both straight legs (0.92 long) swing by the same angle: sink by what they
    // lose in height, and the soles stay on the ground.
    builtIn.position.y = dress ? Math.abs(Math.sin(cycle)) * 0.03 : -0.92 * (1 - Math.cos(Math.sin(cycle) * 0.55));
    torso.rotation.y = Math.sin(cycle) * 0.08;
    headG.rotation.y = Math.sin(cycle) * 0.04;
  }

  // The authored walker: hips and knees follow the gait curves, the trunk rides
  // at whatever height puts the lower foot on the ground, and on a slope each
  // leg is bent again so both feet meet the hill.
  // Each stride length is the one that keeps the planted foot from sliding.
  const WALK = dress ? { stride: 1.06, swing: 0.80, knee: 1.2, arms: 0.55 } : { stride: 1.42, swing: 1, knee: 1, arms: 0.95 };
  function poseModel(dist, ground, still) {
    const { body: trunk, head: skull, skirt: gown, legs: feet, arms } = rig;
    const cycle = dist / WALK.stride;
    const swing = still ? 0 : WALK.swing;
    let low = Infinity;
    const plan = feet.map((leg, i) => {
      const p = cycle + i * 0.5;
      const thigh = gaitCurve(HIP_CURVE, p) * swing;
      const shin = thigh - gaitCurve(KNEE_CURVE, p) * swing * WALK.knee;
      const k = turn2(leg.a, thigh);
      const from = (v) => { const q = turn2(v, shin); return [leg.hip[0] + k[0] + q[0], leg.hip[1] + k[1] + q[1]]; };
      const ends = [from(leg.heel), from(leg.toe)];
      low = Math.min(low, ends[0][1], ends[1][1]);
      return { leg, hip: leg.hip, foot: from(leg.b), ends };
    });
    let u = -low;
    for (const s of plan) {
      // Lift each foot by what the hill needs under its lower end, so a level
      // stride is left exactly as it was.
      const over = s.ends.map(([, eu]) => eu + u);
      s.foot[1] += u + Math.min(...over) + Math.max(...s.ends.map(([ef], k) => ground(ef, s.leg.side) - over[k]));
    }
    const hipAt = (s) => [s.hip[0], s.hip[1] + u];
    // Going down a step costs height; the trailing foot is allowed to peel off.
    u -= clamp(Math.max(...plan.map((s) => shortfall(s.leg, hipAt(s), s.foot))), 0, 0.12);
    for (const s of plan) reachLeg(s.leg, hipAt(s), s.foot, 1, 0);
    trunk.position.y = u;

    const beat = Math.sin(cycle * Math.PI * 2);
    arms.forEach(({ arm, forearm, out }, i) => {
      const reach = still ? 0 : gaitCurve(HIP_CURVE, cycle + (1 - i) * 0.5) * WALK.arms;
      arm.rotation.set(reach - radians(still ? 2 : 6), 0, out * (dress ? 0.13 : 0.05));
      forearm.rotation.x = 0.28 + (still ? 0 : 0.22 + reach * 0.75);
    });
    skull.rotation.set(still ? 0 : Math.cos(cycle * Math.PI * 4) * 0.02, beat * 0.05, 0);
    if (gown) {
      // The skirt opens with the stride and swings with the leading leg.
      gown.rotation.set(still ? 0 : Math.sin(cycle * Math.PI * 4) * 0.035, still ? 0 : beat * 0.07, 0);
      gown.scale.z = 1 + (still ? 0 : 0.28 * Math.cos(cycle * Math.PI * 2) ** 2);
    }
  }

  // ground(x, z): height at a point in the parent's space.
  function pose(dist, { ground, still = false } = {}) {
    last = [dist, { ground, still }];
    const o = group.position;
    const under = ground ? (f, side) => ground(o.x + side, o.z - f) - o.y : flat;
    (rig ? poseModel : poseBuiltIn)(dist, under, still);
    shadow.rotation.set(-Math.PI / 2 + Math.atan2(under(0.3, 0) - under(-0.3, 0), 0.6), 0, Math.atan2(under(0, 0.3) - under(0, -0.3), 0.6));
  }

  // Contract: scripts/blender/pioneer.py. Throws before touching the scene.
  function adoptModel(root) {
    const sides = ['l', 'r'];
    const nodes = needNodes(root, 'pioneer', ['body', 'head', ...(dress ? ['skirt'] : []), ...sides.flatMap((t) => [`arm_${t}`, `forearm_${t}`, `thigh_${t}`, `shin_${t}`])]);
    const feet = sides.map((t) => measureLeg(root, nodes[`thigh_${t}`], nodes[`shin_${t}`], (v) => -v.z, 'x', 'pioneer'));
    dressFigure(root, FOLK_INK, inkOn);
    if (nodes.skirt) nodes.skirt.material.side = THREE.DoubleSide;
    builtIn.visible = false;
    group.add(root);
    rig = {
      body: nodes.body, head: nodes.head, skirt: nodes.skirt || null, legs: feet,
      arms: sides.map((t) => ({ arm: nodes[`arm_${t}`], forearm: nodes[`forearm_${t}`], out: t === 'l' ? -1 : 1 })),
    };
    pose(...last);
  }

  return {
    group,
    adoptModel,
    get model() { return rig ? 'glb' : 'procedural'; },
    update(dt, speed) { pose(last[0] + speed * dt, last[1]); },
    setPhase(d, opts) { pose(d, opts); },
    setOutline(on) { inkOn = on; setInk(group, on); },
    dispose() { group.traverse((o) => { o.geometry?.dispose?.(); }); },
  };
}
