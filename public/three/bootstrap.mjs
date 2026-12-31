// 3D render layer bootstrap (M1: travel world).
//
// Mounts a Three.js canvas BEHIND the Kaplay canvas (z-index 0; Kaplay canvas is
// transparent so the HUD/overlays composite on top). Renderer: ACES tonemapping,
// PCFSoft shadows, hand-rolled RenderPass→UnrealBloom→OutputPass composer (no
// n8ao/pmndrs — importmap-clean, THREEJS_REBUILD_PLAN §3.3).
//
// World (M1): procedural terrain band with the trail painted in (terrain.mjs),
// procedural time-of-day sky dome (sky.mjs), canvas-painted textures
// (textures.mjs), and a caravan of procedural models (models.mjs) — wagon with
// rolling wheels, two oxen with diagonal-pair gaits, two pioneers walking.
//
// MOTION MODEL (§3.1): the caravan is STATIONARY at the origin; the WORLD
// scrolls past along +Z. scrollZ is where the caravan stands on the world's own
// Z axis. The caravan faces -Z, so travelling forward makes scrollZ go DOWN and
// the ground slides back under it. Everything poses as a pure function of
// scrollZ, so freezeAt(d) renders a deterministic frame for the screenshot
// harness.
//
// Resilience: if anything here throws, the caller swallows it and the 2D game
// keeps working. The 3D layer is strictly additive and read-only on engine state.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { toHex } from '../lib/palette.mjs';
import { segmentBlend, segmentForMiles } from '../lib/segments.mjs';
import * as textures from './textures.mjs';
import { createTerrain, BIOMES } from './terrain.mjs';
import { createSky, HIGH_TONE_FOG } from './sky.mjs';
import { createWagon, createOxTeam, createPioneer, createContactShadow } from './models.mjs';
import { createGrass } from './grass.mjs';
import { createScenery } from './scenery.mjs';
import { createVfx } from './vfx.mjs';
import { createRiver, createBankDressing, ftToWorld } from './water.mjs';
import { createCampfire, createCampDressing } from './camp.mjs';
import { createLandmark } from './landmarks.mjs';
import { createGame } from './game-animals.mjs';
import { EYE, createField } from '../lib/hunt-field.mjs';
import { createTombstone } from './markers.mjs';
import { createTrailAudio } from '../lib/audio.mjs';
import { renderPlan, noteFallback } from '../render-mode.mjs';
import { makeFpsGate } from './fps-gate.mjs';

// Scenes that own the 3D world. Menu/UI scenes hide the canvas so they look
// unchanged (Kaplay transparent → body background shows through).
const WORLD_STATES = new Set(['TRAVEL', 'RIVER', 'LANDMARK', 'HUNTING', 'DEATH', 'ARRIVAL']);

const REDUCED_MOTION = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const WAGON_SPEED = 1.9; // world-units/sec — plodding ox pace, drives scroll + gaits

// Pure, DETERMINISTIC weather from distance. The game derives weather bands from
// miles (travel.js: >1200 snow-or-clear, >600 dust-or-clear, else rain-or-clear),
// but uses Math.random per transition — which would flicker the 3D storm on every
// stateChange. Instead hash a stable 150-mile band to a fixed 0..99 roll, so the
// same stretch of trail always yields the same weather. No PRNG anywhere.
//
// The mood arc BIASES this: each segment declares in segments.mjs how storm-prone
// its stretch of trail is, and that lean moves both the odds a band is stormy and
// how hard the storm lands — a dust segment storms more, and harder, than a green
// one; a segment whose bias is 'none' (the Willamette arrival) is always clear.
// The KIND still comes from the mile band. Swapping kind to the segment's own
// would move miles=1300 from snow to dust and miles=750 from dust to rain, and
// both of those are pinned by test/frontend/three-adapter.test.ts and are not
// this change's to move — see the follow-up note.
function weatherForMiles(miles) {
  const bias = segmentForMiles(miles).weatherBias;
  if (bias.kind === 'none') return { kind: 'none', intensity: 0 };
  const band = Math.floor((miles || 0) / 150);
  const roll = ((band * 2654435761) >>> 0) % 100; // stable per-band, no randomness
  const lean = 0.6 + bias.intensity;              // 1.0 at the arc's nominal 0.4
  const hit = (chance) => roll < chance * lean;
  const strength = (base) => Math.max(0, Math.min(1, base * lean));
  if (miles > 1200) return hit(55) ? { kind: 'snow', intensity: strength(0.6) } : { kind: 'none', intensity: 0 };
  if (miles > 600) return hit(45) ? { kind: 'dust', intensity: strength(0.5) } : { kind: 'none', intensity: 0 };
  return hit(30) ? { kind: 'rain', intensity: strength(0.5) } : { kind: 'none', intensity: 0 };
}

