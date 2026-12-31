#!/usr/bin/env node
// Pictures of the hunt as a player sees it, at phone and desktop shapes, 3D and
// 2D, plus the waiting line on the trail. Nothing here talks to the real API.
//
// Usage: node scripts/shots-hunt.mjs [outDir] [name,name...]

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { huntHerd, scoreHunt } from '../public/lib/hunt-plan.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'screenshots', 'hunt'));
const ONLY = (process.argv[3] || '').split(',').filter(Boolean);
await mkdir(OUT, { recursive: true });

const server = createServer((req, res) => handler(req, res, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(process.env.CI ? {} : { args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });

const PHONE = { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };
const UPRIGHT = { ...PHONE, viewport: { width: 412, height: 915 } };
const DESK = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
// name: [shape, page query, miles, tone, signature]
const SHOTS = {
  phone: [PHONE, '?gfx=low', 100, 'low', 'b'],
  upright: [UPRIGHT, '?gfx=low', 100, 'low', 'b'],
  desk: [DESK, '?gfx=high', 100, 'medium', 'c'],
  snake: [PHONE, '?gfx=low', 1250, 'medium', 'd'],
  forest: [PHONE, '?gfx=low', 1550, 'medium', 'e'],
  horror: [PHONE, '?gfx=low', 800, 'high', 'f'],
  backup2d: [PHONE, '?gfx=2d&test=1', 100, 'low', 'b'],
};

for (const [name, [shape, query, miles, tone, signature]] of Object.entries(SHOTS)) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  const page = await (await browser.newContext({ ...shape, serviceWorkers: 'block' })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /model|3D/i.test(m.text())) errors.push(m.text().slice(0, 200)); });
  await page.route('**/api/hunt', async (r) => {
    const { shots, signed_state } = r.request().postDataJSON();
    const results = scoreHunt(huntHerd(signed_state.signature), shots);
    const s = signed_state.state.supplies, entry = (item, delta) => ({ date: signed_state.state.position.date, cause: 'Hunting', item, delta, total: s[item] += delta });
    const ledger = [entry('food', results.food_gained), entry('ammo', -shots.length)].filter((e) => e.delta);
    await r.fulfill({ json: { signed_state: { ...signed_state, signature: 'next' }, ledger, results }, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto(`${url}/${query}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.engine && window.k?.getSceneName?.() === 'title', null, { timeout: 60000 });
  await page.evaluate(() => document.getElementById('rotate-hint')?.classList.add('dismissed')); // "Play in portrait anyway"
  const in3D = !query.includes('test');
  if (in3D) await page.waitForFunction(() => { const t = window.__three; return t?.ready && Object.values(t.gameModels).every((m) => m === 'glb') && t.wagonModel === 'glb'; }, null, { timeout: 90000 });
  await page.evaluate(([mi, tn, sig]) => {
    const e = window.engine;
    e.profession = 'farmer';
    e.signedState = { signature: sig, state: {
      party: { leader_name: 'Ryan', members: ['Beth', 'Carl', 'Dana', 'Earl'].map((n) => ({ name: n, health: 100, alive: true, sanity: 90, morale: 80, disease: null })) },
      supplies: { food: 180, ammo: 48, clothing: 3, spare_parts: 2, medicine: 2, money: 40000, oxen: 6 },
      position: { current_segment_id: 'seg_01', miles_traveled: mi, date: '1848-05-01' },
      settings: { pace: 'steady', rations: 'filling', tone_tier: tn, challenge_id: null }, journal: [], deaths: [],
      simulation: { starvation_days: 0, days_since_last_event: 0, resolved_crossings: [], visited_landmarks: [], pending_event_hash: null, pending_event_trigger: null, landmark_rest_used: [], bitter_path_taken: 'none' },
      meta: { run_id: 'test-run', event_count: 0 },
    } };
    e.transition('HUNTING');
  }, [miles, tone, signature]);
  await page.waitForFunction(() => !!document.getElementById('hunt-sight') && !!window.engine.hunt, null, { timeout: 60000 });
  await page.waitForTimeout(600);
  const snap = async (tag) => { await page.screenshot({ path: path.join(OUT, `${name}-${tag}.jpg`), type: 'jpeg', quality: 84 }); console.log(`${name}-${tag}`); };
  // Software drawing is slow: run the field on without drawing it.
  const run = (ms) => page.evaluate((m) => { for (let t = 0; t < m; t += 33) window.engine.hunt.field.step(33); }, ms);
  const aim = () => page.evaluate(() => {
    const f = window.engine.hunt.field, s = Math.min(innerWidth / 640, innerHeight / 480);
    const up = f.animals.filter((a) => a.state === 'in').map((a) => ({ a, b: f.boxOf(a) })).filter(({ b }) => Math.abs(b.x - 320) < 300).sort((p, q) => Math.abs(p.b.x - 320) - Math.abs(q.b.x - 320));
    return up[0] && { x: innerWidth / 2 + (up[0].b.x - 320) * s, y: innerHeight / 2 + (up[0].b.y - 240) * s };
  });
  await run(1500);
  await page.waitForTimeout(1200);
  await snap('1-open');
  if (name === 'phone' || name === 'desk') {
    await page.keyboard.press('p');
    await page.waitForTimeout(500);
    await snap('1b-paused');
    await page.keyboard.press('p');
    await page.waitForTimeout(300);
  }
  const shoot = async () => { const p = await aim(); if (p) await (shape.hasTouch ? page.touchscreen.tap(p.x, p.y) : page.mouse.click(p.x, p.y)); };
  await shoot();
  await page.waitForTimeout(500);
  await snap('2-shot');
  for (let i = 0; i < 5; i++) { await run(1700); await shoot(); await page.waitForTimeout(150); }
  await run(400);
  await page.waitForTimeout(900);
  await snap('3-later');
  await page.evaluate(() => window.engine.hunt.field.stop());
  await page.waitForFunction(() => window.k.get().some((o) => /brought back|No meat/.test(o.text || '')), null, { timeout: 60000 });
  await page.waitForTimeout(1200);
  await snap('4-results');
  const info = await page.evaluate(() => ({ calls: window.__three?.active ? window.__three.freezeAt(120).calls : null, ratio: window.__three?.renderer.getPixelRatio(), models: window.__three?.gameModels }));
  console.log(JSON.stringify({ name, ...info, errors }));
  if (name === 'phone') { // the wait on the trail
    await page.evaluate(() => { window.__three.unfreeze(); window.engine._advancePaused = true; window.engine.transition('TRAVEL'); });
    await page.waitForTimeout(1500);
    await page.evaluate(() => { window.engine._busy = { name: 'advance' }; window.engine.emit('loading', true); });
    await page.waitForTimeout(2600);
    await snap('5-waiting');
  }
  await page.context().close();
}
await browser.close();
server.close();
