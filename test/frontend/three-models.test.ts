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
// The most parts each file may have.
const PARTS: Record<string, number> = { ox: 13, "pioneer-man": 11, "pioneer-woman": 11, deer: 13, bison: 12, rabbit: 6 };
const NAMES = Object.keys(PARTS);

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
  it("wagon.glb fits the same 300 KB, and carries UVs only where there is a picture to map", () => {
    const file = readFileSync(path.join(MODELS, "wagon.glb"));
    expect(file.length).toBeLessThanOrEqual(300 * 1024);
    const json = JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12)));
    for (const p of json.meshes.flatMap((m: Any) => m.primitives)) {
      const { name } = json.materials[p.material];
      expect("TEXCOORD_0" in p.attributes, name).toBe(/^(canvas|plank)/.test(name));
    }
  });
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
      // the yoke and pole that ride along in the ox file. (The hunted animals are
      // joined into one mesh each as they load, and come in numbers: fewer triangles.)
      expect(prims.length).toBeLessThanOrEqual(PARTS[name]);
      if (["deer", "bison", "rabbit"].includes(name)) expect(triangles).toBeLessThanOrEqual(6000);
    });
  }
});

describe("the woman's materials", () => {
  // Drawing both sides of a face costs fill rate and shades closed shapes wrongly.
  it("only her skirt is an open sheet, drawn from both sides", () => {
    const file = readFileSync(path.join(MODELS, "pioneer-woman.glb"));
    const json = JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12)));
    expect(json.materials.filter((m: Any) => m.doubleSided).map((m: Any) => m.name)).toEqual(["skirt"]);
    const wearers = json.nodes.filter((n: Any) => n.mesh !== undefined
      && json.meshes[n.mesh].primitives.some((p: Any) => json.materials[p.material].doubleSided));
    expect(wearers.map((n: Any) => n.name)).toEqual(["skirt"]);
  });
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
      // Stand the caravan on a tilted plane instead of the trail: `bank` and `rise`
      // in degrees, across and along. Returns the plane, in the caravan's space.
      (window as Any).__plane = (bank: number, rise: number) => {
        const [a, b] = [bank, rise].map((deg) => Math.tan((deg * Math.PI) / 180));
        return (x: number, z: number) => a * x - b * z;
      };
      (window as Any).__walkOn = (ground: Any, d: number, still = false) => {
        const t = (window as Any).__three;
        t.team.setPhase(d, { ground, still });
        for (const w of t.walkers) {
          w.group.position.y = ground(w.group.position.x, w.group.position.z);
          w.setPhase(d, { ground, still });
        }
        t.wagon.group.parent.updateMatrixWorld(true);
      };
      // A mesh's vertices in the caravan's space, all of them or those listed.
      (window as Any).__points = (mesh: Any, which?: number[]) => {
        const t = (window as Any).__three;
        const m = new t.THREE.Matrix4().copy(t.wagon.group.parent.matrixWorld).invert().multiply(mesh.matrixWorld);
        const p = mesh.geometry.attributes.position;
        return (which ?? Array.from({ length: p.count }, (_, i) => i)).map((i) => new t.THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(m));
      };
      (window as Any).__meshesUnder = (root: Any, name: string) => {
        const out: Any[] = [];
        root.getObjectByName(name).traverse((o: Any) => { if (o.isMesh && o.name !== "ink") out.push(o); });
        return out;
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

  // A foot that is not moving over the ground is carrying weight. Its whole sole
  // has to be on the ground, and no foot may ever be in the ground.
  for (const [where, bank, rise] of [["level ground", 0, 0], ["a 10 degree side slope", 10, 0], ["the same slope the other way", -10, 0], ["the steepest graded trail", 8, 14]] as const) {
    it(`every sole lies on the ground it stands on: ${where}`, async () => {
      const rows = await h.page.evaluate(([bank, rise]) => {
        const w = window as Any;
        const t = w.__three;
        t.setMiles(100); t.preset("travel"); t.freezeAt(120);
        const oxen = t.team.group.children.filter((c: Any) => c.getObjectByName("leg_fl"));
        const cast = [
          ...oxen.map((root: Any, i: number) => ({ who: `ox ${i}`, root, feet: ["shin_fl", "shin_fr", "shin_hl", "shin_hr"], stride: 1.36 })),
          ...t.walkers.map((r: Any, i: number) => ({ who: i ? "woman" : "man", root: r.group, feet: ["shin_l", "shin_r"], stride: i ? 1.06 : 1.34 })),
        ];
        // The sole: what touches the ground when standing square on the level.
        w.__walkOn(() => 0, 0, true);
        for (const c of cast) {
          c.soles = c.feet.map((n: string) => w.__meshesUnder(c.root, n).map((mesh: Any) => {
            const which = w.__points(mesh).flatMap((p: Any, i: number) => (p.y < 0.005 ? [i] : []));
            return { mesh, which };
          }));
        }
        const ground = w.__plane(bank, rise);
        const at = (c: Any) => c.soles.map((parts: Any) => parts.flatMap((s: Any) => w.__points(s.mesh, s.which)));
        const STEP = 0.01;
        const out: Array<{ who: string; size: number; under: number; over: number; fewest: number }> = [];
        for (const c of cast) {
          const row = { who: c.who, size: Math.min(...at(c).map((s: Any) => s.length)), under: 0, over: 0, fewest: 9 };
          for (let k = 0; k < 40; k++) {
            const d = 5 + (k * c.stride) / 40;
            w.__walkOn(ground, d);
            const now = at(c);
            w.__walkOn(ground, d + STEP);
            const next = at(c);
            let standing = 0;
            now.forEach((sole: Any[], i: number) => {
              const gaps = sole.map((p) => p.y - ground(p.x, p.z));
              row.under = Math.min(row.under, ...gaps);
              // The caravan went STEP forward (-Z), so a planted foot fell back by it.
              const moved = Math.max(...sole.map((p, j) => Math.hypot(next[i][j].x - p.x, next[i][j].y - p.y - (ground(p.x, p.z + STEP) - ground(p.x, p.z)), next[i][j].z - p.z - STEP)));
              if (moved > 0.002) return;
              standing++;
              row.over = Math.max(row.over, ...gaps);
            });
            row.fewest = Math.min(row.fewest, standing);
          }
          out.push(row);
        }
        t.freezeAt(120);
        return out;
      }, [bank, rise]);
      expect(rows.map((r) => r.who)).toEqual(["ox 0", "ox 1", "man", "woman"]);
      for (const r of rows) {
        const said = JSON.stringify(r);
        expect(r.size, said).toBeGreaterThan(3);
        expect(r.under, said).toBeGreaterThan(-0.03);
        expect(r.over, said).toBeLessThan(0.03);
        expect(r.fewest, said).toBeGreaterThanOrEqual(r.who.startsWith("ox") ? 2 : 1);
      }
    }, 60000);
  }

  // Look at each point of her lower legs from outside: the cloth has to come first.
  for (const [where, bank, rise] of [["level ground", 0, 0], ["a side slope", 10, 0], ["a climb", 0, 14]] as const) {
    it(`no boot comes through the skirt or apron at any step: ${where}`, async () => {
      const s = await h.page.evaluate(([bank, rise]) => {
        const w = window as Any;
        const t = w.__three;
        t.setMiles(100); t.preset("travel"); t.freezeAt(120);
        const { Raycaster, Vector3 } = t.THREE;
        const root = t.walkers[1].group;
        const skirt = root.getObjectByName("skirt");
        const cloth = w.__meshesUnder(root, "skirt");
        const legs = ["shin_l", "shin_r"].flatMap((n) => w.__meshesUnder(root, n));
        const ground = w.__plane(bank, rise);
        const ray = new Raycaster();
        const v = new Vector3();
        const through: number[] = [];
        let behind = 0;
        for (let k = 0; k < 40; k++) {
          w.__walkOn(ground, (k * 1.06) / 40);
          const axis = skirt.getWorldPosition(new Vector3());
          let hem = Infinity;
          for (const m of cloth) for (let i = 0; i < m.geometry.attributes.position.count; i++) hem = Math.min(hem, v.fromBufferAttribute(m.geometry.attributes.position, i).applyMatrix4(m.matrixWorld).y);
          let worst = 0;
          for (const m of legs) for (let i = 0; i < m.geometry.attributes.position.count; i += 2) {
            v.fromBufferAttribute(m.geometry.attributes.position, i).applyMatrix4(m.matrixWorld);
            if (v.y < hem) continue; // bare below the skirt
            const out = new Vector3(v.x - axis.x, 0, v.z - axis.z);
            const reach = out.length();
            out.normalize();
            ray.set(new Vector3(axis.x + out.x * 2, v.y, axis.z + out.z * 2), out.clone().negate());
            ray.far = 2;
            const hit = ray.intersectObjects(cloth, false)[0];
            if (!hit) continue;
            behind++;
            worst = Math.max(worst, hit.distance - (2 - reach));
          }
          if (worst > 0) through.push(k);
        }
        t.freezeAt(120);
        return { through, behind };
      }, [bank, rise]);
      expect(s.behind).toBeGreaterThan(1000); // her legs really are in there
      expect(s.through).toEqual([]);
    }, 60000);
  }

  it("her face reads in every stretch: as bright as the man's, and clear of ink", async () => {
    const rows = await h.page.evaluate(() => {
      const t = (window as Any).__three;
      const T = t.THREE;
      const [W, H] = [800, 480];
      const out: Array<{ miles: number; man: number; woman: number; seen: number[]; dark: number }> = [];
      const heads = t.walkers.map((r: Any) => r.group.getObjectByName("head"));
      const skin = heads.map((o: Any, who: number) => {
        // Bare skin from the chin up, on the front of the head, in the figure's own colour.
        const { position: p, normal: n, color: c } = o.geometry.attributes;
        const paint = new Float32Array(p.count * 3);
        for (let i = 0; i < p.count; i++) {
          const pale = c.getZ(i) / c.getX(i); // skin: between hair or leather, and linen
          if (c.getX(i) > 0.2 && pale > 0.15 && pale < 0.45 && p.getY(i) > 0.05 && n.getZ(i) < 0.2) paint[i * 3 + who] = 1;
        }
        const g = new T.BufferGeometry();
        g.setIndex(o.geometry.index);
        g.setAttribute("position", p);
        g.setAttribute("color", new T.BufferAttribute(paint, 3));
        return g;
      });
      const black = new T.MeshBasicMaterial({ color: 0, fog: false, side: T.DoubleSide, toneMapped: false });
      const painted = new T.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false });
      const target = new T.WebGLRenderTarget(W, H);
      const ratio = t.renderer.getPixelRatio();
      const size = t.renderer.getSize(new T.Vector2());
      const resize = (w: number, h: number, r: number) => { for (const o of [t.renderer, t.composer]) { o.setPixelRatio(r); o.setSize(w, h); } };
      resize(W, H, 1);
      for (const miles of [150, 390, 530, 730, 970, 1250, 1550, 1720]) {
        t.setMiles(miles); t.preset("travel"); t.freezeAt(120);
        // The two of them, the land and the sky: no bush, wagon or wagon's shadow.
        const caravan = t.wagon.group.parent;
        const keep = new Set([caravan, t.sky.group, t.terrain.group, t.sun.target]);
        const hidden = [...t.scene.children.filter((o: Any) => !o.isLight && !keep.has(o)), t.wagon.group, t.team.group].filter((o: Any) => o.visible);
        for (const o of hidden) o.visible = false;
        t.scene.updateMatrixWorld(true);
        const mid = heads[0].getWorldPosition(new T.Vector3()).add(heads[1].getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
        mid.y += 0.1;
        t.camera.fov = 30; t.camera.aspect = W / H; t.camera.updateProjectionMatrix();
        t.camera.position.set(mid.x - 1.9, mid.y + 0.25, mid.z - 3);
        t.camera.lookAt(mid);
        t.renderOnce();
        const shot = document.createElement("canvas");
        shot.width = W; shot.height = H;
        const ctx = shot.getContext("2d")!;
        ctx.drawImage(t.renderer.domElement, 0, 0, W, H);
        const px = ctx.getImageData(0, 0, W, H).data;
        // The same view again with only the skin lit: which pixels are whose face.
        const undo: Array<() => void> = [];
        t.scene.traverseVisible((o: Any) => {
          if (!o.isMesh && !o.isPoints && !o.isSprite && !o.isLine) return;
          const { material, geometry } = o;
          const who = heads.indexOf(o);
          if (who < 0 && (!o.isMesh || material.transparent || o.name === "ink" || material.side === T.BackSide)) { undo.push(() => { o.visible = true; }); return; }
          undo.push(() => { o.material = material; o.geometry = geometry; });
          o.material = who < 0 ? black : painted;
          if (who >= 0) o.geometry = skin[who];
        });
        const off: Any[] = [];
        t.scene.traverseVisible((o: Any) => { if ((o.isMesh || o.isPoints || o.isSprite || o.isLine) && o.material !== black && o.material !== painted) off.push(o); });
        for (const o of off) o.visible = false;
        t.renderer.setRenderTarget(target);
        t.renderer.setClearColor(0, 1);
        t.renderer.clear();
        t.renderer.render(t.scene, t.camera);
        const mask = new Uint8Array(W * H * 4);
        t.renderer.readRenderTargetPixels(target, 0, 0, W, H, mask);
        t.renderer.setRenderTarget(null);
        for (const f of undo) f();
        for (const o of [...off, ...hidden]) o.visible = true;
        const lit: number[][] = [[], []];
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const m = ((H - 1 - y) * W + x) * 4;
          const who = mask[m] > 128 ? 0 : mask[m + 1] > 128 ? 1 : -1;
          const i = (y * W + x) * 4;
          if (who >= 0) lit[who].push(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
        }
        const mean = (a: number[]) => a.reduce((n, v) => n + v, 0) / a.length;
        const man = mean(lit[0]);
        out.push({ miles, man, woman: mean(lit[1]), seen: lit.map((a) => a.length), dark: lit[1].filter((v) => v < man * 0.6).length / lit[1].length });
      }
      target.dispose();
      resize(size.x, size.y, ratio);
      t.preset("travel"); t.freezeAt(120);
      return out;
    });
    expect(rows).toHaveLength(8);
    for (const r of rows) {
      const said = JSON.stringify(r);
      expect(Math.min(...r.seen), said).toBeGreaterThan(300);
      expect(r.woman / r.man, said).toBeGreaterThanOrEqual(0.85);
      expect(r.seen[1], said).toBeGreaterThan(1500); // it was 1,280 under a fringe of dark hair
      expect(r.dark, said).toBeLessThan(0.02); // nor lines across it
    }
  }, 90000);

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

  it("so do the feet and the skirt, which are bent vertex by vertex", async () => {
    const s = await h.page.evaluate(() => {
      const w = window as Any;
      const t = w.__three;
      t.setMiles(100); t.preset("travel");
      const shape = (d: number) => {
        t.freezeAt(d);
        return [[t.team.group, "shin_fl"], [t.walkers[0].group, "shin_l"], [t.walkers[1].group, "shin_l"], [t.walkers[1].group, "skirt"]]
          .map(([root, n]) => w.__meshesUnder(root, n).flatMap((m: Any) => Array.from(m.geometry.attributes.position.array as Float32Array)).join());
      };
      const a = shape(120.3);
      const b = shape(120.6);
      shape(640);
      const c = shape(120.3);
      return { again: c.map((v, i) => v === a[i]), moved: b.map((v, i) => v !== a[i]) };
    });
    expect(s.again).toEqual([true, true, true, true]);
    expect(s.moved).toEqual([true, true, true, true]);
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
        expect(s.rolled).toBeLessThan(0); // forward is -Z
        for (const f of s.feet) expect(Math.abs(f)).toBeLessThan(0.08);
        expect(await errorsOf(h)).toEqual([]);
        expect((await h.readStats()).pageErrors).toEqual([]);
      } finally { await h.stop(); }
    }, 90000);
  }
});