// ── Grade pass (§A8): vignette + film grain + lift/gamma/gain + saturation in
// ONE fullscreen pass, appended AFTER OutputPass. It therefore runs on the
// final tone-mapped sRGB image — which is where a colourist grades, and the
// only place a vignette can darken without ACES clawing the exposure back.
// uTime is the render loop's own accumulated time (never wall clock), so
// freezeAt(d) still renders identical pixels every run.
const GRADE_SHADER = {
  name: 'GradeShader',
  uniforms: {
    tDiffuse:    { value: null },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uTime:       { value: 0 },
    uVignette:   { value: 0.14 },
    uGrain:      { value: 0.015 },
    uLift:       { value: new THREE.Vector3(0, 0, 0) },
    uGain:       { value: new THREE.Vector3(1, 1, 1) },
    uGamma:      { value: new THREE.Vector3(1, 1, 1) },
    uSaturation: { value: 1 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    uniform vec3 uLift;
    uniform vec3 uGain;
    uniform vec3 uGamma;
    uniform float uSaturation;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123);
    }

    void main() {
      vec3 color = texture2D(tDiffuse, vUv).rgb;

      vec2 p = vUv * 2.0 - 1.0;
      color *= clamp(1.0 - dot(p, p) * uVignette, 0.0, 1.0);

      float n = hash(vUv * uResolution + uTime);
      color += (n - 0.5) * uGrain;

      color = pow(max(color * uGain + uLift, vec3(0.0)), 1.0 / uGamma);
      float luma = dot(color, vec3(0.299, 0.587, 0.114));
      color = mix(vec3(luma), color, uSaturation);

      gl_FragColor = vec4(color, 1.0);
    }`,
};

// Per-tone-tier grade. Low stays honest (classroom-safe); medium warms slightly;
// high compresses the value ceiling, pulls saturation down and lifts shadows to
// a cold blue — the horror-tier look from the research doc's §C2 grading rule.
const GRADE_TIERS = {
  low:    { vignette: 0.04, grain: 0.000, lift: [0.000, 0.000, 0.000], gain: [1.02, 1.02, 1.02], gamma: [1.06, 1.06, 1.06], saturation: 1.02 },
  medium: { vignette: 0.09, grain: 0.010, lift: [0.000, 0.000, 0.000], gain: [1.03, 1.01, 0.98], gamma: [1.04, 1.04, 1.04], saturation: 1.08 },
  high:   { vignette: 0.30, grain: 0.045, lift: [0.010, 0.014, 0.028], gain: [0.90, 0.93, 0.99], gamma: [0.98, 0.98, 1.00], saturation: 0.55 },
};

// ── Horror-tier atmosphere (§C3). The shrunken draw distance IS the tension:
// swap the linear ramp for FogExp2 that goes effectively opaque at HALF the
// preset's far plane, so the world closes into a near-black cold-blue shell and
// everything past it stops mattering (a perf win, not a cost — Silent Hill's
// original reason for doing it). FOG_OPAQUE_AT is the same density→far constant
// grass.mjs uses in fogCullDistance(), so the grass field re-seeds itself to the
// halved radius with no plumbing at all (§C9 sparse composition).
const FOG_OPAQUE_AT = 2.6;
const HIGH_FOG_SHRINK = 0.5;
const LINEAR_FOG_HEX = 0xc9ddec; // the exact fog the non-horror tiers restore to

// Hermite ease in [0,1] — matches sky.mjs so the lantern ramp and the sky's own
// night fade read off the same curve shape.
function smoothstep01(x) {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

export function initThree(engine) {
  // HIGH is what this world is built with; `tier` is what it runs at now, which
  // the frame-rate ladder can lower (setTier).
  let tier = renderPlan().tier;
  const HIGH = tier === 'high';

  const canvas = document.createElement('canvas');
  canvas.id = 'three-canvas';
  // Behind the Kaplay canvas (index.html lifts that one to z-index 1) and deaf
  // to the pointer, so every click and tap reaches the game's own controls.
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:0;display:none;pointer-events:none;';
  document.body.insertBefore(canvas, document.body.firstChild);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, HIGH ? 1.75 : 1));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Neutral, not ACES: ACES bleaches every bright colour toward white, which
  // turned gold light and blue sky into milk. Neutral keeps the hue as painted
  // and only rolls off the very top. OutputPass applies this on the high tier.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.25;

  const scene = new THREE.Scene();
  scene.background = null; // the sky dome paints every background pixel
  scene.fog = new THREE.Fog(LINEAR_FOG_HEX, 60, 520);

  const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 950);
  camera.position.set(6.5, 3.6, 11);
  camera.lookAt(0, 1.5, 0);

  // ── Lighting: warm directional key + cool hemisphere fill. Colors and
  // intensities are driven per-frame by sky.applyTo(t); these are bind points.
  const hemi = new THREE.HemisphereLight(0xcfe8ff, toHex('hemiGround'), 0.5);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffedd0, 2.8);
  sun.position.set(9, 14, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(HIGH ? 2048 : 1024, HIGH ? 2048 : 1024);
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 120;
  // HIGH: wide box covers the ~90u terrain band (2048 map, verified clean by
  // screenshot). LOW: tighter box keeps 1024-map texels dense enough that thin
  // geometry (wheel spokes ~0.036u) still resolves.
  const S = HIGH ? 60 : 40;
  sun.shadow.camera.left = -S; sun.shadow.camera.right = S;
  sun.shadow.camera.top = S; sun.shadow.camera.bottom = -S;
  sun.shadow.bias = -0.0009;
  sun.shadow.normalBias = HIGH ? 0.12 : 0.09;
  scene.add(sun);
  scene.add(sun.target);

  // Horror tier only: a cone rigidly mounted to the camera. Once the sun is
  // crushed to a cold, dim ceiling, this is what reaches anything out toward the
  // fog wall — the frame stops being a landscape and becomes whatever a beam
  // happens to find. Warm-sickly amber against cold fog: the tier's one
  // permitted temperature break.
  //
  // decay 0 (NOT physical 2, and not the 1.1 this was first built with) is the
  // load-bearing choice. Any inverse-power falloff big enough to reach the fog
  // wall at 60-120u is enormous on the 3-8u of ground directly under the camera,
  // and it landed as a searchlight puddle that owned the death frame — measured,
  // then swept. Flat falloff makes the fog the only thing attenuating distance,
  // which is what "the beam reaches as far as anything can be seen" actually
  // means. angle 0.50 rather than the 0.35 first specced: 0.35rad ≈ 20°, well
  // inside the camera's ~33-40° horizontal half-angle, so the cone rim landed as
  // a visible circle in frame. 0.50 + penumbra 0.85 puts the falloff at the
  // frame edge, where it reads as the light failing rather than as a lamp.
  // No shadow map: it would double the shadow cost on the tier already paying
  // for bloom + grade.
  //
  // DREAD_INTENSITY is the DAYLIGHT figure — pose() ramps it to zero as the sun
  // sets, because the beam's whole point is a light that shouldn't be needed at
  // noon. After dark the campfire is already the only light and has to stay the
  // warm anchor the tier subverts; a second source there just bleaches it.
  // Mounted by setGrade, posed off the camera in pose(), freed in disposeDread.
  const DREAD_INTENSITY = 2.4;
  const dread = new THREE.SpotLight(0xe2c98d, DREAD_INTENSITY, 0, 0.50, 0.85, 0);
  dread.castShadow = false;
  let dreadOn = false;
  const _dreadFwd = new THREE.Vector3();

  function setDread(on) {
    if (on === dreadOn) return;
    dreadOn = on;
    if (on) { scene.add(dread); scene.add(dread.target); }
    else { scene.remove(dread); scene.remove(dread.target); }
  }

  // ── World modules ──
  const terrain = createTerrain({ textures, biome: BIOMES.prairie });
  scene.add(terrain.group);

  // Ground backstop: a huge fogged disc below the terrain band. Rays that clear
  // a crest or exit the band hit fogged prairie color instead of the dome's
  // below-horizon haze — without this, falling terrain reads as a pale void.
  // Lambert (not Basic) so it darkens correctly at night, with a low-frequency
  // tiled grass map so near views don't read as flat paint.
  const backstopTex = textures.grassMaps().map.clone();
  backstopTex.repeat.set(260, 260);
  backstopTex.needsUpdate = true;
  const backstop = new THREE.Mesh(
    new THREE.CircleGeometry(1500, 48),
    new THREE.MeshLambertMaterial({ color: toHex('backstopPrairie'), map: backstopTex, fog: true }),
  );
  backstop.rotation.x = -Math.PI / 2;
  backstop.position.y = -4;
  backstop.renderOrder = -5; // after the dome, before world geometry
  scene.add(backstop);

  // Grass tufts — the single biggest "this is a real place" lift for the prairie.
  const grass = createGrass({ terrain, tuftTexture: textures.grassTuftTexture() });
  scene.add(grass.group);
  // Trees, rocks, brush and the far country of each stretch.
  const scenery = createScenery({ terrain, textures, lowDetail: !HIGH });
  scene.add(scenery.group);

  // Particle pool: weather (rain/snow/dust) + wagon dust + campfire embers.
  const vfx = createVfx();
  scene.add(vfx.points);
  vfx.setViewport(window.innerHeight, camera.fov);

  // ── Procedural audio (M6). Gated on first user gesture (autoplay policy);
  // never throws if WebAudio is unavailable. Scene/weather/moving are wired
  // through the same calls that drive the visuals.
  const audio = window.audio || createTrailAudio();
  const AUDIO_SCENE = { travel: 'travel', river: 'river', fort: 'fort', night: 'camp', hunting: 'hunting', death: 'travel', arrival: 'arrival' };
  if (!window.audio) {
    for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
      window.addEventListener(ev, () => audio.start(), { once: true });
    }
    document.addEventListener('visibilitychange', () => (document.hidden ? audio.suspend() : audio.resume()));
  }

  // ── River crossing (M3): carve the terrain channel + mount the water sheet.
  // Mounted on demand (RIVER scene / river preset), torn down on exit.
  let river = null; // { water, dressing, absZ, setback, widthFt, waterY }
  function enterRiver({ widthFt = 230, fordDifficulty = 3 } = {}) {
    if (river) exitRiver();
    const w = ftToWorld(widthFt);
    const halfWidth = w / 2 + 3.0;
    // The near bank has to stay in front of the halted team however wide the
    // river is; a fixed distance put the wagon in the water on big crossings.
    const setback = Math.max(9.5, halfWidth + 3.3);
    const absZ = scrollZ - setback;
    // Cut the channel to a LEVEL bed below the LOWEST ground beside it (both
    // banks and the spot the wagon stands on), then float the water sheet a
    // fixed clearance above that bed — depth is uniform along the whole sheet,
    // so foam hugs only the real shorelines, and water never stands higher than
    // the wagon. An average let a low near bank sit under water.
    const bankY = Math.min(
      terrain.heightAt(0, absZ - (w / 2 + 4)),
      terrain.heightAt(0, absZ + (w / 2 + 4)),
      terrain.heightAt(terrain.trailXAt(scrollZ), scrollZ),
    );
    const bedY = bankY - 1.6;
    terrain.setRiver({ absZ, halfWidth, bedY });
    const water = createRiver({
      waterNormals: textures.waterNormalMaps(),
      widthFt, fordDifficulty, terrain, riverZ: absZ,
      waterY: bedY + 1.25,
    });
    water.group.position.z = -scrollZ; // abs → world (scroll frozen at crossings)
    scene.add(water.group);
    const dressing = createBankDressing({ terrain, riverZ: absZ, textures });
    dressing.position.z = -scrollZ;
    scene.add(dressing);
    river = { water, dressing, absZ, setback, widthFt, waterY: bedY + 1.25 };
    grass.invalidate(); // re-seed tufts around the carved channel
    scenery.invalidate();
    moving = false; // travel halts at a crossing
  }
  function exitRiver() {
    if (!river) return;
    scene.remove(river.water.group);
    scene.remove(river.dressing);
    // The stones are a bare group: free them here. Their rock maps are shared and stay.
    river.dressing.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    river.water.dispose();
    terrain.setRiver(null);
    grass.invalidate();
    scenery.invalidate();
    river = null;
    moving = !REDUCED_MOTION;
  }

  // ── Night camp (M4): campfire + dressing + the party gathered around it.
  let camp = null; // { fire, dressing, savedWalkers: [{x,z,rotY}] }
  function enterCamp() {
    if (camp) exitCamp();
    moving = false; // the wagon is parked for the night
    const fire = createCampfire({ glowTexture: textures.radialGlowTexture() });
    // Fire sits in front-left of the parked wagon, on the ground.
    fire.group.position.set(-3.2, 0, 1.8);
    caravan.add(fire.group);
    const dressing = createCampDressing({ textures });
    dressing.group.position.copy(fire.group.position);
    caravan.add(dressing.group);
    // Gather the party around the fire (saving travel positions to restore).
    const saved = walkers.map((w) => ({ x: w.group.position.x, z: w.group.position.z, rotY: w.group.rotation.y }));
    walkers[0].group.position.set(-1.7, 0, 1.4);
    walkers[0].group.rotation.y = -Math.PI * 0.62; // face the fire
    walkers[1].group.position.set(-4.0, 0, 0.6);
    walkers[1].group.rotation.y = Math.PI * 0.42;
    camp = { fire, dressing, saved };
  }
  function exitCamp() {
    if (!camp) return;
    caravan.remove(camp.fire.group);
    caravan.remove(camp.dressing.group);
    camp.fire.dispose();
    camp.dressing.dispose();
    walkers.forEach((w, i) => {
      w.group.position.x = camp.saved[i].x;
      w.group.position.z = camp.saved[i].z;
      w.group.rotation.y = camp.saved[i].rotY;
    });
    camp = null;
    moving = !REDUCED_MOTION;
  }

  // ── Landmark (M5): fort / Chimney Rock / settlement / etc. The wagon halts
  // short of it, off to one side. landmarks.mjs says where the landmark stands;
  // the ground from the camera to it is levelled so no hill hides it.
  let landmark = null; // { lm, wide }
  // Wide enough to hold the camera, the wagon and the farthest landmark level.
  function levelStage() {
    const absZ = scrollZ - 11;
    terrain.setFlatPad({ absZ, x: -7, radius: 70, y: terrain.heightAt(terrain.trailXAt(scrollZ), scrollZ) });
  }
  function mountLandmark(opts, padded) {
    if (padded) levelStage();
    const at = scrollZ;
    const lm = createLandmark({
      ...opts,
      ground: padded ? toHex(arcSegment.palette.ground) : undefined,
      // No tufts on the trail or under the caravan.
      keepOff: (x, z) => Math.abs(x - terrain.trailXAt(at + z)) < 2.6 || (Math.abs(x) < 4 && z > -7 && z < 6),
    });
    const { x, z, radius } = lm.stage;
    lm.group.position.set(x, terrain.heightAt(x, at + z), z);
    scene.add(lm.group);
    grass.invalidate();
    // The landmark, and the sight line back past the wagon.
    scenery.setClearing([
      { x, absZ: at + z, radius },
      { x: (x - 7) / 2, absZ: at + z / 2, radius: 12 },
      { x: -5, absZ: at + 10, radius: 12 },
    ]);
    return lm;
  }
  // How far to the side the landmark reaches, seen from a preset's camera on
  // level ground: the widest it gets, as a tangent. The ground it stands on
  // (cover, streams, the land behind: `dressing`) runs on out of any frame.
  function widthFrom(p, lm) {
    const eye = new THREE.PerspectiveCamera();
    eye.position.set(...p.cam);
    eye.lookAt(...p.look);
    eye.updateMatrixWorld();
    const { x, z } = lm.stage, v = new THREE.Vector3();
    let wide = 0;
    for (const mesh of lm.group.children) {
      if (mesh.name === 'dressing') continue;
      const at = mesh.geometry.attributes.position;
      for (let i = 0; i < at.count; i++) {
        v.fromBufferAttribute(at, i).add(mesh.position);
        v.x += x; v.z += z;
        v.applyMatrix4(eye.matrixWorldInverse);
        wide = Math.max(wide, Math.abs(v.x / v.z));
      }
    }
    return wide;
  }
  function unmountLandmark(lm) {
    scene.remove(lm.group);
    lm.dispose();
    terrain.setFlatPad(null);
    grass.invalidate();
    scenery.setClearing([]);
  }
  function enterLandmark({ type = 'fort', name = 'Fort Kearney' } = {}) {
    if (landmark) exitLandmark();
    moving = false;
    const lm = mountLandmark({ type, name }, type !== 'river_crossing');
    landmark = { lm, wide: widthFrom(PRESETS.fort, lm) };
  }
  function exitLandmark() {
    if (!landmark) return;
    unmountLandmark(landmark.lm);
    landmark = null;
    moving = !REDUCED_MOTION;
  }

  // ── Hunting: a level meadow and the animals of a hunt field on it. ──
  // lib/hunt-field.mjs decides where every animal is and what a shot hits, from
  // a hunter's eye that never moves. The camera sits on that same eye, so what
  // the player sees under a finger is what the field finds there. This only
  // draws: the 2D scene steps the field.
  let sharp = false, sharpAllowed = true; // setSharp()
  let hunting = null; // { field, y, seen, right: [x, z] }
  let quietMeadow = null; // for a screen opened with no hunt behind it
  const huntField = () => engine?.hunt?.field || (quietMeadow ||= createField());
  // World position of a spot in the field: `u` metres right, `d` metres ahead.
  function onMeadow(u, d) {
    const { cam } = PRESETS.hunting, [rx, rz] = hunting.right; // ahead is (rz, -rx)
    return [cam[0] + d * rz + u * rx, hunting.y, cam[2] - d * rx + u * rz];
  }
  function enterHunting() {
    if (hunting) exitHunting();
    moving = false;
    const { cam, look } = PRESETS.hunting;
    const hx = look[0] - cam[0], hz = look[2] - cam[2], reach = Math.hypot(hx, hz);
    const y = terrain.heightAt(terrain.trailXAt(scrollZ), scrollZ);
    hunting = { field: null, y, seen: 0, right: [-hz / reach, hx / reach] };
    const [x, , z] = onMeadow(0, 13);
    terrain.setFlatPad({ absZ: scrollZ + z, x, radius: 46, y, meadow: true });
    grass.invalidate();
    // Nothing tall between the hunter and the farthest animal.
    scenery.setClearing([{ x, absZ: scrollZ + z, radius: 21 }]);
    setSharp(true);
  }
  function poseHunting() {
    const field = huntField();
    if (field !== hunting.field) { game.clear(); hunting.field = field; hunting.seen = field.marks.at(-1)?.n || 0; }
    game.show(field, onMeadow, Math.atan2(-hunting.right[1], hunting.right[0]));
  }
  // Dirt, or a puff off the hide, where each new shot landed.
  function dustShots() {
    for (const m of hunting.field.marks) {
      if (m.n <= hunting.seen) continue;
      hunting.seen = m.n;
      const [x, y, z] = onMeadow(m.u, m.d);
      vfx.shotDust(x, y + m.y, z, m.hit ? 0.6 : 1);
    }
  }
  function exitHunting() {
    if (!hunting) return;
    game.clear();
    terrain.setFlatPad(null);
    grass.invalidate();
    scenery.setClearing([]);
    setSharp(false);
    hunting = null;
    moving = !REDUCED_MOTION;
  }

  // ── Death (M7): a grave on a rise beside the trail ahead, the party's two
  // walkers standing over it and the wagon waiting back down the trail.
  let death = null; // { stone, saved, x: the trail's own x here }
  function enterDeath({ name = 'Unknown', date = '', cause = '' } = {}) {
    if (death) exitDeath();
    moving = false;
    const stone = createTombstone({ name, date, cause });
    const { cam, look } = PRESETS.death;
    const tx = terrain.trailXAt(scrollZ);
    const gx = look[0], gz = look[2]; // from the trail, like the walkers
    // One level plot for the grave, the mourners, the camera and the wagon.
    const y = terrain.heightAt(tx, scrollZ);
    terrain.setFlatPad({ absZ: scrollZ - 11, x: tx + 3.5, radius: 24, y });
    stone.group.position.set(tx + gx, y, gz);
    stone.group.rotation.y = Math.atan2(cam[0] - gx, cam[2] - gz); // face the camera
    scene.add(stone.group);
    // Walkers are caravan-local; their height follows the ground in pose().
    const saved = walkers.map((w) => ({ x: w.group.position.x, z: w.group.position.z, rotY: w.group.rotation.y }));
    [[gx + 1.7, gz + 3.0], [gx + 2.4, gz + 2.8]].forEach(([x, z], i) => {
      walkers[i].group.position.x = x;
      walkers[i].group.position.z = z;
      walkers[i].group.rotation.y = Math.atan2(x - gx, z - gz); // a walker faces -Z
    });
    grass.invalidate();
    // The grave, the wagon, and the sight line between them.
    scenery.setClearing([
      { x: tx + gx, absZ: scrollZ + gz, radius: 9 },
      { x: tx + gx / 2, absZ: scrollZ + gz / 2, radius: 8 },
      { x: tx, absZ: scrollZ, radius: 6 },
    ]);
    death = { stone, saved, x: tx };
  }
  function exitDeath() {
    if (!death) return;
    scene.remove(death.stone.group);
    death.stone.dispose();
    walkers.forEach((w, i) => {
      const { x, z, rotY } = death.saved[i];
      w.group.position.x = x;
      w.group.position.z = z;
      w.group.rotation.y = rotY;
    });
    terrain.setFlatPad(null);
    grass.invalidate();
    scenery.setClearing([]);
    death = null;
    moving = !REDUCED_MOTION;
  }

  // ── Arrival (M7): Oregon City in its valley — the destination landmark. ──
  let arrival = null;
  function enterArrival() {
    if (arrival) exitArrival();
    moving = false;
    arrival = { lm: mountLandmark({ type: 'destination', name: 'Oregon City', view: 'arrival' }, true) };
  }
  function exitArrival() {
    if (!arrival) return;
    unmountLandmark(arrival.lm);
    arrival = null;
    moving = !REDUCED_MOTION;
  }

  const sky = createSky({ cloudTexture: textures.cloudTexture(), lowDetail: !HIGH });
  scene.add(sky.group);

  // ── Mood arc (Phase D): miles → look ──────────────────────────────────────
  // lib/segments.mjs owns the eight-segment ramp and the cross-fade; this is the
  // ONLY place the 3D layer reads it, and it hands each role to whichever module
  // renders that part of the frame:
  //
  //   ground / groundAlt → terrain.setBiomeBlend   (the 30%)
  //   zenith / horizon / accent → sky.setSegmentTint (the 60% + the 10%, and
  //                                the fog, which follows the tinted horizon)
  //   far → the backstop disc, so rays that clear a crest land in this
  //         segment's distance instead of prairie green
  //
  // Roles are key NAMES throughout — both modules resolve them against
  // palette.mjs themselves, so no hex ever appears here.
  let arcMiles = 0;
  let arcSegment = segmentForMiles(0);
  const _farA = new THREE.Color();
  const _farB = new THREE.Color();
  const _grassA = new THREE.Color();
  const _grassB = new THREE.Color();

  // Crossing a border means new ground, and everything standing on it planted
  // again: far more than one frame can hold. On the move the new look is made
  // out of sight, one heavy job a frame, while the old one stays on screen, and
  // seatArc() then swaps it in whole: never a seam, never a floating tuft.
  // Any other time (a screen change, a frozen frame) it is all done at once.
  const RESEED_MILES = 150; // a longer jump than any day's travel: a loaded game
  let reseed = null; // { miles, jobs, ready } while the next look is being made
  let ahead = null;  // { of, jobs }: the stretch after `of`, made ready in idle frames
  function applyArc(miles) {
    const from = arcMiles;
    arcMiles = Math.max(0, Number(miles) || 0);
    const { a, b, t } = segmentBlend(arcMiles);
    arcSegment = t < 0.5 ? a : b;
    const onTheMove = visible && !frozen && framingName === 'travel' && engine?.state === 'TRAVEL';
    if (!onTheMove || Math.abs(arcMiles - from) > RESEED_MILES) { reseed = null; seatArc(arcMiles); return; }
    if (reseed) return; // it goes on to this mile when it is done
    const jobs = reseedJobs(a, b, t);
    terrain.stageBlend(a, b, t);
    // Nothing heavy to do is the usual case: most miles only shift the colours.
    if (scenery.ready(a, b, t) && !terrain.stagedGround) seatArc(arcMiles);
    else reseed = { miles: arcMiles, jobs, ready: false };
  }
  function* reseedJobs(a, b, t) {
    for (let busy = true; busy;) { // again until nothing is missing: the world scrolls meanwhile
      busy = false;
      for (const part of [terrain.grow(), scenery.grow(a, b, t), grass.grow()]) for (const _ of part) { busy = true; yield; }
    }
  }
  // The live loop's pose: swap in a finished look, or do one more job toward it
  // if this frame has not had one already.
  function poseLive(d) {
    const { work } = terrain;
    work.terrain = work.grass = work.scenery = work.chunks = 0;
    work.live = true;
    if (reseed?.ready) {
      const { miles } = reseed;
      reseed = null;
      seatArc(miles);
      pose(d);
      if (miles !== arcMiles) applyArc(arcMiles);
    } else {
      pose(d);
      if (work.terrain + work.grass + work.scenery === 0) {
        if (reseed) reseed.ready = !!reseed.jobs.next().done;
        else {
          if (ahead?.of !== arcSegment) ahead = { of: arcSegment, jobs: scenery.lookAhead(segmentForMiles(arcSegment.mileEnd + 1)) };
          ahead.jobs.next();
        }
      }
    }
    work.live = false;
  }
  function finishReseed() { if (reseed) { reseed = null; seatArc(arcMiles); } }

  function seatArc(miles) {
    const { a, b, t } = segmentBlend(miles);
    // The quantised half of the terrain blend rewrites vertex heights; grass is
    // scattered on terrain.heightAt(), so it has to re-seed on the same step or
    // tufts hang above (or sink into) the new ground.
    if (terrain.setBiomeBlend(a, b, t)) { grass.invalidate(); scenery.invalidate(); }
    scenery.setSegmentBlend(a, b, t);
    sky.setSegmentTint(a, b, t);
    _farA.setHex(toHex(a.palette.far));
    _farB.setHex(toHex(b.palette.far));
    backstop.material.color.copy(_farA).lerp(_farB, t);
    backstop.position.y = -9; // under the deepest valley: at -4 it showed as dark green pools
    // Tufts follow the segment ground chromaticity (0.65 keeps some green life
    // in every biome — full mix reads as dead AstroTurf on the alkali divide).
    _grassA.setHex(toHex(a.palette.ground));
    _grassB.setHex(toHex(b.palette.ground));
    grass.setTint(_grassA.lerp(_grassB, t), a.biome === 'prairie' && a === b ? 0 : 0.65);
  }

  // Caravan: stationary group at the trail anchor; forward = -Z.
  const caravan = new THREE.Group();
  scene.add(caravan);

  // Inverted-hull outlines (§A10) are a HIGH-tier line item: ~50 extra meshes
  // across the caravan, ~13% of the travel frame's draw calls. The low tier
  // exists for GPUs that already can't hold 30fps — it does not pay for ink.
  const wagon = createWagon({ textures, outline: HIGH });
  wagon.group.rotation.y = -Math.PI / 2; // model forward (-X, tongue) → world -Z
  caravan.add(wagon.group);
  // Authored wagon model: an optional upgrade over the primitives above. Any
  // failure (missing, corrupt, blocked, off-contract) is not an error for the
  // player — the procedural wagon is already on screen and simply stays.
  // Imported lazily so a loader that fails to fetch costs the model, not the
  // whole 3D layer.
  const adopt = (what, file, rig) => import('./hero-models.mjs')
    .then((m) => m.loadModel(`/assets/models/${file}.glb`))
    .then((root) => { if (!killed) rig.adoptModel(root); })
    .catch((err) => console.info(`3D ${what} model not used; keeping the built-in ${what}:`, err?.message || err));
  adopt('wagon', 'wagon', wagon);

  // Yoked pair, with the pole reaching back to the wagon's hitch.
  const team = createOxTeam({ outline: HIGH });
  team.group.position.set(0, 0, -3.0);
  caravan.add(team.group);
  adopt('ox', 'ox', team);

  const walkers = [
    createPioneer({ hat: 'felt', outline: HIGH }),
    createPioneer({ hat: 'bonnet', dress: true, outline: HIGH }),
  ];
  walkers[0].group.position.set(-0.7, 0, 3.04); // behind the tailgate on the camera side: the wagon bed hides him anywhere else
  walkers[1].group.position.set(-2.2, 0, 3.04); // her skirt stays inside the caravan's 2.6 half-width
  for (const w of walkers) caravan.add(w.group);
  adopt('pioneer', 'pioneer-man', walkers[0]);
  adopt('pioneer', 'pioneer-woman', walkers[1]);

  // The animals of the hunt, one draw call each (two or three with ink and shadow).
  const game = createGame({ shadow: HIGH, ink: HIGH });
  scene.add(game.group);
  adopt('deer', 'deer', game.slot('deer'));
  adopt('bison', 'bison', game.slot('buffalo'));
  adopt('rabbit', 'rabbit', game.slot('rabbit'));

  // Baked contact shadow under the wagon (cheap AO, §5a #2), leaning with it.
  // Oxen and walkers carry their own.
  const wagonShadow = createContactShadow(5.0, 2.8, 0.4);
  wagonShadow.position.y = 0.04;
  wagon.group.add(wagonShadow);
  const _hitch = new THREE.Vector3();

  // ── Post: RenderPass → UnrealBloom → OutputPass(ACES) → grade. No pmndrs. ──
  let composer = null;
  let gradePass = null;
  let gradeTier = 'medium'; // tone tiers arrive with the run; harness paths get the default
  const _bufSize = new THREE.Vector2();
  if (HIGH) {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight), 0.35, 0.55, 0.85,
    ));
    composer.addPass(new OutputPass());
    gradePass = new ShaderPass(GRADE_SHADER);
    composer.addPass(gradePass);
    composer.setSize(window.innerWidth, window.innerHeight);
  }

  // Tone tier → grade uniforms. The storm/death overcast scalar rides on top in
  // pose(), so a dust storm or a graveside frame gets a touch more falloff and
  // grain than the same tier does in clear weather.
  // Install the fog model the current tier wants. The horror tier's exponential
  // wall and the other tiers' linear ramp are different THREE objects, so this
  // swaps rather than reconfigures — three re-links fogged materials on its own
  // (WebGLRenderer.setProgram: `material.fog === true && materialProperties.fog
  // !== fog`), and it only fires on an actual tier flip, not per frame. pose()
  // owns the per-frame density/near/far under whichever model is mounted.
  function syncFog() {
    const wantExp2 = gradeTier === 'high';
    if (wantExp2 === !!scene.fog.isFogExp2) return;
    scene.fog = wantExp2
      ? new THREE.FogExp2(HIGH_TONE_FOG, FOG_OPAQUE_AT / Math.max(baseFogFar * HIGH_FOG_SHRINK, 1))
      : new THREE.Fog(LINEAR_FOG_HEX, baseFogNear, baseFogFar);
  }

  // Drawing straight to the screen (the low tier), three.js lays the fog over
  // pixels that are already tone mapped and encoded. That goes wrong twice. The
  // fog's own colour is never tone mapped, so the horror tone's near-black wall
  // came out as pale grey murk: hand it the colour the high tier ends up with (the
  // dark half of NeutralToneMapping, all this fog ever reaches). And half-way
  // through the fog, mixing encoded pixels hides a pale wagon more than mixing
  // light does: thin the fog a little. SCREEN_FOG is fitted to high-tier frames.
  // pose() writes colour and density afresh each time, so this never piles up.
  const SCREEN_FOG = 0.85;
  function fogForScreen() {
    if (composer || gradeTier !== 'high') return;
    scene.fog.density *= SCREEN_FOG;
    const c = scene.fog.color.multiplyScalar(renderer.toneMappingExposure);
    const x = Math.min(c.r, c.g, c.b);
    const toe = x < 0.08 ? x - 6.25 * x * x : 0.04;
    c.setRGB(c.r - toe, c.g - toe, c.b - toe);
  }

  // Film grain for the tier with no grade pass: one square of faint black and
  // white specks, drawn once and tiled by index.html over the 3D canvas. Hashed,
  // not random, so every load gets the same grain.
  const GRAIN_TILE = 256;   // pixels; index.html's --grain-tile is the same number
  const GRAIN_ALPHA = 0.045; // strongest speck, at full storm
  const GRAIN_FPS = 12;
  function grainTile() {
    const c = document.createElement('canvas');
    c.width = c.height = GRAIN_TILE;
    const g = c.getContext('2d');
    const img = g.createImageData(GRAIN_TILE, GRAIN_TILE);
    for (let i = 0; i < GRAIN_TILE * GRAIN_TILE; i++) {
      let h = Math.imul(i ^ (i >>> 15), 0x2c1b3c6d);
      h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
      const n = ((h ^ (h >>> 15)) >>> 0) / 4294967296 - 0.5;
      img.data.fill(n > 0 ? 255 : 0, i * 4, i * 4 + 3);
      img.data[i * 4 + 3] = Math.round(Math.abs(n) * 2 * GRAIN_ALPHA * 255);
    }
    g.putImageData(img, 0, 0);
    return c.toDataURL();
  }

  // The low graphics tier has no post chain, and phones run it, so the horror
  // tone would lose its crushed, drained look exactly where most players are.
  // There the browser does the grade instead: while this class is set,
  // index.html drains the canvas and lays the cold lift, the vignette and the
  // film grain over it (#three-grade). Only the horror tone pays for it; the
  // other tones stay unfiltered on the low tier.
  const cssGrade = document.getElementById('three-grade');
  const cssGrain = document.getElementById('three-grain');
  let cssStorm = -1, cssGrainStep = -1; // what the page was last told
  function syncCssGrade() {
    const on = !composer && gradeTier === 'high';
    document.body.classList.toggle('three-crush', on);
    if (on && cssGrain && !cssGrain.style.backgroundImage) cssGrain.style.backgroundImage = `url(${grainTile()})`;
  }

  // The low tier's half of the grade uniforms pose() writes on the high tier.
  // Both writes are skipped until there is a step to see: twentieths of a storm,
  // and a new grain position GRAIN_FPS times a second of the loop's own clock.
  function poseCssGrade(ov) {
    if (composer || gradeTier !== 'high' || !cssGrade || !cssGrain) return;
    const storm = Math.round(ov * 20) / 20;
    if (storm !== cssStorm) cssGrade.style.setProperty('--storm', cssStorm = storm);
    const step = REDUCED_MOTION ? 0 : Math.floor(fxTime * GRAIN_FPS);
    if (step === cssGrainStep) return;
    cssGrainStep = step;
    // Whole pixels, or the browser would blur the grain between them.
    const jump = (k) => -Math.floor(GRAIN_TILE * (((step % 4096) * k) % 1));
    cssGrain.style.transform = `translate(${jump(0.7548777)}px, ${jump(0.5698403)}px) scale(var(--grain-scale))`;
  }

  function setGrade(tier) {
    gradeTier = tier in GRADE_TIERS ? tier : 'medium';
    // The tier is one look, not three independent knobs: the grade pass, the
    // sky/fog palette clamp, the fog model and the camera spot all move together
    // or the horror tier reads as "someone turned the brightness down".
    sky.setTone(gradeTier);
    scenery.setTone(gradeTier);
    setDread(gradeTier === 'high');
    syncFog();
    syncCssGrade();
    if (!gradePass) return;
    const g = GRADE_TIERS[gradeTier];
    const u = gradePass.uniforms;
    u.uLift.value.set(...g.lift);
    u.uGain.value.set(...g.gain);
    u.uGamma.value.set(...g.gamma);
    u.uSaturation.value = g.saturation;
    u.uVignette.value = g.vignette;
    u.uGrain.value = g.grain;
  }

  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    camera.aspect = w / h;
    camera.fov = fitFov(framing.fov);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    if (composer) composer.setSize(w, h);
    // Grain is hashed per DEVICE pixel, so the grade pass wants the drawing
    // buffer size, not the CSS size (pixelRatio is up to 1.75 on this tier).
    if (gradePass) gradePass.uniforms.uResolution.value.copy(renderer.getDrawingBufferSize(_bufSize));
    vfx.setViewport(h, camera.fov);
  }
  if (gradePass) gradePass.uniforms.uResolution.value.copy(renderer.getDrawingBufferSize(_bufSize));
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);

  // M0: swallow context-loss so the 2D game stays alive; a webglcontextrestored
  // rebuild lands with the full dispose/lifecycle work later in M1.
  // A lost context draws nothing, so step aside (the 2D scenery comes back via
  // three/active.mjs) until the browser hands the context back.
  let contextLost = false;
  let lostTimer = 0; // gives up for this page load if the context stays gone
  const CONTEXT_WAIT_MS = 5000;
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    contextLost = true;
    clearTimeout(lostTimer);
    lostTimer = setTimeout(() => downgrade({ store: false }), CONTEXT_WAIT_MS);
    canvas.style.display = 'none';
    document.body.classList.remove('three-on');
  }, false);
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    clearTimeout(lostTimer);
    if (killed) return;
    resize(); // the new context starts with default buffers and viewport
    rearmGate(); // every shader recompiles; do not judge fps on that
    if (visible) { canvas.style.display = 'block'; document.body.classList.add('three-on'); }
  }, false);

  // ── Per-scene presets (§5a): camera framing + fog depth + time-of-day.
  // Sun/hemi/fog COLOR all derive from the sky palette at todT, so a preset is
  // just framing + atmosphere depth + the fixed sun position on its arc.
  // Every preset re-states every knob — order independence is load-bearing.
  // t null = the hour of the stretch of trail the party is on (sky.mjs LOOKS).
  // Landmarks and the arrival are part of that same day, so they take it too,
  // whatever their own t says; night and death keep their fixed hour.
  const STRETCH_LIT = new Set(['travel', 'river', 'hunting', 'fort', 'arrival']);
  let todT = null;
  const PRESETS = {
    // Front-quarter view: ox team leads into frame-left, wagon right-of-center
    // (rule of thirds), trail receding diagonally — not down the lens axis.
    // Fog far stays INSIDE the terrain band's Z extent (5×60u chunks) so the
    // world edge is always behind haze, never a visible hard line.
    // Only the heading and the lens height are used from cam/look: seatCamera
    // works out the distance and tilt that fit the whole caravan (fit: true).
    travel: { t: null, fov: 38, cam: [-11.0, 2.3, -6.2], look: [0, 1.5, -0.6], fog: [50, 240], lantern: 3.2, fit: true },
    // Elevated establishing shot from the near bank: high enough to look INTO
    // the channel (a grazing camera sees only the far foam shelf, never the
    // deep teal strip), halted wagon frame-left, sun ahead for glints (§5a).
    river: { t: null, fov: 40, cam: [10.5, 6.2, 7.5], look: [-3.6, -0.4, -8.5], fog: [40, 220], lantern: 3.2 },
    // Every landmark screen: a low, level look past the small wagon (right) to
    // the landmark, which landmarks.mjs stages left of centre in the band the
    // 2D title and text panel leave clear.
    fort: { t: 0.50, fov: 44, cam: [-7, 3.4, 24], look: [-7, 1.4, -16], fog: [70, 330], lantern: 3.2 },
    // Intimate, just over seated eye level: the fire circle, the whole wagon
    // behind it and stars above (§5a). The fire is the only warm light.
    night: { t: 0.005, fov: 40, cam: [-9.5, 2.6, 6.5], look: [-1.6, 1.5, 0.4], fog: [16, 90], lantern: 6 },
    // Hunting: the hunter's own eye, on the numbers the hunt field measures with
    // (lib/hunt-field.mjs), looking out over a level meadow. It stands level with
    // the ox heads, wherever the trail sways, so none of the caravan hangs in at
    // the edge of even a very wide window. Only the heading counts from `look`.
    hunting: { t: null, fov: EYE.fov, cam: [11, EYE.height, -4.5], look: [1.3, 0, -22], fog: [60, 280], lantern: 3.2 },
    // Death: grey and overcast (mood applied in pose()); the grave marker fills
    // the middle of the frame, the mourners stand to its left, and the wagon
    // waits back down the trail to its right. x counts from the trail, not from
    // 0, so the wagon stays there however the trail sways.
    death: { t: 0.44, fov: 36, cam: [7.4, 1.9, -24.2], look: [7.2, 0.82, -19.75], fog: [28, 150], lantern: 3.2 },
    // Arrival: warm afternoon, looking down the valley at Oregon City, which
    // stands right of the survivor and score panels.
    arrival: { t: 0.62, fov: 42, cam: [-4, 10, 22], look: [-4, 3.3, -18], fog: [90, 360], lantern: 3.2 },
  };
  // Weather mood: storms grey the sky + pull fog in + emit particles, all from
  // one call, applied in pose() so live + frozen frames match.
  let weatherKind = 'none';
  let weatherIntensity = 0;
  const OVERCAST_BY_KIND = { none: 0, rain: 0.9, snow: 0.5, dust: 0.8 };
  // Overcast tint per kind (sRGB→linear): cool storm grey vs warm dust ochre.
  const OVERCAST_TINT = {
    rain: new THREE.Color(0x9598a0).convertSRGBToLinear(),
    snow: new THREE.Color(0xb9c0cc).convertSRGBToLinear(),
    dust: new THREE.Color(0xc2a065).convertSRGBToLinear(),
  };
  const DEATH_GREY = new THREE.Color(0x8a8c92).convertSRGBToLinear();
  function setWeather(kind, intensity = 1) {
    weatherKind = kind in OVERCAST_BY_KIND ? kind : 'none';
    weatherIntensity = weatherKind === 'none' ? 0 : Math.max(0, Math.min(1, intensity));
    vfx.setWeather(weatherKind, weatherIntensity);
    audio.setWeather(weatherKind, weatherIntensity);
  }

  // `opts` carries live trigger data from the engine state→3D adapter (river
  // width/difficulty, landmark type/name). Defaults preserve the harness's
  // zero-arg calls. The owned-scene mounts read it so a real crossing/landmark
  // renders the server's actual payload, not a hardcoded stand-in.
  function preset(name, opts = {}) {
    const p = PRESETS[name] || PRESETS.travel;
    // A screen change never waits on a look still being made out of sight: the
    // river bed, pads and camera below are all set from the ground as it stands.
    finishReseed();
    // The river preset owns a mounted crossing; every other preset clears it.
    // Fresh trigger data remounts it: one crossing can follow another directly.
    if (name === 'river' && (!river || 'widthFt' in opts)) enterRiver(opts);
    else if (name !== 'river' && river) exitRiver();
    // The night preset owns a mounted camp; every other preset clears it.
    if (name === 'night' && !camp) enterCamp();
    else if (name !== 'night' && camp) exitCamp();
    // The fort preset owns a mounted landmark; every other preset clears it.
    // type/name come from the live `currentLandmark` (server-enriched); the
    // fort defaults are the harness fallback only.
    if (name === 'fort' && (!landmark || 'type' in opts)) enterLandmark({ type: opts.type || 'fort', name: opts.name || 'Fort Laramie' });
    else if (name !== 'fort' && landmark) exitLandmark();
    // Each remaining mounted scene is owned by its matching preset.
    if (name === 'hunting' && !hunting) enterHunting(); else if (name !== 'hunting' && hunting) exitHunting();
    if (name === 'death' && (!death || 'name' in opts)) enterDeath(opts); else if (name !== 'death' && death) exitDeath();
    if (name === 'arrival' && !arrival) enterArrival(); else if (name !== 'arrival' && arrival) exitArrival();
    todT = STRETCH_LIT.has(framingNameOf(name)) ? null : p.t;
    framing = p;
    framingName = framingNameOf(name);
    camera.fov = fitFov(p.fov);
    camera.updateProjectionMatrix(); // pose() below seats the camera on the ground
    baseFogNear = p.fog[0];
    baseFogFar = p.fog[1];
    // The preset's lantern value is the scene's LIT intensity (the camp wants a
    // hotter lamp than a dusk trail); pose() decides how lit it actually is from
    // the sun's elevation, then scales by this gain.
    lanternGain = p.lantern / (PRESETS.travel.lantern || 1);
    audio.setScene(AUDIO_SCENE[name] || 'travel');
    audio.setMoving(moving);
    pose(scrollZ); // re-light + re-pose under the new preset immediately
    rewarm(); // a new screen compiles and uploads; that is not the frame rate
  }

  // ── Animation: everything is a pure function of scrollZ (+ todT) ──
  let scrollZ = 0;
  let framing = PRESETS.travel;
  let framingName = 'travel';
  const _look = new THREE.Vector3();
  const _target = new THREE.Vector3();
  const SIGHT_STEPS = 12;
  let moving = !REDUCED_MOTION;
  let frozen = false;
  let visible = false;
  let baseFogNear = 50;
  let baseFogFar = 240;
  let lanternGain = 1;

  // Deferred until now on purpose: setGrade → syncFog reads baseFogNear/Far, and
  // those are `let`s declared above this line. Calling it up beside the composer
  // build would hit their temporal dead zone. Nothing renders in between.
  setGrade(gradeTier);
  // Seat the arc at mile 0 before the first pose. arc_prairie is the identity
  // segment in both modules (terrain tintMix 0, sky strength 0), so the boot
  // frame is the exact pre-arc frame — the regression baseline.
  applyArc(0);

  function framingNameOf(name) { return PRESETS[name] ? name : 'travel'; }

  // The game's controls live in a 4:3 canvas centred in the window, so every
  // framing is composed for that 4:3 box. A window at least that wide shows the
  // preset's own field of view with extra land at the sides; a narrower one
  // (phone held upright) opens the lens until the box holds the same picture,
  // with extra sky above and ground below. A landmark wider than that box opens
  // the lens further, until all of it is in the window with a little to spare.
  const GAME_ASPECT = 4 / 3;
  const LANDMARK_FILL = 0.96;
  function fitFov(fov) {
    const tan = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const across = Math.max(tan * GAME_ASPECT, landmark ? landmark.wide / LANDMARK_FILL : 0);
    return THREE.MathUtils.radToDeg(2 * Math.atan(Math.max(tan, across / camera.aspect)));
  }

  // The presets are framings relative to level ground at height 0, but the
  // terrain rolls: at an arbitrary mile the subject can sit metres above or
  // below that, which used to leave the lens inside a hillside. Lift the whole
  // framing by the ground height under what it is looking at (the caravan for
  // the river shot, whose look point is down in the carved channel), then raise
  // the lens until nothing it is meant to show is hidden behind a hill.
  // How far the lens must rise for a clear line to `target`. Lifting the lens
  // by R lifts the line by R*(1-s) at fraction s of the way, hence the divide.
  // The last stretch is skipped: ground right beside a subject is the subject's
  // own footing, and no camera height would clear it.
  function clearSightLine(d, target, margin = 1) {
    const c = camera.position;
    let raise = 0;
    for (let i = 0; i <= SIGHT_STEPS; i++) {
      const s = (i / SIGHT_STEPS) * 0.85;
      const ground = terrain.heightAt(c.x + (target.x - c.x) * s, d + c.z + (target.z - c.z) * s);
      const line = c.y + (target.y - c.y) * s;
      raise = Math.max(raise, (ground + margin * (1 - s) - line) / (1 - s));
    }
    return raise;
  }

  // The caravan's fixed footprint: x within 2.6 of the trail, ox heads at -4.8,
  // rear walker at +3.6, 2.7 tall.
  const CARAVAN = { x: 2.6, front: -4.8, rear: 3.6, top: 2.7 };
  // What the lens must have a clear line to: [x, z] on the footprint, low over
  // whichever is higher, the trail or the ground right there. The road is cut
  // into the hills: aimed at chests, the near bank hid the walkers' legs. -2.6 is
  // the near edge of her skirt, not where she stands.
  const ANKLE = 0.1;
  // And over what grows on the bank (0.62 at the tallest, scenery.mjs), which
  // also keeps the lens itself out of the grass.
  const OVERGROWTH = 1;
  const CARAVAN_SIGHT = [[-0.9, -4.6], [0.9, -4.6], [0, -2.6], [0, 0.6], [-1, 1.8], [2.2, 1.2], [-2.6, 3.04], [-0.7, 3.04]];
  // Where the caravan may stand in the game's 4:3 box, -1..1. The controls take
  // the top 80 and bottom 110 of 480 px, which leaves -0.54 to 0.67.
  const SAFE = { x: 0.93, bottom: -0.5, top: 0.63 };

  // The travel shot: fixed heading, everything else solved. Stand far enough
  // back, high enough and tilted just enough that the whole footprint sits in
  // the safe box with its feet near the bottom, which leaves the most sky.
  // Smooth in d, so the live camera glides as the hills go by.
  function seatOnCaravan(d) {
    const p = framing;
    let hx = p.look[0] - p.cam[0], hz = p.look[2] - p.cam[2];
    const reach = Math.hypot(hx, hz);
    hx /= reach; hz /= reach;                    // heading; right of it is (-hz, hx)
    const tanV = Math.tan(THREE.MathUtils.degToRad(p.fov / 2));
    const cx = caravan.position.x, cy = caravan.position.y;
    const mid = (CARAVAN.front + CARAVAN.rear) / 2;
    let back = reach, slide = 0, tilt = 0;
    for (let pass = 0; pass < 5; pass++) {
      const c = camera.position;
      c.set(cx - hx * back - hz * slide, cy + p.cam[1], mid - hz * back + hx * slide);
      let raise = 0;
      for (const [x, z] of CARAVAN_SIGHT) {
        _target.set(cx + x, Math.max(cy, terrain.heightAt(cx + x, d + z)) + ANKLE, z);
        raise = Math.max(raise, clearSightLine(d, _target, OVERGROWTH));
      }
      c.y += raise;
      let low = Infinity, high = -Infinity;
      for (let i = 0; i < 8; i++) {
        const x = cx + (i & 1 ? CARAVAN.x : -CARAVAN.x) - c.x, z = (i & 2 ? CARAVAN.front : CARAVAN.rear) - c.z;
        const rise = Math.atan2(cy + (i & 4 ? CARAVAN.top : 0) - c.y, x * hx + z * hz);
        low = Math.min(low, rise); high = Math.max(high, rise);
      }
      tilt = -low + Math.atan(SAFE.bottom * tanV);   // lowest corner on the bottom line
      let left = Infinity, right = -Infinity;
      for (let i = 0; i < 8; i++) {
        const x = cx + (i & 1 ? CARAVAN.x : -CARAVAN.x) - c.x, z = (i & 2 ? CARAVAN.front : CARAVAN.rear) - c.z;
        const y = cy + (i & 4 ? CARAVAN.top : 0) - c.y, along = x * hx + z * hz;
        const at = (z * hx - x * hz) / ((along * Math.cos(tilt) - y * Math.sin(tilt)) * tanV * GAME_ASPECT);
        left = Math.min(left, at); right = Math.max(right, at);
      }
      if (pass === 4) break;
      const wide = (right - left) / 2 / SAFE.x;
      const tall = (Math.tan(high + tilt) / tanV - SAFE.bottom) / (SAFE.top - SAFE.bottom);
      slide += (left + right) / 2 * back * tanV * GAME_ASPECT;
      back *= Math.max(wide, tall);
    }
    const c = camera.position;
    _look.set(c.x + hx, c.y - Math.tan(tilt), c.z + hz);
    camera.lookAt(_look);
  }

  function seatCamera(d) {
    const p = framing;
    if (p.fit) { seatOnCaravan(d); return; }
    if (hunting) {
      const [x, y, z] = onMeadow(0, 1);
      camera.position.set(p.cam[0], y + EYE.height, p.cam[2]);
      _look.set(x, y + EYE.height - Math.tan(THREE.MathUtils.degToRad(EYE.pitch)), z);
      camera.lookAt(_look);
      return;
    }
    const side = death ? death.x : 0; // the grave is set out from the trail
    const lift = framingName === 'river'
      ? caravan.position.y
      : terrain.heightAt(p.look[0] + side, d + p.look[2]);
    camera.position.set(p.cam[0] + side, p.cam[1] + lift, p.cam[2]);
    _look.set(p.look[0] + side, p.look[1] + lift, p.look[2]);
    // A wide river is set back further: look further out to keep it in frame.
    if (river) _look.z -= (river.setback - 9.5) * 0.5;
    camera.position.y += clearSightLine(d, _look);
    camera.lookAt(_look);
  }

  function pose(d) {
    terrain.update(0, d);
    grass.update(d);
    scenery.update(d);
    // The caravan tracks the trail's sway/height at its own absolute position.
    const tx = terrain.trailXAt(d);
    caravan.position.set(tx, terrain.heightAt(tx, d), 0);
    // Wheels, hooves and feet each stand on the ground under them, which is
    // higher or lower than under the caravan's middle. Camp is level: everything
    // there is placed around the fire. Parked screens stand still, not mid-step.
    const ground = (x, z) => (camp ? 0 : terrain.heightAt(tx + x, d + z) - caravan.position.y);
    const still = !!(river || camp || landmark || hunting || death || arrival);
    seatCamera(d);
    const walked = -d; // wheels, hooves and feet go by ground covered
    wagon.setPhase(walked, { ground });
    team.setPhase(walked, { ground, still, hitch: wagon.hitchPoint(_hitch) });
    walkers.forEach((w, i) => {
      const p = w.group.position;
      p.y = ground(p.x, p.z);
      // Walkers face up the trail; at camp they turn to the fire.
      if (camp) w.group.rotation.y = Math.atan2(p.x - camp.fire.group.position.x, p.z - camp.fire.group.position.z);
      w.setPhase(walked + (i ? 1.1 : 0.2), { ground, still });
    });
    // Overcast darkens the dome + lights BEFORE the sky writes them — driven by
    // weather, or forced grey for the somber death scene.
    let ov = OVERCAST_BY_KIND[weatherKind] * weatherIntensity;
    let ovTint = OVERCAST_TINT[weatherKind];
    if (death) { ov = Math.max(ov, 0.6); ovTint = DEATH_GREY; }
    sky.setOvercast(ov, ovTint);
    // Sun, clouds and key light hang relative to where the camera looks.
    sky.setView(_look.x - camera.position.x, _look.z - camera.position.z);
    // scrollZ drives the ridge/hill silhouette rings' parallax drift, so the
    // horizon slides at a fraction of the foreground's speed instead of being
    // painted on. Same d as setPhase — one motion clock for the whole world.
    sky.update(0, todT, camera.position, d);
    sky.applyTo({ sun, hemi, scene }, todT);
    const sunDir = sky.sunDirAt(todT);
    const hourSun = sky.sunDirAt(sky.hourAt(todT));
    // Lantern rides the sun (§A7): dead glass while the sun is up, burning from
    // dusk through night. Ramps in as the sun drops through ~16° of elevation.
    const duskness = 1 - smoothstep01((hourSun.y - 0.02) / 0.26);
    wagon.setLantern(duskness);
    wagon.lantern.material.emissiveIntensity *= lanternGain;
    // Weather pulls fog in (denser air). A dust storm collapses visibility to a
    // tan murk — that loss of distance IS the storm — so it gets a hard tight
    // fog, not a proportional pull.
    let fogNear, fogFar;
    if (weatherKind === 'dust') {
      fogNear = baseFogNear + (8 - baseFogNear) * weatherIntensity;
      fogFar = baseFogFar + (46 - baseFogFar) * weatherIntensity;
    } else {
      const fogPull = weatherIntensity * 0.55;
      fogNear = baseFogNear * (1 - fogPull * 0.6);
      fogFar = baseFogFar * (1 - fogPull * 0.7);
    }
    // However bad the storm, the farthest animal of a hunt can still be seen.
    if (hunting) { fogNear = Math.max(fogNear, 22); fogFar = Math.max(fogFar, 140); }
    // The horror tier spends that same weather-adjusted far on an exponential
    // wall at half the distance instead of a linear ramp — so a dust storm still
    // collapses visibility, on top of the tier's own shrink, from one number.
    if (scene.fog.isFogExp2) {
      scene.fog.density = FOG_OPAQUE_AT / Math.max(fogFar * HIGH_FOG_SHRINK, 1);
    } else {
      scene.fog.near = fogNear;
      scene.fog.far = fogFar;
    }
    // Re-anchor the sun close to the caravan so the ortho shadow frustum
    // (near 1 / far 120) actually contains the world — sky.applyTo parks it
    // 200u out on the sun arc, far outside the shadow camera.
    sun.position.copy(sky.keyDir).multiplyScalar(34);
    sun.target.position.set(0, 0, 0);
    // Rig the dread cone to the camera from the camera's own quaternion rather
    // than parenting it: the camera is never added to the scene graph (RenderPass
    // takes it directly), so a child light would never be collected. Pure
    // function of the preset's framing + duskness, so freezeAt stays pixel-stable.
    if (dreadOn) {
      _dreadFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
      dread.position.copy(camera.position);
      dread.target.position.copy(camera.position).addScaledVector(_dreadFwd, 40);
      // Rides the same duskness ramp as the lantern, inverted — as the lantern
      // lights, the beam goes out.
      dread.intensity = DREAD_INTENSITY * (1 - duskness);
    }
    if (river) {
      river.water.update(0, fxTime);
      river.water.setSun(sunDir, sun.color);
      river.water.setSky(scene.fog.color);
    }
    if (camp) camp.fire.setPhase(fxTime);
    if (hunting) poseHunting();
    if (gradePass) {
      const g = GRADE_TIERS[gradeTier];
      const u = gradePass.uniforms;
      // The loop's own clock, never wall clock — freezeAt pins it to d. Wrapped
      // so a long session can't grow the hash input past float precision and
      // freeze the grain into a static pattern.
      u.uTime.value = fxTime % 100;
      u.uVignette.value = g.vignette + 0.10 * ov;
      u.uGrain.value = g.grain + 0.02 * ov;
    } else {
      poseCssGrade(ov);
      fogForScreen(); // last: the river's water above wants the plain colour
    }
  }

  // renderer.info auto-resets on every internal render() call, and the composer
  // makes several per frame — accumulate manually so probes see the whole frame.
  renderer.info.autoReset = false;
  function renderOnce() {
    renderer.info.reset();
    // The context's own flag turns before the webglcontextlost event arrives,
    // and three.js throws on a shader it first meets in that gap.
    if (renderer.getContext().isContextLost()) return { calls: 0, triangles: 0 };
    if (composer) composer.render(); else renderer.render(scene, camera);
    return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
  }

  const clock = new THREE.Clock();
  let lastDustAt = 0; // scrollZ of the last dust kick — distance-gated, not time-gated
  let fxTime = 0; // water flows even while the wagon is halted at the bank

  // ── Frame-rate ladder: high → low in place → 2D. Measure real rendered fps over
  // a window; DOWNGRADE_BAD_WINDOWS *consecutive* windows under DOWNGRADE_FPS
  // (one transient stall must not demote a capable GPU) take one step down. No
  // step reloads the page, so the run is never lost.
  const DOWNGRADE_FPS = 24;
  const DOWNGRADE_BAD_WINDOWS = 3; // consecutive sub-target windows before a step
  const WARMUP_FRAMES = 30; // ignore shader-compile spikes on the first ~0.5s
  const SAMPLE_SECS = 3; // window of sampled render time before deciding
  const LONG_FRAME = 0.1; // seconds
  const fpsGate = makeFpsGate({ targetFps: DOWNGRADE_FPS, badWindowsToDowngrade: DOWNGRADE_BAD_WINDOWS });
  let warmupLeft = WARMUP_FRAMES;
  let sampleTime = 0; // accumulated dt over real rendered frames
  let sampleCount = 0; // rendered frames in the window
  let longFrames = 0; // long frames in a row
  let killed = false; // stops the RAF loop once downgraded
  let rafId = 0; // last requestAnimationFrame handle (for cancelAnimationFrame)
  let downgraded = false; // one-shot guard on downgrade()

  // Skip the next frames and drop the part-filled window. The streak of bad
  // windows stays, or a slow machine that keeps changing screens never steps.
  function rewarm() {
    warmupLeft = WARMUP_FRAMES;
    sampleTime = 0; sampleCount = 0; longFrames = 0;
  }

  // The renderer itself changed: start judging it from nothing.
  function rearmGate() {
    rewarm();
    fpsGate.reset();
  }

  function sampleFrame(dt) {
    if (downgraded) return;
    if (warmupLeft > 0) { warmupLeft--; return; }
    if (document.hidden) return;
    // One or two long frames are a tab switch or a hitch and are dropped. A run
    // of them is the machine's real speed, and under 10 fps every frame is one,
    // however long: a machine under 1 fps needs the way down most of all.
    longFrames = dt > LONG_FRAME ? longFrames + 1 : 0;
    if (longFrames > 0 && longFrames < 3) return;
    sampleTime += dt;
    sampleCount++;
    if (sampleTime < SAMPLE_SECS) return;
    const avgFps = sampleCount / sampleTime;
    sampleTime = 0; sampleCount = 0; // always re-arm the next window
    if (sharp && avgFps < SHARP_FPS) { sharpAllowed = false; setSharp(false); rewarm(); return; }
    if (!fpsGate.recordWindow(avgFps)) return;
    if (tier === 'high') setTier('low'); else downgrade();
  }

  // The low tier draws one pixel for each CSS pixel, which leaves an animal 60
  // pixels long a smudge on a phone. The hunt stands still and draws little, so
  // it gets the screen's own sharpness, unless this phone turns out too slow.
  const SHARP_FPS = 40;
  function setSharp(on) {
    on = on && sharpAllowed && tier === 'low' && (window.devicePixelRatio || 1) > 1;
    if (on === sharp) return;
    sharp = on;
    renderer.setPixelRatio(on ? Math.min(window.devicePixelRatio, 1.75) : 1);
    vfx.setSharpness(renderer.getPixelRatio());
  }

  // Down only, while running: what the low tier never builds is switched off.
  function setTier(next) {
    if (next !== 'low' || tier === 'low' || killed) return;
    tier = 'low';
    disposePost(); // render straight to the canvas: it tone maps and encodes itself
    syncCssGrade(); // the horror tone keeps its look without the post chain
    renderer.setPixelRatio(1);
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.map?.dispose(); // rebuilt at the new size on the next render
    sun.shadow.map = null;
    const box = sun.shadow.camera;
    box.left = -40; box.right = 40; box.top = 40; box.bottom = -40;
    box.updateProjectionMatrix();
    sun.shadow.normalBias = 0.09;
    sky.setQuality?.('low');
    scenery?.setQuality?.('low');
    wagon.setOutline?.(false);
    team.setOutline?.(false);
    walkers.forEach((w) => w.setOutline?.(false));
    game.setLook({ shadow: false, ink: false });
    sharp = false;
    resize();
    rearmGate();
    console.warn(`3D stepped down to the low tier: sustained <${DOWNGRADE_FPS} fps.`);
  }

  // Frees only what the post chain owns (render targets and pass materials).
  // Scene geometry/materials/renderer survive downgrade() — accepted: the
  // hidden canvas stops rendering, and a full renderer teardown here risks
  // more than the memory it returns.
  function disposePost() {
    if (!composer) return;
    for (const pass of composer.passes) pass.dispose?.();
    composer.dispose();
    composer = null;
    gradePass = null;
  }

  // The dread spot is the only light this file mounts after init, so it needs an
  // explicit exit alongside the post chain — unmount it AND drop its shadow
  // resources, or a downgrade leaves a live light attached to a dead loop.
  function disposeDread() {
    setDread(false);
    dread.dispose();
  }

  // To 2D, in place. `store` keeps the next week's visits on 2D as well; a lost
  // context is bad luck, not a slow machine, and is not stored.
  function downgrade({ store = true } = {}) {
    if (downgraded) return;
    downgraded = true;
    killed = true; // frame() early-returns AND stops re-scheduling
    if (rafId) cancelAnimationFrame(rafId);
    clearTimeout(lostTimer);
    disposePost();
    disposeDread();
    api.hide(); // free the GPU canvas; the 2D Kaplay layer keeps running under it
    noteFallback({ store });
    console.warn('3D switched off; the game carries on in 2D.');
  }

  function frame() {
    if (killed) return;
    rafId = requestAnimationFrame(frame);
    const dt = clock.getDelta();
    if (!visible || frozen || contextLost) return; // a lost context draws nothing: stand still
    sampleFrame(dt); // only real rendered frames: past the visible/frozen gate
    if (killed) return; // downgrade() may have just fired — skip this frame's render
    fxTime += dt;
    if (moving) scrollZ -= WAGON_SPEED * dt; // forward is -Z
    poseLive(scrollZ);
    // Wagon dust: a puff at each rear wheel every ~0.55u of travel (the vfx
    // emitter has no internal gate — per-frame calls would flood the pool).
    if (moving && lastDustAt - scrollZ > 0.55) {
      lastDustAt = scrollZ;
      const cy = caravan.position.y + 0.1;
      vfx.wagonDust(caravan.position.x - 1.02, cy, 1.25);
      vfx.wagonDust(caravan.position.x + 1.02, cy, 1.25);
    }
    // Campfire embers rise from the flame tip. localToWorld walks the full
    // parent chain (fire → caravan → scene) and updates world matrices, so it
    // already yields world coords — no extra caravan transform.
    if (camp) {
      const tip = camp.fire.group.localToWorld(camp.fire.firePos.clone());
      vfx.embers(tip.x, tip.y, tip.z);
    }
    if (hunting) dustShots();
    vfx.update(dt);
    renderOnce();
  }
  frame();
  pose(0); // build the first terrain band + light state eagerly

  const api = {
    THREE, renderer, scene, camera, sun, hemi,
    get composer() { return composer; },
    get tier() { return tier; },
    get gfx() { return tier; },
    setTier,
    // Test seam: feeds the frame-rate ladder one frame time, in seconds.
    sampleFrame,
    terrain, scenery, sky, wagon, team, walkers, vfx,
    preset, renderOnce,
    get lantern() { return wagon.lantern; },
    // Once downgraded the renderer is dead for this page load: a later world
    // state must not put a frozen canvas back in front of the player.
    show() {
      if (killed) return;
      visible = true;
      if (!contextLost) { canvas.style.display = 'block'; document.body.classList.add('three-on'); }
      resize();
    },
    hide() { visible = false; canvas.style.display = 'none'; document.body.classList.remove('three-on'); frozen = false; },
    // True only while the world is really being drawn. The 2D scenes read this
    // (three/active.mjs) to decide whether to draw their own scenery.
    get active() { return visible && !killed && !contextLost; },
    // Where the caravan is; goes down as it travels, stands still while paused or halted.
    get scrollZ() { return scrollZ; },
    // 'glb' once the authored wagon has swapped in, else 'procedural'.
    get wagonModel() { return wagon.model; },
    // The same for the ox team and the two walkers.
    get teamModel() { return team.model; },
    get walkerModels() { return walkers.map((w) => w.model); },
    get gameModels() { return game.models; },
    /** The field being drawn while a hunt is on, and the meadow's height. */
    get hunt() { return hunting && { field: hunting.field, y: hunting.y }; },
    // Give up on 3D for this page load (the frame-rate gate calls the same
    // function). The 2D game carries on underneath.
    downgrade() { downgrade(); },
    // Reduced motion wins: the caravan never walks for a player who asked for
    // stillness, whatever the scene requests.
    setMoving(m) { if (killed) return; moving = !!m && !REDUCED_MOTION; audio.setMoving(moving); },
    setWeather,
    setGrade,
    get grade() { return gradeTier; },
    // Drive the mood arc directly, for the screenshot harness and for probes
    // that want a mile marker without forging a signed GameState. Pure: same
    // miles + same preset → same pixels.
    setMiles(m) { applyArc(m); pose(scrollZ); },
    get segment() {
      return { id: arcSegment.id, biome: arcSegment.biome, name: arcSegment.name, miles: arcMiles };
    },
    // Read-only view of the active weather so tests (Builder D) can observe what
    // the state→3D bridge set. Mirrors the closure vars setWeather writes.
    get weather() { return { kind: weatherKind, intensity: weatherIntensity }; },
    audio,
    get camp() { return camp; },
    // Read-only facts for tests: where the water and the wagon's ground stand.
    get river() { return river && { widthFt: river.widthFt, waterY: river.waterY }; },
    get caravanY() { return caravan.position.y; },
    // Deterministically warm the campfire ember pool: emit from the fire tip +
    // step the seeded particle sim N times. Used by the night screenshot so the
    // still shows rising embers (the live emitter is rate-gated per frame).
    emitCampEmbers(steps, dt = 1 / 60) {
      if (!camp) return;
      for (let i = 0; i < steps; i++) {
        const tip = camp.fire.group.localToWorld(camp.fire.firePos.clone());
        vfx.embers(tip.x, tip.y, tip.z);
        vfx.simulate(1, dt);
      }
    },
    // Warm wagon trail dust for stills (live dust is gated on moving frames;
    // freezeAt alone never emits). Mirrors emitCampEmbers for dry travel shots.
    emitWagonDust(steps, dt = 1 / 60) {
      for (let i = 0; i < steps; i++) {
        const cy = caravan.position.y + 0.1;
        vfx.wagonDust(caravan.position.x - 1.02, cy, 1.25);
        vfx.wagonDust(caravan.position.x + 1.02, cy, 1.25);
        vfx.simulate(1, dt);
      }
    },
    // Pin the world to scroll-distance d and render one frame synchronously.
    // Pure function of (d, current preset, the hunt's field) → identical pixels across runs
    // (fxTime is pinned to d too, so water phase is deterministic).
    freezeAt(d) { frozen = true; finishReseed(); scrollZ = d; fxTime = d; pose(d); return renderOnce(); },
    unfreeze() { frozen = false; },
    ready: true,
  };

  // ── state→3D adapter (THREEJS_REBUILD_PLAN §3.4, status-correction P0) ──
  // Before this, the bridge only show/hid the canvas, so in real play the world
  // was stuck on the constant-scroll travel preset — blind to river, landmark,
  // death, hunting, arrival. Map each world state to its camera preset and feed
  // the server's trigger payload (`data` === `res.trigger_data`, also mirrored
  // on engine.currentRiver / engine.currentLandmark). Read-only: never mutates
  // state, never calls the API. Non-world states hide the canvas (the 2D event/
  // menu UI shows over the body background) — overlay cohesion is a later pass.
  if (engine && engine.on) {
    // The run's tone tier lives at GameState.settings.tone_tier (worker/src/
    // types.ts Settings). engine.tone is the accessor the 2D scenes read, kept
    // last in the chain as the fallback; medium when there is no run at all
    // (harness and test paths mount the world with no signed state).
    const toneTier = () => {
      const gs = engine.gameState;
      return (gs && gs.settings && gs.settings.tone_tier)
        || (gs && gs.simulation && gs.simulation.tone_tier)
        || engine.tone
        || 'medium';
    };
    let shown = null; // the screen the world is dressed for
    const applyState = (to, data) => {
      shown = to;
      if (killed) return; // 3D gave up: no terrain, models or audio for a dead canvas
      if (!WORLD_STATES.has(to)) { api.hide(); return; }
      setGrade(toneTier());
      // Before the preset: preset() poses immediately, and pose() reads the
      // terrain biome and sky tint this call installs.
      applyArc(engine.milesTraveled);
      switch (to) {
        case 'TRAVEL':
          preset('travel');
          // After the preset, which restarts the wagon when it leaves a halted
          // screen. 3D can also finish loading while the player is paused.
          api.setMoving(!engine._advancePaused);
          break;
        case 'RIVER': {
          const r = data || engine.currentRiver || {};
          preset('river', {
            widthFt: r.width_ft ?? r.width,
            fordDifficulty: r.ford_difficulty ?? r.difficulty,
          });
          break;
        }
        case 'LANDMARK': {
          const lm = data || engine.currentLandmark || {};
          // type union (fort|natural|river_crossing|settlement|destination)
          // matches landmarks.mjs 1:1. EXCEPT river_crossing: its landmark
          // model is dry bank dressing (the water sheet is owned by the RIVER
          // state / enterRiver), so the fort preset would paint a ferry on dry
          // land. A river_crossing landmark (e.g. the mile-83 Kansas Crossing,
          // emitted as a LANDMARK waypoint before the river check) is just a
          // waypoint here — show the travel world, not a dry ferry.
          if (lm.type === 'river_crossing') { preset('travel'); break; }
          preset('fort', { type: lm.type, name: lm.name });
          break;
        }
        case 'HUNTING':
          preset('hunting');
          break;
        case 'DEATH': {
          const d = data || {};
          const date = d.date || engine.currentDate;
          preset('death', {
            name: d.name || 'Unknown',
            date: date ? engine.formatDate(date) : '',
            // The same words death.js shows on the 2D stone.
            cause: (d.cause || 'unknown causes').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
          });
          break;
        }
        case 'ARRIVAL':
          preset('arrival');
          break;
      }
      // Weather is 2D-only in scenes/travel.js, so the 3D rain/snow/dust never
      // fired in real play — bridge it here from the same miles the game uses.
      // The four travel-world states (incl. a river_crossing LANDMARK routed to
      // the travel preset above) get deterministic weatherForMiles; DEATH and
      // ARRIVAL are clear so the somber/welcoming moods read uncluttered.
      if (to === 'DEATH' || to === 'ARRIVAL') {
        setWeather('none', 0);
      } else {
        const w = weatherForMiles(engine.milesTraveled);
        setWeather(w.kind, w.intensity);
      }
      api.show();
    };
    engine.on('stateChange', ({ to, data }) => applyState(to, data));
    engine.on('advancePaused', ({ paused }) => { if (shown === 'TRAVEL') api.setMoving(!paused); });
    // The bundle loads after boot, so a resumed game can already be standing
    // at a river or fort: pick up the current screen instead of waiting for
    // the next transition.
    if (WORLD_STATES.has(engine.state)) applyState(engine.state);
    // stateChange is NOT enough for the mood arc. engine.transition() only fires
    // when a day's advance produced a trigger; the routine case (`default:` in
    // the advance handler) just schedules the next advance, so a party can cover
    // hundreds of miles without one — and the arc would sit frozen on whichever
    // segment the last landmark happened to be in. `daysAdvanced` fires on every
    // advance, triggered or not, which is the clock miles actually move on.
    // No pose() here: the render loop already poses every visible frame, and a
    // hidden or frozen world re-poses on its next preset().
    engine.on('daysAdvanced', () => { if (!killed) applyArc(engine.milesTraveled); });
  }

  window.__three = api;
  return api;
}
