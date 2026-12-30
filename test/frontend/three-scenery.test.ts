// The land beside the trail. The 3D world used to be bare hills; these checks
// hold the two promises that fill it: every stretch of the trail looks like its
// own place, and nothing planted there ever gets in the way of the game (on the
// trail, in the river, through a fort, between the camera and the wagon) or
// costs more than a phone can draw.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";

type Prop = { kind: string; x: number; y: number; z: number; absZ: number; height: number; scale: number };
type Frame = { calls: number; triangles: number };
type Scenery = {
  group: { visible: boolean; children: Array<{ name: string; visible: boolean }>; userData: { instances(): Prop[]; stats(): Record<string, number> } };
  setQuality(tier: string): void;
  setClearing(list: Array<{ x: number; absZ: number; radius: number }>): void;
};
type Three = {
  ready: boolean; scrollZ: number; scenery: Scenery;
  camera: { position: { x: number; y: number; z: number } };
  terrain: { trailXAt(z: number): number; carveDepthAt(z: number): number; padWeightAt(x: number, z: number): number; heightAt(x: number, z: number): number };
  show(): void; setMiles(m: number): void; preset(name: string, opts?: object): void; setWeather(k: string, i?: number): void;
  freezeAt(d: number): Frame; renderOnce(): Frame;
};
type W = { __three: Three };

const STRETCHES = [100, 380, 520, 750, 950, 1250, 1550, 1720];
const BOUNDARIES = [313, 460, 594, 874, 1074, 1424, 1674];

