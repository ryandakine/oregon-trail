// public/three/sky.mjs — Oregon Trail 3D render layer: procedural sky (M1).
//
// Architecture constraints:
//   • Plain ESM, no build step. `three` and `three/addons/...` resolve via the
//     importmap in index.html against /vendor/three/.
//   • ALL randomness deterministic (seeded LCG / coordinate-hash). No Math.random().
//   • Dispose-friendly: every GPU resource is reachable via the returned object.
//   • update(dt, t, cameraPos, scrollZ) is a pure function of the hour (or the
//     stretch of trail), the view and the distance. No wall clock; dt is unused.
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
// second set of looks. The hour or the stretch is worked out as always and the
// result is then crushed against a horror ceiling — so the sun still rises,
// dusk still turns, the day still moves, it just can never climb out. One table
// keeps the arc honest; a parallel table would drift from it within a week.

import * as THREE from 'three';
import { PALETTE } from '../lib/palette.mjs';
import { skyNoiseTexture } from './textures.mjs';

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
//               hemiSky, hemiGround, hemiIntensity }
// Fog has no key of its own: it is always the horizon colour (see solve()).
//
// Used by the screens with a fixed hour (night, death). The travel-world
// screens take their whole look from LOOKS below.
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
  _pal.sunIntensity  = lo.sunIntensity  + (hi.sunIntensity  - lo.sunIntensity)  * f;
  _pal.hemiIntensity = lo.hemiIntensity + (hi.hemiIntensity - lo.hemiIntensity) * f;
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

// ─── Stretch looks ────────────────────────────────────────────────────────────
// Each stretch of trail has its own hour, sun and cloudscape, matched to its
// painting in public/assets/overland/. The travel, river, hunting and landmark
// screens take their light from here; night and death still run on KEYS.
//
// Angles are degrees RELATIVE TO THE CAMERA'S VIEW (0 = straight ahead, minus =
// left), so the sun hangs in the same corner of the picture on every screen.
// `sun` is the sun you see; `key` is where the light on the caravan comes from.
// They differ on purpose: with the sun in frame, honest light would show the
// player only shaded sides. The key swings to the camera's side of the same
// (left) hand, the way a film crew would light it.
//
// horizon is also the fog colour. t is the hour, for the lantern.

