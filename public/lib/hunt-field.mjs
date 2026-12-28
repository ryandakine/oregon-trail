// The meadow of one hunt: where every animal stands, what it is doing, and what
// a tap hits. Pure logic with no DOM, no Kaplay and no three.js. The hunting
// scene steps it, and whoever draws (the 2D scene or the 3D world) only reads it.
//
// The ground is measured from the hunter: `u` metres to the right, `d` metres
// ahead, on level ground. The hunter's eye never moves, so where an animal lands
// in the game's 640 x 480 frame is one short sum, and the 3D camera is seated on
// the same numbers (three/bootstrap.mjs). One hit test therefore serves both.
//
// Where an animal wanders is only a picture. What counts is the herd and the
// list of shots, which the worker scores again (lib/hunt-plan.mjs).

import { GAME, HUNT_MS, RELOAD_MS, MAX_ROUNDS, huntHerd, huntDice, seedFromText, scoreHunt } from './hunt-plan.mjs';

// The hunter's eye: metres above the meadow, degrees looking down, lens.
export const EYE = { height: 2.2, pitch: 8, fov: 46 };
const FRAME = { w: 640, h: 480 };
const RAD = Math.PI / 180;
const SIN = Math.sin(EYE.pitch * RAD), COS = Math.cos(EYE.pitch * RAD);
const TAN = Math.tan((EYE.fov / 2) * RAD);
const FOCAL = FRAME.h / 2 / TAN; // game pixels per metre at one metre
const BOX = TAN * (FRAME.w / FRAME.h); // half the 4:3 frame's width at one metre

// Per kind: length and height in metres as drawn (a jackrabbit is drawn over
// size, or it would be a dozen pixels on a phone), the band of distances it
// keeps to, its walk and trot in metres a second, and the ground one stride
// covers walking and running.
export const KINDS = {
  rabbit:  { long: 0.82, tall: 0.73, near: 6.8, far: 8.8,  walk: 0.8, trot: 1.9, stride: [0.56, 0.9] },
  deer:    { long: 1.75, tall: 1.65, near: 8.6, far: 12.8, walk: 0.9, trot: 2.4, stride: [1.05, 2.1] },
  buffalo: { long: 3.0,  tall: 1.95, near: 14,  far: 18.5, walk: 0.8, trot: 2.2, stride: [1.35, 2.5] },
};
/** How far an animal is from a walk (0) to a run (1) at a speed. */
export function runShare(kind, speed) {
  const { walk, trot } = KINDS[kind];
  const t = Math.min(1, Math.max(0, (speed - walk * 1.15) / (trot - walk * 1.15)));
  return t * t * (3 - 2 * t);
}
// A bolting animal crosses the same share of the frame each second however far
// off it is, or a near rabbit would be gone before a thumb could follow it.
const BOLT = 0.34;          // frame-metres at one metre, per second
const BOLT_MS = 1500;       // flat out, then a trot
const SCARE = 3.2;          // metres: how near a shot has to land to make it bolt
const STAGGER_MS = 2000;    // a wounded bison reels this long before it moves on
const LIE_MS = 4500;        // a dropped animal lies this long, then sinks away
const SINK_MS = 900;
const START_WAIT_MS = 5000; // the light starts to go now, even with no shot fired
const FEWEST = 3, MOST = 5; // animals on their feet at once
const FINGER = 44;          // CSS pixels: no animal is a smaller target than this
const MARGIN = 5;           // CSS pixels of kindness round every animal

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const toward = (v, to, by) => (v < to ? Math.min(to, v + by) : Math.max(to, v - by));

/** Where a point on or above the meadow lands in the 640 x 480 frame. */
export function project(u, y, d) {
  const dy = y - EYE.height;
  const depth = d * COS - dy * SIN;
  return { x: FRAME.w / 2 + (FOCAL * u) / depth, y: FRAME.h / 2 - (FOCAL * (dy * COS + d * SIN)) / depth, scale: FOCAL / depth };
}

/** The spot on the ground under a frame point, or null when it is up in the sky. */
export function groundUnder(x, y) {
  const px = (x - FRAME.w / 2) / FOCAL, py = (FRAME.h / 2 - y) / FOCAL;
  const fall = py * COS - SIN;
  if (fall > -0.03) return null; // the sky, or ground too far off to matter
  const t = -EYE.height / fall;
  return { u: px * t, d: (COS + py * SIN) * t };
}

