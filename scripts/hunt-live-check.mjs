#!/usr/bin/env node
// Temporary, goes with .github/workflows/hunt-branch.yml: a few days of a real
// game on the live story service with this branch's pages. Shows what a wait
// looks like when it is a real one, and that a hunt is still paid by the server
// from before the shooting hunt. Relays calls as scripts/qa-3d-playthrough.mjs does.

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import { mkdir } from 'node:fs/promises';

const OUT = process.argv[2] || 'out', DAYS = 7;
await mkdir(OUT, { recursive: true });
const server = createServer((req, res) => handler(req, res, { public: 'public' }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 915, height: 412 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: 'block' })).newPage();
const errors = [], calls = [];
page.on('pageerror', (e) => errors.push(e.message));
const LIVE = 'https://trail.osi-cyber.com';
await page.route('https://oregon-trail-api.trails710.workers.dev/**', async (route) => {
  const req = route.request();
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' } });
  const t = Date.now();
  const res = await route.fetch({ headers: { ...req.headers(), origin: LIVE, referer: `${LIVE}/` } });
  calls.push(`${new URL(req.url()).pathname} ${res.status()} ${((Date.now() - t) / 1000).toFixed(1)}s`);
  await route.fulfill({ response: res, headers: { ...res.headers(), 'access-control-allow-origin': '*' } });
});
const ev = (f, a) => page.evaluate(f, a);
await page.goto(`http://127.0.0.1:${server.address().port}/?gfx=low`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.k?.getSceneName?.() === 'title' && window.__three?.ready, null, { timeout: 90000 });
await ev(() => { document.getElementById('rotate-hint')?.classList.add('dismissed'); window.__waits = []; const e = window.engine; let at = 0; e.on('loading', (on) => { if (on) at = performance.now(); else if (at) { window.__waits.push({ state: e.state, seconds: +((performance.now() - at) / 1000).toFixed(1) }); at = 0; } }); });
await ev(() => window.engine.selectProfession('farmer'));
await ev(() => window.engine.submitNames('Ryan', ['Beth', 'Carl', 'Dana', 'Earl']));
await ev(() => window.engine.selectTone('low'));
await page.waitForFunction(() => window.engine.state === 'STORE', null, { timeout: 60000 });
await ev(() => window.engine.purchaseSupplies([{ item: 'food', quantity: 20 }, { item: 'oxen', quantity: 3 }, { item: 'clothing', quantity: 3 }, { item: 'ammo', quantity: 4 }, { item: 'spare_parts', quantity: 2 }, { item: 'medicine', quantity: 2 }]));
const seen = [];
let hunted = false, shotWait = false;
for (let i = 0; i < 240 && (seen.length < DAYS || !hunted) && seen.length < 14; i++) {
  await page.waitForTimeout(1000);
  const s = await ev(() => ({ state: window.engine.state, miles: window.engine.milesTraveled, waiting: document.getElementById('ai-loading').classList.contains('shown'), text: document.getElementById('ai-loading').textContent, three: window.__three?.active }));
  if (s.state === 'TRAVEL' && s.waiting && !shotWait) { shotWait = true; await page.screenshot({ path: `${OUT}/live-1-wait.jpg`, type: 'jpeg', quality: 84 }); console.log('waiting line', JSON.stringify(s)); }
  if (s.state === 'TRAVEL' && !hunted && s.miles > 0) { if (await ev(() => window.engine.startHunt())) { console.log('hunt opened'); } }
  if (s.state === 'HUNTING' && !hunted) {
    hunted = true;
    await page.waitForTimeout(900);
    for (let n = 0; n < 3; n++) {
      const p = await ev(() => { const f = window.engine.hunt?.field; if (!f) return null; for (let t = 0; t < 1600; t += 33) f.step(33); const m = Math.min(innerWidth / 640, innerHeight / 480); const a = f.animals.find((x) => x.state === 'in' && x.speed < 0.2 && Math.abs(f.boxOf(x).x - 320) < 200); if (!a) return null; const b = f.boxOf(a); return { x: innerWidth / 2 + (b.x - 320) * m, y: innerHeight / 2 + (b.y - 240) * m }; });
      if (p) { await page.touchscreen.tap(p.x, p.y); await page.waitForTimeout(400); }
    }
    await ev(() => window.engine.hunt?.field.stop());
    await page.waitForFunction(() => window.k.get().some((o) => !o.hidden && /brought back|No meat|not counted|could not/.test(o.text || '')), null, { timeout: 60000 });
    console.log('hunt', JSON.stringify(await ev(() => window.k.get().filter((o) => o.text && !o.hidden).map((o) => o.text))));
    await page.screenshot({ path: `${OUT}/live-2-hunt.jpg`, type: 'jpeg', quality: 84 });
    await page.waitForTimeout(1200);
    await page.keyboard.press('Enter');
    seen.push('HUNTING');
  } else if (s.state === 'EVENT' || s.state === 'BITTER_PATH') { if (await ev(() => { const b = document.querySelector('#html-overlay.active button'); b?.click(); return !!b; })) seen.push(s.state); }
  else if (s.state === 'RIVER') { seen.push('RIVER'); await ev(() => window.engine.resolveRiver('ford')); await page.waitForTimeout(3000); await page.keyboard.press('Enter'); }
  else if (s.state === 'LANDMARK') { seen.push('LANDMARK'); await ev(() => window.engine.resolveLandmark('continue')); }
  else if (['WIPE', 'ARRIVAL', 'DEATH'].includes(s.state)) { seen.push(s.state); await page.keyboard.press('Enter'); }
}
console.log(JSON.stringify({ seen, hunted, waits: await ev(() => window.__waits), calls, errors, miles: await ev(() => window.engine.milesTraveled) }));
await browser.close();
server.close();
process.exit(errors.length || !hunted ? 1 : 0);
