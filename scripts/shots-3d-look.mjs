// Frozen 3D frames for judging light, sky and framing: every stretch of trail,
// four window shapes, any tone or tier. One browser, one page, no game service.
// Usage: node scripts/shots-3d-look.mjs <outDir> [--shapes=desk,four,land,port]
//        [--miles=100,380,...] [--presets=travel] [--d=120] [--tone=medium]
//        [--gfx=high] [--weather=kind:0.5] [--guides]   (guides: HUD bands + caravan box)
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(ROOT, 'screenshots', '3d', 'look-shots'));
const opt = (k, d) => (argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).slice(k.length + 3);
const list = (k, d) => opt(k, d).split(',').filter(Boolean);
const SHAPES = { desk: [1280, 800], four: [1024, 768], land: [915, 412], port: [412, 915] };
const GFX = opt('gfx', 'high');
const TONE = opt('tone', 'medium');
const [wKind, wAmt] = opt('weather', 'none:0').split(':');
await mkdir(OUT, { recursive: true });
const server = createServer((q, r) => handler(q, r, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })).newPage();
page.on('pageerror', (e) => console.log('pageerror', e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load/.test(m.text())) console.log('console', m.text().slice(0, 900)); });
await page.route('**/api/**', (r) => r.abort());
await page.goto(`http://127.0.0.1:${server.address().port}/?gfx=${GFX}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 60000 });
await page.waitForFunction(() => window.__three.wagonModel === 'glb', null, { timeout: 15000 }).catch(() => {});
for (const shape of list('shapes', 'desk')) {
  const [width, height] = SHAPES[shape];
  await page.setViewportSize({ width, height });
  for (const name of list('presets', 'travel')) for (const miles of list('miles', '100,380,500,800,950,1250,1550,1720')) for (const d of list('d', '120')) {
    const r = await page.evaluate(([n, m, dd, tone, kind, amt, guides, tm]) => {
      const t = window.__three; if (tm) { const [a, b] = tm.split(':'); t.renderer.toneMapping = +a; t.renderer.toneMappingExposure = +b; }
      t.show(); t.setGrade(tone); t.setMiles(m); t.setWeather(kind, amt); t.preset(n);
      if (kind !== 'none') t.vfx.simulate?.(120, 1 / 60);
      const info = t.freezeAt(dd);
      const src = document.getElementById('three-canvas');
      const c = document.createElement('canvas'); c.width = innerWidth; c.height = innerHeight;
      const g = c.getContext('2d'); g.drawImage(src, 0, 0, c.width, c.height);
      const px = g.getImageData(0, 0, c.width, c.height).data; let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      if (guides) {
        const f = Math.min(c.width / 640, c.height / 480), y0 = c.height / 2 - 240 * f, x0 = c.width / 2 - 320 * f;
        g.strokeStyle = '#f0f'; g.lineWidth = 1;
        g.strokeRect(x0, y0, 640 * f, 80 * f); g.strokeRect(x0, y0 + 370 * f, 640 * f, 110 * f);
        g.fillStyle = '#0ff';
        const cv = t.caravanY, cx = t.terrain.trailXAt(dd);
        for (const x of [-2.6, 2.6]) for (const y of [0, 2.7]) for (const z of [-4.8, 3.6]) {
          const v = new t.THREE.Vector3(cx + x, cv + y, z).project(t.camera);
          g.fillRect((v.x + 1) / 2 * c.width - 2, (1 - v.y) / 2 * c.height - 2, 5, 5);
        }
      }
      return { ...info, mean: +(sum / (px.length / 4)).toFixed(1), fov: t.camera.fov, url: c.toDataURL('image/jpeg', 0.92) };
    }, [name, +miles, +d, TONE, wKind, +wAmt, argv.includes('--guides'), opt('tm', '')]);
    const file = `${shape}__${name}-${String(miles).padStart(4, '0')}${list('d', '120').length > 1 ? `-d${d}` : ''}.jpg`;
    await writeFile(path.join(OUT, file), Buffer.from(r.url.split(',')[1], 'base64'));
    console.log(file, `mean=${r.mean} calls=${r.calls} tris=${r.triangles} fov=${r.fov.toFixed(1)}`);
  }
}
await browser.close();
server.close();
