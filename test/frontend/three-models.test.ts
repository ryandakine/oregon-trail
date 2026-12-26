// The authored oxen and pioneers (public/assets/models/*.glb, built by
// scripts/blender/ox.py and pioneer.py). They are an upgrade, never a
// dependency: with the files there the built-in rigs step aside; with a file
// missing or wrong the built-in rig stays and the game runs. Either way feet
// belong on the ground: walkers used to float because their walk bob
// overwrote the terrain height they had just been given.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Route } from "playwright";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";

const MODELS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/assets/models");
const NAMES = ["ox", "pioneer-man", "pioneer-woman"];

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

async function boot(h: Harness, query = "gfx=high") {
  await h.page.setViewportSize(SMALL_3D_WINDOW);
  await h.page.goto(`${h.url}/?${query}`, { waitUntil: "domcontentloaded" });
  await h.page.waitForFunction(() => (window as Any).__three?.ready === true && !!window.engine, null, { timeout: 30000 });
  await h.seedEngine({ profession: "farmer", tone: "low" });
}
const modelsInUse = (h: Harness) => h.page.evaluate(() => {
  const t = (window as Any).__three;
  return [t.teamModel, ...t.walkerModels] as string[];
});
const errorsOf = (h: Harness) => h.page.evaluate(() => (((window as Any).__ERRORS || []) as unknown[]).map(String));

describe("hero model files", () => {
  for (const name of NAMES) {
    it(`${name}.glb stays inside the phone budget`, () => {
      const file = readFileSync(path.join(MODELS, `${name}.glb`));
      expect(file.toString("latin1", 0, 4)).toBe("glTF");
      expect(file.length).toBeLessThanOrEqual(300 * 1024);
      const json = JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12)));
      const prims = json.meshes.flatMap((m: Any) => m.primitives);
      const triangles = prims.reduce((n: number, p: Any) => n + json.accessors[p.indices].count / 3, 0);
      expect(triangles).toBeGreaterThan(1000);
      expect(triangles).toBeLessThanOrEqual(12000);
      expect(json.materials.length).toBeLessThanOrEqual(4);
      expect(json.images ?? []).toEqual([]);
      expect(json.textures ?? []).toEqual([]);
      expect(json.animations ?? []).toEqual([]);
      // Every mesh is a draw call, twice with its shadow. 11 limbs and trunk, plus
      // the yoke and pole that ride along in the ox file.
      expect(prims.length).toBeLessThanOrEqual(name === "ox" ? 13 : 11);
    });
  }
});

