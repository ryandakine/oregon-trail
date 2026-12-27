// Crossing from one trail stretch to the next, on the move. Kept apart from
// three-scenery.test.ts only for time: these drive the game's own loop frame by
// frame over all seven borders, and the two files run side by side.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";

type W = { __three: { ready: boolean; show(): void; setWeather(k: string, i?: number): void } };

const BOUNDARIES = [313, 460, 594, 874, 1074, 1424, 1674];
// Ground heights read in one frame: the camera and the feet need some 1,500; the
// whole land planted at once reads tens of thousands.
const HEIGHTS_PER_FRAME = 6000;

// Graphics card only: drawn in software (CI, OT_GPU=0) the high-tier crossing
// alone outruns its five-minute cap.
describe.skipIf(!GPU_ARGS)("3D stretch borders", () => {
  let h: Harness;

  async function open(gfx: string) {
    await h.page.goto(`${h.url}/?gfx=${gfx}`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => (window as unknown as W).__three?.ready === true, null, { timeout: 60000 });
    await h.page.evaluate(() => { const t = (window as unknown as W).__three; t.show(); t.setWeather("none"); });
  }

  beforeAll(async () => {
    h = await startHarness({ args: GPU_ARGS });
    await h.page.setViewportSize(SMALL_3D_WINDOW);
    await open("high");
  }, 90000);
  afterAll(async () => { await h?.stop(); });

  // Crossing from one stretch to the next used to rewrite all the ground, plant
  // everything again and build the new horizon in one frame, a visible stop. The
  // work is counted, not timed: the machine that runs this is never quiet.
  describe("crossing a border on the move", () => {
    // The game's own loop, turned by hand at 60 frames a second, on the trail.
    async function onTheTrail(gfx: string) {
      await open(gfx);
      await h.page.waitForFunction(() => { const t = (window as any).__three; return t.wagonModel === "glb" && t.teamModel === "glb" && t.walkerModels.every((m: string) => m === "glb"); }, null, { timeout: 30000 });
      await h.seedEngine({});
      await h.page.evaluate(async () => {
        const w = window as any, t = w.__three, real = window.requestAnimationFrame.bind(window);
        Object.defineProperty(document, "hidden", { get: () => true }); // the frame-rate ladder must not judge this
        let turn: FrameRequestCallback | null = null;
        window.requestAnimationFrame = (f) => { if (f.name !== "frame") return real(f); turn = f; return 0; };
        while (!turn) await new Promise((r) => setTimeout(r, 5));
        let now = performance.now();
        performance.now = () => now;
        w.__frame = () => { now += 1000 / 60; const f = turn!; turn = null; f(now); };
        w.__go = (miles: number) => { w.engine.signedState.state.position.miles_traveled = miles; w.engine.emit("daysAdvanced", { days: 1, summaries: [] }); };
        w.__start = (miles: number) => {
          t.unfreeze(); w.engine.state = "TRAVEL"; w.engine.signedState.state.position.miles_traveled = miles;
          w.engine.emit("stateChange", { from: "TITLE", to: "TRAVEL" }); t.setWeather("none");
        };
        const sum = (a: Uint32Array, from = 0) => { let n = from; for (let i = 0; i < a.length; i++) n = (Math.imul(n, 31) + a[i]) | 0; return n; };
        const bits = (a: Float32Array, n = a.length) => new Uint32Array(a.buffer, a.byteOffset, n);
        w.__land = () => {
          const out: string[] = [];
          for (const c of t.terrain.group.children) out.push(["position", "normal", "color", "aSplat"].reduce((n, k) => sum(bits(c.geometry.attributes[k].array), n), 0) + "@" + c.position.z);
          for (const m of [...t.scene.children.flatMap((c: any) => c.children), ...t.scenery.group.children]) {
            if (m.isInstancedMesh && m.count) out.push(`${m.name}:${m.count}:${sum(bits(m.instanceMatrix.array, m.count * 16))}`);
          }
          return [...new Set(out)].sort().join(" ");
        };
        w.__picture = () => {
          const c = document.createElement("canvas"), src = t.renderer.domElement; c.width = src.width; c.height = src.height;
          const g = c.getContext("2d")!; g.drawImage(src, 0, 0);
          return sum(new Uint32Array(g.getImageData(0, 0, c.width, c.height).data.buffer));
        };
      });
    }

    for (const gfx of ["high", "low"]) {
      it(`${gfx} tier: no frame does more than one heavy job, and nothing leaves the ground`, async () => {
        await onTheTrail(gfx);
        const r = await h.page.evaluate((borders) => {
          const w = window as any, t = w.__three, T = t.terrain, bad: string[] = [];
          const grass = t.scene.children.flatMap((c: any) => c.children).find((m: any) => m.isInstancedMesh && m.instanceMatrix.count === 2400);
          let frames = 0, most = 0, samples = 0, floating = 0;
          const heightAt = T.heightAt; let asked = 0;
          T.heightAt = (x: number, z: number) => { asked++; return heightAt(x, z); };
          const seen = { terrain: 0, grass: 0, scenery: 0 };
          const look = (where: string) => {
            asked = 0; w.__frame(); frames++;
            most = Math.max(most, asked);
            const n = T.work ? T.work.terrain + T.work.grass + T.work.scenery : NaN;
            for (const k of ["terrain", "grass", "scenery"] as const) seen[k] += T.work?.[k] ?? 0;
            if (!(n <= 1)) bad.push(`${where}: ${JSON.stringify(T.work)}`);
            // The ground drawn is the ground everything stands on, in every frame.
            const d = t.scrollZ;
            for (const chunk of T.group.children) {
              const p = chunk.geometry.attributes.position, mid = Math.floor(p.count / 2) + 7;
              samples++;
              if (Math.abs(p.getY(mid) - heightAt(p.getX(mid), chunk.position.z + d + p.getZ(mid))) > 0.001) floating++;
            }
            for (let i = 0; i < grass.count; i += 97) {
              const m = grass.instanceMatrix.array, o = i * 16;
              samples++;
              if (Math.abs(m[o + 13] + 0.04 - heightAt(m[o + 12], m[o + 14] + grass.parent.position.z + d)) > 0.001) floating++;
            }
            if (frames % 5 === 0) for (const p of t.scenery.group.userData.instances()) { samples++; if (p.y > heightAt(p.x, p.absZ) + 0.001 || p.y < heightAt(p.x, p.absZ) - 2) floating++; }
          };
          for (const b of borders) {
            w.__start(b - 21);
            for (let i = 0; i < 3; i++) w.__frame();
            const before = t.scenery.group.children.find((m: any) => m.name === "backdrop:0").geometry.uuid;
            for (let m = b - 21; m <= b + 21; m += 0.25) { w.__go(m); look(`mile ${m}`); }
            for (let i = 0; i < 60; i++) look(`after ${b}`);
            // And it did arrive: one backdrop, the new one, and nothing left to do.
            const up = t.scenery.group.children.filter((m: any) => /^backdrop:\d/.test(m.name) && m.visible);
            if (up.length !== 1 || up[0].geometry.uuid === before || T.stagedGround) bad.push(`border ${b} never finished`);
          }
          T.heightAt = heightAt;
          return { bad, frames, most, samples, floating, seen };
        }, BOUNDARIES);
        expect(r.most).toBeLessThan(HEIGHTS_PER_FRAME); // seen from outside, whatever the modules count
        expect(r.bad.slice(0, 10)).toEqual([]);
        // The work was really done, in turns: at each border at least the nine
        // chunks, the grass once, and the new stretch's plants and horizon.
        expect(r.seen.terrain).toBeGreaterThanOrEqual(9 * 7);
        expect(r.seen.grass).toBeGreaterThanOrEqual(7);
        expect(r.seen.scenery).toBeGreaterThanOrEqual(20 * 7);
        expect(r.samples).toBeGreaterThan(50000);
        expect(r.floating).toBe(0);
      }, 300000);
    }

    it("a frame frozen in the middle of a crossing is the frame a cold freeze gives", async () => {
      const at = BOUNDARIES.map((b) => b + 2);
      await onTheTrail("high");
      const freeze = (miles: number[], alive: boolean) => h.page.evaluate(([ms, live]) => {
        const w = window as any, t = w.__three;
        t.vfx.points.visible = false; // dust the moving wheels threw up
        return ms.map((m) => {
          let underWay = false;
          if (live) {
            w.__start(m - 12);
            for (let q = m - 12; q <= m; q += 0.25) { w.__go(q); w.__frame(); }
            // On until a re-seed is part done, then stop at the mile itself.
            for (let i = 0; i < 400 && !t.terrain.stagedGround; i++) { w.__go(m + (i % 8)); w.__frame(); }
            for (let i = 0; i < 4; i++) w.__frame();
            underWay = !!t.terrain.stagedGround;
            w.__go(m);
          } else { t.freezeAt(0); t.preset("travel"); t.setMiles(m < 900 ? 1550 : 100); t.freezeAt(900); t.setMiles(m); }
          t.freezeAt(140);
          return { underWay, picture: w.__picture(), land: w.__land() };
        });
      }, [miles, alive] as [number[], boolean]);
      const live = await freeze(at, true), again = await freeze(at, false);
      expect(live.every((l) => l.underWay)).toBe(true);
      expect(live.map((l) => l.picture)).toEqual(again.map((l) => l.picture));
      expect(new Set(live.map((l) => l.picture)).size).toBe(at.length);
      // On a page that never travelled at all. Two loads of the same page differ by
      // a level here and there in the graphics card's own rounding, so across loads
      // it is the land itself that is compared: every chunk, tuft and prop.
      for (const i of [1, 5]) {
        await onTheTrail("high");
        expect((await freeze([at[i]], false))[0].land).toBe(live[i].land);
      }
    }, 300000);
  });
});
