import assert from 'node:assert/strict';
import http from 'node:http';
import serve from 'serve-handler';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const path = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const out = path('../../screenshots/overland/');
mkdirSync(out, { recursive: true });
const server = http.createServer((req, res) => serve(req, res, { public: path('../../public/') }));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const host = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl'] });
const shot = (p, id) => p.screenshot({ path: out + id + '.png', scale: 'css' });
async function live(mode) {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 800 },
    serviceWorkers: 'block',
    reducedMotion: mode === 'reduced-resize' ? 'reduce' : 'no-preference',
  });
  const errors = [],
    urls = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.includes('/api/')) errors.push(url);
    if (!url.startsWith(host + '/')) return route.abort();
    if (url.includes('/assets/overland/')) {
      urls.push(url);
      if (mode === 'missing' && url.endsWith('wagon.webp')) return route.abort();
      if (mode === 'delayed-snow' && url.endsWith('wagon.webp')) {
        await new Promise((r) => setTimeout(r, 380));
      }
    }
    return route.continue();
  });
  await page.goto(host + '/?test=1' + (mode === 'original' ? '' : '&illustrated=1'));
  await page.waitForFunction(() => !!window.k && !!window.engine);
  await page.waitForTimeout(550);
  // Replay a fixed set of display snapshots. No start, save, or API calls.
  const startMile = mode === 'delayed-snow' ? 880 : 130;
  await page.evaluate((mile) => {
    engine.queueAdvance = () => {};
    engine.signedState = {
      state: {
        party: { members: [{ name: 'Mae', health: 100, alive: true }] },
        supplies: { food: 340, oxen: 6, money: 7000 },
        settings: { pace: 'steady', rations: 'filling', tone_tier: 'low' },
        position: { miles_traveled: mile, date: '1848-05-18' },
        simulation: {},
        deaths: [],
      },
    };
    engine.transition('TRAVEL');
  }, startMile);
  await page.waitForFunction(() => k.get().some((o) => o.text === 'Pace: steady'), null, { timeout: 5000 });
  const exists = () => page.locator('#painted-trail').count();
  if (mode === 'reduced-resize') {
    await page.locator('#painted-trail').waitFor({ timeout: 5800 });
    const hasContent = () =>
      page.evaluate(() => {
        const c = document.querySelector('#painted-trail');
        const ctx = c.getContext('2d');
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let nonZero = 0;
        for (let i = 0; i < data.length; i += 400) {
          if (data[i] || data[i + 1] || data[i + 2]) nonZero++;
        }
        return nonZero > 50;
      });
    assert.equal(await hasContent(), true, 'painted trail should render before resize');
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.waitForTimeout(160);
    assert.equal(await hasContent(), true, 'painted trail must not go blank after 1024x800->1024x900 resize under reduced motion');
    assert.deepEqual(errors, []);
    await page.close();
    return null;
  }
  if (mode === 'delayed-snow') {
    // Let pre-mount snow particles spawn while wagon.webp is delayed, then wait for mount and pause immediately.
    await page.locator('#painted-trail').waitFor({ timeout: 5800 });
    await page.keyboard.press('p');
    const before = await page.evaluate(() =>
      k.get().filter((o) => o.z === 40).map((o) => [o.pos?.x, o.pos?.y])
    );
    await page.waitForTimeout(260);
    const after = await page.evaluate(() =>
      k.get().filter((o) => o.z === 40).map((o) => [o.pos?.x, o.pos?.y])
    );
    assert.equal(before.length, 0, 'pre-mount weather particles must be cleared when painted scenery mounts');
    assert.deepEqual(after, before, 'no weather particles may move while paused');
    assert.deepEqual(errors, []);
    await page.close();
    return null;
  }
  if (mode === 'painted') {
    await page.locator('#painted-trail').waitFor({ timeout: 5800 });
    await shot(page, 'in-game');
    await page.keyboard.press('p');
    await page.waitForTimeout(230);
    const before = await page.evaluate(() => document.querySelector('#painted-trail').toDataURL().slice(-15000));
    await page.waitForTimeout(220);
    assert.equal(
      await page.evaluate(() => document.querySelector('#painted-trail').toDataURL().slice(-15000)),
      before
    );
    await page.keyboard.press('p');
    await page.evaluate(() => engine.changePace('strenuous'));
    await page.waitForFunction(() => k.get().some((o) => o.text === 'Pace: strenuous'));
    await page.evaluate(() => engine.changePace('steady'));
  } else {
    await page.waitForTimeout(600);
    assert.equal(await exists(), 0);
    if (mode === 'original') assert.equal(urls.length, 0);
    if (mode === 'missing') assert.ok(urls.some((url) => url.endsWith('wagon.webp')));
  }
  const snapshots = await page.evaluate(async () => {
    const result = [];
    for (const [mile, date] of [
      [130, '1848-05-18'],
      [321, '1848-06-09'],
      [1000, '1848-07-08'],
      [1660, '1848-08-08'],
    ]) {
      engine.position.miles_traveled = mile;
      engine.position.date = date;
      engine.emit('daysAdvanced', { summaries: [] });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      result.push([JSON.stringify(engine.signedState), localStorage.getItem('ot_saved_run'), engine.state]);
    }
    return result;
  });
  if (mode === 'painted') {
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => engine.transition('TITLE'));
      await page.waitForFunction(() => !document.querySelector('#painted-trail'));
      await page.evaluate(() => engine.transition('TRAVEL'));
      await page.locator('#painted-trail').waitFor({ timeout: 4000 });
      assert.equal(await exists(), 1);
    }
  }
  assert.deepEqual(errors, []);
  await page.close();
  return snapshots;
}