describe("3D scenery", () => {
  let h: Harness;

  async function open(gfx: string) {
    await h.page.goto(`${h.url}/?gfx=${gfx}`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => (window as unknown as W).__three?.ready === true, null, { timeout: 60000 });
    await h.page.evaluate(() => { const t = (window as unknown as W).__three; t.show(); t.setWeather("none"); });
  }

  // Worst case over the given miles: what the frame costs with the scenery less
  // what it costs without.
  const cost = (preset: string, miles: number[], dists: number[]) => h.page.evaluate(([p, ms, ds]) => {
    const t = (window as unknown as W).__three;
    let calls = 0, triangles = 0, least = Infinity;
    for (const m of ms) for (const d of ds) {
      t.setMiles(m); t.freezeAt(d); t.preset(p);
      const on = t.freezeAt(d);
      t.scenery.group.visible = false;
      const off = t.renderOnce();
      t.scenery.group.visible = true;
      calls = Math.max(calls, on.calls - off.calls);
      triangles = Math.max(triangles, on.triangles - off.triangles);
      least = Math.min(least, on.triangles - off.triangles);
    }
    return { calls, triangles, least };
  }, [preset, miles, dists] as [string, number[], number[]]);

  beforeAll(async () => {
    h = await startHarness({ args: GPU_ARGS });
    await h.page.setViewportSize(SMALL_3D_WINDOW);
    await open("high");
  }, 90000);
  afterAll(async () => { await h?.stop(); });

  it("every stretch has its own plants and rocks on screen, and its own horizon", async () => {
    const seen = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three;
      t.preset("travel");
      return miles.map((m) => {
        t.setMiles(m); t.freezeAt(57);
        return { stats: t.scenery.group.userData.stats(), backdrops: t.scenery.group.children.filter((c) => /^backdrop:\d/.test(c.name) && c.visible).length };
      });
    }, STRETCHES);
    for (const s of seen) {
      expect(Object.keys(s.stats).length).toBeGreaterThanOrEqual(4);
      expect(Object.values(s.stats).reduce((a, b) => a + b, 0)).toBeGreaterThan(200);
      expect(s.backdrops).toBe(1);
    }
    expect(new Set(seen.map((s) => Object.keys(s.stats).sort().join())).size).toBe(STRETCHES.length);
  }, 60000);

  it("a border between stretches shows some of both", async () => {
    const [before, at, after] = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      t.preset("travel");
      return [1380, 1424, 1470].map((m) => { t.setMiles(m); t.freezeAt(57); return t.scenery.group.userData.stats(); });
    });
    expect(before.fir).toBeUndefined();
    expect(after.lava_rock).toBeUndefined();
    expect(at.fir).toBeGreaterThan(0);
    expect(at.fir).toBeLessThan(after.fir);
    expect(at.lava_rock ?? at.sagebrush).toBeGreaterThan(0);
    expect(at.sagebrush ?? 0).toBeLessThan(before.sagebrush);
  }, 60000);

  it("keeps the trail, the river, fort pads, graves and clearings empty", async () => {
    const r = await h.page.evaluate(([miles]) => {
      const t = (window as unknown as W).__three, T = t.terrain;
      const bad: string[] = [];
      let checked = 0, river = 0, pad = 0;
      const look = (where: string) => {
        for (const p of t.scenery.group.userData.instances()) {
          checked++;
          if (Math.abs(p.x - T.trailXAt(p.absZ)) < 2.6) bad.push(`${where}: ${p.kind} on the trail`);
          if (T.carveDepthAt(p.absZ) > 0) bad.push(`${where}: ${p.kind} in the river`);
          if (T.padWeightAt(p.x, p.absZ) > 0) bad.push(`${where}: ${p.kind} on a pad`);
          if (Math.abs(p.y - T.heightAt(p.x, p.absZ)) > 1.5) bad.push(`${where}: ${p.kind} off the ground`);
        }
      };
      for (const m of miles) {
        t.setMiles(m); t.preset("travel"); t.freezeAt(140); look(`travel ${m}`);
        t.preset("river", { widthFt: 230 }); t.freezeAt(140); look(`river ${m}`);
        river += T.carveDepthAt(t.scrollZ - 9.5) > 0 ? 1 : 0;
        t.preset("fort", { type: "fort", name: "Fort Hall" }); t.freezeAt(140); look(`fort ${m}`);
        pad += T.padWeightAt(0, t.scrollZ - 16) > 0 ? 1 : 0;
      }
      // A clearing with no pad under it, where props stood a moment ago.
      t.setMiles(1550); t.preset("travel"); t.freezeAt(140);
      const c = { x: 20, absZ: 160, radius: 14 };
      const inside = () => t.scenery.group.userData.instances().filter((p) => Math.hypot(p.x - c.x, p.absZ - c.absZ) < c.radius).length;
      const before = inside();
      t.scenery.setClearing([c]); t.freezeAt(140);
      const during = inside();
      t.scenery.setClearing([]); t.freezeAt(140);
      return { bad: [...new Set(bad)], checked, river, pad, before, during, after: inside() };
    }, [[100, 520, 950, 1550, 1720]]);
    expect(r.river).toBe(5); // the crossings and forts were really there
    expect(r.pad).toBe(5);
    expect(r.checked).toBeGreaterThan(5000);
    expect(r.bad).toEqual([]);
    expect(r.before).toBeGreaterThan(0);
    expect(r.during).toBe(0);
    expect(r.after).toBe(r.before);
  }, 90000);

  it("nothing tall stands between the travel camera and the caravan", async () => {
    const tall = await h.page.evaluate((miles) => {
      const t = (window as unknown as W).__three, out: string[] = [];
      t.preset("travel");
      for (const m of miles) for (const d of [57, 300]) {
        t.setMiles(m); t.freezeAt(d);
        for (const p of t.scenery.group.userData.instances()) {
          const rel = p.x - t.terrain.trailXAt(p.absZ);
          if (rel < 0 && rel > -11 && p.height > 0.8) out.push(`${m}: ${p.kind} ${p.height.toFixed(2)} tall at ${rel.toFixed(1)}`);
        }
      }
      return out;
    }, STRETCHES);
    expect(tall).toEqual([]);
  }, 60000);

  it("a snow drift is planted by its real width: its sheet stays off the caravan", async () => {
    // The sheet is 5 across at scale 1. Planted as if it were narrower, a drift
    // lay over the team and the wheels (mile 950, distance 240).
    const r = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      let drifts = 0, nearest = Infinity;
      t.setMiles(950); t.preset("travel");
      for (let d = 0; d <= 300; d += 20) {
        t.freezeAt(d);
        for (const p of t.scenery.group.userData.instances()) {
          if (p.kind !== "snow_drift") continue;
          drifts++;
          nearest = Math.min(nearest, Math.abs(p.x - t.terrain.trailXAt(p.absZ)) - 2.5 * p.scale);
        }
      }
      return { drifts, nearest };
    });
    expect(r.drifts).toBeGreaterThan(50);
    expect(r.nearest).toBeGreaterThan(1.5);
  }, 60000);

  it("two builders of one stretch's backdrop leave the one that is on screen", async () => {
    // The idle look-ahead and a border crossing can both be part-way through the
    // same backdrop. The second to finish took the first one's place in the
    // cache while the first was on screen, and the first was then never freed.
    const r = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three, s = t.scenery as any;
      const A = { id: "arc_snake" }, B = { id: "arc_blue_mtns" };
      const shown = () => s.group.children.find((m: any) => m.name === "backdrop:1").geometry;
      s.setSegmentBlend(B, B, 0); // B's plants exist...
      s.setSegmentBlend(A, A, 0); // ...and its backdrop has been given back
      const first = s.lookAhead(B);
      const started = !first.next().done; // part-way through B's backdrop
      for (const _ of s.lookAhead(B)) { /* a second builder, start to finish */ }
      s.setSegmentBlend(A, B, 0.6);
      const before = shown();
      for (const _ of first) { /* the first one finishes */ }
      s.setSegmentBlend(A, B, 0.7);
      return { started, same: shown() === before };
    });
    expect(r.started).toBe(true);
    expect(r.same).toBe(true);
  });

  it("the same distance plants the same props, whatever came before", async () => {
    const r = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      t.preset("travel"); t.setMiles(750);
      const snap = () => t.scenery.group.userData.instances().map((p) => [p.kind, p.x, p.y, p.z, p.scale].join()).join("|");
      t.freezeAt(212); const a = snap();
      t.setMiles(1550); t.freezeAt(900); t.setMiles(750); t.freezeAt(3); const other = snap();
      t.freezeAt(212);
      return { same: snap() === a, moved: other !== a };
    });
    expect(r).toEqual({ same: true, moved: true });
  }, 60000);

  it("high tier: at most 40 draw calls and 120,000 triangles", async () => {
    const travel = await cost("travel", [...STRETCHES, ...BOUNDARIES], [57]);
    const wide = await cost("hunting", [594, 1250, 1424, 1550], [57]); // widest view, thickest stretches
    expect(travel.least).toBeGreaterThan(5000);
    expect(Math.max(travel.calls, wide.calls)).toBeLessThanOrEqual(40);
    expect(Math.max(travel.triangles, wide.triangles)).toBeLessThanOrEqual(120000);
  }, 90000);

  it("setQuality('low') cuts the scenery at run time, and high brings it back", async () => {
    const r = await h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      t.preset("travel"); t.setMiles(750);
      const n = () => { const f = t.freezeAt(57); return { props: t.scenery.group.userData.instances().length, triangles: f.triangles }; };
      const high = n(); t.scenery.setQuality("low");
      const low = n(); t.scenery.setQuality("high");
      return { high, low, back: n() };
    });
    expect(r.low.props).toBeGreaterThan(0);
    expect(r.low.props).toBeLessThan(r.high.props * 0.6);
    expect(r.low.triangles).toBeLessThan(r.high.triangles);
    expect(r.back).toEqual(r.high);
  }, 60000);

  it("low tier: at most 20 draw calls and 40,000 triangles, 50,000 at a border", async () => {
    await open("low");
    const travel = await cost("travel", STRETCHES, [57]);
    const wide = await cost("hunting", [950], [57]);
    // At a border two backdrops are up at once, and the ground keeps its share on top.
    const borders = await cost("travel", BOUNDARIES, [57]);
    const wideBorders = await cost("hunting", [594, 1424, 1674], [57]);
    expect(travel.least).toBeGreaterThan(2000);
    expect(Math.max(travel.calls, wide.calls, borders.calls, wideBorders.calls)).toBeLessThanOrEqual(20);
    expect(Math.max(travel.triangles, wide.triangles)).toBeLessThanOrEqual(40000);
    expect(Math.max(borders.triangles, wideBorders.triangles)).toBeLessThanOrEqual(50000);
  }, 150000);

  // Two backdrops cross-fade at a border, and in a wide window they once took the
  // whole low-tier budget: a phone held sideways crossed into the last stretch
  // over bare earth, every tree and rock gone for some 25 miles.
  it("low tier, phone held sideways: the ground is never bare at a border", async () => {
    await h.page.setViewportSize({ width: 915, height: 412 });
    try {
      const miles = BOUNDARIES.flatMap((b) => [b - 12, b, b + 12]);
      const least = await h.page.evaluate((ms) => {
        const t = (window as unknown as W).__three;
        t.preset("travel");
        return Math.min(...ms.map((m) => {
          t.setMiles(m); t.freezeAt(57);
          return Object.values(t.scenery.group.userData.stats()).reduce((a, b) => a + b, 0);
        }));
      }, miles);
      expect(least).toBeGreaterThan(100);
      // The ground's guaranteed share comes on top of both backdrops, and no more.
      expect((await cost("travel", miles, [57])).triangles).toBeLessThanOrEqual(50000);
    } finally { await h.page.setViewportSize(SMALL_3D_WINDOW); }
  }, 150000);

  // The backdrop is cut to the slice the camera faces, and Chimney Rock and
  // Mt. Hood used to be cut whole, by where their middle stood. Turn the camera
  // past them: no face that reaches into the frame may be missing from the slice.
  for (const [width, height] of [[1280, 800], [640, 480], [915, 412], [412, 915]]) {
    it(`${width}x${height}: Chimney Rock and Mt. Hood stay while any part is in frame`, async () => {
      await h.page.setViewportSize({ width, height });
      try {
        await h.page.waitForFunction((a) => Math.abs((window as any).__three.camera.aspect - a) < 0.01, width / height);
        const r = await h.page.evaluate(() => {
          const t = (window as any).__three, bad: string[] = [], v = new t.THREE.Vector3();
          let looked = 0, cut = 0;
          for (const miles of [527, 1720]) for (const d of [57, 1414, 4241]) { // the last two: as far as the horizon drifts either way
            t.preset("travel"); t.setMiles(miles); t.freezeAt(d);
            const p = t.camera.position, turn = (Math.sin(d / 900) * Math.PI) / 180;
            const { geometry } = t.scenery.group.children.find((m: any) => /^backdrop:\d/.test(m.name) && m.visible);
            const at = geometry.attributes.position, aux = geometry.attributes.aAux, index = geometry.index.array, all = index.length / 2;
            for (let deg = -44; deg <= 98; deg += 4) {
              if (Math.abs(deg - 27) < 28) continue; // the landmark stands at 27: well inside the frame
              const a = (deg * Math.PI) / 180;
              t.camera.lookAt(p.x + Math.sin(a), p.y, p.z + Math.cos(a));
              t.renderOnce(); t.camera.updateMatrixWorld();
              // The face list is written twice over, so a slice may run past its end.
              const { start, count } = geometry.drawRange, drawn = (i: number) => (i >= start && i < start + count) || i + all < start + count;
              looked++; if (count < all) cut++;
              const reaches = (j: number) => {
                const o = aux.getY(j) * turn, x = at.getX(j), z = at.getZ(j); // as the shader turns it
                v.set(x * Math.cos(o) - z * Math.sin(o), at.getY(j), x * Math.sin(o) + z * Math.cos(o)).add(p).project(t.camera);
                return v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
              };
              let missing = 0;
              for (let i = 0; i < all; i += 3) {
                if (!drawn(i) && (reaches(index[i]) || reaches(index[i + 1]) || reaches(index[i + 2]))) missing++;
              }
              if (missing) bad.push(`mile ${miles} at ${d}, heading ${deg}: ${missing} faces in frame, not drawn`);
            }
          }
          return { bad, looked, cut };
        });
        expect(r.cut).toBe(r.looked); // the slice really was a slice
        expect(r.bad).toEqual([]);
      } finally { await h.page.setViewportSize(SMALL_3D_WINDOW); }
    }, 150000);
  }
});
