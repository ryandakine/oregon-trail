// public/three/sky.mjs — Oregon Trail 3D render layer: procedural sky (M1).
//
// Architecture constraints:
//   • Plain ESM, no build step. `three` and `three/addons/...` resolve via the
//     importmap in index.html against /vendor/three/.
//   • Owns EXACTLY this file. No edits to any other file.
//   • ALL randomness deterministic (seeded LCG / coordinate-hash). No Math.random().
//   • Dispose-friendly: every GPU resource is reachable via the returned object.
//   • update(dt, t, cameraPos) is a pure function of t for visual state — no
//     wall-clock dependency. dt is used only for cloud drift (also driven by t).
//
// PALETTE anchors from draw.mjs (RGB → 0xRRGGBB):
//   sky          [109,128,250] 0x6d80fa
//   skyPale      [168,201,255] 0xa8c9ff
//   skyDawn      [255,190,130] 0xffbe82
//   skyDusk      [200,120,100] 0xc87864
//   skyTwilight  [58,64,112]   0x3a4070
//   skyNight     [30,30,60]    0x1e1e3c
//   sunCore      [255,238,175] 0xffeaaf
//   sunGlow      [255,215,130] 0xffd782
//   moon         [226,228,216] 0xe2e4d8
//   skyNightHorizon     [42,42,74]   0x2a2a4a
//   skyTwilightHorizon  [58,50,80]   0x3a3250
//   sicklyHorizon       [197,208,122] 0xc5d07a  (not used but noted)
//   silhouetteFar       [32,38,62]   0x20263e
//   silhouetteNear      [22,28,48]   0x161c30
//
// TONE TIER (§C2 / Phase D): setTone('high') installs a post-lerp CLAMP, not a
// second keyframe table. The time-of-day lerp runs exactly as it always did and
// the result is then crushed against a horror ceiling — so the sun still rises,
// dusk still turns, the day still moves, it just can never climb out. One table
// keeps the arc honest; a parallel table would drift from it within a week.

import * as THREE from 'three';
import { PALETTE } from '../lib/palette.mjs';

// ─── Seeded LCG ─────────────────────────────────────────────────────────────
// Lehmer / Park-Miller LCG.  All procedural randomness routes through here so
// runs produce identical geometry for pixel-diff regression.