async function offline(mobile) {
  const p = await browser.newPage({
    viewport: mobile ? { width: 844, height: 390 } : { width: 1280, height: 720 },
    isMobile: mobile,
    hasTouch: mobile,
    offline: true,
    reducedMotion: mobile ? 'reduce' : 'no-preference',
  });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push(r.url());
  });
  await p.goto(new URL('./Oregon-Trail-Illustrated.html', import.meta.url).href);
  await p.waitForFunction(() => document.body.dataset.ready === 'true', null, { timeout: 7000 });
  const act = (id) => (mobile ? p.tap('#' + id) : p.click('#' + id));
  await shot(p, mobile ? 'phone' : 'prairie');
  const frame = () => p.evaluate(() => document.querySelector('canvas').toDataURL().slice(-16000));
  const a = await frame();
  await p.waitForTimeout(260);
  assert.equal(a === (await frame()), mobile);
  await act('pace');
  await act('rations');
  assert.deepEqual(await p.evaluate(() => [engine.pendingPace, engine.pendingRations]), ['strenuous', 'meager']);
  await act('pause');
  const b = await frame();
  await p.waitForTimeout(210);
  assert.ok(b === (await frame()), 'paused frame must stay identical');
  await act('pause');
  const places = new Set();
  for (let i = 0; i < 8; i++) {
    places.add(await p.locator('#location').textContent());
    await act('next');
  }
  assert.equal(places.size, 8);
  await act('previous');
  await act('next');
  if (mobile) {
    await p.setViewportSize({ width: 390, height: 844 });
    await shot(p, 'portrait');
    for (const id of ['pace', 'time', 'weather', 'rations', 'next', 'pause']) {
      const rect = await p.locator('#' + id).boundingBox();
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 391 && rect.y + rect.height <= 845, id);
    }
  } else {
    for (let i = 0; i < 4; i++) {
      await act('time');
      await act('weather');
    }
    await p.keyboard.press('ArrowRight');
    await p.waitForTimeout(900);
    await shot(p, 'river');
    for (let i = 0; i < 3; i++) await act('next');
    await p.waitForTimeout(1000);
    await shot(p, 'divide');
    // Space on a focused button must activate the button, not pause.
    const locBeforeSpace = await p.locator('#location').textContent();
    await p.locator('#next').focus();
    await p.keyboard.press('Space');
    assert.notEqual(
      await p.locator('#location').textContent(),
      locBeforeSpace,
      'Space on focused Next button must advance region'
    );
    assert.equal(await p.locator('#pause').getAttribute('aria-pressed'), 'false', 'Space on Next must not pause');
    // Space with no interactive element focused must pause.
    await p.evaluate(() => document.activeElement?.blur?.());
    await p.keyboard.press('Space');
    assert.equal(await p.locator('#pause').getAttribute('aria-pressed'), 'true', 'Space on body must pause');
  }
  if (mobile) {
    // Reduced-motion vertical resize must keep canvas painted (not blank).
    await p.setViewportSize({ width: 390, height: 900 });
    await p.waitForTimeout(120);
    const nonBlank = await p.evaluate(() => {
      const c = document.querySelector('canvas');
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < data.length; i += 400) {
        if (data[i] || data[i + 1] || data[i + 2]) lit++;
      }
      return lit > 50;
    });
    assert.equal(nonBlank, true, 'offline preview canvas must not go blank after resize under reduced motion');
  }
  assert.deepEqual(await p.evaluate(() => Object.keys(localStorage)), []);
  assert.deepEqual(errors, []);
  await p.close();
}
try {
  const old = await live('original');
  assert.deepEqual(await live('painted'), old);
  assert.deepEqual(await live('missing'), old);
  await live('reduced-resize');
  await live('delayed-snow');
  console.log('LIVE SCENE PASSED · matching snapshots, HUD pace, pause, re-entry, asset fallback, resize, snow');
  await offline(false);
  await offline(true);
  console.log('OFFLINE PASSED · no network or storage, eight stops, touch, keyboard, pause, reduced motion');
} finally {
  await browser.close();
  server.close();
}
