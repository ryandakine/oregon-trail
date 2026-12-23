import test from 'node:test';
import assert from 'node:assert/strict';
import { SEGMENTS } from '../../public/lib/segments.mjs';
import { journey, advanceMotion, makeRenderer, sheets } from '../../public/lib/overland.mjs';
import { createScenery } from '../../public/lib/overland-scene.mjs';
import { statSync } from 'node:fs';

function makeStubCanvas(width = 1280, height = 720) {
  let _w = width;
  let _h = height;
  let painted = false;
  let clears = 0;
  const draws = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() { painted = true; },
    stroke() { painted = true; },
    fillRect() { painted = true; },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    drawImage(img) {
      painted = true;
      draws.push({ id: img.id, alpha: this.globalAlpha });
    },
  };
  const canvas = {
    id: '',
    style: { cssText: '' },
    setAttribute() {},
    remove() {},
    get width() { return _w; },
    set width(v) { _w = v; painted = false; clears++; },
    get height() { return _h; },
    set height(v) { _h = v; painted = false; clears++; },
    getContext() { return ctx; },
    get painted() { return painted; },
    get clears() { return clears; },
    draws,
  };
  return canvas;
}

function makeStubImages() {
  return Object.fromEntries(sheets.map((id) => [id, { id, width: 1280, height: 720 }]));
}

test('route art covers the original eight segments without mutating the game', () => {
  const kinds = new Set(),
    stops = new Set();
  for (let miles = 0; miles <= 1764; miles++) {
    const input = Object.freeze({
      milesTraveled: miles,
      currentDate: '1848-05-18',
      settings: Object.freeze({ pace: 'steady' }),
    });
    const info = journey(input);
    assert.deepEqual(info, journey(input));
    kinds.add(info.weather);
    stops.add(info.a);
    assert.ok(SEGMENTS.some((s) => s.name === info.name));
    assert.ok(info.t >= 0 && info.t <= 1);
    for (const key of [info.a, info.b]) assert.ok(sheets.includes(key));
  }
  assert.equal(stops.size, 8);
  assert.deepEqual([...kinds].sort(), ['clear', 'dust', 'rain', 'snow']);
  for (const s of SEGMENTS.slice(1)) assert.equal(journey({ milesTraveled: s.mileStart }).t, 0.5);
  for (const key of sheets)
    assert.ok(statSync(new URL('../../public/assets/overland/' + key + '.webp', import.meta.url)).size > 10000);
});
test('pace changes wheel and hoof speed, pausing and reduced motion freeze the world', () => {
  function travel(fps, extra = {}) {
    let d = 0;
    for (let i = 0; i < fps; i++) d = advanceMotion(d, 1 / fps, { pace: 'steady', ...extra });
    return d;
  }
  const distance = travel(60);
  assert.ok(distance > 0);
  assert.ok(travel(60, { pace: 'grueling' }) > distance);
  for (const hz of [30, 60, 144]) assert.ok(Math.abs(distance - travel(hz)) < 0.00001);
  assert.equal(travel(60, { paused: true }), 0);
  assert.equal(travel(60, { reduced: true }), 0);
});
test('enabling reduced motion mid-fade snaps the destination region to full opacity', () => {
  const canvas = makeStubCanvas(1280, 720);
  const paint = makeRenderer(canvas, makeStubImages());
  const base = { b: 'prairie', t: 0, phase: 'day', weather: 'clear', pace: 'steady', paused: false };
  paint({ ...base, a: 'prairie', b: 'prairie', reduced: false }, 1 / 60);
  canvas.draws.length = 0;
  // Advance to river while motion is enabled -> starts crossfade at ~2.83% opacity.
  paint({ ...base, a: 'river', b: 'river', reduced: false }, 1 / 60);
  const midRiver = canvas.draws.filter((d) => d.id === 'river');
  assert.ok(midRiver.length > 0 && midRiver[0].alpha < 0.2, 'expected fade to start below 20%');
  // Now turn on reduced motion mid-fade -> must snap river immediately to 100%, never freeze at ~2.83%.
  canvas.draws.length = 0;
  paint({ ...base, a: 'river', b: 'river', reduced: true }, 1 / 60);
  const settledRiver = canvas.draws.filter((d) => d.id === 'river');
  assert.ok(settledRiver.length > 0, 'river must be drawn when reduced motion snaps transition');
  assert.equal(settledRiver[0].alpha, 1, 'river opacity must snap to 1 under reduced motion');
  assert.equal(
    canvas.draws.filter((d) => d.id === 'prairie').length,
    0,
    'previous prairie layer must not linger under reduced motion'
  );
});
test('resizing viewport with unchanged canvas pixel size keeps painted bitmap intact under reduced motion', async () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const createdCanvas = makeStubCanvas(300, 150);
  const hostCanvas = { style: { position: '' }, before() {} };
  try {
    globalThis.window = { innerWidth: 1024, innerHeight: 800, devicePixelRatio: 1 };
    globalThis.document = {
      createElement() { return createdCanvas; },
      querySelector() { return hostCanvas; },
    };
    globalThis.Image = class {
      constructor() { this.width = 1280; this.height = 720; }
      set src(v) { this.id = v.split('/').pop().replace('.webp', ''); }
      async decode() {}
    };
    const scenery = await createScenery();
    const engine = { milesTraveled: 130, currentDate: '1848-05-18', settings: { pace: 'steady' } };
    scenery.draw(engine, 1 / 60, false, true);
    assert.equal(createdCanvas.width, 1024);
    assert.equal(createdCanvas.height, 768);
    assert.equal(createdCanvas.painted, true);
    // Resize height from 800 -> 900: 4:3 width stays 1024x768; bitmap must NOT go blank!
    globalThis.window.innerHeight = 900;
    scenery.draw(engine, 1 / 60, false, true);
    assert.equal(createdCanvas.painted, true, 'scenery went blank after height-only resize under reduced motion');
    // Resize width from 1024 -> 800: pixel size changes to 800x600 and must repaint!
    globalThis.window.innerWidth = 800;
    scenery.draw(engine, 1 / 60, false, true);
    assert.equal(createdCanvas.width, 800);
    assert.equal(createdCanvas.height, 600);
    assert.equal(createdCanvas.painted, true, 'scenery must repaint when pixel dimensions change');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.Image = prevImage;
  }
});