function lcgCreate(seed) {
  let s = (seed >>> 0) || 1;
  return function () {
    // multiplier 1664525, increment 1013904223 (Numerical Recipes)
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ─── Palette helpers ─────────────────────────────────────────────────────────

function rgb(r, g, b) {
  // Palette values are sRGB bytes (from palette.mjs); three.js lights/shaders work
  // in LINEAR space. Passing sRGB bytes through raw systematically over-brightens
  // and desaturates the whole sky/fog/light pipeline (ACES then renders it as a
  // pastel wash — verified by probing uZenith at runtime).
  return new THREE.Color(r / 255, g / 255, b / 255).convertSRGBToLinear();
}

/** Named key from palette.mjs → linear THREE.Color */
function prgb(key) {
  const c = PALETTE[key];
  return rgb(c[0], c[1], c[2]);
}

// Memoised prgb for the per-frame mood-arc path — setSegmentTint runs on every
// miles change and prgb allocates.
const _prgbCache = new Map();
function pkey(key) {
  let c = _prgbCache.get(key);
  if (!c) {
    c = prgb(key);
    _prgbCache.set(key, c);
  }
  return c;
}

function lerpColor(out, a, b, t) {
  out.r = a.r + (b.r - a.r) * t;
  out.g = a.g + (b.g - a.g) * t;
  out.b = a.b + (b.b - a.b) * t;
  return out;
}

// Hermite (smoothstep) ease in [0,1]
function smoothstep(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

// ─── Time-of-day keyframes ────────────────────────────────────────────────────
// t in [0, 1): 0 = midnight, 0.25 = dawn, 0.50 = noon, 0.75 = dusk.
//
// Each entry: { zenith, horizon, sunColor, sunIntensity,
//               hemiSky, hemiGround, hemiIntensity,
//               fogColor, ambientBoost }
//
// All THREE.Color instances are pre-allocated and reused.  lerpPalette()
// writes into a pre-allocated output object to avoid per-frame allocations.

const KEYS = [
  // t=0.00  midnight
  {
    t: 0.00,
    zenith:        prgb('skyNight'),
    horizon:       prgb('skyNightHorizon'),
    sunColor:      rgb(100, 110, 180),   // cool blue moonlight
    sunIntensity:  0.12,
    hemiSky:       rgb(40, 50, 90),
    hemiGround:    rgb(20, 25, 35),
    hemiIntensity: 0.10,
    fogColor:      rgb(25, 28, 52),
    ambientBoost:  0.0,
  },
  // t=0.20  pre-dawn twilight
  {
    t: 0.20,
    zenith:        prgb('skyTwilight'),
    horizon:       prgb('skyTwilightHorizon'),
    sunColor:      rgb(180, 140, 100),
    sunIntensity:  0.30,
    hemiSky:       rgb(80, 85, 130),
    hemiGround:    rgb(48, 44, 64),   // tinted toward the twilight horizon's purple-blue — a flat (45,50,50) reads as neutral gray here
    hemiIntensity: 0.18,
    fogColor:      rgb(60, 58, 88),
    ambientBoost:  0.05,
  },
  // t=0.25  dawn
  {
    t: 0.25,
    zenith:        prgb('sky'),
    horizon:       prgb('skyDawn'),
    sunColor:      prgb('sunGlow'),
    sunIntensity:  1.40,
    hemiSky:       prgb('skyPale'),
    hemiGround:    prgb('hemiGround'),
    hemiIntensity: 0.30,
    fogColor:      rgb(220, 185, 150),
    ambientBoost:  0.10,
  },
  // t=0.38  morning (between dawn and noon)
  {
    t: 0.38,
    zenith:        prgb('sky'),
    horizon:       rgb(138, 172, 242),   // skyPale deepened — pure skyPale washes white under ACES
    sunColor:      prgb('sunCore'),
    sunIntensity:  2.60,
    hemiSky:       rgb(207, 232, 255),
    hemiGround:    prgb('hemiGround'),
    hemiIntensity: 0.50,
    fogColor:      rgb(184, 212, 232),
    ambientBoost:  0.15,
  },
  // t=0.50  noon
  {
    t: 0.50,
    zenith:        rgb(85, 110, 240),    // slightly deeper blue at zenith
    horizon:       prgb('skyPale'),
    sunColor:      prgb('sunCore'),
    sunIntensity:  3.00,
    hemiSky:       rgb(207, 232, 255),
    hemiGround:    prgb('hemiGround'),
    hemiIntensity: 0.55,
    fogColor:      rgb(190, 215, 235),
    ambientBoost:  0.18,
  },
  // t=0.68  golden hour approach
  {
    t: 0.68,
    zenith:        rgb(109, 128, 200),
    horizon:       rgb(230, 160, 100),
    sunColor:      rgb(255, 220, 140),   // warm gold
    sunIntensity:  2.50,
    hemiSky:       rgb(200, 210, 255),
    hemiGround:    rgb(90, 80, 45),
    hemiIntensity: 0.42,
    fogColor:      rgb(210, 175, 135),
    ambientBoost:  0.12,
  },
  // t=0.75  dusk
  {
    t: 0.75,
    zenith:        prgb('skyTwilight'),
    horizon:       prgb('skyDusk'),
    sunColor:      rgb(220, 100, 60),    // fiery dusk
    sunIntensity:  1.20,
    hemiSky:       rgb(140, 110, 160),
    hemiGround:    rgb(70, 50, 35),
    hemiIntensity: 0.22,
    fogColor:      rgb(160, 105, 88),
    ambientBoost:  0.08,
  },
  // t=0.85  after-sunset twilight
  {
    t: 0.85,
    zenith:        rgb(40, 44, 90),
    horizon:       rgb(80, 55, 90),
    sunColor:      rgb(120, 80, 100),
    sunIntensity:  0.25,
    hemiSky:       rgb(60, 65, 110),
    hemiGround:    rgb(30, 30, 40),
    hemiIntensity: 0.12,
    fogColor:      rgb(50, 48, 78),
    ambientBoost:  0.02,
  },
  // t=1.00  wraps back to midnight (duplicate entry for wrap math)
  {
    t: 1.00,
    zenith:        rgb(30, 30, 60),
    horizon:       rgb(42, 42, 74),
    sunColor:      rgb(100, 110, 180),
    sunIntensity:  0.12,
    hemiSky:       rgb(40, 50, 90),
    hemiGround:    rgb(20, 25, 35),
    hemiIntensity: 0.10,
    fogColor:      rgb(25, 28, 52),
    ambientBoost:  0.0,
  },
];

// Pre-allocated output for lerpPalette — zero per-frame heap.
const _pal = {
  zenith:        new THREE.Color(),
  horizon:       new THREE.Color(),
  sunColor:      new THREE.Color(),
  sunIntensity:  0,
  hemiSky:       new THREE.Color(),
  hemiGround:    new THREE.Color(),
  hemiIntensity: 0,
  fogColor:      new THREE.Color(),
  ambientBoost:  0,
};

function lerpPalette(t) {
  // Find the bracketing keyframes.
  let lo = KEYS[0], hi = KEYS[KEYS.length - 1];
  for (let i = 0; i < KEYS.length - 1; i++) {
    if (t >= KEYS[i].t && t < KEYS[i + 1].t) {
      lo = KEYS[i];
      hi = KEYS[i + 1];
      break;
    }
  }
  const span = hi.t - lo.t;
  const raw  = span < 1e-9 ? 0 : (t - lo.t) / span;
  const f    = smoothstep(raw);   // hermite ease

  lerpColor(_pal.zenith,     lo.zenith,     hi.zenith,     f);
  lerpColor(_pal.horizon,    lo.horizon,    hi.horizon,    f);
  lerpColor(_pal.sunColor,   lo.sunColor,   hi.sunColor,   f);
  lerpColor(_pal.hemiSky,    lo.hemiSky,    hi.hemiSky,    f);
  lerpColor(_pal.hemiGround, lo.hemiGround, hi.hemiGround, f);
  lerpColor(_pal.fogColor,   lo.fogColor,   hi.fogColor,   f);
  _pal.sunIntensity  = lo.sunIntensity  + (hi.sunIntensity  - lo.sunIntensity)  * f;
  _pal.hemiIntensity = lo.hemiIntensity + (hi.hemiIntensity - lo.hemiIntensity) * f;
  _pal.ambientBoost  = lo.ambientBoost  + (hi.ambientBoost  - lo.ambientBoost)  * f;
  return _pal;
}

// ─── Horror-tier clamp ────────────────────────────────────────────────────────
// Anchors the lerped palette is crushed toward on the high tone tier. Every one
// is value-compressed already, so the clamp can't be escaped by a bright hour.

const HIGH_ZENITH   = rgb(58, 64, 112);   // skyTwilight — the lid the sky never lifts off
const HIGH_HORIZON  = rgb(38, 44, 62);
const HIGH_SICKLY   = rgb(120, 128, 74);  // sicklyHorizon, value-compressed — the ONE accent
const HIGH_FOG      = rgb(16, 20, 34);
const HIGH_HEMI_SKY = rgb(52, 60, 84);
const HIGH_HEMI_GND = rgb(18, 20, 26);
const HIGH_SUN      = rgb(138, 148, 164); // cold slate: no warm key survives the tier

/** Linear fog colour the high tier settles on. Read-only — copy, never mutate. */
export const HIGH_TONE_FOG = HIGH_FOG;

// Amplitude of the sickly band mixed back into the horizon AFTER the crush, so
// desaturation can't eat it. Restraint: this is the only chroma left in frame.
const HIGH_SICKLY_MIX = 0.13;
const HIGH_STAR_DIM   = 0.34;
const HIGH_CLOUD_TINT = 0.42;
const HIGH_CLOUD_FADE = 0.55;

// Crush one colour: pull it toward the tier anchor, drain chroma, then cap
// luminance. Order matters — desaturating after the cap would let a bright hour
// keep its value, and capping before the mix would let the anchor raise it.
function crush(c, anchor, mix, sat, ceil) {
  c.lerp(anchor, mix);
  const l = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
  c.r = l + (c.r - l) * sat;
  c.g = l + (c.g - l) * sat;
  c.b = l + (c.b - l) * sat;
  if (l > ceil) c.multiplyScalar(ceil / l);
  return c;
}

// ─── Mood arc: per-segment tint ───────────────────────────────────────────────
// Same architecture as the tone tier: one time-of-day table, then a post-lerp
// stage that pulls the result toward the segment. A parallel per-segment
// keyframe table would have to re-state the whole day eight times and would
// drift from this one within a week.
//
// How hard each biome pulls. prairie is 0 by design — mile 0 renders the exact
// pixels it rendered before the arc existed, which is the regression baseline
// the other seven are read against. The ramp climbs toward the segments the
// player reaches late, so the trail visibly leaves home behind.
const SEGMENT_STRENGTH = {
  prairie: 0,
  river_valley: 0.45,
  bluffs: 0.75,
  foothills: 0.70,
  snow: 0.80,
  desert: 0.85,
  forest: 0.90,
  arrival: 0.55,
};
const SEGMENT_STRENGTH_DEFAULT = 0.6;

// Budget from the colour script: zenith + horizon are the 60%, the accent is
// the 10%. hemi carries the same colours into the lighting so the ground is lit
// by the segment's own sky rather than by prairie light.
const SEG_ZENITH   = 0.62;
const SEG_HORIZON  = 0.68;
const SEG_ACCENT   = 0.14;
const SEG_HEMI_SKY = 0.35;
const SEG_HEMI_GND = 0.55;
// Atmospheric perspective: the far ridge takes more of the segment's `far` than
// the nearer hill line does.
const SEG_RIDGE = 0.55;
const SEG_HILL  = 0.40;

// ─── Sun/moon direction ───────────────────────────────────────────────────────
// t in [0,1).  Sun rises NE, arcs south, sets NW.  Moon follows −sunDir.
// Elevation arc: peaks at noon (t=0.5), below horizon for t in [~0.0, ~0.18]
// and [~0.82, ~1.0].  Azimuth sweeps 180° over the visible arc.

const _sunDir = new THREE.Vector3();

function sunDirAt(t) {
  // Map t to an angle: 0=midnight → π below horizon, 0.5=noon → π/2 above.
  const angle = (t - 0.25) * 2 * Math.PI; // -π/2 at midnight, +π/2 at noon
  const elevation = Math.sin(angle);       // -1..+1, positive = above horizon

  // Azimuth: sweeps from east (t=0.25 dawn) through south (t=0.5) to west (t=0.75)
  const azimuth = (t - 0.5) * Math.PI;    // -π/2..+π/2 across the day arc

  // Never exactly zenith: cap elevation slightly below 1.
  const elev = Math.max(-1, Math.min(0.98, elevation));

  // Convert spherical to cartesian (Y-up world):
  //   x = cos(elev)*sin(azimuth)   (+x = east)
  //   y = sin(elev)                (+y = up)
  //   z = cos(elev)*cos(azimuth)   (+z = south/toward camera)
  const cosE = Math.sqrt(1 - elev * elev);
  _sunDir.set(
    cosE * Math.sin(azimuth),
    elev,
    cosE * Math.cos(azimuth),
  );
  return _sunDir.clone().normalize();
}

// ─── Dome shader ──────────────────────────────────────────────────────────────
// 3-stop vertical gradient (zenith / horizon / below-horizon haze) driven by
// uniforms updated each frame.  Sun glow: two phong lobes (wide warm + tight
// core) toward uSunDir.  Moon disc lobe at -uSunDir, faded in at night.
// Stars are rendered separately (see star geometry below).

const DOME_VERT = /* glsl */`
  varying vec3 vWorldPos;
  void main() {
    vWorldPos = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const DOME_FRAG = /* glsl */`
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uHaze;       // below-horizon haze colour
  uniform vec3 uSunDir;     // normalised; moon is at -uSunDir
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  uniform float uMoonStrength;  // 0=day, 1=night
  uniform float uNightFade;     // 0=day, 1=night  (for stars / moon)

  varying vec3 vWorldPos;

  void main() {
    vec3 dir = normalize(vWorldPos);

    // ── 3-stop vertical gradient ──
    float y = dir.y;                          // -1 (nadir) .. +1 (zenith)
    // Blue must arrive CLOSE to the horizon: at typical gameplay camera angles
    // the visible sky band is y in [0.0, 0.3], so a 0.6 blend ceiling renders
    // the whole frame in horizon color (washed white at midday).
    float aboveHorizon = smoothstep(-0.08, 0.14, y);
    float skyBlend     = smoothstep(0.02,  0.32, y);
    // Horizon warmth concentrates on the SUN's side of the sky (dawn/dusk glow
    // hugging the sun azimuth) instead of ringing the whole horizon — a uniform
    // warm ring mixed with blue reads as milky overcast.
    vec3 flatDir = normalize(vec3(dir.x, 0.0, dir.z));
    vec3 flatSun = normalize(vec3(uSunDir.x, 0.0001, uSunDir.z));
    float sunSide = pow(max(dot(flatDir, flatSun), 0.0), 2.5);
    vec3 horizonCol = mix(mix(uHorizon, uZenith, 0.55), uHorizon, sunSide);
    vec3 col = mix(uHaze, horizonCol, aboveHorizon);
    col = mix(col, uZenith, skyBlend * aboveHorizon);

    // ── Sun: wide warm glow + tight core ──
    float sunDot  = max(dot(dir, uSunDir), 0.0);
    float sunWide = pow(sunDot, 8.0);
    float sunCore = pow(sunDot, 90.0);
    col += uSunColor * uSunIntensity * sunWide * 0.28;
    col += uSunColor * uSunIntensity * sunCore * 0.60;

    // ── Moon disc at -sunDir (night only) ──
    vec3 moonDir = -uSunDir;
    float moonDot  = max(dot(dir, moonDir), 0.0);
    float moonWide = pow(moonDot, 14.0);
    float moonDisc = pow(moonDot, 800.0);
    // Moon colour from draw.mjs palette: [226,228,216]
    vec3 moonCol = vec3(0.887, 0.894, 0.847);
    col += moonCol * uMoonStrength * moonWide * 0.12;
    col += moonCol * uMoonStrength * moonDisc * 1.20;

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ─── Stars ────────────────────────────────────────────────────────────────────
// Deterministic Points geometry.  Faded by uNightFade uniform.

const STAR_COUNT = 380;
const STAR_SEED  = 0x57A125;   // arbitrary constant; never change (pixel-diff)

function buildStars() {
  const rng = lcgCreate(STAR_SEED);
  const positions = new Float32Array(STAR_COUNT * 3);
  const sizes     = new Float32Array(STAR_COUNT);

  for (let i = 0; i < STAR_COUNT; i++) {
    // Fibonacci-sphere-ish but cheap: rejection-sample upper hemisphere bias,
    // then full sphere — deterministic via LCG.
    const u     = rng() * 2 - 1;           // cos(inclination)
    const theta = rng() * 2 * Math.PI;     // azimuth
    const sinI  = Math.sqrt(Math.max(0, 1 - u * u));
    // Position on radius 580 (just inside dome at 600).
    positions[i * 3]     = sinI * Math.cos(theta) * 580;
    positions[i * 3 + 1] = u * 580;
    positions[i * 3 + 2] = sinI * Math.sin(theta) * 580;
    sizes[i] = 1.2 + rng() * 2.4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('size',     new THREE.BufferAttribute(sizes,     1));

  const mat = new THREE.PointsMaterial({
    color: 0xe8e8f0,
    size: 2.0,
    sizeAttenuation: false,
    fog: false,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });

  const stars = new THREE.Points(geo, mat);
  stars.renderOrder = -9;
  return stars;
}

// ─── Clouds ───────────────────────────────────────────────────────────────────
// Two deterministic billboarded-sprite decks: a high slow deck and a lower,
// smaller, ~2x-faster deck (parallax-by-speed, not by depth — both decks live
// in the camera-following sky group). Positions/phases seeded; drift
// integrates time t (pure function, no internal wall-clock).

const CLOUD_WRAP_X   = 500;         // half-width of the x wrap range, both decks

const CLOUD_SEED     = 0xC10ADF5;
const CLOUD_COUNT    = 26;
const CLOUD_Y_MIN    = 120;
const CLOUD_Y_MAX    = 200;
const CLOUD_Z_MIN    = -80;
const CLOUD_Z_MAX    = 120;

const CLOUD_LOW_SEED  = 0x8B2E44D1;
const CLOUD_LOW_COUNT = 14;
const CLOUD_LOW_Y_MIN = 55;
const CLOUD_LOW_Y_MAX = 95;
const CLOUD_LOW_Z_MIN = -70;
const CLOUD_LOW_Z_MAX = 100;

/**
 * Build one deck of billboarded cloud sprites from a seeded LCG.
 * Returns records (not parallel arrays) so update() can iterate one deck
 * or both without per-frame index juggling.
 */
function buildCloudDeck(cloudTexture, {
  seed, count, wrapX, yMin, yMax, zMin, zMax,
  scaleMin, scaleMax, driftMin, driftMax, tint, renderOrder,
}) {
  const rng = lcgCreate(seed);
  const clouds = [];

  for (let i = 0; i < count; i++) {
    const mat = new THREE.SpriteMaterial({
      map: cloudTexture,
      transparent: true,
      fog: false,
      depthWrite: false,
      opacity: 0.82,
    });
    const sprite = new THREE.Sprite(mat);

    const scaleW = scaleMin + rng() * (scaleMax - scaleMin);
    const scaleH = scaleW * (0.35 + rng() * 0.20);
    sprite.scale.set(scaleW, scaleH, 1);

    const startX = (rng() * 2 - 1) * wrapX;
    const y      = yMin + rng() * (yMax - yMin);
    const z      = zMin + rng() * (zMax - zMin);
    sprite.position.set(startX, y, z);

    sprite.renderOrder = renderOrder;
    clouds.push({
      sprite,
      wrapX,
      phase: startX,                          // x-drift phase, [-wrapX, wrapX)
      drift: driftMin + rng() * (driftMax - driftMin), // world-units / t-unit
      tint,                                    // color multiplier (deck darkening)
    });
  }

  return clouds;
}

// ─── Distant silhouette bands ─────────────────────────────────────────────────
// Two parallax backdrop rings (far mountain ridgeline, nearer hill line) that
// fill the horizon behind the terrain band. Each is a closed ring of quads
// around the full azimuth (radius fixed, height jagged) so it reads correctly
// no matter which way a scene's camera preset looks — the terrain's own
// ±90u half-width can't do that, only a feature centred on the viewer can.
// Flat unlit MeshBasicMaterial with fog:true — no lighting, but the scene fog
// hazes them out at distance for the same atmospheric-perspective effect the
// dome's own haze blend uses. Height noise comes from the seeded LCG, then a
// couple of wrap-around triangular smoothing passes so it reads as a
// continuous skyline instead of per-vertex jitter.

function smoothRingHeights(values, passes) {
  const n = values.length;
  let src = values;
  for (let p = 0; p < passes; p++) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const prev = src[(i - 1 + n) % n];
      const cur  = src[i];
      const next = src[(i + 1) % n];
      out[i] = (prev + cur * 2 + next) / 4;
    }
    src = out;
  }
  return src;
}

function buildSilhouetteRing({ seed, segments, radius, baseHeight, variance, bottomY, baseColor, renderOrder }) {
  const rng = lcgCreate(seed);
  const raw = new Float32Array(segments);
  for (let i = 0; i < segments; i++) raw[i] = rng();
  const heights = smoothRingHeights(raw, 2);

  const positions = new Float32Array(segments * 2 * 3); // top + bottom vert per segment
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    const sx  = Math.sin(ang) * radius;
    const sz  = Math.cos(ang) * radius;
    const topY = baseHeight + heights[i] * variance;
    const vi = i * 6;
    positions[vi]     = sx; positions[vi + 1] = topY;  positions[vi + 2] = sz;
    positions[vi + 3] = sx; positions[vi + 4] = bottomY; positions[vi + 5] = sz;
  }

  const indices = new Uint16Array(segments * 6);
  for (let i = 0; i < segments; i++) {
    const ni = (i + 1) % segments;
    const a = i * 2, b = i * 2 + 1;     // this segment: top, bottom
    const c = ni * 2, d = ni * 2 + 1;   // next segment: top, bottom
    const k = i * 6;
    indices[k] = a; indices[k + 1] = b; indices[k + 2] = c;
    indices[k + 3] = b; indices[k + 4] = d; indices[k + 5] = c;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  // BackSide: the camera sits inside the ring looking out, same convention as
  // the dome — draws the inward-facing surface regardless of winding.
  const mat = new THREE.MeshBasicMaterial({
    color: baseColor,
    // Unfogged: at this distance scene fog would flatten both rings to the
    // fog colour, a pale wall brighter than the sky behind it. The horizon
    // wash in update() does the aerial perspective instead.
    fog: false,
    side: THREE.BackSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = renderOrder;

  return { mesh, geo, mat, radius };
}

const RIDGE_SEED     = 0x51D6E17;
const RIDGE_SEGMENTS = 56;
const RIDGE_RADIUS   = 160;
const RIDGE_BASE_H   = 14;
const RIDGE_VARIANCE = 30;
const RIDGE_PARALLAX = 0.1;  // fraction of world scroll

const HILL_SEED     = 0x2A9C443;
const HILL_SEGMENTS = 48;
const HILL_RADIUS   = 110;
const HILL_BASE_H   = 6;
const HILL_VARIANCE = 10;
const HILL_PARALLAX = 0.3;   // fraction of world scroll

const SILHOUETTE_BOTTOM_Y = -40; // well below any terrain sample; hides the seam

// ─── Main factory ─────────────────────────────────────────────────────────────

/**
 * createSky({ cloudTexture, lowDetail })
 *
 * @param {Object}       opts
 * @param {THREE.Texture} opts.cloudTexture  — Caller-supplied sprite texture.
 *
 * @returns {{
 *   group:     THREE.Group,
 *   update:    (dt: number, t: number, cameraPos: THREE.Vector3, scrollZ?: number) => void,
 *   sunDirAt:  (t: number) => THREE.Vector3,
 *   applyTo:   (targets: { sun, hemi, scene }, t: number) => object,
 *   setTone:   (tier: 'low'|'medium'|'high') => void,
 *   setSegmentTint: (a: object|null, b: object, t: number) => void,
 *   dispose:   () => void,
 * }}
 */
export function createSky({ cloudTexture, lowDetail = false } = {}) {
  const group = new THREE.Group();
  group.name = 'sky';

  // ── Dome ──
  const domeGeo = new THREE.SphereGeometry(600, 32, 20);

  const domeUniforms = {
    uZenith:        { value: new THREE.Color(0x1e1e3c) },
    uHorizon:       { value: new THREE.Color(0x2a2a4a) },
    uHaze:          { value: new THREE.Color(0x18182e) },
    uSunDir:        { value: new THREE.Vector3(0, 1, 0) },
    uSunColor:      { value: new THREE.Color(0xffeaaf) },
    uSunIntensity:  { value: 0.12 },
    uMoonStrength:  { value: 1.0 },
    uNightFade:     { value: 1.0 },
  };

  const domeMat = new THREE.ShaderMaterial({
    uniforms:       domeUniforms,
    vertexShader:   DOME_VERT,
    fragmentShader: DOME_FRAG,
    side:           THREE.BackSide,
    fog:            false,
    depthWrite:     false,
  });

  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.renderOrder = -10;
  group.add(dome);

  // ── Stars ──
  const stars = buildStars();
  group.add(stars);

  // ── Clouds: high slow deck + low fast deck ──
  // 40 large alpha-blended sprites are pure fill-rate — the cost that hurts
  // exactly the GPUs the fps-gate protects. Low tier keeps the old 11-sprite
  // budget in one deck and skips the low deck entirely.
  const cloudsHigh = buildCloudDeck(cloudTexture, {
    seed: CLOUD_SEED, count: lowDetail ? 11 : CLOUD_COUNT, wrapX: CLOUD_WRAP_X,
    yMin: CLOUD_Y_MIN, yMax: CLOUD_Y_MAX, zMin: CLOUD_Z_MIN, zMax: CLOUD_Z_MAX,
    scaleMin: 100, scaleMax: 260, driftMin: 0.3, driftMax: 1.2,
    tint: 1.0, renderOrder: -8,
  });
  const cloudsLow = lowDetail ? [] : buildCloudDeck(cloudTexture, {
    seed: CLOUD_LOW_SEED, count: CLOUD_LOW_COUNT, wrapX: CLOUD_WRAP_X,
    yMin: CLOUD_LOW_Y_MIN, yMax: CLOUD_LOW_Y_MAX, zMin: CLOUD_LOW_Z_MIN, zMax: CLOUD_LOW_Z_MAX,
    scaleMin: 45, scaleMax: 125, driftMin: 0.6, driftMax: 2.4,
    tint: 0.8, renderOrder: -7,
  });
  const clouds = cloudsHigh.concat(cloudsLow);
  const cloudGroup = new THREE.Group();
  for (const c of clouds) cloudGroup.add(c.sprite);
  group.add(cloudGroup);

  // ── Distant silhouette bands: far ridge + nearer hill line ──
  const ridge = buildSilhouetteRing({
    seed: RIDGE_SEED, segments: RIDGE_SEGMENTS, radius: RIDGE_RADIUS,
    baseHeight: RIDGE_BASE_H, variance: RIDGE_VARIANCE, bottomY: SILHOUETTE_BOTTOM_Y,
    baseColor: prgb('silhouetteFar'), renderOrder: -9.4,
  });
  const hill = buildSilhouetteRing({
    seed: HILL_SEED, segments: HILL_SEGMENTS, radius: HILL_RADIUS,
    baseHeight: HILL_BASE_H, variance: HILL_VARIANCE, bottomY: SILHOUETTE_BOTTOM_Y,
    baseColor: prgb('silhouetteNear'), renderOrder: -9.2,
  });
  group.add(ridge.mesh);
  group.add(hill.mesh);
  const _ridgeColor = prgb('silhouetteFar');
  const _hillColor  = prgb('silhouetteNear');
  const _tmpBandColor = new THREE.Color();

  // ── Internal state ──
  const _tmpSunDir = new THREE.Vector3();

  // Overcast 0..1 — storms grey the dome, desaturate + dim the sun, raise cloud
  // cover. Applied to the palette in both update() and applyTo() so the dome,
  // lights, and fog all darken together (particles alone don't read as a storm).
  let _overcast = 0;
  const _ovTint = rgb(150, 152, 156); // overwritten by setOvercast(v, color)
  function applyOvercast(pal) {
    const k = _overcast;
    if (k <= 0) return pal;
    pal.zenith.lerp(_ovTint, 0.72 * k);
    pal.horizon.lerp(_ovTint, 0.82 * k);
    pal.fogColor.lerp(_ovTint, 0.78 * k);
    pal.hemiSky.lerp(_ovTint, 0.6 * k);
    pal.sunColor.lerp(_ovTint, 0.7 * k);
    pal.sunIntensity *= (1 - 0.78 * k);
    pal.hemiIntensity *= (1 - 0.18 * k);
    return pal;
  }

  // Mood arc 0..1 — how far this stretch of trail is from prairie. Zero means
  // no segment has been set (or the segment is prairie), and applySegment is a
  // no-op, so every pre-arc caller renders unchanged.
  let _segStrength = 0;
  const _segZenith  = new THREE.Color();
  const _segHorizon = new THREE.Color();
  const _segGround  = new THREE.Color();
  const _segFar     = new THREE.Color();
  const _segAccent  = new THREE.Color();

  function segLerp(out, keyA, keyB, t) {
    out.copy(pkey(keyA)).lerp(pkey(keyB), t);
  }

  /**
   * Mood arc: cross-fade the sky toward a segment's palette.
   * `a`/`b` are segments from lib/segments.mjs — anything carrying
   * { biome, palette: { zenith, horizon, ground, far, accent } } works — and
   * `t` is that module's already-eased cross-fade weight. Pass null to leave
   * the arc (identity).
   */
  function setSegmentTint(a, b, t) {
    if (!a || !a.palette) { _segStrength = 0; return; }
    const segB = b && b.palette ? b : a;
    const f = t < 0 ? 0 : t > 1 ? 1 : t;
    const sa = SEGMENT_STRENGTH[a.biome] ?? SEGMENT_STRENGTH_DEFAULT;
    const sb = SEGMENT_STRENGTH[segB.biome] ?? SEGMENT_STRENGTH_DEFAULT;
    _segStrength = sa + (sb - sa) * f;
    segLerp(_segZenith,  a.palette.zenith,  segB.palette.zenith,  f);
    segLerp(_segHorizon, a.palette.horizon, segB.palette.horizon, f);
    segLerp(_segGround,  a.palette.ground,  segB.palette.ground,  f);
    segLerp(_segFar,     a.palette.far,     segB.palette.far,     f);
    segLerp(_segAccent,  a.palette.accent,  segB.palette.accent,  f);
  }

  // Runs immediately after the time-of-day lerp and BEFORE overcast and tone,
  // so a storm still greys this segment and the horror tier still crushes it —
  // the arc changes where the day starts from, it never escapes either.
  //
  // Fog takes the SAME segment component as the horizon, in the same order, so
  // the fog==horizon invariant survives the arc: mismatched fog is the single
  // biggest cheap-3D tell and it must not be reintroduced one segment at a time.
  function applySegment(pal) {
    const s = _segStrength;
    if (s <= 0) return pal;
    pal.zenith.lerp(_segZenith, SEG_ZENITH * s);
    pal.horizon.lerp(_segHorizon, SEG_HORIZON * s);
    pal.horizon.lerp(_segAccent, SEG_ACCENT * s);
    pal.fogColor.lerp(_segHorizon, SEG_HORIZON * s);
    pal.fogColor.lerp(_segAccent, SEG_ACCENT * s);
    pal.hemiSky.lerp(_segZenith, SEG_HEMI_SKY * s);
    pal.hemiGround.lerp(_segGround, SEG_HEMI_GND * s);
    return pal;
  }

  // Tone tier. Only 'high' does anything; low/medium are identity, so the
  // classroom and default tiers render the exact pixels they always did.
  let _high = false;
  function setTone(tier) { _high = tier === 'high'; }

  // Runs LAST — after the time-of-day lerp, after the segment tint and after
  // overcast — so a storm or a segment can darken the horror tier further but
  // neither can lighten it back out. (The brief sketched tone-then-overcast;
  // keeping overcast inside the crush is the Phase C invariant and it wins.)
  function applyTone(pal) {
    if (!_high) return pal;
    crush(pal.zenith,     HIGH_ZENITH,   0.70, 0.55, 0.085);
    crush(pal.horizon,    HIGH_HORIZON,  0.66, 0.50, 0.055);
    pal.horizon.lerp(HIGH_SICKLY, HIGH_SICKLY_MIX);
    // Fog keeps its chroma (sat 1) under a much harder value cap: the wall has
    // to read as cold BLUE-black, and draining it leaves flat charcoal.
    crush(pal.fogColor,   HIGH_FOG,      0.90, 1.00, 0.030);
    crush(pal.sunColor,   HIGH_SUN,      0.72, 0.45, 0.550);
    crush(pal.hemiSky,    HIGH_HEMI_SKY, 0.72, 0.55, 0.100);
    crush(pal.hemiGround, HIGH_HEMI_GND, 0.72, 0.55, 0.045);
    pal.sunIntensity  *= 0.50;
    pal.hemiIntensity *= 0.55;
    pal.ambientBoost  *= 0.40;
    return pal;
  }

  // ── update ────────────────────────────────────────────────────────────────
  // Pure function of t for all visual state (dt used only for cloud drift
  // which is also driven by t so remains deterministic across equal-t calls).
  // scrollZ is optional (trailing, default 0) and drives the two silhouette
  // rings' parallax rotation — safe no-op for any caller not yet passing it.

  function update(dt, t, cameraPos, scrollZ = 0) {
    // Ride the camera (dome must follow so it's always centred on the viewer).
    if (cameraPos) {
      group.position.copy(cameraPos);
    }

    const pal = applyTone(applyOvercast(applySegment(lerpPalette(t))));
    const sunDir = sunDirAt(t);

    // ── Dome uniforms ──
    domeUniforms.uZenith.value.copy(pal.zenith);
    domeUniforms.uHorizon.value.copy(pal.horizon);

    // Haze: below-horizon colour blends fog toward the zenith for continuity.
    domeUniforms.uHaze.value.copy(pal.fogColor).lerp(pal.zenith, 0.15);

    domeUniforms.uSunDir.value.copy(sunDir);
    domeUniforms.uSunColor.value.copy(pal.sunColor);
    domeUniforms.uSunIntensity.value = pal.sunIntensity;

    // Night fade: smooth 0 (day) → 1 (night) based on sun elevation.
    const sunElevation = sunDir.y;  // -1..+1
    const nightFade = smoothstep(1 - Math.max(0, Math.min(1, (sunElevation + 0.15) / 0.35)));
    domeUniforms.uMoonStrength.value  = nightFade;
    domeUniforms.uNightFade.value     = nightFade;

    // ── Stars opacity ── (the horror tier gets a sky that barely has any)
    stars.material.opacity = nightFade * (_high ? HIGH_STAR_DIM : 0.95);

    // ── Cloud drift (deterministic: position = phase + driftSpeed * t * fullDayUnits) ──
    // We use t as the time source so the same t always gives the same cloud
    // position, making screenshots pixel-stable.
    const dayUnits = 400;   // world-units to traverse over one full t cycle
    const cloudOpacityDay = 0.82;
    const cloudOpacityNight = 0.22;
    let cloudOpacity = cloudOpacityDay + (cloudOpacityNight - cloudOpacityDay) * nightFade;
    // Overcast thickens the cloud deck.
    cloudOpacity = Math.max(cloudOpacity, 0.45 + 0.5 * _overcast);
    // The horror tier thins and darkens the deck instead — §C9, the sky empties
    // out. Applied after the overcast floor so a storm can't put the clouds back.
    const toneMul = _high ? HIGH_CLOUD_TINT : 1;
    if (_high) cloudOpacity *= HIGH_CLOUD_FADE;

    for (let i = 0; i < clouds.length; i++) {
      const c = clouds[i];
      // Drift along +X; wrap in [-wrapX, +wrapX).
      const rawX = c.phase + c.drift * t * dayUnits;
      const wrap = c.wrapX * 2;
      c.sprite.position.x = ((((rawX + c.wrapX) % wrap) + wrap) % wrap) - c.wrapX;
      c.sprite.material.opacity = cloudOpacity;
      // Grey the clouds toward storm-cloud under overcast; low deck stays
      // slightly darker than the high deck (tint) at all times.
      if (_overcast > 0) {
        c.sprite.material.color.setRGB(
          (1 - 0.35 * _overcast) * c.tint * toneMul,
          (1 - 0.33 * _overcast) * c.tint * toneMul,
          (1 - 0.3 * _overcast) * c.tint * toneMul,
        );
      } else {
        c.sprite.material.color.setRGB(c.tint * toneMul, c.tint * toneMul, c.tint * toneMul);
      }
    }

    // ── Distant silhouette bands: colour toward the horizon (atmospheric
    // perspective — the far ridge washes out more than the nearer hill line)
    // and a slow rotation drift keyed off world scroll (0 with no scrollZ).
    // The segment's `far` role lands here: these two rings ARE the distance
    // band, so a snow divide reads as pale rock on the skyline and a conifer
    // slope as blue-green, before the horizon wash goes on top.
    _tmpBandColor.copy(_ridgeColor);
    if (_segStrength > 0) _tmpBandColor.lerp(_segFar, SEG_RIDGE * _segStrength);
    _tmpBandColor.lerp(pal.horizon, 0.5);
    ridge.mat.color.copy(_tmpBandColor);
    ridge.mesh.rotation.y = (scrollZ * RIDGE_PARALLAX) / RIDGE_RADIUS;

    _tmpBandColor.copy(_hillColor);
    if (_segStrength > 0) _tmpBandColor.lerp(_segFar, SEG_HILL * _segStrength);
    _tmpBandColor.lerp(pal.horizon, 0.35);
    hill.mat.color.copy(_tmpBandColor);
    hill.mesh.rotation.y = (scrollZ * HILL_PARALLAX) / HILL_RADIUS;
  }

  // ── applyTo ───────────────────────────────────────────────────────────────
  // Positions the DirectionalLight, sets hemi colors/intensity, fog color.
  // Returns the current palette entry for the integrator.

  const WAGON_POS = new THREE.Vector3(0, 0, 0);
  const SUN_DIST  = 200;

  function applyTo(targets, t) {
    const pal    = applyTone(applyOvercast(applySegment(lerpPalette(t))));
    const sunDir = sunDirAt(t);

    if (targets.sun) {
      targets.sun.color.copy(pal.sunColor);
      targets.sun.intensity = pal.sunIntensity;
      // Position = wagonPos + sunDir * distance.
      targets.sun.position.copy(WAGON_POS)
        .addScaledVector(sunDir, SUN_DIST);
      // Keep target at wagon position (bootstrap adds sun.target to scene).
      if (targets.sun.target) {
        targets.sun.target.position.copy(WAGON_POS);
      }
    }

    if (targets.hemi) {
      targets.hemi.color.copy(pal.hemiSky);
      targets.hemi.groundColor.copy(pal.hemiGround);
      targets.hemi.intensity = pal.hemiIntensity;
    }

    if (targets.scene && targets.scene.fog) {
      targets.scene.fog.color.copy(pal.fogColor);
    }

    return pal;
  }

  // ── dispose ───────────────────────────────────────────────────────────────
  function dispose() {
    domeGeo.dispose();
    domeMat.dispose();

    stars.geometry.dispose();
    stars.material.dispose();

    for (const c of clouds) {
      c.sprite.material.dispose();
      // Note: cloudTexture is caller-owned; we do not dispose it here.
    }

    ridge.geo.dispose();
    ridge.mat.dispose();
    hill.geo.dispose();
    hill.mat.dispose();
  }

  // v: 0..1 cover. color: optional THREE.Color the dome/light grey toward
  // (cool grey for rain/snow, warm ochre for a dust storm). LINEAR space.
  function setOvercast(v, color) {
    _overcast = Math.max(0, Math.min(1, v));
    if (color) _ovTint.copy(color);
  }

  return {
    group,
    update,
    sunDirAt,
    applyTo,
    setOvercast,
    setTone,
    setSegmentTint,
    dispose,
  };
}
