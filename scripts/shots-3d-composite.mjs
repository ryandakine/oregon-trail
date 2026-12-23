// Composite 3D screenshots: the 3D world AND the Kaplay layer together, as a
// player sees them, on the machine's real GPU. screenshot-3d-loop.mjs hides the
// Kaplay canvas and freezes Three, so it cannot show whether controls are
// visible; this one can.
//
// Usage: node scripts/shots-3d-composite.mjs [outDir] [--gfx=high|low]
// Prints one JSON line per scene: which element is on top at screen centre,
// frames per second over 3 seconds, and the GPU the browser reports.

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const OUT = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(ROOT, 'screenshots', '3d', 'composite'));
const GFX = (args.find((a) => a.startsWith('--gfx=')) || '--gfx=high').slice(6);
await mkdir(OUT, { recursive: true });

const server = createServer((req, res) => handler(req, res, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
// Service workers are blocked so page.route() sees every request (a worker
// that has claimed the page fetches on its own, out of reach of the routes).
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const notes = [];
page.on('console', (m) => { if (/3D |model|glb/i.test(m.text())) notes.push(m.text()); });
await page.route('**/api/**', (r) => r.abort());
// --wagon=<file.glb>: serve that file in place of the shipped wagon model, to
// compare candidates without touching the game.
const WAGON = (args.find((x) => x.startsWith('--wagon=')) || '').slice(8);
if (WAGON) await page.route('**/assets/models/wagon.glb', (r) => r.fulfill({ path: path.resolve(WAGON), contentType: 'model/gltf-binary' }));

await page.goto(`${url}/?gfx=${GFX}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => !!window.k && !!window.engine, null, { timeout: 20000 });
await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 30000 });

await page.evaluate(() => {
  const e = window.engine;
  e.profession = 'farmer';
  e.signedState = {
    signature: 'test-signature',
    state: {
      party: {
        leader_name: 'Ryan',
        members: ['Beth', 'Carl', 'Dana', 'Earl'].map((name) => ({ name, health: 100, alive: true, sanity: 90, morale: 80, disease: null })),
      },
      supplies: { food: 180, ammo: 80, clothing: 3, spare_parts: 2, medicine: 2, money: 40000, oxen: 6 },
      position: { current_segment_id: 'seg_01', miles_traveled: 100, date: '1848-05-01' },
      settings: { pace: 'steady', rations: 'filling', tone_tier: 'low', challenge_id: null },
      journal: [],
      deaths: [],
      simulation: {
        starvation_days: 0, days_since_last_event: 0, resolved_crossings: [], visited_landmarks: [],
        pending_event_hash: null, pending_event_trigger: null, landmark_rest_used: [], bitter_path_taken: 'none',
      },
      meta: { run_id: 'test-run', event_count: 0 },
    },
  };
});

const river = {
  id: 'rc_wakarusa', name: 'Wakarusa Creek', mile_marker: 27, width_ft: 60, depth_ft_summer: 2, depth_ft_spring: 3,
  ford_difficulty: 1, ferry_available: false, description: 'A steep-banked creek.',
};
const fort = {
  id: 'lm_fort_kearney', name: 'Fort Kearney', segment_id: 'seg_03', mile_marker: 320, type: 'fort', operator_1848: 'U.S. Army',
  description: 'A military outpost on the Platte.', diary_quote: 'Saw the fort today.', diary_source: 'Test',
  trade_inventory: [{ item: 'flour', price_1848_cents: 400, availability: 'common' }], services: ['rest'], event_hooks: [],
};
const SHOTS = [
  ['travel', 'TRAVEL', null],
  ['river', 'RIVER', river],
  ['river-wide', 'RIVER', { ...river, name: 'South Platte River Crossing', width_ft: 900, ford_difficulty: 5, miles: 800 }],
  ['landmark', 'LANDMARK', fort],
  ['hunting', 'HUNTING', null],
  ['hunting-foothills', 'HUNTING', { miles: 1200 }],
  ['death', 'DEATH', { name: 'Beth', cause: 'cholera', date: '1848-05-12' }],
  ['arrival', 'ARRIVAL', null],
];

for (const [scene, state, data] of SHOTS) {
  await page.evaluate(([s, st, d]) => {
    window.engine.signedState.state.position.miles_traveled = d?.miles ?? 100;
    window.engine.emit('stateChange', { from: 'TRAVEL', to: st, data: d || {} });
    window.k.go(s.split('-')[0], d);
  }, [scene, state, data]);
  await page.waitForTimeout(1500);
  const info = await page.evaluate(async () => {
    const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    const three = document.getElementById('three-canvas');
    let frames = 0;
    const t0 = performance.now();
    await new Promise((done) => {
      const tick = () => { frames++; performance.now() - t0 < 3000 ? requestAnimationFrame(tick) : done(); };
      requestAnimationFrame(tick);
    });
    const gl = document.createElement('canvas').getContext('webgl');
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      topAtCentre: top ? top.tagName + (top.id ? '#' + top.id : '') : null,
      threeDisplay: three ? getComputedStyle(three).display : 'missing',
      fps: Math.round(frames / ((performance.now() - t0) / 1000)),
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown',
    };
  });
  await page.screenshot({ path: path.join(OUT, `${scene}-${GFX}.png`) });
  console.log(JSON.stringify({ scene, ...info }));
}
console.log(JSON.stringify({ errors, notes, wagonModel: await page.evaluate(() => window.__three?.wagonModel) }));
await browser.close();
server.close();