describe("hero models in the 3D world", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ blockServiceWorkers: true, args: GPU_ARGS });
    await boot(h);
    await h.page.waitForFunction(() => {
      const t = (window as Any).__three;
      return t.wagonModel === "glb" && t.teamModel === "glb" && t.walkerModels.every((m: string) => m === "glb");
    }, null, { timeout: 30000 });
    // Lowest point of each named foot, against the terrain right under it.
    await h.page.evaluate(() => {
      (window as Any).__footGaps = (root: Any, names: string[], d: number) => {
        const t = (window as Any).__three;
        const v = new t.THREE.Vector3();
        root.updateWorldMatrix(true, true);
        return names.map((n) => {
          let gap = Infinity;
          root.getObjectByName(n).traverse((o: Any) => {
            if (!o.isMesh || o.name === "ink") return;
            const p = o.geometry.attributes.position;
            for (let i = 0; i < p.count; i++) {
              v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
              gap = Math.min(gap, v.y - t.terrain.heightAt(v.x, d + v.z));
            }
          });
          return gap;
        });
      };
    });
  }, 90000);
  afterAll(async () => { await h?.stop(); });

  it("all three models are in use, and nothing went wrong loading them", async () => {
    expect(await modelsInUse(h)).toEqual(["glb", "glb", "glb"]);
    expect(await errorsOf(h)).toEqual([]);
    expect((await h.readStats()).pageErrors).toEqual([]);
  });

  it("walkers stand at terrain height, wherever they are on the trail", async () => {
    const rows = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      const out: Array<{ miles: number; d: number; i: number; off: number; foot: number }> = [];
      t.preset("travel");
      for (const miles of [100, 800, 1500]) {
        t.setMiles(miles);
        for (const d of [0, 17.3, 60.9, 121.4, 175, 233.7]) {
          t.freezeAt(d);
          t.walkers.forEach((w: Any, i: number) => {
            const p = w.group.getWorldPosition(new t.THREE.Vector3());
            const foot = Math.min(...(window as Any).__footGaps(w.group, ["shin_l", "shin_r"], d));
            out.push({ miles, d, i, off: p.y - t.terrain.heightAt(p.x, d + p.z), foot });
          });
        }
      }
      return out;
    });
    expect(rows).toHaveLength(36);
    for (const r of rows) {
      expect(Math.abs(r.off), JSON.stringify(r)).toBeLessThan(0.001);
      // The lower foot touches. A flat sole on a side slope digs one edge in.
      expect(r.foot, JSON.stringify(r)).toBeLessThan(0.03);
      expect(r.foot, JSON.stringify(r)).toBeGreaterThan(-0.12);
    }
  });

  it("oxen keep at least two hooves on the ground on a hillside, and none hang below it", async () => {
    const rows = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      const out: Array<{ miles: number; d: number; gaps: number[] }> = [];
      t.preset("travel");
      for (const miles of [800, 1500]) {
        t.setMiles(miles);
        for (const d of [10, 60.9, 121.4, 175, 233.7]) {
          t.freezeAt(d);
          for (const ox of t.team.group.children.filter((c: Any) => c.getObjectByName("leg_fl"))) {
            out.push({ miles, d, gaps: (window as Any).__footGaps(ox, ["shin_fl", "shin_fr", "shin_hl", "shin_hr"], d) });
          }
        }
      }
      return out;
    });
    expect(rows).toHaveLength(20);
    for (const r of rows) {
      expect(r.gaps.filter((g) => g < 0.03).length, JSON.stringify(r)).toBeGreaterThanOrEqual(2);
      expect(Math.min(...r.gaps), JSON.stringify(r)).toBeGreaterThan(-0.12);
    }
  });

  it("the pole still joins the wagon to the yoke, up hill and down", async () => {
    const gaps = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      const { Vector3 } = t.THREE;
      t.preset("travel");
      return [100, 800, 1500].flatMap((miles) => [17.3, 121.4, 175].map((d) => {
        t.setMiles(miles); t.freezeAt(d);
        t.scene.updateMatrixWorld(true);
        const pole = t.team.group.getObjectByName("pole");
        const yoke = t.team.group.getObjectByName("yoke");
        const at = pole.getWorldPosition(new Vector3());
        const along = new Vector3(1, 0, 0).transformDirection(pole.matrixWorld);
        const hitch = t.wagon.hitchPoint(new Vector3()).applyMatrix4(t.wagon.group.parent.matrixWorld);
        const beam = yoke.getWorldPosition(new Vector3()).sub(at);
        const reach = beam.dot(along);
        return { hitch: at.distanceTo(hitch), spare: 2.12 * pole.scale.x - reach, under: beam.addScaledVector(along, -reach).length() };
      }));
    });
    for (const g of gaps) {
      expect(g.hitch).toBeLessThan(0.001);
      expect(g.spare).toBeGreaterThan(0); // the pole is long enough to get there
      expect(g.under).toBeLessThan(0.3); // and passes through the ring under the beam
    }
  });

  it("the pose depends on distance alone, and it does move", async () => {
    const s = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      t.setMiles(100); t.preset("travel");
      const pose = (d: number) => {
        t.freezeAt(d);
        const out: number[] = [];
        for (const rig of [t.team, ...t.walkers]) rig.group.traverse((o: Any) => out.push(o.rotation.x, o.rotation.y, o.rotation.z, o.position.x, o.position.y, o.position.z));
        return out;
      };
      const a = pose(120.3);
      const b = pose(121);
      pose(640);
      return { a, b, again: pose(120.3) };
    });
    expect(s.again).toEqual(s.a);
    expect(s.b).not.toEqual(s.a);
  });

  it("the caravan keeps its footprint on level ground", async () => {
    const b = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      const box = new t.THREE.Box3();
      const one = new t.THREE.Box3();
      const flat = { ground: () => 0 };
      for (let d = 0; d < 3; d += 0.17) {
        t.team.setPhase(d, flat);
        for (const w of t.walkers) { w.group.position.y = 0; w.setPhase(d, flat); }
        t.scene.updateMatrixWorld(true);
        for (const rig of [t.team, ...t.walkers]) rig.group.traverse((o: Any) => {
          if (!o.isMesh || o.name === "ink" || o.material.transparent) return;
          for (let p = o; p; p = p.parent) if (!p.visible) return;
          box.union(one.setFromObject(o));
        });
      }
      const x = t.wagon.group.getWorldPosition(new t.THREE.Vector3()).x;
      t.freezeAt(120);
      return { x0: box.min.x - x, x1: box.max.x - x, z0: box.min.z, z1: box.max.z };
    });
    // The box the cameras frame to (docs/plans/2026-12-23-3d-default.md, workstream 2).
    expect(b.x0).toBeGreaterThanOrEqual(-2.6);
    expect(b.x1).toBeLessThanOrEqual(2.6);
    expect(b.z0).toBeGreaterThanOrEqual(-4.8);
    expect(b.z1).toBeLessThanOrEqual(3.6);
  });

  it("the ink outlines come off and go back on at run time", async () => {
    const c = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      const rigs = [t.wagon, t.team, ...t.walkers];
      const calls = (on: boolean) => { for (const r of rigs) r.setOutline(on); return t.freezeAt(120).calls; };
      const first = t.freezeAt(120).calls;
      return { first, off: calls(false), on: calls(true) };
    });
    expect(c.off).toBeLessThan(c.first - 30);
    expect(c.on).toBe(c.first);
  });

  it("refuses an off-contract model before it touches the scene", async () => {
    const s = await h.page.evaluate(async () => {
      const t = (window as Any).__three;
      // Built from a string so the test bundler leaves this browser import alone.
      const { loadModel } = await new Function("return import('/three/hero-models.mjs')")();
      const tries: Array<[string, Any, (root: Any) => void]> = [
        ["ox", t.team, (r) => r.getObjectByName("shin_fl").removeFromParent()],
        ["ox", t.team, (r) => r.getObjectByName("yoke").removeFromParent()],
        ["ox", t.team, (r) => { r.getObjectByName("body").position.y += 0.5; }], // would float
        ["pioneer-man", t.walkers[0], (r) => r.getObjectByName("head").removeFromParent()],
        ["pioneer-man", t.walkers[1], () => {}], // a man cannot stand in for the woman: no skirt
      ];
      const out: Array<{ error: string; same: boolean }> = [];
      for (const [file, rig, spoil] of tries) {
        const root = await loadModel(`/assets/models/${file}.glb`);
        spoil(root);
        const list = () => { const ids: string[] = []; rig.group.traverse((o: Any) => ids.push(`${o.uuid}${o.visible}`)); return ids.join(); };
        const before = list();
        let error = "";
        try { rig.adoptModel(root); } catch (e) { error = String(e); }
        out.push({ error, same: list() === before });
      }
      return out;
    });
    expect(s.map((r) => r.same)).toEqual([true, true, true, true, true]);
    expect(s[0].error).toContain("shin_fl");
    expect(s[1].error).toContain("yoke");
    expect(s[2].error).toContain("does not stand on the ground");
    expect(s[3].error).toContain("head");
    expect(s[4].error).toContain("skirt");
  });
});

