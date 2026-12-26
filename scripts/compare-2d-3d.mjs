// 2D vs 3D, same state, same scenes, with frame rate and download size.
// Usage: node scripts/compare-2d-3d.mjs <outDir> [--runs=desk-3d,phone-3dlow] [--scenes=travel,river] [--tone=low|medium|high]
// --runs picks rows of RUNS by label; --scenes keeps shots whose name starts with one of the words.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(ROOT, 'screenshots', '3d', 'compare'));
const opt = (k) => (argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3);
const ONLY_RUNS = opt('runs') ? opt('runs').split(',') : null;
const ONLY_SCENES = opt('scenes') ? opt('scenes').split(',') : null;
const TONE = opt('tone') || 'medium';
await mkdir(OUT, { recursive: true });
const server = createServer((q, r) => handler(q, r, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const GPU = ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'];
const river = { id: 'rc_wakarusa', name: 'Wakarusa Creek', mile_marker: 27, width_ft: 60, depth_ft_summer: 2, depth_ft_spring: 3, ford_difficulty: 1, ferry_available: false, description: 'A steep-banked creek.' };
const fort = { id: 'lm_fort_kearney', name: 'Fort Kearney', segment_id: 'seg_03', mile_marker: 320, type: 'fort', operator_1848: 'U.S. Army', description: 'A military outpost on the Platte.', diary_quote: 'Saw the fort today.', diary_source: 'Test', trade_inventory: [{ item: 'flour', price_1848_cents: 400, availability: 'common' }], services: ['rest'], event_hooks: [] };
const SHOTS = [
  // One per trail stretch (lib/segments.mjs): prairie, Platte, bluffs, Sweetwater, divide, Snake, Blue Mountains, Willamette.
  ['travel-0100', 'TRAVEL', { miles: 100 }], ['travel-0390', 'TRAVEL', { miles: 390 }], ['travel-0500', 'TRAVEL', { miles: 500 }], ['travel-0800', 'TRAVEL', { miles: 800 }],
  ['travel-0975', 'TRAVEL', { miles: 975 }], ['travel-1100', 'TRAVEL', { miles: 1100 }], ['travel-1500', 'TRAVEL', { miles: 1500 }], ['travel-1900', 'TRAVEL', { miles: 1900 }],
  ['river', 'RIVER', river], ['landmark', 'LANDMARK', fort], ['hunting', 'HUNTING', { miles: 100 }],
  ['death', 'DEATH', { name: 'Beth', cause: 'cholera', date: '1848-05-12' }], ['arrival', 'ARRIVAL', { miles: 2000 }],
];
const DESK = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true }; // landscape, as the game asks
const PORTRAIT = { ...PHONE, viewport: { width: 412, height: 915 } };
const RUNS = [
  ['desk-2d', '?gfx=off', DESK], ['desk-3d', '?gfx=high', DESK], ['desk-3dlow', '?gfx=low', DESK],
  ['phone-2d', '?gfx=off', PHONE], ['phone-3d', '?gfx=high', PHONE], ['phone-3dlow', '?gfx=low', PHONE],
  ['portrait-2d', '?gfx=off', PORTRAIT], ['portrait-3dlow', '?gfx=low', PORTRAIT],
];
for (const [label, q, ctxOpts] of RUNS.filter((r) => !ONLY_RUNS || ONLY_RUNS.includes(r[0]))) {
  const is3d = q !== '?gfx=off';
  const browser = await chromium.launch({ args: GPU });
  const page = await (await browser.newContext({ ...ctxOpts, serviceWorkers: 'block' })).newPage();
  const errors = []; let bytes = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', async (r) => { try { bytes += (await r.body()).length; } catch {} });
  await page.route('**/api/**', (r) => r.abort());
  const t0 = Date.now();
  await page.goto(`${url}/${q}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.k?.getSceneName?.() === 'title', null, { timeout: 30000 });
  const titleMs = Date.now() - t0; let threeMs = null;
  // Held portrait, a phone shows the rotate hint over the game: play anyway.
  await page.evaluate(() => document.getElementById('rotate-hint')?.classList.add('dismissed'));
  if (is3d) { await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 60000 }); threeMs = Date.now() - t0; }
  await page.evaluate((tone) => {
    const e = window.engine; e.profession = 'farmer';
    e.signedState = { signature: 't', state: {
      party: { leader_name: 'Ryan', members: ['Beth', 'Carl', 'Dana', 'Earl'].map((name) => ({ name, health: 100, alive: true, sanity: 90, morale: 80, disease: null })) },
      supplies: { food: 180, ammo: 80, clothing: 3, spare_parts: 2, medicine: 2, money: 40000, oxen: 6 },
      position: { current_segment_id: 'seg_01', miles_traveled: 100, date: '1848-05-01' },
      settings: { pace: 'steady', rations: 'filling', tone_tier: tone, challenge_id: null }, journal: [], deaths: [],
      simulation: { starvation_days: 0, days_since_last_event: 0, resolved_crossings: [], visited_landmarks: [], pending_event_hash: null, pending_event_trigger: null, landmark_rest_used: [], bitter_path_taken: 'none' },
      meta: { run_id: 'test-run', event_count: 0 } } };
  }, TONE);
  const fps = {};
  for (const [scene, state, data] of SHOTS.filter((x) => !ONLY_SCENES || ONLY_SCENES.some((w) => x[0].startsWith(w)))) {
    await page.evaluate(([s, st, d]) => {
      window.engine.signedState.state.position.miles_traveled = d?.miles ?? 100;
      window.engine.emit('stateChange', { from: 'TRAVEL', to: st, data: d || {} });
      window.k.go(s.split('-')[0], d);
    }, [scene, state, data]);
    await page.waitForTimeout(1500);
    fps[scene] = await page.evaluate(async () => { let f = 0; const t = performance.now(); await new Promise((d) => { const k = () => { f++; performance.now() - t < 2000 ? requestAnimationFrame(k) : d(); }; requestAnimationFrame(k); }); return Math.round(f / 2); });
    await page.screenshot({ path: path.join(OUT, `${label}__${scene}.png`), scale: 'css' });
  }
  console.log(JSON.stringify({ label, titleMs, threeMs, MB: +(bytes / 1e6).toFixed(1), active: await page.evaluate(() => window.__three?.active ?? null), tier: await page.evaluate(() => window.__three?.tier ?? null), fps, errors: errors.slice(0, 3) }));
  await browser.close();
}
server.close();