const LOOKS = {
  // Gold morning, tall lit clouds, a storm far off to the right.
  arc_prairie: {
    t: 0.29, sun: [-19, 7.2], key: [-102, 44],
    zenith: rgb(52, 100, 184), horizon: rgb(244, 200, 140), glow: rgb(255, 168, 62), glowAmt: 1.0,
    sunColor: rgb(255, 222, 140), keyColor: rgb(255, 192, 112), keyI: 5.4,
    hemiSky: rgb(196, 188, 214), hemiGround: rgb(170, 118, 62), hemiI: 1.95,
    lit: rgb(255, 222, 168), shade: rgb(142, 126, 152), cumulus: 0.95, cirrus: 0.15, cirrusColor: rgb(255, 226, 180),
    deck: 0.95, deckSide: 1, deckColor: rgb(70, 80, 112), rain: 0.75, rays: 0.8, shift: 0.05,
    ridge: rgb(116, 112, 156),
  },
  // Bright river-valley day, tall white clouds.
  arc_platte: {
    t: 0.46, sun: [-27, 15], key: [-105, 52],
    zenith: rgb(30, 98, 206), horizon: rgb(182, 214, 238), glow: rgb(255, 240, 200), glowAmt: 0.45,
    sunColor: rgb(255, 246, 214), keyColor: rgb(255, 244, 218), keyI: 4.8,
    hemiSky: rgb(172, 206, 250), hemiGround: rgb(120, 130, 76), hemiI: 2.08,
    lit: rgb(255, 253, 246), shade: rgb(150, 176, 214), cumulus: 1.0, cirrus: 0.2, cirrusColor: rgb(255, 255, 255),
    deck: 0, deckSide: 0, deckColor: rgb(150, 164, 190), rain: 0, rays: 0.25, shift: 0.31,
    ridge: rgb(82, 118, 166),
  },
  // Clear turquoise, wisps only.
  arc_bluffs: {
    t: 0.42, sun: [-62, 32], key: [-100, 46],
    zenith: rgb(0, 100, 156), horizon: rgb(158, 210, 212), glow: rgb(255, 236, 200), glowAmt: 0.25,
    sunColor: rgb(255, 240, 206), keyColor: rgb(255, 232, 196), keyI: 5.0,
    hemiSky: rgb(150, 200, 222), hemiGround: rgb(186, 112, 66), hemiI: 1.95,
    lit: rgb(255, 250, 240), shade: rgb(140, 178, 196), cumulus: 0.0, cirrus: 1.0, cirrusColor: rgb(226, 242, 244),
    deck: 0, deckSide: 0, deckColor: rgb(120, 150, 170), rain: 0, rays: 0, shift: 0.5,
    ridge: rgb(140, 116, 128),
  },
  // Soft sun coming through lavender cloud.
  arc_sweetwater: {
    t: 0.34, sun: [-17, 6.8], key: [-100, 42],
    zenith: rgb(112, 120, 194), horizon: rgb(226, 214, 220), glow: rgb(255, 208, 120), glowAmt: 0.85,
    sunColor: rgb(255, 232, 170), keyColor: rgb(255, 232, 196), keyI: 4.2,
    hemiSky: rgb(196, 194, 236), hemiGround: rgb(130, 128, 96), hemiI: 2.08,
    lit: rgb(255, 240, 224), shade: rgb(146, 134, 184), cumulus: 0.9, cirrus: 0.6, cirrusColor: rgb(250, 232, 236),
    deck: 0.4, deckSide: 1, deckColor: rgb(148, 138, 186), rain: 0, rays: 0.7, shift: 0.67,
    ridge: rgb(134, 130, 176),
  },
  // Cold storm light: a heavy lid with one warm break.
  arc_divide: {
    t: 0.31, sun: [-13, 8.5], key: [-95, 48],
    zenith: rgb(70, 74, 110), horizon: rgb(176, 178, 204), glow: rgb(255, 204, 150), glowAmt: 0.55,
    sunColor: rgb(255, 224, 180), keyColor: rgb(228, 230, 250), keyI: 4.6,
    hemiSky: rgb(166, 176, 216), hemiGround: rgb(170, 176, 200), hemiI: 2.73,
    lit: rgb(232, 214, 212), shade: rgb(92, 92, 128), cumulus: 0.7, cirrus: 0, cirrusColor: rgb(220, 220, 236),
    deck: 1.0, deckSide: 0, deckColor: rgb(66, 68, 98), rain: 0, rays: 0.35, shift: 0.82,
    ridge: rgb(108, 112, 150),
  },
  // Pink and orange sunset.
  arc_snake: {
    t: 0.735, sun: [-24, 2.4], key: [-96, 42],
    zenith: rgb(38, 52, 126), horizon: rgb(250, 158, 122), glow: rgb(255, 112, 44), glowAmt: 1.1,
    sunColor: rgb(255, 188, 96), keyColor: rgb(255, 206, 142), keyI: 4.6,
    hemiSky: rgb(180, 164, 224), hemiGround: rgb(176, 124, 84), hemiI: 1.95,
    lit: rgb(255, 150, 118), shade: rgb(150, 78, 128), cumulus: 0.7, cirrus: 0.75, cirrusColor: rgb(255, 104, 112),
    deck: 0, deckSide: 0, deckColor: rgb(120, 70, 120), rain: 0, rays: 0.2, shift: 0.18,
    ridge: rgb(126, 84, 132),
  },
  // Low sun between the hills, shafts of light.
  arc_blue_mtns: {
    t: 0.30, sun: [-18, 7.8], key: [-104, 40],
    zenith: rgb(52, 106, 180), horizon: rgb(196, 210, 218), glow: rgb(255, 206, 104), glowAmt: 0.8,
    sunColor: rgb(255, 230, 150), keyColor: rgb(255, 224, 164), keyI: 4.5,
    hemiSky: rgb(164, 200, 220), hemiGround: rgb(84, 104, 66), hemiI: 2.08,
    lit: rgb(255, 238, 206), shade: rgb(118, 138, 182), cumulus: 1.0, cirrus: 0.1, cirrusColor: rgb(255, 244, 226),
    deck: 0, deckSide: 0, deckColor: rgb(110, 128, 160), rain: 0, rays: 1.3, shift: 0.43,
    ridge: rgb(70, 104, 140),
  },
  // Warm late afternoon, rays over the valley.
  arc_willamette: {
    t: 0.66, sun: [-17, 7.6], key: [-100, 44],
    zenith: rgb(62, 110, 186), horizon: rgb(240, 214, 178), glow: rgb(255, 180, 72), glowAmt: 1.0,
    sunColor: rgb(255, 224, 140), keyColor: rgb(255, 208, 140), keyI: 4.8,
    hemiSky: rgb(184, 198, 232), hemiGround: rgb(150, 132, 70), hemiI: 1.95,
    lit: rgb(255, 224, 170), shade: rgb(134, 128, 164), cumulus: 1.0, cirrus: 0.2, cirrusColor: rgb(255, 230, 190),
    deck: 0.6, deckSide: 1, deckColor: rgb(84, 96, 130), rain: 0, rays: 1.1, shift: 0.93,
    ridge: rgb(104, 118, 158),
  },
};
const LOOK_COLORS = ['zenith', 'horizon', 'glow', 'sunColor', 'keyColor', 'hemiSky', 'hemiGround', 'lit', 'shade', 'cirrusColor', 'deckColor', 'ridge'];
const LOOK_NUMBERS = ['t', 'glowAmt', 'keyI', 'hemiI', 'cumulus', 'cirrus', 'deck', 'deckSide', 'rain', 'rays', 'shift'];

function makeLook() {
  const l = { sun: [0, 0], key: [0, 0] };
  for (const k of LOOK_COLORS) l[k] = new THREE.Color();
  for (const k of LOOK_NUMBERS) l[k] = 0;
  return l;
}

