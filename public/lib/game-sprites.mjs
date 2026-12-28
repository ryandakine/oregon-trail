// The hunted animals in the 2D game: pictures of the same Blender models the 3D
// world uses, one sheet of 18 poses each, drawn where lib/hunt-field.mjs says.
// scripts/game-sheets.mjs makes the sheets from POSES and CELL below. The sheets
// are fetched only when a hunt is drawn in 2D; until they are in, or if they
// never come, the older drawings from lib/draw.mjs stand in.

import { KINDS, project, runShare } from './hunt-field.mjs';
import { drawBison, drawDeer, drawRabbit } from './draw.mjs';

export const SHEET = { cols: 6, rows: 3 };
const STEPS = 6;
const steps = (speed) => Array.from({ length: STEPS }, (_, i) => ({ speed, step: i / STEPS }));

/** What the 18 pictures of a kind show, left to right, top to bottom. */
export const poses = (kind) => [
  {}, { graze: 1 }, { reel: 1, speed: 0.25 }, { fall: 0.35 }, { fall: 0.65 }, { fall: 1 },
  ...steps(KINDS[kind].walk), ...steps(KINDS[kind].trot * 1.3),
];

// One cell in metres, how much of it is below the ground line, and pixels to a metre.
export const CELL = {
  deer: { w: 2.8, h: 2.6, under: 0.22, ppm: 100 },
  doe: { w: 2.8, h: 2.6, under: 0.22, ppm: 100 },
  buffalo: { w: 3.9, h: 2.6, under: 0.34, ppm: 72 },
  rabbit: { w: 1.4, h: 1.32, under: 0.16, ppm: 170 },
};

const sheetOf = (a) => (a.kind === 'deer' && a.doe ? 'doe' : a.kind);

/** The picture that suits an animal as the field has it. */
export function frameOf(a) {
  if (a.fall > 0) return 3 + Math.min(2, Math.floor(a.fall * 2.999));
  if (a.reel > 0.5) return 2;
  if (a.speed > 0.2) return (runShare(a.kind, a.speed) > 0.5 ? 12 : 6) + (Math.floor((a.step - Math.floor(a.step)) * STEPS) % STEPS);
  return a.graze > 0.5 ? 1 : 0;
}

const ready = new Set();
let asked = false;
function loadSheets(k) {
  if (asked) return;
  asked = true;
  for (const name of Object.keys(CELL)) {
    k.loadSprite(`game_${name}`, `/assets/game/${name}.webp`, { sliceX: SHEET.cols, sliceY: SHEET.rows })
      .onLoad(() => ready.add(name))
      .onError((err) => console.info(`2D ${name} pictures not used; keeping the older drawing:`, err?.message || err));
  }
}

// The older drawings: which one, and how many pixels long the animal in it is.
const OLD = { rabbit: [drawRabbit, 34], deer: [drawDeer, 56], buffalo: [drawBison, 78] };

/**
 * Draws a hunt field with Kaplay. Returns update(shown), to call every frame:
 * `shown` is false while the 3D world draws the animals instead.
 * CRITICAL: nothing here may have k.area(); the field does the hit test.
 */
export function drawGame(k, field) {
  const drawn = new Map(); // herd id -> { o, sheet }
  function make(a) {
    const name = sheetOf(a), sheet = ready.has(name);
    const o = sheet
      ? k.add([k.sprite(`game_${name}`), k.pos(0, 0), k.scale(1), k.anchor('bot'), k.opacity(1), k.z(10)])
      : OLD[a.kind][0](k, 0, 0, { buck: !a.doe, animate: false, z: 10 });
    return { o, sheet };
  }
  return function update(shown) {
    if (!shown) { for (const { o } of drawn.values()) o.hidden = true; return; }
    loadSheets(k);
    for (const a of field.animals) {
      const here = a.state === 'in' || a.state === 'down';
      let it = drawn.get(a.id);
      if (it && !it.sheet && ready.has(sheetOf(a))) { it.o.destroy(); it = null; }
      if (!it) { if (!here) continue; it = make(a); drawn.set(a.id, it); }
      it.o.hidden = !here;
      if (!here) continue;
      const at = project(a.u, 0, a.d);
      const turn = Math.sign(a.face || 1) * Math.max(0.2, Math.abs(a.face));
      it.o.z = 40 - a.d; // nearer in front
      if (it.sheet) {
        const c = CELL[sheetOf(a)], s = at.scale / c.ppm;
        it.o.frame = frameOf(a);
        it.o.scale = k.vec2(s * turn, s);
        it.o.pos = k.vec2(at.x, at.y + c.under * at.scale);
        it.o.opacity = 1 - a.sink;
      } else {
        // The old pictures face left and are drawn about their middle.
        const { long, tall } = KINDS[a.kind], s = (long * at.scale) / OLD[a.kind][1];
        it.o.scale = k.vec2(-s * turn, s * (1 - 0.6 * a.fall));
        it.o.pos = k.vec2(at.x, at.y - tall * at.scale * 0.45 * (1 - a.fall * 0.7) + a.sink * 12);
      }
    }
  };
}
