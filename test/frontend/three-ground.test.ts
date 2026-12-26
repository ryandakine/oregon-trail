// The ground under the caravan. The trail is a graded road: level enough that the
// wagon stands straight and a foot on it is flat, with the hills left as hills on
// both sides. Travel screens only; halted screens level their own ground.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = { __three: any };
const STRETCHES = [100, 380, 500, 800, 950, 1250, 1550, 1720]; // the middle of each of the eight
const BORDERS = [313, 460, 594, 874, 1074, 1424, 1674].flatMap((m) => [m - 8, m, m + 8]); // three steps of each blend
const MILES = [...STRETCHES, ...BORDERS];
const HALF = 2.6; // the caravan's half width
const ACROSS = 8, ALONG = 14; // degrees

describe("3D ground: the trail is a graded road", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness({ args: GPU_ARGS });
    await h.page.setViewportSize(SMALL_3D_WINDOW);
    await h.page.goto(`${h.url}/?gfx=low`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => (window as unknown as W).__three?.ready === true, null, { timeout: 40000 });
    await h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      t.renderer.render = () => {}; // positions are what is read here, not pixels
      t.freezeAt(0);
      t.preset("travel");
    });
  }, 90000);

  afterAll(async () => { await h?.stop(); });

  it("is never too steep under the caravan, in any stretch or across any border", async () => {
    const r = await h.page.evaluate(([miles, half]) => {
      const t = (window as unknown as W).__three, T = t.terrain, step = 0.5;
      const deg = (rise: number) => Math.atan(Math.abs(rise) / step) * 180 / Math.PI;
      return (miles as number[]).map((m) => {
        t.setMiles(m); t.freezeAt(0);
        let across = 0, along = 0;
        // The first ten minutes of road, and a piece of it hours in.
        for (const from of [0, 20000]) for (let d = from; d < from + (from ? 200 : 1100); d += 2) {
          const cx = T.trailXAt(d);
          for (let u = -(half as number); u <= (half as number) - step + 1e-6; u += 0.47) {
            across = Math.max(across, deg(T.heightAt(cx + u + step, d) - T.heightAt(cx + u, d)));
          }
          for (const u of [-half, -half / 2, 0, half / 2, half]) {
            along = Math.max(along, deg(T.heightAt(cx + u, d + step) - T.heightAt(cx + u, d)));
          }
        }
        return { m, across, along };
      });
    }, [MILES, HALF] as [number[], number]);
    console.log("steepest road, degrees: across", Math.max(...r.map((x) => x.across)).toFixed(2), "along", Math.max(...r.map((x) => x.along)).toFixed(2));
    expect(r.filter((x) => !(x.across <= ACROSS && x.along <= ALONG))).toEqual([]);
  });

  it("keeps the live wagon close to upright", async () => {
    const r = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three, deg = 180 / Math.PI;
      return miles.map((m) => {
        t.setMiles(m);
        let roll = 0, pitch = 0, moved = 0;
        for (let d = 0; d < 120; d += 2) {
          t.freezeAt(d);
          const g = t.wagon.group.rotation;
          roll = Math.max(roll, Math.abs(g.x) * deg); pitch = Math.max(pitch, Math.abs(g.z) * deg);
          moved += Math.abs(g.z);
        }
        return { m, roll, pitch, moved };
      });
    }, MILES);
    console.log("wagon, degrees: roll", Math.max(...r.map((x) => x.roll)).toFixed(2), "pitch", Math.max(...r.map((x) => x.pitch)).toFixed(2));
    expect(r.filter((x) => !(x.roll <= ACROSS && x.pitch <= ALONG))).toEqual([]);
    for (const x of r) expect(x.moved, `mile ${x.m}: the wagon follows the road`).toBeGreaterThan(0);
  }, 90000);

  it("runs over land that is still hills, and joins it with no step", async () => {
    const r = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three, T = t.terrain;
      return miles.map((m) => {
        t.setMiles(m); t.freezeAt(0);
        let low = Infinity, high = -Infinity, hill = 0, jump = 0;
        for (let d = 0; d < 600; d += 2) {
          const cx = T.trailXAt(d), road = T.heightAt(cx, d);
          low = Math.min(low, road); high = Math.max(high, road);
          for (const side of [-1, 1]) {
            for (let u = 2.4; u < 7; u += 0.05) jump = Math.max(jump, Math.abs(T.heightAt(cx + side * (u + 0.05), d) - T.heightAt(cx + side * u, d)));
            hill = Math.max(hill, Math.abs(T.heightAt(cx + side * 12, d + 0.5) - T.heightAt(cx + side * 12, d)) / 0.5);
          }
        }
        return { m, climb: high - low, hill: Math.atan(hill) * 180 / Math.PI, jump };
      });
    }, STRETCHES);
    for (const x of r) {
      expect(x.climb, `mile ${x.m}: the road goes up and down`).toBeGreaterThan(2);
      expect(x.hill, `mile ${x.m}: steep land beside it`).toBeGreaterThan(18);
      expect(x.jump, `mile ${x.m}: rise over 5 cm of ground`).toBeLessThan(0.1);
    }
  });

  it("is drawn exactly where heightAt says it is", async () => {
    const r = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three;
      let worst = 0, road = 0;
      for (const [m, d] of [[miles[0], 0], [miles[3], 137], [313, 260], [miles[6], 1003]]) {
        t.setMiles(m); t.freezeAt(d);
        for (const chunk of t.terrain.group.children) {
          const p = chunk.geometry.attributes.position, seen = new Map<string, number>();
          // The skirt repeats an edge vertex lower down: the upper one is the ground.
          for (let i = 0; i < p.count; i++) {
            const key = `${p.getX(i)},${p.getZ(i)}`;
            seen.set(key, Math.max(seen.get(key) ?? -Infinity, p.getY(i)));
          }
          for (const [key, y] of seen) {
            const [x, z] = key.split(",").map(Number), absZ = Math.round((chunk.position.z + d + z) * 1000) / 1000;
            worst = Math.max(worst, Math.abs(y - t.terrain.heightAt(x, absZ)));
            if (Math.abs(x - t.terrain.trailXAt(absZ)) < 2.6) road++;
          }
        }
      }
      return { worst, road };
    }, STRETCHES);
    expect(r.road).toBeGreaterThan(500);
    expect(r.worst).toBeLessThan(1e-4);
  });

  it("is the same ground at the same mile, whatever came before", async () => {
    const same = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three, T = t.terrain;
      const read = (from: number, to: number, by: number) => {
        const out: Record<string, number> = {};
        for (let d = from; by > 0 ? d <= to : d >= to; d += by) for (const x of [-5, -2, 0, 3]) out[`${x},${d}`] = T.heightAt(x, d);
        return out;
      };
      t.setMiles(1550); t.freezeAt(0);
      const first = read(0, 900, 3);
      t.setMiles(100); t.freezeAt(5000); read(4000, 4100, 3);
      t.setMiles(1424); t.setMiles(1550); t.freezeAt(0);
      const again = read(900, 0, -3);
      return Object.keys(first).length === Object.keys(again).length && Object.keys(first).every((k) => first[k] === again[k]);
    });
    expect(same).toBe(true);
  });

  it("leaves flat pads level and the river its level bed, right across the road", async () => {
    const r = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three, T = t.terrain, out: any[] = [];
      for (const m of miles) for (const d of [30, 120]) {
        for (const screen of ["fort", "death", "arrival", "river"]) {
          t.preset("travel"); t.setMiles(m); t.freezeAt(d); t.preset(screen); t.freezeAt(d);
          let low = Infinity, high = -Infinity, on = 0;
          const river = screen === "river";
          for (let z = -40; z <= 10; z += 0.5) for (let x = -10; x <= 12; x += 0.5) {
            if (river ? T.carveDepthAt(d + z) < 1 : T.padWeightAt(x, d + z) < 1) continue;
            const y = T.heightAt(x, d + z);
            low = Math.min(low, y); high = Math.max(high, y); on++;
          }
          out.push({ where: `${screen}, mile ${m} at ${d}`, on, spread: high - low });
        }
      }
      t.preset("travel");
      return out;
    }, [100, 1550]);
    for (const x of r) {
      expect(x.on, x.where).toBeGreaterThan(50);
      expect(x.spread, x.where).toBeLessThan(1e-9);
    }
  }, 60000);
  it("a border crossing keeps both stretches' road: asked in turn, neither is worked out again", async () => {
    // Every frame of a crossing asks about the ground on screen and the ground
    // being made. One cache for whichever was asked last threw the other away,
    // and both were worked out again in every frame.
    const r = await h.page.evaluate(async () => {
      const t = (window as unknown as W).__three, T = t.terrain;
      const { segmentBlend } = await new Function("return import('/lib/segments.mjs')")();
      t.setMiles(300); t.freezeAt(40);
      const { a, b } = segmentBlend(313);
      const staged = T.stageBlend(a, b, 0.5);
      const ask = () => T.heightAt(T.trailXAt(40), 40);
      const shown = ask(), next = T.onStaged(ask); // each worked out once
      const from = T.roadBlocksBuilt;
      for (let i = 0; i < 20; i++) { ask(); T.onStaged(ask); }
      const built = T.roadBlocksBuilt - from;
      const here = segmentBlend(300);
      T.stageBlend(here.a, here.b, here.t); // nothing left staged
      return { staged, built, differ: shown !== next, same: ask() === shown, left: !!T.stagedGround };
    });
    expect(r.staged).toBe(true);   // there really were two grounds
    expect(r.differ).toBe(true);
    expect(r.built).toBe(0);
    expect(r.same).toBe(true);
    expect(r.left).toBe(false);
  });

});
