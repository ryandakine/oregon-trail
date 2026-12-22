// Measure what the 3D camera can actually see. Walks every world screen across
// many trail positions and biomes and reports (a) subjects hidden behind
// terrain and (b) river water standing higher than the ground under the wagon.
//
//   node scripts/probe-3d-sightlines.mjs [--gfx=low]
//
// Exits 1 if a subject is fully hidden anywhere or a river floods the wagon.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import handler from 'serve-handler';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GFX = (process.argv.find((a) => a.startsWith('--gfx=')) || '--gfx=low').slice(6);
const server = createServer((req, res) => handler(req, res, { public: path.join(ROOT, 'public') }));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=gl', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })).newPage();
await page.route('**/api/**', (r) => r.abort());
await page.goto(`http://127.0.0.1:${server.address().port}/?gfx=${GFX}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__three?.ready === true, null, { timeout: 30000 });

const report = await page.evaluate(() => {
  const t = window.__three;
  const { THREE, terrain, camera } = t;
  t.renderOnce = () => ({});
  const MILES = [0, 150, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000];
  const STEPS = 24; // trail positions per mile marker
  const v = new THREE.Vector3();
  const box = new THREE.Box3();
  // Fraction of a grid of points on the object's box with clear air to the lens.
  function seen(obj, d) {
    box.setFromObject(obj);
    let clear = 0, n = 0;
    for (const fx of [0.2, 0.5, 0.8]) for (const fy of [0.35, 0.65, 0.95]) {
      v.set(box.min.x + (box.max.x - box.min.x) * fx, box.min.y + (box.max.y - box.min.y) * fy, (box.min.z + box.max.z) / 2);
      n++;
      let ok = true;
      for (let s = 0.02; s < 0.97 && ok; s += 0.02) {
        const x = camera.position.x + (v.x - camera.position.x) * s;
        const y = camera.position.y + (v.y - camera.position.y) * s;
        const z = camera.position.z + (v.z - camera.position.z) * s;
        if (terrain.heightAt(x, d + z) > y) ok = false;
      }
      if (ok) clear++;
    }
    return clear / n;
  }
  const out = {};
  const rec = (k, frac, where) => {
    const r = (out[k] ||= { checked: 0, hidden: 0, half: 0, worst: [] });
    r.checked++;
    if (frac === 0) { r.hidden++; if (r.worst.length < 4) r.worst.push(where); }
    if (frac < 0.5) r.half++;
  };
  let maxCam = {};
  for (const miles of MILES) {
    t.setMiles(miles);
    for (let i = 0; i < STEPS; i++) {
      const d = i * 17.5;
      const where = `mile ${miles} scroll ${d}`;
      for (const name of ['travel', 'fort', 'hunting', 'death', 'arrival']) {
        t.preset('travel'); t.freezeAt(d);
        const before = new Set(t.scene.children);
        t.preset(name); t.freezeAt(d);
        t.scene.updateMatrixWorld(true);
        const above = camera.position.y - terrain.heightAt(camera.position.x, d + camera.position.z);
        maxCam[name] = Math.max(maxCam[name] || 0, above);
        if (name === 'travel') rec('travel: wagon', seen(t.wagon.group, d), where);
        else for (const o of t.scene.children) if (!before.has(o) && o.isGroup) rec(`${name}: subject`, seen(o, d), where);
      }
      for (const widthFt of [60, 230, 600, 900]) {
        t.preset('travel'); t.freezeAt(d);
        const before = new Set(t.scene.children);
        t.preset('river', { widthFt, fordDifficulty: 3 }); t.freezeAt(d);
        t.scene.updateMatrixWorld(true);
        maxCam.river = Math.max(maxCam.river || 0, camera.position.y - terrain.heightAt(camera.position.x, d + camera.position.z));
        const water = t.scene.children.find((o) => !before.has(o) && o.isGroup);
        box.setFromObject(water);
        const over = (box.min.y + box.max.y) / 2 - t.wagon.group.parent.position.y;
        const r = (out[`river ${widthFt} ft: water over wagon ground`] ||= { checked: 0, flooded: 0, worst: -99 });
        r.checked++; if (over > 0) r.flooded++; r.worst = Math.max(r.worst, +over.toFixed(2));
        rec(`river ${widthFt} ft: wagon`, seen(t.wagon.group, d), where);
      }
    }
  }
  return { out, maxCam };
});
let bad = false;
for (const [k, r] of Object.entries(report.out)) { if (r.hidden || r.flooded) bad = true; console.log(k.padEnd(42), JSON.stringify(r)); }
console.log('highest camera above ground:', JSON.stringify(report.maxCam));
await browser.close(); server.close();
process.exit(bad ? 1 : 0);
