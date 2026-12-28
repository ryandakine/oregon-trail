// QA: play a real game in 3D against a deployed (or local) copy, the way a
// desktop player would at the screens that used to be unreachable — real mouse
// clicks on the river and landmark buttons, real key presses elsewhere — and
// record what was on screen. Talks to the real story service of the target.
//
//   node scripts/qa-3d-playthrough.mjs --url=https://<preview>.pages.dev [--out=dir] [--ticks=120]
//
// Prints one JSON line per state change and a final summary; exits 1 if the 3D
// world was not drawing on a world screen, a click failed to move the game on,
// or the page raised errors.

import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
const URL_ = arg('url', 'https://trail.osi-cyber.com');
const OUT = path.resolve(arg('out', 'screenshots/3d/qa'));
const TICKS = Number(arg('ticks', '120'));
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })).newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

// The story service answers only to the live site's address, so a preview
// cannot start a game on its own. Relay its calls from here with the live
// origin; nothing on the service changes.
const LIVE = 'https://trail.osi-cyber.com';
if (!URL_.startsWith(LIVE)) {
  await page.route('https://oregon-trail-api.trails710.workers.dev/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' } });
    }
    const res = await route.fetch({ headers: { ...req.headers(), origin: LIVE, referer: LIVE + '/' } });
    await route.fulfill({ response: res, headers: { ...res.headers(), 'access-control-allow-origin': '*' } });
  });
}

