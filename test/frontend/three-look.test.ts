// Light, sky and framing of the 3D world. The eight paintings are the bar: every
// stretch of trail has its own hour and sky, daylight looks like daylight, the
// horror tone stays dark, and the caravan is always whole, in the clear and out
// from under the game's controls, whatever the shape of the window.
//
// Pixels are read back from frozen frames, which are pure functions of distance.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, GPU_ARGS, type Harness } from "./harness";

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = { __three: any };
const STRETCH_MILES = [100, 380, 500, 800, 950, 1250, 1550, 1720]; // the middle of each of the eight
const CHECK_MILES = [100, 500, 800, 1100, 1500, 1900];
const SCROLLS = [0, 30, 60, 120, 175, 260]; // flat ground, crests and hollows
const SHAPES: Array<[string, number, number]> = [
  ["wide desktop", 1280, 800], ["4:3", 1024, 768], ["phone landscape", 915, 412], ["phone portrait", 412, 915],
];

// Drawn in software (CI, OT_GPU=0) a frozen frame costs seconds, and a test that
// runs out of time keeps drawing into the next one's pictures.
describe("3D look: light, sky and camera", { timeout: GPU_ARGS ? 30000 : 180000 }, () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness({ args: GPU_ARGS });
    await h.page.setViewportSize({ width: 640, height: 480 });
    await h.page.goto(`${h.url}/?gfx=high`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => (window as unknown as W).__three?.ready === true, null, { timeout: 40000 });
    // The wagon file swaps in when it lands; wait, or two "same" frames may differ.
    await h.page.waitForFunction(() => (window as unknown as W).__three.wagonModel === "glb", null, { timeout: 20000 });
    await h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      t.show();
      (window as any).__shot = (miles: number, d: number, tone = "medium", weather: [string, number] = ["none", 0], preset = "travel") => {
        t.setGrade(tone); t.setMiles(miles); t.setWeather(...weather); t.preset(preset); t.freezeAt(d);
        const c = document.createElement("canvas"); c.width = 160; c.height = 120;
        const g = c.getContext("2d")!;
        g.drawImage(document.getElementById("three-canvas") as HTMLCanvasElement, 0, 0, 160, 120);
        const px = g.getImageData(0, 0, 160, 120).data;
        let sum = 0, hash = 0;
        for (let i = 0; i < px.length; i += 4) {
          sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
          hash = (Math.imul(hash, 31) + (px[i] << 16) + (px[i + 1] << 8) + px[i + 2]) | 0;
        }
        return { mean: sum / (px.length / 4), hash };
      };
    });
  }, 90000);

  afterAll(async () => { await h?.stop(); });

  const shot = (...args: unknown[]) => h.page.evaluate((a) => (window as any).__shot(...a), args) as Promise<{ mean: number; hash: number }>;

  it("each of the eight stretches has its own hour, sun and sky", async () => {
    const states = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three;
      t.setWeather("none", 0); t.setGrade("medium"); t.preset("travel");
      return miles.map((m) => { t.setMiles(m); return { id: t.segment.id, ...t.sky.stateAt(null) }; });
    }, STRETCH_MILES);
    expect(new Set(states.map((s: any) => s.id)).size).toBe(8);
    for (const key of ["t", "zenith", "horizon"]) expect(new Set(states.map((s: any) => s[key])).size, key).toBe(8);
    expect(new Set(states.map((s: any) => s.sun.join())).size).toBe(8);
    const by = Object.fromEntries(states.map((s: any) => [s.id, s]));
    expect(by.arc_bluffs.cumulus).toBe(0);                         // clear sky, wisps only
    expect(by.arc_divide.deck).toBeGreaterThan(0.9);               // storm lid
    expect(by.arc_snake.sun[1]).toBeLessThan(5);                   // sunset on the horizon
    expect(by.arc_blue_mtns.rays).toBeGreaterThan(by.arc_platte.rays); // shafts of light
  });

  it("the sky cross-fades between stretches, with no jump", async () => {
    const steps = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three; const out: number[] = [];
      let prev: any = null;
      for (let m = 285; m <= 341; m++) {
        t.setMiles(m); const s = t.sky.stateAt(null);
        if (prev) out.push(Math.hypot(s.sun[0] - prev.sun[0], s.sun[1] - prev.sun[1]));
        prev = s;
      }
      return out;
    });
    expect(Math.max(...steps)).toBeGreaterThan(0.05); // it does move
    expect(Math.max(...steps)).toBeLessThan(1);       // under a degree a mile
  });

  it("day is bright, and the horror tone stays dark", async () => {
    for (const miles of STRETCH_MILES) for (const d of [0, 120]) {
      const day = (await shot(miles, d)).mean, horror = (await shot(miles, d, "high")).mean;
      expect(day, `mile ${miles} at ${d}`).toBeGreaterThan(85);
      expect(horror, `horror, mile ${miles} at ${d}`).toBeLessThan(60);
    }
    // The two full-daylight stretches. They used to come out under 105.
    for (const miles of [380, 500]) expect((await shot(miles, 0)).mean, `mile ${miles}`).toBeGreaterThan(112);
    expect((await shot(100, 0, "low")).mean).toBeGreaterThan(112);
  });

  it("the land always fades into exactly the sky's own horizon, and a storm greys both", async () => {
    const r = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three, out: any[] = [];
      const dome = t.sky.group.children.find((c: any) => c.material?.uniforms?.uHorizon).material.uniforms;
      for (const tone of ["low", "medium", "high"]) for (const m of miles) for (const storm of [0, 1]) {
        t.setGrade(tone); t.setMiles(m); t.setWeather(storm ? "rain" : "none", storm); t.preset("travel"); t.freezeAt(0);
        const f = t.scene.fog.color, z = dome.uZenith.value;
        out.push({ tone, m, storm, fog: f.getHexString(), haze: dome.uHaze.value.getHexString(), horizon: dome.uHorizon.value.getHexString(),
          chroma: Math.max(z.r, z.g, z.b) - Math.min(z.r, z.g, z.b), key: t.sun.intensity });
      }
      t.setWeather("none", 0);
      return out;
    }, STRETCH_MILES);
    for (const s of r) {
      expect(s.haze, `${s.tone} mile ${s.m}`).toBe(s.fog);
      if (s.tone !== "high") expect(s.horizon, `${s.tone} mile ${s.m}`).toBe(s.fog);
    }
    for (let i = 0; i < r.length; i += 2) {
      expect(r[i + 1].key).toBeLessThan(r[i].key * 0.6);
      if (r[i].tone !== "high") expect(r[i + 1].chroma, `storm, mile ${r[i].m}`).toBeLessThan(r[i].chroma * 0.6);
    }
  });

  for (const [name, width, height] of SHAPES) {
    it(`${name}: the whole caravan is in frame and clear of the controls`, async () => {
      await h.page.setViewportSize({ width, height });
      await h.page.waitForFunction((a) => Math.abs((window as unknown as W).__three.camera.aspect - a) < 0.01, width / height);
      const bad = await h.page.evaluate(([miles, scrolls]) => {
        const t = (window as unknown as W).__three, out: string[] = [];
        // The game's 4:3 canvas, centred: its top 80 and bottom 110 of 480 are controls.
        const f = Math.min(innerWidth / 640, innerHeight / 480), x0 = innerWidth / 2 - 320 * f, y0 = innerHeight / 2 - 240 * f;
        t.setGrade("medium"); t.preset("travel");
        for (const m of miles) for (const d of scrolls) {
          t.setMiles(m); t.freezeAt(d); t.camera.updateMatrixWorld();
          for (const x of [-2.6, 2.6]) for (const y of [0, 2.7]) for (const z of [-4.8, 3.6]) {
            const v = new t.THREE.Vector3(t.terrain.trailXAt(d) + x, t.caravanY + y, z).project(t.camera);
            const px = (v.x + 1) / 2 * innerWidth, py = (1 - v.y) / 2 * innerHeight;
            if (!(v.z < 1 && px > x0 && px < x0 + 640 * f && py > y0 + 80 * f && py < y0 + 370 * f)) out.push(`mile ${m} d ${d}: ${px | 0},${py | 0}`);
          }
        }
        return out;
      }, [CHECK_MILES, SCROLLS]);
      expect(bad).toEqual([]);
    });
  }

  it("no hill hides the team, the wagon or a walker, in any stretch", async () => {
    const r = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three, hidden: string[] = [];
      let checked = 0, unhelped = 0;
      t.preset("travel");
      const blocked = (c: any, x: number, y: number, z: number, d: number) => {
        for (let s = 0; s < 0.95; s += 0.02) {
          if (t.terrain.heightAt(c.x + (x - c.x) * s, d + c.z + (z - c.z) * s) > c.y + (y - c.y) * s) return true;
        }
        return false;
      };
      for (const m of miles) for (let d = 0; d < 300; d += 7.5) {
        t.setMiles(m); t.freezeAt(d);
        const c = t.camera.position, cx = t.terrain.trailXAt(d);
        const spots: Array<[string, number, number, number]> = [["ox heads", 0, -4.5, 1.3], ["team", 0, -2.6, 1.3], ["wagon", 0, 0.6, 1.6]];
        t.walkers.forEach((w: any, i: number) => spots.push([`walker ${i}`, w.group.position.x, w.group.position.z, 1.2]));
        for (const [what, x, z, up] of spots) {
          const y = Math.max(t.caravanY, t.terrain.heightAt(cx + x, d + z)) + up;
          checked++;
          if (blocked(c, cx + x, y, z, d)) hidden.push(`${what}, mile ${m} d ${d}`);
          // The same spot from the plain framing, with no help over the hills.
          if (blocked({ x: c.x, y: t.caravanY + 2.3, z: c.z }, cx + x, y, z, d)) unhelped++;
        }
      }
      return { checked, unhelped, hidden };
    }, CHECK_MILES);
    expect(r.hidden).toEqual([]);
    expect(r.unhelped).toBeGreaterThan(20); // hills really were in the way
  });

  it("a frozen frame is the same picture every time, whatever was drawn before it", async () => {
    await h.page.setViewportSize({ width: 640, height: 480 });
    await h.page.waitForTimeout(200);
    const first = await shot(1550, 60);
    await shot(100, 200, "high", ["rain", 1]);
    await shot(500, 10, "low", ["none", 0], "river");
    expect(await shot(1550, 60)).toEqual(first);
    expect((await shot(1550, 61)).hash).not.toBe(first.hash);
  });

  it("the low tier switches on at run time, still draws the sky, and switches back", async () => {
    const high = await shot(380, 0);
    const reads = () => h.page.evaluate(() => { const s = (window as unknown as W).__three.sky; return s.quality; });
    await h.page.evaluate(() => (window as unknown as W).__three.sky.setQuality("low"));
    expect(await reads()).toBe("low");
    const low = await shot(380, 0);
    expect(low.hash).not.toBe(high.hash);
    expect(Math.abs(low.mean - high.mean)).toBeLessThan(10); // same day, less detail
    await h.page.evaluate(() => (window as unknown as W).__three.sky.setQuality("high"));
    expect(await shot(380, 0)).toEqual(high);
    expect((await h.readStats()).pageErrors).toEqual([]);
  });
});
