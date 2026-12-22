// Painted travel renderer. The only inputs from the game are read-only values.
import { segmentBlend, segmentForMiles } from './segments.mjs';
import { seededRng, seedFrom } from './draw.mjs';

const region = ['prairie', 'river', 'bluffs', 'foothills', 'divide', 'desert', 'forest', 'arrival'];
export const sheets = [...region, 'ox', 'traveler', 'wagon'];
export const phases = ['dawn', 'day', 'dusk', 'night'];
export function journey(engine) {
  const miles = engine.milesTraveled || 0;
  const { a, b, t } = segmentBlend(miles),
    here = segmentForMiles(miles);
  const bias = here.weatherBias;
  const roll = seededRng(seedFrom(miles, here.index))();
  const day = Number(engine.currentDate?.slice(8, 10)) || 1;
  return {
    a: region[a.index],
    b: region[b.index],
    t,
    name: here.name,
    index: here.index,
    pace: engine.pendingPace || engine.settings?.pace || 'steady',
    phase: ['dawn', 'day', 'day', 'dusk', 'night'][day % 5],
    weather: bias.kind !== 'none' && roll < bias.intensity ? bias.kind : 'clear',
  };
}
export function advanceMotion(distance, dt, { pace, paused, reduced }) {
  if (paused || reduced) return distance;
  return (
    distance + Math.min(0.1, Math.max(0, dt)) * (pace === 'grueling' ? 178 : pace === 'strenuous' ? 145 : 112)
  );
}
export async function loadArt(source) {
  const images = {};
  await Promise.all(
    sheets.map(async (id) => {
      const image = new Image();
      image.src = source(id);
      await image.decode();
      images[id] = image;
    })
  );
  return images;
}

const TAU = Math.PI * 2;
const wheelCenters = [704, 883];
const phaseColor = {
  day: [0, 0, 0, 0],
  dawn: [224, 116, 87, 0.17],
  dusk: [121, 41, 64, 0.36],
  night: [5, 23, 61, 0.73],
};
const weatherColor = { clear: '#00000000', rain: '#142d5142', snow: '#8fb5d51a', dust: '#e998392f' };
const oxFeet = [389, 389, 390, 901, 901, 901];
const walkerCenters = [205, 590, 979, 1344, 214, 593, 962, 1348];