function blendLooks(out, a, b, f) {
  for (const k of LOOK_COLORS) lerpColor(out[k], a[k], b[k], f);
  for (const k of LOOK_NUMBERS) out[k] = a[k] + (b[k] - a[k]) * f;
  for (const k of ['sun', 'key']) for (let i = 0; i < 2; i++) out[k][i] = a[k][i] + (b[k][i] - a[k][i]) * f;
  return out;
}

const DEG = Math.PI / 180;

// ─── Dome shader ──────────────────────────────────────────────────────────────
// The whole sky in one draw: gradient, sun, moon, and three kinds of cloud read
// from two small textures. It replaced 40 blended sprites, which cost 40 draw
// calls and far more fill than this does.
//
// Works in degrees around the camera's view: az 0 is straight ahead, el 0 the
// horizon. The one seam in az is directly behind the lens.

const DOME_VERT = /* glsl */`
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const DOME_FRAG = /* glsl */`
  uniform sampler2D uClouds;
  uniform sampler2D uNoise;
  uniform vec2 uView;          // horizontal view direction (x, z)
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uHaze;          // at and under the horizon: exactly the fog colour
  uniform vec3 uMoonDir;
  uniform vec2 uSun;           // az, el in degrees
  uniform vec3 uSunColor;
  uniform float uSunStrength;
  uniform vec3 uGlow;
  uniform float uGlowAmt;
  uniform vec3 uLit;
  uniform vec3 uShade;
  uniform vec3 uCirrusColor;
  uniform vec3 uDeckColor;
  uniform vec4 uCover;         // cumulus, cirrus, deck, deck on the right side only
  uniform float uRain;
  uniform float uMoonStrength; // 0=day, 1=night
  uniform float uDrift;        // cloud drift, in turns of the bank

  varying vec3 vDir;

  // Light one sample of the cloud bank from the sun's side of the sky.
  vec4 cloud(vec4 c, vec2 toSun, float near) {
    vec3 n = vec3(c.rg * 2.0 - 1.0, 0.0);
    n.z = sqrt(max(0.0, 1.0 - dot(n.xy, n.xy)));
    vec3 l = normalize(vec3(toSun + vec2(0.0, 9.0), 12.0));
    float k = smoothstep(0.0, 0.95, dot(n, l)) * mix(0.15, 1.0, smoothstep(0.05, 0.65, c.b));
    vec3 col = mix(uShade, uLit, k);
    // Thin edges in front of the sun burn bright.
    col += uGlow * uGlowAmt * near * (0.25 + 0.9 * (1.0 - c.a));
    return vec4(col, c.a);
  }

  void main() {
    vec3 dir = normalize(vDir);
    float az = degrees(atan(dir.z * uView.x - dir.x * uView.y, dot(dir.xz, uView)));
    float el = degrees(asin(clamp(dir.y, -1.0, 1.0)));
    float up = max(el, 0.0);

    // Blue has to arrive CLOSE to the horizon: the travel shot sees el 0 to 13.
    vec3 col = mix(uHorizon, uZenith, 1.0 - exp(-up / 6.5));

    // ── Sun: a warm band on its side of the horizon, a halo, a disc ──
    vec2 toSun = vec2((uSun.x - az) * cos(radians(el)), uSun.y - el);
    float ds = length(toSun);
    float band = exp(-up / 3.5) * exp(-abs(toSun.x) / 22.0);
    float halo = exp(-ds / 8.0);
    col = mix(col, uGlow, clamp((band * 0.6 + halo * 0.8) * uGlowAmt, 0.0, 0.92));
    float disc = smoothstep(1.35, 0.95, ds) * 5.0 + exp(-ds / 1.6) * 1.5 + exp(-ds / 5.0) * 0.45;
    col += uSunColor * disc * uSunStrength;

    // ── Moon ──
    float moonDot = max(dot(dir, uMoonDir), 0.0);
    col += vec3(0.887, 0.894, 0.847) * uMoonStrength
         * (pow(moonDot, 14.0) * 0.12 + pow(moonDot, 9000.0) * 1.6);

    float nearSun = exp(-ds / 7.0) * uSunStrength;

    // ── High wisps ──
    float cirrus = texture2D(uNoise, vec2(az / 95.0 + el / 38.0 + uDrift, el / 26.0 - az / 210.0)).g;
    #ifdef SKY_HIGH
      cirrus *= 0.45 + 0.8 * texture2D(uNoise, vec2(az / 31.0 + el / 14.0 + uDrift, el / 9.0 - az / 70.0)).g;
      cirrus *= 1.25;
    #endif
    cirrus = smoothstep(0.30, 0.80, cirrus) * uCover.y * smoothstep(1.5, 7.0, el);
    col = mix(col, uCirrusColor + uGlow * nearSun * 0.4, cirrus * 0.85);

    // ── Cumulus: a far bank on the horizon, and a nearer, larger, faster one ──
    float part = 1.0 - (1.0 - smoothstep(1.5, 5.0, ds)) * uSunStrength; // clouds stand aside for the sun
    vec4 b = texture2D(uClouds, vec2(az / 120.0 + uDrift * 1.8 + 0.37, (el - 4.0) / 30.0));
    #ifdef SKY_HIGH
      // Fine noise frays the edges, so the clouds are vapour and not dough.
      float fray = texture2D(uNoise, vec2(az / 14.0 + uDrift * 8.0, el / 14.0)).b - 0.5;
      b.a = smoothstep(0.12, 0.88, b.a + fray * 0.55 * (1.0 - b.a * 0.6));
      b.b += fray * 0.35;
    #endif
    b = cloud(b, toSun, nearSun);
    col = mix(col, b.rgb, b.a * uCover.x * 0.95 * smoothstep(4.0, 7.0, el) * part);
    vec4 a = texture2D(uClouds, vec2(az / 72.0 + uDrift, el / 15.0));
    #ifdef SKY_HIGH
      float frayA = texture2D(uNoise, vec2(az / 9.0 + uDrift * 8.0, el / 9.0)).b - 0.5;
      a.a = smoothstep(0.12, 0.88, a.a + frayA * 0.5 * (1.0 - a.a * 0.6));
      a.b += frayA * 0.35;
    #endif
    a = cloud(a, toSun, nearSun);
    // Distance pales the lowest clouds into the horizon.
    a.rgb = mix(col, a.rgb, smoothstep(-1.0, 6.0, el));
    col = mix(col, a.rgb, a.a * uCover.x * smoothstep(0.2, 2.2, el) * smoothstep(15.0, 13.0, el) * part);

    // ── Storm deck: a dark lid with a ragged hem, sometimes on the right only ──
    vec2 duv = vec2(az / 80.0 + uDrift, el / 30.0);
    float n1 = texture2D(uNoise, duv).r;
    float side = mix(1.0, smoothstep(-8.0, 26.0, az + (n1 - 0.5) * 34.0), uCover.w);
    #ifdef SKY_HIGH
      n1 = n1 * 0.7 + 0.3 * texture2D(uNoise, duv * 3.1).r;
    #endif
    float hem = smoothstep(3.0, 8.5, el + (n1 - 0.5) * 9.0 - (1.0 - side) * 14.0);
    float lid = hem * uCover.z * smoothstep(0.0, 0.5, side);
    vec3 deckCol = mix(uDeckColor * 0.62, mix(uDeckColor * 1.5, uLit, 0.18), smoothstep(0.35, 0.85, n1));
    deckCol += uGlow * nearSun * smoothstep(0.75, 0.3, n1) * 1.1;
    col = mix(col, deckCol, lid * mix(0.86, 0.98, smoothstep(0.2, 0.6, n1)) * mix(0.55, 1.0, part));
    #ifdef SKY_HIGH
      // Rain hanging under it, slanted.
      float shaft = texture2D(uNoise, vec2((az + el * 0.35) / 26.0, el / 160.0)).b;
      float rain = uRain * side * side * smoothstep(9.0, 4.0, el) * smoothstep(-0.5, 1.5, el);
      col = mix(col, mix(uDeckColor * 1.1, uLit, 0.35 * smoothstep(0.5, 0.9, shaft)), rain * (0.35 + 0.5 * shaft));
    #endif

    // The land meets the sky at the fog colour. Always.
    col = mix(uHaze, col, smoothstep(-0.8, 1.6, el));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ─── Sun shafts ───────────────────────────────────────────────────────────────
// One additive card hung in the air on the line to the sun. The caravan and the
// near ground stand in front of it, the hills beyond it catch the light.

const RAY_DIST = 75;
const RAY_VERT = /* glsl */`
  varying vec2 vP;
  void main() {
    vP = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const RAY_FRAG = /* glsl */`
  uniform sampler2D uNoise;
  uniform vec3 uColor;
  uniform float uAmount;
  varying vec2 vP;   // -1..1, sun at the centre
  void main() {
    float r = length(vP);
    float a = atan(vP.y, vP.x) / 6.2831853;
    float streak = texture2D(uNoise, vec2(a * 3.0, 0.13)).b * 0.6 + texture2D(uNoise, vec2(a * 7.0, 0.61)).b * 0.4;
    streak = smoothstep(0.42, 0.78, streak);
    float down = 0.55 + 0.45 * smoothstep(0.25, -0.6, vP.y / max(r, 0.001));
    float fall = pow(max(0.0, 1.0 - r), 1.6) * smoothstep(0.02, 0.12, r);
    float g = (streak * down * fall + 0.10 * pow(max(0.0, 1.0 - r), 3.0)) * uAmount;
    g *= 1.7;
    // Straight to the screen (low tier) the card is added to finished sRGB
    // pixels, where the same number is several times stronger.
    #ifdef TONE_MAPPING
      g *= 0.11;
    #endif
    gl_FragColor = vec4(uColor * g, 1.0);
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
  // Broad mountains with small peaks on top: a very smooth pass plus a rough one.
  const broad = new Float32Array(segments), fine = new Float32Array(segments);
  for (let i = 0; i < segments; i++) { broad[i] = rng(); fine[i] = rng(); }
  const big = smoothRingHeights(broad, 40), small = smoothRingHeights(fine, 1);
  const heights = big.map((h, i) => Math.max(0, (h - 0.5) * 3.2 + 0.5) * 0.8 + small[i] * 0.2);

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
  // Unfogged by the scene: at this distance that would flatten both rings to
  // the fog colour. Instead the crest keeps its own colour and the foot sinks
  // into mist, which IS the fog colour, so the ring has no visible bottom edge.
  const mat = new THREE.ShaderMaterial({
    uniforms: { uCrest: { value: baseColor }, uMist: { value: new THREE.Color() }, uTop: { value: baseHeight + variance * 0.8 } },
    vertexShader: /* glsl */`
      varying float vY;
      void main() { vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uCrest; uniform vec3 uMist; uniform float uTop; varying float vY;
      void main() {
        gl_FragColor = vec4(mix(uMist, uCrest, smoothstep(-0.8, uTop, vY)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    fog: false,
    side: THREE.BackSide,
    // Backdrop only: anything the world puts further out still draws over it.
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = renderOrder;

  return { mesh, geo, mat, radius };
}

const RIDGE_SEED     = 0x51D6E17;
const RIDGE_SEGMENTS = 220;
const RIDGE_RADIUS   = 160;
const RIDGE_BASE_H   = 1.5;  // heights are over the lens: this is 0.5 to 4 degrees of sky
const RIDGE_VARIANCE = 12;
const RIDGE_PARALLAX = 0.1;  // fraction of world scroll

const HILL_SEED     = 0x2A9C443;
const HILL_SEGMENTS = 160;
const HILL_RADIUS   = 110;
const HILL_BASE_H   = -1;
const HILL_VARIANCE = 4.5;
const HILL_PARALLAX = 0.3;   // fraction of world scroll

const SILHOUETTE_BOTTOM_Y = -40; // well below any terrain sample; hides the seam

// ─── Main factory ─────────────────────────────────────────────────────────────

/**
 * createSky({ cloudTexture, lowDetail })
 *
 * @param {Object}       opts
 * @param {THREE.Texture} opts.cloudTexture  — textures.cloudTexture(), the cumulus bank.
 * @param {boolean}      opts.lowDetail      — start on the low tier (see setQuality).
 *
 * Every `t` below is an hour in [0,1), or null for "the hour of this stretch of
 * trail", which is what the travel-world screens use.
 *
 * @returns {{
 *   group:     THREE.Group,
 *   update:    (dt: number, t: number|null, cameraPos: THREE.Vector3, scrollZ?: number) => void,
 *   sunDirAt:  (t: number|null) => THREE.Vector3,
 *   hourAt:    (t: number|null) => number,
 *   applyTo:   (targets: { sun, hemi, scene }, t: number|null) => object,
 *   keyDir:    THREE.Vector3,
 *   setView:   (x: number, z: number) => void,
 *   setQuality: (tier: 'high'|'low') => void,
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
  const color = () => ({ value: new THREE.Color() });
  const domeUniforms = {
    uClouds:       { value: cloudTexture || null },
    uNoise:        { value: skyNoiseTexture() },
    uView:         { value: new THREE.Vector2(0, -1) },
    uZenith: color(), uHorizon: color(), uHaze: color(),
    uMoonDir:      { value: new THREE.Vector3(0, -1, 0) },
    uSun:          { value: new THREE.Vector2() },
    uSunColor: color(),
    uSunStrength:  { value: 0 },
    uGlow: color(),
    uGlowAmt:      { value: 0 },
    uLit: color(), uShade: color(), uCirrusColor: color(), uDeckColor: color(),
    uCover:        { value: new THREE.Vector4() },
    uRain:         { value: 0 },
    uMoonStrength: { value: 1 },
    uDrift:        { value: 0 },
  };
  const domeMat = new THREE.ShaderMaterial({
    uniforms:       domeUniforms,
    vertexShader:   DOME_VERT,
    fragmentShader: DOME_FRAG,
    defines:        lowDetail ? {} : { SKY_HIGH: 1 },
    side:           THREE.BackSide,
    fog:            false,
    depthWrite:     false,
  });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.renderOrder = -10;
  group.add(dome);

  // Low draws the same clouds, sun and storm deck from 4 texture reads a pixel;
  // high adds 6 more for frayed edges, finer wisps and the hanging rain.
  // Compile-time, so the low tier pays nothing for what it does not draw.
  let _quality = lowDetail ? 'low' : 'high';
  function setQuality(tier) {
    const next = tier === 'low' ? 'low' : 'high';
    if (next === _quality) return;
    _quality = next;
    domeMat.defines = next === 'high' ? { SKY_HIGH: 1 } : {};
    domeMat.needsUpdate = true;
  }

  // ── Stars ──
  const stars = buildStars();
  group.add(stars);

  // ── Sun shafts ──
  const rayUniforms = { uNoise: domeUniforms.uNoise, uColor: color(), uAmount: { value: 0 } };
  const rayMat = new THREE.ShaderMaterial({
    uniforms: rayUniforms, vertexShader: RAY_VERT, fragmentShader: RAY_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  });
  const rayGeo = new THREE.PlaneGeometry(2, 2);
  const rays = new THREE.Mesh(rayGeo, rayMat);
  rays.scale.setScalar(RAY_DIST * 0.62); // reaches about 32 degrees from the sun
  rays.renderOrder = 5;
  group.add(rays);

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

  // ── View: which way the camera looks. Sun and clouds hang relative to it. ──
  let _viewAz = Math.atan2(-1, 0); // angle of (x, z); -Z ahead until told otherwise
  function setView(x, z) {
    if (x * x + z * z < 1e-9) return; // looking straight down: keep the last heading
    _viewAz = Math.atan2(z, x);
  }
  function dirFrom(out, az, el) {
    const a = _viewAz + az * DEG, c = Math.cos(el * DEG);
    return out.set(Math.cos(a) * c, Math.sin(el * DEG), Math.sin(a) * c);
  }

  // Overcast 0..1 — storms grey the dome, desaturate + dim the sun, close the
  // cloud lid. Applied to the palette in both update() and applyTo() so the
  // dome, lights, and fog all darken together (particles alone don't read as a
  // storm).
  let _overcast = 0;
  const _ovTint = rgb(150, 152, 156); // overwritten by setOvercast(v, color)

  // Mood arc 0..1 — how far this stretch of trail is from prairie, for the
  // hour-driven screens (night, death). Zero means no segment has been set (or
  // the segment is prairie), and applySegment is a no-op.
  let _segStrength = 0;
  const _segZenith  = new THREE.Color();
  const _segHorizon = new THREE.Color();
  const _segGround  = new THREE.Color();
  const _segAccent  = new THREE.Color();
  // The stretch's own look, already cross-faded. applySegment never touches it.
  const _look = blendLooks(makeLook(), LOOKS.arc_prairie, LOOKS.arc_prairie, 0);

  function segLerp(out, keyA, keyB, t) {
    out.copy(pkey(keyA)).lerp(pkey(keyB), t);
  }

  /**
   * Mood arc: cross-fade the sky toward a segment's look.
   * `a`/`b` are segments from lib/segments.mjs and `t` is that module's
   * already-eased cross-fade weight. Pass null to go back to prairie.
   */
  function setSegmentTint(a, b, t) {
    if (!a || !a.palette) {
      _segStrength = 0;
      blendLooks(_look, LOOKS.arc_prairie, LOOKS.arc_prairie, 0);
      return;
    }
    const segB = b && b.palette ? b : a;
    const f = t < 0 ? 0 : t > 1 ? 1 : t;
    blendLooks(_look, LOOKS[a.id] || LOOKS.arc_prairie, LOOKS[segB.id] || LOOKS.arc_prairie, f);
    const sa = SEGMENT_STRENGTH[a.biome] ?? SEGMENT_STRENGTH_DEFAULT;
    const sb = SEGMENT_STRENGTH[segB.biome] ?? SEGMENT_STRENGTH_DEFAULT;
    _segStrength = sa + (sb - sa) * f;
    segLerp(_segZenith,  a.palette.zenith,  segB.palette.zenith,  f);
    segLerp(_segHorizon, a.palette.horizon, segB.palette.horizon, f);
    segLerp(_segGround,  a.palette.ground,  segB.palette.ground,  f);
    segLerp(_segAccent,  a.palette.accent,  segB.palette.accent,  f);
  }

  // Runs immediately after the time-of-day lerp and BEFORE overcast and tone,
  // so a storm still greys this segment and the horror tier still crushes it —
  // the arc changes where the day starts from, it never escapes either.
  function applySegment(pal) {
    const s = _segStrength;
    if (s <= 0) return pal;
    pal.zenith.lerp(_segZenith, SEG_ZENITH * s);
    pal.horizon.lerp(_segHorizon, SEG_HORIZON * s);
    pal.horizon.lerp(_segAccent, SEG_ACCENT * s);
    pal.hemiSky.lerp(_segZenith, SEG_HEMI_SKY * s);
    pal.hemiGround.lerp(_segGround, SEG_HEMI_GND * s);
    return pal;
  }

  // ── One sky state ─────────────────────────────────────────────────────────
  // Everything the dome, the lights and the fog need, worked out in one place
  // from (hour or stretch) → overcast → tone. Pure: no history.
  const S = makeLook();
  S.fog = new THREE.Color();
  S.sunStrength = 1;
  S.night = 0;
  const _white = new THREE.Color(1, 1, 1);
  const _dir = new THREE.Vector3();
  const keyDir = new THREE.Vector3(0, 1, 0);

  function solve(t) {
    if (t === null || t === undefined) {
      blendLooks(S, _look, _look, 0);
      S.sunStrength = 1;
      S.night = 0;
      dirFrom(keyDir, S.key[0], S.key[1]);
    } else {
      const pal = applySegment(lerpPalette(t));
      const dir = sunDirAt(t);
      S.t = t;
      S.night = smoothstep(1 - Math.max(0, Math.min(1, (dir.y + 0.15) / 0.35)));
      S.sun[0] = (Math.atan2(dir.z, dir.x) - _viewAz) / DEG;
      S.sun[0] = ((S.sun[0] + 540) % 360 + 360) % 360 - 180;
      S.sun[1] = Math.asin(dir.y) / DEG;
      S.zenith.copy(pal.zenith); S.horizon.copy(pal.horizon);
      S.sunColor.copy(pal.sunColor); S.keyColor.copy(pal.sunColor);
      S.glow.copy(pal.sunColor); S.glowAmt = 0.55 * (1 - S.night);
      S.keyI = pal.sunIntensity * 1.6; S.hemiI = pal.hemiIntensity * 3.4;
      S.hemiSky.copy(pal.hemiSky); S.hemiGround.copy(pal.hemiGround);
      S.lit.copy(pal.sunColor).lerp(_white, 0.35).multiplyScalar(1 - 0.93 * S.night);
      S.shade.copy(pal.zenith).lerp(pal.horizon, 0.6);
      S.cirrusColor.copy(S.lit); S.deckColor.copy(S.shade).multiplyScalar(0.6);
      S.ridge.copy(pal.zenith).lerp(pal.horizon, 0.3).multiplyScalar(0.7);
      S.cumulus = 0.8 - 0.5 * S.night; S.cirrus = 0.3 * (1 - S.night);
      S.deck = 0; S.deckSide = 0; S.rain = 0; S.rays = 0; S.shift = 0.1;
      S.sunStrength = 1 - S.night;
      // After dark the moon is the key: the sun would light the camp from below.
      if (dir.y < 0) { keyDir.copy(dir).negate(); S.keyColor.setRGB(0.32, 0.42, 0.85); S.keyI = 0.55; } else keyDir.copy(dir);
    }

    const k = _overcast;
    if (k > 0) {
      // Eased: a passing shower keeps most of the day's colour, a full storm none.
      const e = k * k * (1.6 - 0.6 * k);
      S.zenith.lerp(_ovTint, 0.85 * e);
      S.horizon.lerp(_ovTint, 0.82 * e);
      S.hemiSky.lerp(_ovTint, 0.6 * e);
      S.sunColor.lerp(_ovTint, 0.7 * e);
      S.keyColor.lerp(_ovTint, 0.7 * e);
      S.lit.lerp(_ovTint, 0.9 * e);
      S.shade.lerp(_ovTint, 0.75 * e);
      S.cirrusColor.lerp(_ovTint, 0.8 * e);
      _tmpBand.copy(_ovTint).multiplyScalar(0.42);
      S.deckColor.lerp(_tmpBand, e);
      S.ridge.lerp(_ovTint, 0.5 * e);
      S.deck = Math.max(S.deck, e); S.deckSide *= 1 - e;
      S.sunStrength *= 1 - 0.95 * e; S.glowAmt *= 1 - 0.85 * e; S.rays *= 1 - e;
      S.keyI *= 1 - 0.72 * e;
      S.hemiI *= 1 - 0.12 * e;
    }
    // Mismatched fog is the single biggest cheap-3D tell: the haze over the land
    // IS the sky's horizon colour, storm or no storm.
    S.fog.copy(S.horizon);

    // Tone runs LAST, so a storm or a stretch can darken the horror tier further
    // but neither can lighten it back out.
    if (_high) {
      crush(S.zenith,     HIGH_ZENITH,   0.70, 0.55, 0.085);
      crush(S.horizon,    HIGH_HORIZON,  0.66, 0.50, 0.055);
      S.horizon.lerp(HIGH_SICKLY, HIGH_SICKLY_MIX);
      // Fog keeps its chroma (sat 1) under a much harder value cap: the wall has
      // to read as cold BLUE-black, and draining it leaves flat charcoal.
      crush(S.fog,        HIGH_FOG,      0.90, 1.00, 0.030);
      crush(S.sunColor,   HIGH_SUN,      0.72, 0.45, 0.300);
      crush(S.keyColor,   HIGH_SUN,      0.72, 0.45, 0.550);
      crush(S.glow,       HIGH_SICKLY,   0.70, 0.50, 0.090);
      crush(S.hemiSky,    HIGH_HEMI_SKY, 0.72, 0.55, 0.100);
      crush(S.hemiGround, HIGH_HEMI_GND, 0.72, 0.55, 0.045);
      crush(S.lit,        HIGH_HORIZON,  0.60, 0.40, 0.080);
      crush(S.shade,      HIGH_FOG,      0.70, 0.60, 0.030);
      crush(S.cirrusColor, HIGH_HORIZON, 0.60, 0.40, 0.070);
      crush(S.deckColor,  HIGH_FOG,      0.70, 0.60, 0.026);
      crush(S.ridge,      HIGH_FOG,      0.80, 0.80, 0.028);
      S.sunStrength *= 0.18; S.glowAmt *= 0.6; S.rays = 0;
      S.keyI *= 0.32; S.hemiI *= 0.30;
    }
    return S;
  }

  // Tone tier. Only 'high' does anything; low/medium share one look.
  let _high = false;
  function setTone(tier) { _high = tier === 'high'; }

  // ── update ────────────────────────────────────────────────────────────────
  // Pure function of (t, scrollZ, view) for all visual state. scrollZ drifts the
  // clouds and turns the two silhouette rings.
  const _tmpBand = new THREE.Color();
  const _origin = new THREE.Vector3();

  function update(dt, t, cameraPos, scrollZ = 0) {
    // Ride the camera (dome must follow so it's always centred on the viewer).
    if (cameraPos) group.position.copy(cameraPos);
    const s = solve(t);
    const u = domeUniforms;
    u.uView.value.set(Math.cos(_viewAz), Math.sin(_viewAz));
    u.uZenith.value.copy(s.zenith);
    u.uHorizon.value.copy(s.horizon);
    u.uHaze.value.copy(s.fog);
    u.uSun.value.set(s.sun[0], s.sun[1]);
    dirFrom(_dir, s.sun[0], s.sun[1]);
    u.uMoonDir.value.copy(_dir).negate();
    u.uSunColor.value.copy(s.sunColor);
    u.uSunStrength.value = s.sunStrength;
    u.uGlow.value.copy(s.glow);
    u.uGlowAmt.value = s.glowAmt;
    u.uLit.value.copy(s.lit);
    u.uShade.value.copy(s.shade);
    u.uCirrusColor.value.copy(s.cirrusColor);
    u.uDeckColor.value.copy(s.deckColor);
    u.uCover.value.set(s.cumulus, s.cirrus, s.deck, s.deckSide);
    u.uRain.value = s.rain;
    u.uMoonStrength.value = s.night;
    u.uDrift.value = s.shift + scrollZ * 0.00022;

    // Stars: the horror tier gets a sky that barely has any.
    stars.material.opacity = s.night * (_high ? HIGH_STAR_DIM : 0.95);
    stars.visible = s.night > 0.01;

    // Shafts hang on the line to the sun and fade out with it.
    rays.visible = s.rays > 0.01;
    rayUniforms.uAmount.value = s.rays;
    rayUniforms.uColor.value.copy(s.glow).lerp(s.sunColor, 0.3).multiplyScalar(0.55);
    rays.position.copy(_dir).multiplyScalar(RAY_DIST);
    rays.lookAt(_origin.copy(group.position));

    // Distant bands: the far one washes out toward the horizon more than the
    // near one, and both slide slowly with the world.
    ridge.mat.uniforms.uCrest.value.copy(s.ridge).lerp(s.fog, 0.4);
    ridge.mat.uniforms.uMist.value.copy(s.fog);
    ridge.mesh.rotation.y = (scrollZ * RIDGE_PARALLAX) / RIDGE_RADIUS;
    hill.mat.uniforms.uCrest.value.copy(s.ridge).lerp(s.hemiGround, 0.25).lerp(s.fog, 0.25);
    hill.mat.uniforms.uMist.value.copy(s.fog);
    hill.mesh.rotation.y = (scrollZ * HILL_PARALLAX) / HILL_RADIUS;
  }

  // ── applyTo ───────────────────────────────────────────────────────────────
  // Positions the DirectionalLight, sets hemi colors/intensity, fog color.
  const SUN_DIST = 200;

  function applyTo(targets, t) {
    const s = solve(t);
    if (targets.sun) {
      targets.sun.color.copy(s.keyColor);
      targets.sun.intensity = s.keyI;
      targets.sun.position.copy(keyDir).multiplyScalar(SUN_DIST);
      if (targets.sun.target) targets.sun.target.position.set(0, 0, 0);
    }
    if (targets.hemi) {
      targets.hemi.color.copy(s.hemiSky);
      targets.hemi.groundColor.copy(s.hemiGround);
      targets.hemi.intensity = s.hemiI;
    }
    if (targets.scene && targets.scene.fog) targets.scene.fog.color.copy(s.fog);
    return s;
  }

  // ── dispose ───────────────────────────────────────────────────────────────
  function dispose() {
    domeGeo.dispose();
    domeMat.dispose();
    stars.geometry.dispose();
    stars.material.dispose();
    rayGeo.dispose();
    rayMat.dispose();
    // The two sky textures are cached in textures.mjs; it owns them.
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
    // Where the visible sun stands: on its daily arc for an hour, in the
    // stretch's own corner of the picture for null.
    sunDirAt(t) { return t === null || t === undefined ? dirFrom(new THREE.Vector3(), _look.sun[0], _look.sun[1]) : sunDirAt(t); },
    hourAt(t) { return t === null || t === undefined ? _look.t : t; },
    keyDir,
    applyTo,
    setView,
    setOvercast,
    setTone,
    setQuality,
    get quality() { return _quality; },
    // The numbers behind the current picture, for tests.
    stateAt(t) {
      const s = solve(t);
      const hex = (c) => c.getHexString();
      return { t: s.t, sun: [...s.sun], key: [...s.key], zenith: hex(s.zenith), horizon: hex(s.horizon), fog: hex(s.fog), cumulus: s.cumulus, cirrus: s.cirrus, deck: s.deck, rays: s.rays, keyI: s.keyI };
    },
    setSegmentTint,
    dispose,
  };
}