export function createField({ signature = 'meadow', rounds = MAX_ROUNDS } = {}) {
  const herd = huntHerd(signature);
  const roll = huntDice(seedFromText(`field:${signature}`)); // for looks only
  const pct = () => roll(100) / 100;
  const limit = Math.min(MAX_ROUNDS, Math.max(0, Math.floor(rounds)));
  const shots = [];
  const marks = [];           // where shots landed, newest last: { u, y, d, hit, n }
  const animals = herd.map((h) => {
    const k = KINDS[h.kind];
    const d = k.near + ((k.far - k.near) * h.lane) / 99;
    return {
      ...h, d, u: 0, dir: -h.side, face: -h.side, speed: 0, step: h.gait / 100, goal: 0,
      state: 'waiting',       // waiting | in | down | gone | away
      doing: 'stand',         // walk | trot | graze | stand | run | stagger
      until: 0, wounds: 0,
      // For whoever draws it: strides taken, and 0..1 of each posture. `face` is
      // `dir` as the body turns to it, -1..1.
      graze: 0, fall: 0, sink: 0, reel: 0,
    };
  });
  let wide = BOX;             // half the window's width at one metre
  let now = 0;                // ms since the meadow opened
  let clock = 0;              // ms of the hunt's own light: what shots are timed by
  let running = false, over = false, why = '';
  let lastIn = -9999, nextIn = 0;

  const edge = (a) => wide * a.d + KINDS[a.kind].long * 0.75;
  const standing = () => animals.filter((a) => a.state === 'in');

  // Where it grazes: inside the 4:3 frame, clear of its edges, and not on top of
  // another animal at much the same distance.
  function pickGoal(a) {
    const room = BOX * a.d * 0.78;
    let at = (a.stop / 99 - 0.5) * 2 * room;
    for (let turn = 0; turn < 6; turn++) {
      const near = animals.find((b) => b !== a && b.state === 'in' && Math.abs(b.d - a.d) < 2.5 && Math.abs(b.goal - at) < KINDS[a.kind].long);
      if (!near) break;
      at += room * 0.45;
      if (at > room) at -= 2 * room;
    }
    a.stop = roll(100); // somewhere else next time
    return at;
  }

  function walkIn(a, from) {
    a.state = 'in';
    a.goal = pickGoal(a);
    a.u = from ?? a.side * edge(a);
    a.dir = a.goal === a.u ? a.dir : a.goal > a.u ? 1 : -1;
    a.face = a.dir;
    a.doing = from === undefined ? 'trot' : 'graze';
    a.until = now + 2500 + roll(4000);
    a.graze = from === undefined ? 0 : 1;
    lastIn = now;
  }

  // The meadow opens on three animals already grazing.
  for (const a of animals.slice(0, FEWEST)) { a.state = 'in'; a.goal = pickGoal(a); walkIn(a, a.goal); }

  // Keep the meadow lively: never fewer than FEWEST on their feet while there
  // are any left, a newcomer now and then up to MOST, and one that got away
  // comes back when the herd has all been in.
  function sendIn() {
    const up = standing().length;
    if (up >= MOST) return;
    if (up >= FEWEST ? now < nextIn : now < lastIn + 350) return;
    const next = animals.find((a) => a.state === 'waiting') || animals.find((a) => a.state === 'away' && now > a.until);
    if (!next) return;
    if (next.state === 'away') next.side = -next.side;
    walkIn(next);
    nextIn = now + 2200 + roll(2200);
  }

  function bolt(a, fromU) {
    a.doing = 'run';
    a.until = now + BOLT_MS;
    a.dir = a.u >= fromU ? 1 : -1;
  }

  function stepAnimal(a, dt) {
    const k = KINDS[a.kind];
    if (a.state === 'down') {
      a.fall = Math.min(1, a.fall + dt / 520);
      if (now > a.until) a.sink = Math.min(1, a.sink + dt / SINK_MS);
      if (a.sink >= 1) a.state = 'gone';
      return;
    }
    if (a.state !== 'in') return;
    const s = dt / 1000;
    let want = 0;
    switch (a.doing) {
      case 'run':
        want = Math.max(k.trot, BOLT * a.d);
        if (now > a.until) { a.doing = 'trot'; a.goal = a.dir * edge(a) * 1.2; }
        break;
      case 'stagger':
        want = 0.25;
        if (now > a.until) { a.doing = 'trot'; a.goal = a.dir * edge(a) * 1.2; }
        break;
      case 'trot':
      case 'walk':
        want = a.doing === 'trot' ? k.trot : k.walk;
        // Slow to a walk over the last stretch, then stop to graze.
        if (a.doing === 'trot' && Math.abs(a.goal - a.u) < k.trot * 0.9) a.doing = 'walk';
        if ((a.goal - a.u) * a.dir <= 0) { a.doing = 'graze'; a.until = now + 3000 + a.gait * 45; want = 0; }
        break;
      default: // graze, stand
        if (now > a.until) {
          if (a.doing === 'graze' && pct() < 0.45) { a.doing = 'stand'; a.until = now + 700 + roll(900); break; }
          a.doing = 'walk';
          a.goal = pct() < 0.55 ? pickGoal(a) : (roll(2) ? 1 : -1) * edge(a) * 1.2;
          a.dir = a.goal >= a.u ? 1 : -1;
        }
    }
    a.speed = toward(a.speed, want, s * (want > a.speed ? 14 : 6));
    a.u += a.dir * a.speed * s;
    const k0 = k.stride[0];
    a.step += (a.speed * s) / (k0 + (k.stride[1] - k0) * runShare(a.kind, a.speed));
    a.face = toward(a.face, a.dir, s * 7);
    a.graze = toward(a.graze, a.doing === 'graze' ? 1 : 0, s * (a.doing === 'run' ? 8 : 2.2));
    a.reel = toward(a.reel, a.doing === 'stagger' ? 1 : 0, s * 4);
    if (Math.abs(a.u) > edge(a) && a.u * a.dir > 0) { a.state = 'away'; a.speed = 0; a.until = now + 2500; }
  }

  function finish(reason) {
    if (over) return;
    over = true;
    why = reason;
  }

  // The animal's place in the frame: centre and half size of its body.
  function boxOf(a) {
    const k = KINDS[a.kind];
    const mid = project(a.u, k.tall * 0.5, a.d);
    return { x: mid.x, y: mid.y, hw: (k.long / 2) * mid.scale, hh: (k.tall / 2) * mid.scale };
  }

  // What a shot at a frame point strikes. `perPixel` is game pixels to one CSS
  // pixel. A shot on a body beats a near miss of another, the nearer animal
  // stands in front of the farther, and among near misses the closest wins.
  function strike(x, y, perPixel) {
    let body = null, near = null, best = Infinity;
    const reach = (FINGER / 2) * perPixel, extra = MARGIN * perPixel;
    for (const a of animals) {
      if (a.state !== 'in') continue;
      const b = boxOf(a);
      const dx = Math.abs(x - b.x), dy = Math.abs(y - b.y);
      if ((dx / b.hw) ** 2 + (dy / b.hh) ** 2 <= 1) { if (!body || a.d < body.d) body = a; continue; }
      if (dx > Math.max(b.hw + extra, reach) || dy > Math.max(b.hh + extra, reach)) continue;
      const off = Math.hypot(dx, dy);
      if (off < best) { best = off; near = a; }
    }
    return body || near;
  }

  return {
    herd, animals, shots, marks, limit,
    /** ms since the meadow opened; `clock` is ms of the hunt itself. */
    get now() { return now; },
    get clock() { return clock; },
    get running() { return running; },
    get over() { return over; },
    get why() { return why; },         // light | rounds | herd | done
    get roundsLeft() { return limit - shots.length; },
    /** 0 just fired .. 1 ready. */
    get loaded() {
      const last = shots.at(-1);
      return last ? clamp((clock - last.t) / RELOAD_MS, 0, 1) : 1;
    },
    get timeLeft() { return Math.max(0, HUNT_MS - clock); },
    get score() { return scoreHunt(herd, shots); },
    boxOf,
    /** Window width over height; anything narrower than 4:3 shows the 4:3 frame. */
    setAspect(aspect) { wide = TAN * Math.max(FRAME.w / FRAME.h, aspect || 0); },

    /** One frame. A long gap (a hidden tab, a hitch) is not a gap in the hunt. */
    step(ms) {
      const dt = clamp(ms, 0, 100);
      now += dt;
      if (!over) {
        if (!running && now >= START_WAIT_MS) running = true;
        if (running) clock = Math.min(HUNT_MS, clock + dt);
        sendIn();
      }
      for (const a of animals) stepAnimal(a, dt);
      if (over) return;
      if (clock >= HUNT_MS) finish('light');
      else if (animals.every((a) => a.state === 'down' || a.state === 'gone')) finish('herd');
    },

    /** Fire at a frame point. Costs nothing while the rifle is being loaded. */
    fire(x, y, perPixel = 1) {
      const t = Math.floor(clock);
      const last = shots.at(-1);
      if (over || shots.length >= limit || (last && t < last.t + RELOAD_MS)) return { fired: false };
      running = true;
      const a = strike(x, y, perPixel);
      shots.push({ t, animal: a ? a.id : null });
      const land = groundUnder(x, y);
      const at = a ? { u: a.u, y: KINDS[a.kind].tall * 0.5, d: a.d } : land && { u: land.u, y: 0, d: Math.min(land.d, 40) };
      if (at) marks.push({ ...at, hit: !!a, n: shots.length });
      if (marks.length > 8) marks.shift();
      let killed = false;
      if (a) {
        a.wounds++;
        killed = a.wounds >= GAME[a.kind].hits;
        if (killed) { a.state = 'down'; a.speed = 0; a.until = now + LIE_MS; }
        else { a.doing = 'stagger'; a.until = now + STAGGER_MS; }
      }
      // Whatever stands close to where it landed bolts; the rest only look up.
      for (const b of animals) {
        if (b === a || b.state !== 'in' || b.doing === 'stagger') continue;
        if (at && Math.hypot(b.u - at.u, b.d - at.d) < SCARE) bolt(b, at.u);
        else if (b.doing === 'graze') { b.doing = 'stand'; b.until = now + 500 + roll(900); }
      }
      if (shots.length >= limit) finish('rounds');
      return { fired: true, hit: !!a, killed, kind: a?.kind ?? null, food: killed ? GAME[a.kind].food : 0, at };
    },

    /** The hunter has had enough. */
    stop() { finish('done'); },
  };
}