export function makeRenderer(canvas, images) {
  const c = canvas.getContext('2d', { alpha: false });
  const motes = Array.from({ length: 180 }, (_, i) => {
    const random = seededRng(3303 + i * 97);
    return [random() * 1280, random() * 720, 0.4 + random() * 0.6, random() * TAU];
  });
  let distance = 0,
    seconds = 0,
    lastKey = '',
    tint = null,
    old = null,
    transition = 1;
  const coat = (color, opacity) => {
    if (!opacity) return;
    c.globalAlpha = opacity;
    c.fillStyle = color;
    c.fillRect(0, 0, 1280, 720);
    c.globalAlpha = 1;
  };
  function halo(x, y, w, h, color, opacity) {
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    c.globalAlpha = opacity;
    const fade = c.createRadialGradient(0, 0, 0.05, 0, 0, 1);
    fade.addColorStop(0, color);
    fade.addColorStop(1, 'transparent');
    c.fillStyle = fade;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
  }
  // The trail in all eight paintings intersects at 62% height. Above that
  // horizon draw distant scenery. Below it, advance with the wheel contacts.
  function landscape(id, alpha) {
    const img = images[id];
    const seam = 447;
    c.save();
    c.globalAlpha = alpha;
    const offset = -68 + 62 * Math.sin(distance / 3100 + 0.53);
    c.drawImage(img, 0, 0, img.width, (img.height * seam) / 720, offset, 0, 1416, seam + 0.6);
    // Mirror alternating stretches of road to remove hard tile seams.
    const tile = Math.floor(distance / 1280),
      shift = distance % 1280;
    for (let i = 0; i < 2; i++) {
      const flip = (tile - i) % 2 !== 0;
      c.save();
      c.translate(shift - i * 1280 + (flip ? 1280 : 0), seam);
      c.scale(flip ? -1 : 1, 1);
      c.drawImage(
        img,
        0,
        (img.height * seam) / 720,
        img.width,
        img.height * (1 - seam / 720),
        0,
        0,
        1280.5,
        720 - seam
      );
      c.restore();
    }
    c.restore();
  }
  function wheel(x, y, far) {
    c.save();
    c.translate(x, y);
    c.rotate(-distance / 60);
    if (far) c.globalAlpha = 0.8;
    c.drawImage(images.wagon, 315, 651, 351, 361, -60, -60, 120, 120);
    c.restore();
  }
  function line(x, y, x2, y2, color, w) {
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x2, y2);
    c.lineWidth = w;
    c.strokeStyle = color;
    c.stroke();
  }
  function ox(x, y, step, scale) {
    const frame = Math.floor(((distance / 137) * 6 + step) % 6);
    const w = 361 * scale;
    c.drawImage(
      images.ox,
      (frame % 3) * 512,
      oxFeet[frame] - 285,
      512,
      300,
      x - w / 2,
      y - (285 * w) / 512,
      w,
      (300 * w) / 512
    );
  }
  function convoy() {
    const sway = Math.sin(distance / 17) * 1.1 + Math.sin(distance / 9) * 0.65;
    const floor = 480;
    halo(650, 483, 537, 29, '#411f18', 0.56);
    halo(790, 479, 258, 17, '#301621', 0.65);
    for (const x of wheelCenters) {
      halo(x, 480, 53, 7, '#23141c', 0.9);
      wheel(x - 15, 409, true);
    }
    for (const x of [243, 370, 451]) halo(x, 477, 113, 11, '#311619', 0.65);
    ox(322, 467, 3, 0.97);
    line(277, 350, 637, 415, '#441b0c', 12);
    const left = 595;
    // The original axle pins are 541 source pixels apart. Both wheels turn
    // around fixed hubs. Only the sprung box moves with the ruts.
    c.drawImage(images.wagon, 181, 0, 1190, 632, left, 226 + sway, 394, 209);
    for (const x of wheelCenters) wheel(x, 420, false);
    ox(389, 481, 0, 1);
    line(341, 365, 625, 409, '#45251b', 10);
    line(341, 362, 625, 406, '#ba763c', 3);
    line(339, 365, 492, 409, '#4a2716', 3);
    line(492, 409, 634, 410, '#4a2716', 3);
    const step = Math.floor((distance / 116) * 8) % 8;
    const height = 189;
    const width = (height * 350) / 452;
    const feet = 478;
    halo(1080, 478, 72, 9, '#381c13', 0.78);
    c.drawImage(
      images.traveler,
      walkerCenters[step] - 175,
      Math.floor(step / 4) * 512 + 12,
      350,
      469,
      1070 - width / 2,
      feet - height,
      width,
      (height * 469) / 452
    );
  }
  function weather(kind, reduced) {
    coat(weatherColor[kind], 1);
    if (reduced || kind === 'clear') return;
    const water = kind === 'rain',
      snow = kind === 'snow';
    c.save();
    c.fillStyle = snow ? '#edf9ff' : '#f7c47a';
    if (water) c.beginPath();
    for (const [px, py, z, seed] of motes) {
      const x = (px + seconds * (water ? 240 : snow ? 34 : 310) * z + 10 * Math.sin(seed + seconds) + 1280) % 1280;
      const y = (py + seconds * (water ? 815 : snow ? 94 : 13) * z) % 720;
      if (water) {
        c.moveTo(x, y);
        c.lineTo(x + 6 * z, y + 19 * z);
      } else {
        c.globalAlpha = snow ? z : z * 0.65;
        c.beginPath();
        c.arc(x, y, z * (snow ? 3 : 1.7), 0, TAU);
        c.fill();
      }
    }
    if (water) {
      c.lineWidth = 1.45;
      c.strokeStyle = '#dbf3ff9a';
      c.stroke();
    }
    c.restore();
  }
  function shadows(phase, dt, immediate) {
    const goal = phaseColor[phase] || phaseColor.day;
    if (!tint || immediate) tint = [...goal];
    for (let i = 0; i < 4; i++) tint[i] += (goal[i] - tint[i]) * (1 - Math.exp(-dt * 5));
    const [r, g, b, a] = tint;
    coat('rgb(' + r + ' ' + g + ' ' + b + ')', a);
    if (a > 0.31) {
      // The wagon's lantern lights the canvas folds and the traveler's boots.
      const strength = Math.min(1, (a - 0.31) * 2.4);
      halo(872, 362, 183, 155, '#ff8f2e', 0.62 * strength);
      halo(872, 362, 23, 23, '#ffe593', 0.95 * strength);
      halo(968, 476, 168, 32, '#ffae4e', 0.48 * strength);
      c.save();
      c.globalAlpha = strength;
      c.strokeStyle = '#452d21';
      c.lineWidth = 2.2;
      c.beginPath();
      c.arc(872, 346, 5, Math.PI, TAU);
      c.stroke();
      c.fillStyle = '#522f11';
      c.fillRect(864, 346, 16, 23);
      c.fillStyle = '#ffdc70';
      c.fillRect(866, 350, 12, 15);
      c.fillStyle = '#fff8c1';
      c.fillRect(870, 352, 4, 12);
      line(862, 348, 882, 348, '#9b5d22', 3);
      line(862, 368, 882, 368, '#9b5d22', 3);
      c.restore();
      for (const [x, y, z] of motes) {
        if (y > 117 || z < 0.52) continue;
        c.fillStyle = 'rgba(254,248,211,' + strength * z + ')';
        c.fillRect(x, y, z * 2, z * 2);
      }
    }
  }
  function frame(state, dt) {
    const { paused, reduced, phase, weather: kind } = state;
    const key = [state.a, state.b, state.t, phase, kind, reduced, canvas.width, canvas.height].join('/');
    if ((paused || reduced) && lastKey === key) return;
    const first = !lastKey;
    lastKey = key;
    const delta = paused || reduced ? 0 : Math.max(0, Math.min(dt, 0.1));
    seconds += delta;
    distance = advanceMotion(distance, delta, state);
    c.setTransform(canvas.width / 1280, 0, 0, canvas.height / 720, 0, 0);
    const target = state.t >= 0.5 ? state.b : state.a;
    if (!old) old = { current: target };
    if (old.current !== target) {
      old = { from: old.current, current: target };
      transition = state.a === state.b && !reduced && !paused ? 0 : 1;
    }
    transition = reduced ? 1 : Math.min(1, transition + delta * 1.7);
    if (transition < 1) {
      landscape(old.from, 1);
      landscape(target, transition);
    } else {
      landscape(state.a, 1);
      if (state.a !== state.b && state.t) landscape(state.b, state.t);
    }
    // Fit a complete team in the game's 4:3 playable area and in widescreen.
    const sx = Math.min(1, canvas.width / canvas.height / (16 / 9));
    c.save();
    c.translate(640, 480);
    c.scale(1, sx);
    c.translate(-640, -480);
    convoy();
    if (!reduced && kind !== 'rain' && kind !== 'snow') {
      for (let i = 0; i < 25; i++) {
        const u = (distance / 103 + i * 0.413) % 1;
        const x = [282, 429, 704, 883, 1056][i % 5] + u * 70;
        halo(x, 478 - u * (18 + (i % 6) * 6), 8 + 30 * u, 6 + u * 21, '#ffcb8c', 0.44 * (1 - u));
      }
    }
    c.restore();
    weather(kind, reduced);
    shadows(phase, delta, first || reduced || paused);
  }
  return frame;
}