await page.goto(`${URL_}/?gfx=high&qa=${Date.now()}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => !!window.k && !!window.engine, null, { timeout: 30000 });
await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 30000 });
await page.evaluate(() => localStorage.clear());

const ev = (fn, a) => page.evaluate(fn, a);
await ev(() => window.engine.selectProfession('farmer'));
await page.waitForTimeout(300);
await ev(() => window.engine.submitNames('Ryan', ['Beth', 'Carl', 'Dana', 'Earl']));
await page.waitForTimeout(300);
await ev(() => window.engine.selectTone('low'));
await page.waitForTimeout(1000);
await ev(() => window.engine.purchaseSupplies([
  { item: 'food', quantity: 20 }, { item: 'oxen', quantity: 3 }, { item: 'clothing', quantity: 3 },
  { item: 'ammo', quantity: 4 }, { item: 'spare_parts', quantity: 2 }, { item: 'medicine', quantity: 2 },
]));
await page.waitForTimeout(1500);

const WORLD = new Set(['TRAVEL', 'RIVER', 'LANDMARK', 'HUNTING', 'DEATH', 'ARRIVAL']);
const state = () => ev(() => window.engine.state);
const miles = () => ev(() => window.engine.gameState?.position?.miles_traveled ?? window.engine.milesTraveled ?? 0);
// Logical 640x480 game point → page pixels, plus what is on top there.
const at = (lx, ly) => ev(([x, y]) => {
  const r = document.querySelector('canvas:not(#three-canvas)').getBoundingClientRect();
  const f = Math.min(r.width / 640, r.height / 480); // 4:3 game centred in the window
  const px = r.left + r.width / 2 + (x - 320) * f, py = r.top + r.height / 2 + (y - 240) * f;
  const top = document.elementFromPoint(px, py);
  return { x: px, y: py, top: top ? top.tagName + '#' + top.id : 'none' };
}, [lx, ly]);
const waitLeave = async (from, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if ((await state()) !== from) return true; await page.waitForTimeout(200); }
  return false;
};

const seen = {};
const problems = [];
let hunted = false;
let last = null;
for (let i = 0; i < TICKS; i++) {
  const s = await state();
  if (s !== last) {
    await page.waitForTimeout(900);
    const info = await ev(() => ({ active: window.__three.active === true, wagon: window.__three.wagonModel }));
    seen[s] = (seen[s] || 0) + 1;
    if (seen[s] <= 2) await page.screenshot({ path: path.join(OUT, `${String(i).padStart(3, '0')}-${s.toLowerCase()}.png`) });
    console.log(JSON.stringify({ tick: i, state: s, miles: await miles(), ...info }));
    if (WORLD.has(s) && !info.active) problems.push(`${s}: 3D world not drawing`);
    last = s;
  }
  if (s === 'TRAVEL') {
    if (!hunted && i > 3) { // one hunting trip, by keyboard, as a player would
      await page.keyboard.press('h');
      const left = await waitLeave('TRAVEL', 3000);
      hunted = (await state()) === 'HUNTING'; // a day already under way can win the race; try again later
      if (left) continue;
    }
    await ev(() => window.engine.advance());
    await page.waitForTimeout(900);
  } else if (s === 'RIVER') {
    const p = await at(130, 436); // Ford
    if (p.top.includes('three-canvas')) problems.push('RIVER: 3D canvas is on top of the Ford button');
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: path.join(OUT, `${String(i).padStart(3, '0')}-river-after-click.png`) });
    await page.keyboard.press('Space'); // Continue on the result
    if (!(await waitLeave('RIVER', 8000))) {
      await page.keyboard.press('Enter');
      if (!(await waitLeave('RIVER', 5000))) { problems.push('RIVER: clicking Ford then Continue did not leave the river'); break; }
    }
  } else if (s === 'LANDMARK') {
    // Continue is the right-most button; how many sit beside it depends on the
    // landmark type, so read its real centre from the game.
    const c = await ev(() => {
      const btns = window.k.get('*').filter((o) => o.area && o.pos.y > 300 && o.width);
      const b = btns.sort((m, n) => n.pos.x - m.pos.x)[0];
      return b ? [b.pos.x + b.width / 2, b.pos.y + b.height / 2] : [567, 407];
    });
    const p = await at(c[0], c[1]);
    if (p.top.includes('three-canvas')) problems.push('LANDMARK: 3D canvas is on top of the Continue button');
    await page.mouse.click(p.x, p.y);
    if (!(await waitLeave('LANDMARK', 6000))) {
      await page.keyboard.press('4');
      if (!(await waitLeave('LANDMARK', 6000))) { problems.push('LANDMARK: Continue (click, then key 4) did not leave the landmark'); break; }
      problems.push('LANDMARK: mouse click on Continue missed; key 4 worked');
    }
  } else if (s === 'HUNTING') {
    await page.keyboard.press('Space'); // one shot from the middle of the frame
    await page.waitForTimeout(400);
    await ev(() => window.engine.hunt?.field.stop()); // and call it a day
    await page.waitForTimeout(4000);
    await page.screenshot({ path: path.join(OUT, `${String(i).padStart(3, '0')}-hunting-result.png`) });
    await page.keyboard.press('Enter');
    if (!(await waitLeave('HUNTING', 6000))) { await page.keyboard.press('Space'); await waitLeave('HUNTING', 4000); }
    if ((await state()) === 'HUNTING') { problems.push('HUNTING: could not leave the hunt by keyboard'); await ev(() => window.engine.transition?.('TRAVEL')); }
  } else if (s === 'EVENT') {
    const clicked = await ev(() => { const b = document.querySelector('#html-overlay.active button'); if (b) { b.click(); return true; } return false; });
    if (!clicked) await ev(() => window.engine.makeChoice(0));
    await page.waitForTimeout(1200);
  } else if (s === 'DEATH') {
    await page.keyboard.press('Enter');
    if (!(await waitLeave('DEATH', 5000))) await ev(() => window.engine.advance());
  } else if (s === 'BITTER_PATH') {
    await ev(async () => { try { localStorage.setItem('ot_bitter_path_cw_acked', 'true'); } catch (_) {} await window.engine.resolveBitterPath(0); });
    await page.waitForTimeout(1600);
  } else if (s === 'ARRIVAL' || s === 'WIPE') {
    break;
  } else {
    await page.waitForTimeout(700);
  }
}

const errs = await ev(() => (window.__ERRORS || []).map((e) => e.msg));
const summary = { url: URL_, miles: await miles(), states: seen, problems, pageErrors, gameErrors: errs, shots: OUT };
console.log(JSON.stringify(summary));
await browser.close();
// A run that never reached the trail, or never crossed a river, proved nothing.
if (!seen.TRAVEL) problems.push('the game never reached the trail (setup or story service failed)');
if (!seen.RIVER) problems.push('no river crossing was reached');
if (!seen.HUNTING) problems.push('no hunt was reached');
if (errs.length) problems.push(`game errors: ${errs.join('; ')}`);
if (problems.length) console.log(JSON.stringify({ FAILED: problems }));
process.exit(problems.length || pageErrors.length ? 1 : 0);
