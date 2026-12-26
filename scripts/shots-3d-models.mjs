// Close-ups of the caravan's hero models (oxen, pioneers, wagon) for judging
// shape and gait by eye. Drives window.__three directly; no game state needed.
// Usage: node scripts/shots-3d-models.mjs [outDir] [--q=gfx=high] [--miles=100] [--at=120] [--shots=team-side,man-front] [--phases=4]
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const OUT = path.resolve(argv.find((a) => !a.startsWith('--')) || path.join(ROOT, 'screenshots', '3d', 'models'));
const opt = (k, d) => (argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).slice(k.length + 3);
const MILES = Number(opt('miles', 100));
const AT = Number(opt('at', 120));
const PHASES = Number(opt('phases', 4));
const ONLY = opt('shots', '') ? opt('shots', '').split(',') : null;

// name: [subject, look height, camera offset from the subject, fov, stride]
const SHOTS = {
  'team-side': ['team', 0.8, [-6.2, 0.6, 0], 28, 1.36],
  'team-front': ['team', 0.9, [-3.4, 1.3, -5.0], 30, 1.36],
  'team-rear': ['team', 0.9, [4.4, 2.0, 4.4], 32, 1.36],
  'team-top': ['team', 0.9, [-2.4, 4.0, -2.0], 38, 1.36],
  'man-side': ['man', 0.95, [5.0, 0.3, 0], 25, 1.42],
  'man-front': ['man', 0.95, [2.6, 0.5, -4.0], 25, 1.42],
  'woman-side': ['woman', 0.85, [-5.0, 0.3, 0], 25, 1.06],
  'woman-front': ['woman', 0.85, [-2.6, 0.5, -4.0], 25, 1.06],
  'caravan': ['wagon', 0.9, [-9.5, 2.2, -6.0], 34, 1.36],
  'caravan-right': ['wagon', 0.9, [9.5, 2.2, -6.0], 34, 1.36],
};

await mkdir(OUT, { recursive: true });
const server = createServer((q, r) => handler(q, r, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 700, height: 520 }, serviceWorkers: 'block' })).newPage();
page.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
page.on('console', (m) => { if (/model not used/.test(m.text())) console.log(m.text()); });
await page.route('**/api/**', (r) => r.abort());
await page.goto(`http://127.0.0.1:${server.address().port}/?${opt('q', 'gfx=high')}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 60000 });
await page.waitForFunction(() => { const t = window.__three; return t.wagonModel === 'glb' && t.teamModel === 'glb' && t.walkerModels.every((m) => m === 'glb'); }, null, { timeout: 20000 })
  .catch(() => console.log('WARNING: not every authored model is in use'));

for (const [name, [who, up, off, fov, stride]] of Object.entries(SHOTS).filter(([n]) => !ONLY || ONLY.includes(n))) {
  for (let i = 0; i < PHASES; i++) {
    const url = await page.evaluate(([who, up, off, fov, d, miles]) => {
      const t = window.__three;
      t.setMiles(miles); t.preset('travel'); t.freezeAt(d);
      t.scene.traverse((o) => { if (o.isInstancedMesh) o.visible = false; }); // grass blades would block a close lens
      const subject = { team: t.team, man: t.walkers[0], woman: t.walkers[1], wagon: t.wagon }[who].group;
      const p = subject.getWorldPosition(new t.THREE.Vector3());
      if (who === 'team') p.y += t.terrain.heightAt(t.terrain.trailXAt(d), d - 3) - t.caravanY;
      if (who === 'wagon') p.z -= 0.6;
      t.camera.fov = fov;
      t.camera.aspect = 700 / 520;
      t.camera.updateProjectionMatrix();
      t.camera.position.set(p.x + off[0], p.y + up + off[1], p.z + off[2]);
      const floor = t.terrain.heightAt(t.camera.position.x, d + t.camera.position.z) + 0.5;
      t.camera.position.y = Math.max(t.camera.position.y, floor);
      t.camera.lookAt(p.x, p.y + up, p.z);
      t.renderer.setSize(700, 520); t.composer?.setSize(700, 520);
      t.renderOnce();
      return t.renderer.domElement.toDataURL('image/jpeg', 0.92);
    }, [who, up, off, fov, AT + (i * stride) / PHASES, MILES]);
    await writeFile(path.join(OUT, `${name}__${i}.jpg`), Buffer.from(url.split(',')[1], 'base64'));
  }
}
console.log(JSON.stringify({ out: OUT, miles: MILES, at: AT }));
await browser.close();
server.close();