describe("hero models that do not load", () => {
  const cases: Array<[string, (r: Route) => Promise<void>]> = [
    ["is missing", (r) => r.fulfill({ status: 404, contentType: "text/html", body: "not found" })],
    ["is cut short", (r) => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: readFileSync(path.join(MODELS, "ox.glb")).subarray(0, 5000) })],
    ["is some other model", (r) => r.fulfill({ status: 200, contentType: "model/gltf-binary", body: readFileSync(path.join(MODELS, "wagon.glb")) })],
  ];
  for (const [how, answer] of cases) {
    it(`keeps the built-in oxen and walkers, on the ground and walking, when a file ${how}`, async () => {
      const h = await startHarness({ blockServiceWorkers: true, args: GPU_ARGS });
      try {
        const refused: string[] = [];
        h.page.on("console", (m) => { if (m.text().includes("model not used")) refused.push(m.text()); });
        await h.page.route(/assets\/models\/(ox|pioneer-\w+)\.glb/, answer);
        await boot(h);
        await expect.poll(() => refused.length, { timeout: 15000 }).toBeGreaterThanOrEqual(3);
        expect(await modelsInUse(h)).toEqual(["procedural", "procedural", "procedural"]);
        await h.page.evaluate(() => window.engine.emit("stateChange", { from: "TRAVEL", to: "TRAVEL", data: {} }));
        await h.page.waitForTimeout(600);
        const s = await h.page.evaluate(async () => {
          const t = (window as Any).__three;
          const from = t.scrollZ;
          await new Promise((r) => setTimeout(r, 500));
          const rolled = t.scrollZ - from;
          const d = 121.4;
          t.freezeAt(d);
          const box = new t.THREE.Box3();
          const feet = t.walkers.map((w: Any) => {
            const p = w.group.getWorldPosition(new t.THREE.Vector3());
            box.makeEmpty();
            w.group.traverse((o: Any) => { if (o.isMesh && !o.material.transparent && o.name !== "ink") box.expandByObject(o); });
            return box.min.y - t.terrain.heightAt(p.x, d + p.z);
          });
          t.unfreeze();
          return { active: t.active, rolled, feet };
        });
        expect(s.active).toBe(true);
        expect(s.rolled).toBeGreaterThan(0);
        for (const f of s.feet) expect(Math.abs(f)).toBeLessThan(0.08);
        expect(await errorsOf(h)).toEqual([]);
        expect((await h.readStats()).pageErrors).toEqual([]);
      } finally { await h.stop(); }
    }, 90000);
  }
});