describe("the built-in caravan on a phone", () => {
  it("hunting stays inside 220 draw calls while no model file has loaded", async () => {
    const h = await startHarness({ blockServiceWorkers: true, args: GPU_ARGS });
    try {
      const refused: string[] = [];
      h.page.on("console", (m) => { if (m.text().includes("model not used")) refused.push(m.text()); });
      await h.page.route(/assets\/models\/.*\.glb/, (r) => r.fulfill({ status: 404, body: "not found" }));
      await boot(h, "gfx=low");
      await expect.poll(() => refused.length, { timeout: 15000 }).toBe(7);
      expect(await modelsInUse(h)).toEqual(["procedural", "procedural", "procedural"]);
      for (const [width, height] of [[800, 480], [915, 412], [412, 915]]) {
        await h.page.setViewportSize({ width, height });
        const calls = await h.page.evaluate(() => {
          const t = (window as Any).__three;
          window.dispatchEvent(new Event("resize"));
          return [120, 420, 1000].map((miles) => {
            t.setMiles(miles); t.preset("hunting");
            const most = Math.max(...[0, 60, 120, 200].map((d) => t.freezeAt(d).calls));
            t.preset("travel");
            return most;
          });
        });
        expect(Math.min(...calls)).toBeGreaterThan(40);
        expect(Math.max(...calls), `${width}x${height}: ${calls}`).toBeLessThanOrEqual(220);
      }
    } finally { await h.stop(); }
  }, 90000);
});
