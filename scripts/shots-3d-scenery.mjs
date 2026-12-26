// Look at the 3D scenery: all eight stretches, a mid-transition mile, and the halted screens.
// Usage: node scripts/shots-3d-scenery.mjs <outDir> [--gfx=high|low] [--only=0100,river] [--tone=low|medium|high]
//        [--weather=live|none|rain|snow|dust] [--d=57] [--fps] [--sheet] [--size=1280x800]
// Prints draw calls and triangles with the scenery on and off for every shot.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(ROOT, 'screenshots', '3d', 'scenery'));
const opt = (k, d = '') => { const a = argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const GFX = opt('gfx', 'high'), TONE = opt('tone', 'medium'), WEATHER = opt('weather', 'none');
const ONLY = opt('only') ? opt('only').split(',') : null;
const D = Number(opt('d', '57')), FPS = argv.includes('--fps');
const [W, H] = opt('size', '1280x800').split('x').map(Number);
const river = { id: 'rc', name: 'Wakarusa Creek', mile_marker: 27, width_ft: 60, depth_ft_summer: 2, depth_ft_spring: 3, ford_difficulty: 1, ferry_available: false, description: 'A creek.' };
const fort = { id: 'lm', name: 'Fort Kearney', segment_id: 'seg_03', mile_marker: 320, type: 'fort', operator_1848: 'U.S. Army', description: 'A military outpost on the Platte.', diary_quote: 'Saw the fort today.', diary_source: 'Test', trade_inventory: [], services: ['rest'], event_hooks: [] };
const T = (id, miles) => [id, 'travel', 'TRAVEL', miles, { miles }];
const SHOTS = [
  T('0100', 100), T('0380', 380), T('0520', 520), T('0750', 750), T('0950', 950), T('1250', 1250), T('1550', 1550), T('1720', 1720),
  T('1424-mid', 1424), T('0460-mid', 460),
  ['river', 'river', 'RIVER', 380, river], ['river-forest', 'river', 'RIVER', 1550, river],
  ['hunting', 'hunting', 'HUNTING', 100, {}], ['hunting-forest', 'hunting', 'HUNTING', 1550, {}],
  ['landmark', 'landmark', 'LANDMARK', 320, fort], ['landmark-natural', 'landmark', 'LANDMARK', 520, { ...fort, name: 'Chimney Rock', type: 'natural' }],
  ['death', 'death', 'DEATH', 1250, { name: 'Beth', cause: 'cholera', date: '1848-05-12' }], ['arrival', 'arrival', 'ARRIVAL', 1764, {}],
];
await mkdir(OUT, { recursive: true });
const server = createServer((q, r) => handler(q, r, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: W, height: H }, serviceWorkers: 'block' })).newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/ERR_FAILED/.test(m.text())) console.log('CONSOLE', m.text().slice(0, 600)); });
await page.route('**/api/**', (r) => r.abort());
await page.addInitScript(() => localStorage.setItem('ot_render_mode', '3d'));
await page.goto(`http://127.0.0.1:${server.address().port}/?gfx=${GFX}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.k?.getSceneName?.() === 'title' && window.__three?.ready === true, null, { timeout: 60000 });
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
for (const [id, scene, state, miles, data] of SHOTS.filter((s) => !ONLY || ONLY.includes(s[0]))) {
  const info = await page.evaluate(async ([sc, st, mi, d, weather, dist, fps]) => {
    const t = window.__three;
    window.engine.signedState.state.position.miles_traveled = mi;
    t.unfreeze();
    window.engine.emit('stateChange', { from: 'TRAVEL', to: st, data: d });
    window.k.go(sc, d);
    if (weather !== 'live') t.setWeather(weather, 0.7);
    // Halted screens mount their scene at the current distance, so only travel is pinned.
    const at = sc === 'travel' ? dist : t.scrollZ;
    await new Promise((r) => setTimeout(r, 500));
    let rate = null;
    if (fps) rate = await new Promise((done) => { let f = 0; const t0 = performance.now(); const k = () => { f++; if (performance.now() - t0 < 2000) requestAnimationFrame(k); else done(Math.round(f / 2)); }; requestAnimationFrame(k); });
    const off = { calls: 0, triangles: 0 };
    if (t.scenery) { t.scenery.group.visible = false; Object.assign(off, t.freezeAt(at)); t.scenery.group.visible = true; }
    const t0 = performance.now();
    const on = t.freezeAt(at);
    return { on, off, fps: rate, cpuMs: +(performance.now() - t0).toFixed(1), kinds: t.scenery?.group.userData.stats?.() };
  }, [scene, state, miles, data, WEATHER, D, FPS]);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, `${GFX}-${id}.png`) });
  const k = info.kinds ? Object.entries(info.kinds).map(([n, c]) => `${n}:${c}`).join(' ') : '';
  console.log(`${id.padEnd(16)} calls +${info.on.calls - info.off.calls} tris +${info.on.triangles - info.off.triangles} (total ${info.on.calls}/${info.on.triangles})${info.fps ? ` fps ${info.fps}` : ''} ${info.cpuMs}ms ${k}`);
}
await browser.close();
server.close();
