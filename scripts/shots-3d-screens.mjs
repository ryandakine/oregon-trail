// Every landmark screen, named natural landmarks, death and arrival, through the
// real stateChange path, at desktop and phone-landscape sizes.
// Usage: node scripts/shots-3d-screens.mjs [outDir] [--runs=desk,phone] [--only=chimney,death] [--q=gfx=low] [--mode=3d|2d]
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d = '') => (argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(ROOT, 'screenshots', '3d', 'screens'));
const ONLY = opt('only') ? opt('only').split(',') : null;
const RUNS = opt('runs', 'desk,phone').split(',');
const MODE = opt('mode', '3d');
const Q = opt('q');
const context = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(ROOT, 'worker', 'src', 'historical-context.json'), 'utf8'));
const slug = (n) => n.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');

const SHOTS = [
  ...context.landmarks.filter((l) => l.type !== 'river_crossing')
    .map((l) => [slug(l.name), 'LANDMARK', l, l.mile_marker]),
  ['death-beth', 'DEATH', { name: 'Beth', cause: 'cholera', date: '1848-05-12' }, 420],
  ['death-carl', 'DEATH', { name: 'Carl', cause: 'dysentery', date: '1848-07-02' }, 900],
  ['arrival', 'ARRIVAL', {}, 2000],
];
const SIZES = {
  desk: { viewport: { width: 1280, height: 800 } },
  phone: { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true },
};

await mkdir(OUT, { recursive: true });
const server = createServer((q, r) => handler(q, r, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
for (const run of RUNS) {
  const page = await (await browser.newContext({ ...SIZES[run], serviceWorkers: 'block' })).newPage();
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  await page.route('**/api/**', (r) => r.abort());
  await page.addInitScript((m) => localStorage.setItem('ot_render_mode', m), MODE);
  await page.goto(`${url}/${Q ? `?${Q}` : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.k?.getSceneName?.() === 'title', null, { timeout: 30000 });
  if (MODE === '3d') await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 60000 });
  await page.evaluate(() => {
    const e = window.engine; e.profession = 'farmer';
    e.signedState = { signature: 't', state: {
      party: { leader_name: 'Ryan', members: ['Beth', 'Carl', 'Dana', 'Earl'].map((name) => ({ name, health: 100, alive: true, sanity: 90, morale: 80, disease: null })) },
      supplies: { food: 180, ammo: 80, clothing: 3, spare_parts: 2, medicine: 2, money: 40000, oxen: 6 },
      position: { current_segment_id: 'seg_01', miles_traveled: 100, date: '1848-05-01' },
      settings: { pace: 'steady', rations: 'filling', tone_tier: 'medium', challenge_id: null }, journal: [], deaths: [],
      simulation: { starvation_days: 0, days_since_last_event: 0, resolved_crossings: [], visited_landmarks: [], pending_event_hash: null, pending_event_trigger: null, landmark_rest_used: [], bitter_path_taken: 'none' },
      meta: { run_id: 'test-run', event_count: 0 } } };
  });
  for (const [name, state, data, miles] of SHOTS.filter((s) => !ONLY || ONLY.some((w) => s[0].includes(w)))) {
    await page.evaluate(([st, d, m]) => {
      window.__three?.unfreeze();
      window.engine.signedState.state.position.miles_traveled = m;
      // Leave the screen first, so a second landmark in a row is a fresh entry.
      window.engine.emit('stateChange', { from: st, to: 'TRAVEL', data: {} });
      window.engine.emit('stateChange', { from: 'TRAVEL', to: st, data: d });
    }, [state, data, miles]);
    await page.waitForTimeout(1100);
    // Hold the frame: it is deterministic, and a frozen world is not timed by
    // the frame-rate gate, which a busy machine would otherwise trip.
    const info = MODE === '3d' ? await page.evaluate(() => window.__three.freezeAt(120)) : {};
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(OUT, `${run}__${name}.png`), scale: 'css' });
    console.log(run, name, JSON.stringify(info));
  }
  await page.close();
}
await browser.close();
server.close();
