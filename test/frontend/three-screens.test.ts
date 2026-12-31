// Landmark, death and arrival screens in 3D. The landmark, the grave and the
// town are the picture, so each has to sit in the part of the frame the 2D
// layer leaves uncovered, at a desktop and at a phone-landscape shape, and stay
// inside the phone's draw-call budget.
//
// Screens are reached the way play reaches them (engine stateChange). The world
// is frozen before it is measured: frozen frames are deterministic and are not
// timed by the frame-rate gate, which a busy machine would otherwise trip.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFile } from "node:fs/promises";
import { startHarness, GPU_ARGS, type Harness } from "./harness";

const context = JSON.parse(
  await readFile(new URL("../../worker/src/historical-context.json", import.meta.url), "utf8"),
) as { landmarks: Array<{ name: string; type: string; mile_marker: number; description: string }> };
// A river_crossing landmark shows the travel world (bootstrap's adapter).
const LANDMARKS = context.landmarks.filter((l) => l.type !== "river_crossing");

const DESK = { width: 1280, height: 800 };
const PHONE = { width: 915, height: 412 };
const UPRIGHT = { width: 412, height: 915 };
const SHAPES = [DESK, { width: 640, height: 480 }, PHONE, UPRIGHT];
const BETH = { name: "Beth", cause: "cholera", date: "1848-05-12" };

type Box = { left: number; right: number; top: number; bottom: number };
type Part = Box & { out: boolean }; // out: wholly beyond one edge of the frame, or behind the lens
type Parts = Record<"wagon" | "team" | "walker 0" | "walker 1", Part>;

describe("3D landmark, death and arrival screens", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness({ args: GPU_ARGS, blockServiceWorkers: true });
    await h.page.setViewportSize(DESK);
    await h.page.goto(`${h.url}/?gfx=low`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => !!window.k && !!window.engine, { timeout: 15000 });
    await h.page.waitForFunction(() => {
      const t = (window as any).__three;
      return t?.ready === true && t.wagonModel === "glb";
    }, null, { timeout: 45000 });
    await h.seedEngine({ profession: "farmer", tone: "medium" });
  }, 90000);

  afterAll(async () => { await h?.stop(); });

  async function enter(state: string, data: unknown, miles = 100) {
    await h.page.evaluate(([st, d, m]) => {
      const w = window as any;
      w.engine.signedState.state.position.miles_traveled = m;
      // Halt where the frame is frozen below: a grave is dug at the wagon's own
      // spot, and an earlier test may have left the wagon far from here.
      w.__three.freezeAt(120);
      w.__three.unfreeze();
      w.engine.emit("stateChange", { from: st, to: "TRAVEL", data: {} });
      w.engine.emit("stateChange", { from: "TRAVEL", to: st, data: d });
    }, [state, data, miles] as [string, unknown, number]);
    await h.page.waitForTimeout(350);
    return h.page.evaluate(() => (window as any).__three.freezeAt(120) as { calls: number });
  }

  // Death and arrival budget: 220 draw calls in all, and what each screen adds
  // to the caravan is held tight on its own.
  async function expectCalls(name: string, total: number, ownMax: number) {
    const without = await h.page.evaluate((n) => {
      const t = (window as any).__three;
      const mine = t.scene.getObjectByName(n);
      mine.visible = false;
      const calls = t.freezeAt(120).calls;
      mine.visible = true;
      return calls;
    }, name);
    expect(total - without).toBeLessThanOrEqual(ownMax);
    expect(total).toBeLessThanOrEqual(220);
  }

  // Screen box of a named object's `subject` mesh, in the 640x480 units the 2D
  // scenes lay out in (x runs past 0 and 640 where the window is wider).
  async function subjectBox(name: string): Promise<Box> {
    return h.page.evaluate((n) => {
      const t = (window as any).__three;
      const mesh = t.scene.getObjectByName(n).getObjectByName("subject");
      t.scene.updateMatrixWorld(true);
      t.camera.updateMatrixWorld(true);
      const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
      const v = new t.THREE.Vector3();
      const scale = innerHeight / 480;
      mesh.traverse((o: any) => {
        const pos = o.geometry?.attributes.position;
        for (let i = 0; pos && i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).project(t.camera);
          const x = 320 + (v.x * innerWidth) / 2 / scale, y = ((1 - v.y) / 2) * 480;
          box.left = Math.min(box.left, x); box.right = Math.max(box.right, x);
          box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
        }
      });
      return box;
    }, name);
  }

  async function atBothSizes(name: string, check: (box: Box, size: { width: number; height: number }) => void) {
    for (const size of [PHONE, DESK]) {
      await h.page.setViewportSize(size);
      await h.page.waitForTimeout(150);
      await h.page.evaluate(() => (window as any).__three.freezeAt(120));
      check(await subjectBox(name), size);
    }
  }

  // Every solid vertex of the caravan, part by part, in window pixels, in the
  // world as it is frozen now. A part is `out` when all of it lies beyond the
  // same edge of the frame: a box test alone cannot tell that near the lens.
  async function lookAtParts(): Promise<{ parts: Parts; subject: Box | null }> {
    return h.page.evaluate(() => {
      const t = (window as any).__three, v = new t.THREE.Vector3();
      t.scene.updateMatrixWorld(true);
      t.camera.updateMatrixWorld(true);
      const look = (root: any) => {
        const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity, out: false };
        const beyond = [true, true, true, true, true];
        const e = t.camera.projectionMatrix.elements;
        root.traverse((o: any) => {
          const pos = o.isMesh && o.name !== "ink" && !o.material.transparent && o.geometry.attributes.position;
          if (!pos) return;
          for (let p = o; p; p = p.parent) if (!p.visible) return;
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(t.camera.matrixWorldInverse);
            const depth = -v.z, x = v.x * e[0], y = v.y * e[5];
            [x < -depth, x > depth, y < -depth, y > depth, depth < 0.1].forEach((off, k) => { beyond[k] &&= off; });
            if (depth < 0.1) continue;
            const px = (x / depth + 1) / 2 * innerWidth, py = (1 - y / depth) / 2 * innerHeight;
            box.left = Math.min(box.left, px); box.right = Math.max(box.right, px);
            box.top = Math.min(box.top, py); box.bottom = Math.max(box.bottom, py);
          }
        });
        box.out = beyond.some(Boolean);
        return box;
      };
      const mark = t.scene.getObjectByName("gravemarker")?.getObjectByName("subject");
      return {
        parts: { wagon: look(t.wagon.group), team: look(t.team.group), "walker 0": look(t.walkers[0].group), "walker 1": look(t.walkers[1].group) },
        subject: mark ? look(mark) : null,
      };
    });
  }

  async function resizeTo(size: { width: number; height: number }) {
    await h.page.setViewportSize(size);
    await h.page.waitForFunction((a) => Math.abs((window as any).__three.camera.aspect - a) < 0.01, size.width / size.height, { polling: 50 });
  }

  // Stand the world at a mile and a distance, then open a screen there.
  async function openAt(preset: string, miles: number, d: number, opts = {}) {
    await h.page.evaluate(([n, m, at, o]) => {
      const t = (window as any).__three;
      t.setMiles(m); t.preset("travel"); t.freezeAt(at); t.preset(n, o); t.freezeAt(at);
    }, [preset, miles, d, opts] as [string, number, number, object]);
  }

  const overlap = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const within = (a: Box, size: { width: number; height: number }) =>
    a.left >= 0 && a.right <= size.width && a.top >= 0 && a.bottom <= size.height;
  // A box in the game's 640x480 units, as the centred 4:3 canvas shows it.
  const onScreen = (x: number, y: number, w: number, hgt: number, size: { width: number; height: number }): Box => {
    const f = Math.min(size.width / 640, size.height / 480), x0 = size.width / 2 - 320 * f, y0 = size.height / 2 - 240 * f;
    return { left: x0 + x * f, right: x0 + (x + w) * f, top: y0 + y * f, bottom: y0 + (y + hgt) * f };
  };
  const round = (b: Box) => [b.left, b.right, b.top, b.bottom].map(Math.round).join();
  // The trail sways, so where the wagon halts matters: these reach both sides.
  const HALTS = [0, 30, 60, 95, 120, 175, 260];

  // Visible edges of the window in game units.
  const edge = (s: { width: number; height: number }) => (s.width / (s.height / 480) - 640) / 2;

  it("knows every landmark type the game has", () => {
    expect([...new Set(LANDMARKS.map((l) => l.type))].sort()).toEqual(["destination", "fort", "natural", "settlement"]);
  });

  it.each(LANDMARKS.map((l) => [l.name, l] as const))(
    "%s stands between the title and the text panel, within budget",
    async (_name, lm) => {
      const { calls } = await enter("LANDMARK", lm, lm.mile_marker);
      expect(calls).toBeLessThanOrEqual(300);
      // The panel is at its tallest with the real descriptions: read its top.
      const panelTop = await h.page.evaluate(() => {
        const k = window.k as any;
        return Math.min(...k.get().filter((o: any) => o.width === 616 && o.height > 25).map((o: any) => o.pos.y));
      });
      expect(panelTop).toBeGreaterThan(270);
      await atBothSizes("landmark", (box, size) => {
        expect(box.top).toBeGreaterThanOrEqual(74); // under the title bar
        expect(box.bottom).toBeLessThanOrEqual(panelTop);
        expect(box.left).toBeGreaterThanOrEqual(-edge(size));
        expect(box.right).toBeLessThanOrEqual(640 + edge(size));
        // Big enough to be the subject.
        expect(box.right - box.left).toBeGreaterThan(180);
        expect(box.bottom - box.top).toBeGreaterThan(50);
      });
    },
    30000,
  );

  // Held upright, a phone shows the game's 4:3 box and not a pixel more at the
  // sides, so a landmark that runs past the box on a desktop was cut here. All of
  // it counts: buildings, hills, smoke, signs. Only the ground it stands on (cover,
  // streams, the land behind: the `dressing` mesh) runs on out of the frame.
  it.each(LANDMARKS.map((l) => [l.name, l] as const))("%s is whole in the frame, on a phone held upright and in every other window", async (_name, lm) => {
    await resizeTo(UPRIGHT);
    await enter("LANDMARK", lm, lm.mile_marker);
    const cut: string[] = [];
    for (const size of SHAPES) {
      await resizeTo(size);
      const box = await h.page.evaluate(() => {
        const t = (window as any).__three;
        t.freezeAt(120);
        t.camera.updateMatrixWorld(true);
        const v = new t.THREE.Vector3(), out = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity, behind: 0 };
        for (const mesh of t.scene.getObjectByName("landmark").children) {
          if (mesh.name === "dressing") continue;
          mesh.updateWorldMatrix(true, false);
          const pos = mesh.geometry.attributes.position;
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).project(t.camera);
            if (v.z < -1 || v.z > 1) out.behind++; // behind the lens, a point lands back inside the frame
            const x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight;
            out.left = Math.min(out.left, x); out.right = Math.max(out.right, x);
            out.top = Math.min(out.top, y); out.bottom = Math.max(out.bottom, y);
          }
        }
        return out;
      });
      if (!within(box, size)) cut.push(`${size.width}x${size.height}: ${round(box)}`);
      // Something was measured, and all of it in front of the lens.
      if (!(box.right - box.left > 20) || box.behind) cut.push(`${size.width}x${size.height}: nothing measured, or ${box.behind} points out of depth`);
    }
    expect(cut).toEqual([]);
  }, 30000);

  // An ox head used to hang in the corner of a phone held sideways.
  it.each(SHAPES.map((s) => [`${s.width}x${s.height}`, s] as const))(
    "hunting at %s: no part of the caravan is cut by the frame or under a control",
    async (_name, size) => {
      await enter("HUNTING", {}, 100);
      await resizeTo(size);
      const controls = [[8, 8, 624, 44], [60, 10, 520, 190], [530, 420, 102, 52]] // rounds and light, results, way out
        .map(([x, y, w, hgt]) => onScreen(x, y, w, hgt, size));
      const bad: string[] = [];
      for (const miles of [100, 950, 1550]) for (const d of HALTS) {
        await openAt("hunting", miles, d);
        for (const [name, p] of Object.entries((await lookAtParts()).parts)) {
          if (p.out || (within(p, size) && !controls.some((c) => overlap(p, c)))) continue;
          bad.push(`${name}, mile ${miles} at ${d}: ${round(p)}`);
        }
      }
      expect(bad).toEqual([]);
    }, 60000);

  it.each(SHAPES.map((s) => [`${s.width}x${s.height}`, s] as const))(
    "death at %s: the grave has nothing of the caravan behind it, and nothing is cut",
    async (_name, size) => {
      await enter("DEATH", BETH, 420);
      await resizeTo(size);
      const words = [[200, 30, 240, 40], [60, 342, 520, 124]].map(([x, y, w, hgt]) => onScreen(x, y, w, hgt, size));
      const bad: string[] = [];
      for (const miles of [420, 950, 1550]) for (const d of HALTS) for (const name of ["Beth", "Carl"]) { // a cross, a stone
        await openAt("death", miles, d, { name, date: "May 12, 1848", cause: "Cholera" });
        const { parts, subject } = await lookAtParts();
        for (const [part, p] of Object.entries(parts)) {
          const where = `${part}, ${name}, mile ${miles} at ${d}: ${round(p)}`;
          if (overlap(p, subject!)) bad.push(`${where} on the marker ${round(subject!)}`);
          if (!p.out && !within(p, size)) bad.push(`${where} cut by the frame`);
          if (words.some((w) => overlap(p, w))) bad.push(`${where} under the words`);
        }
      }
      expect(bad).toEqual([]);
    }, 180000); // 54 poses: a minute on a quick CI machine, 90 seconds and more on a slow one

  // The road is cut into the hills, and its near bank stood in front of the
  // walkers: chests in view, legs and skirt gone.
  it("travel: no bank hides a walker's legs, and the lens is never in the grass", async () => {
    // Where the lens stands is worked out for the game's 4:3 box, whatever the
    // window: one sweep of the trail answers for every shape that agrees here.
    const stands = [];
    for (const size of SHAPES) {
      await resizeTo(size);
      stands.push(await h.page.evaluate(() => {
        const t = (window as any).__three;
        t.setMiles(950); t.preset("travel"); t.freezeAt(185);
        return t.camera.position.toArray();
      }));
    }
    for (const at of stands) expect(at).toEqual(stands[0]);

    const hidden = await h.page.evaluate(() => {
      const t = (window as any).__three, out: string[] = [], { render } = t.renderer;
      t.renderer.render = () => {}; // positions are what is read here, not pixels
      for (const m of [100, 380, 500, 800, 950, 1250, 1550, 1720]) {
        t.setMiles(m);
        for (let d = 0; d < 300; d += 5) {
          t.freezeAt(d);
          const c = t.camera.position, cx = t.terrain.trailXAt(d);
          // Grass and brush grow 0.62 tall on that side: the lens stays out of them.
          const over = c.y - t.terrain.heightAt(c.x, d + c.z);
          if (over < 0.9) out.push(`lens ${over.toFixed(2)} off the ground, mile ${m} at ${d}`);
          t.walkers.forEach((w: any, i: number) => {
            const { x, z } = w.group.position, knee = t.terrain.heightAt(cx + x, d + z) + 0.45;
            for (let s = 0; s < 0.97; s += 0.02) {
              if (t.terrain.heightAt(c.x + (cx + x - c.x) * s, d + c.z + (z - c.z) * s) <= c.y + (knee - c.y) * s) continue;
              out.push(`walker ${i}, mile ${m} at ${d}`);
              break;
            }
          });
        }
      }
      t.renderer.render = render;
      return out;
    });
    expect(hidden).toEqual([]);
  }, 60000);

  it("the grave fills the clear middle of the death screen, carrying the name", async () => {
    for (const data of [BETH, { name: "Carl", cause: "snake_bite", date: "1848-07-02" }]) {
      const { calls } = await enter("DEATH", data, 420);
      await expectCalls("gravemarker", calls, 6);
      const cut = await h.page.evaluate(() => (window as any).__three.scene.getObjectByName("gravemarker").userData);
      expect(cut.name).toBe(data.name);
      expect(cut.date).toContain("1848");
      expect(cut.cause).toBe(data === BETH ? "Cholera" : "Snake Bite");
      await atBothSizes("gravemarker", (box) => {
        expect(box.top).toBeGreaterThanOrEqual(72); // under REST IN PEACE
        expect(box.bottom).toBeLessThanOrEqual(342); // above the epitaph
        expect(box.left).toBeGreaterThan(0);
        expect(box.right).toBeLessThan(640);
        expect(box.bottom - box.top).toBeGreaterThan(150);
      });
    }
  }, 30000);

  it("every tuft, flower and pebble on the grave sits on the ground under it", async () => {
    await enter("DEATH", BETH, 420);
    // The mound is half an ellipsoid 0.34 high; outside it the plot is flat.
    // Pebbles sit 0.03 above the ground, tufts 0.08, flowers 0.16, the posy 0.12.
    const lifts = await h.page.evaluate(() => {
      const grave = (window as any).__three.scene.getObjectByName("gravemarker");
      const out: number[] = [];
      grave.traverse((o: any) => {
        if (!o.isInstancedMesh) return;
        for (let i = 0; i < o.count; i++) {
          const [x, y, z] = o.instanceMatrix.array.slice(i * 16 + 12, i * 16 + 15);
          const rise = 0.34 * Math.sqrt(Math.max(0, 1 - (x / 2.5) ** 2 - ((z - 0.1) / 2.1) ** 2));
          out.push(y - rise);
        }
      });
      return out;
    });
    expect(lifts.length).toBeGreaterThan(400);
    expect(Math.max(...lifts)).toBeLessThan(0.17);
    expect(Math.min(...lifts)).toBeGreaterThan(0);
  }, 30000);

  it("Oregon City stands clear of the survivor and score panels", async () => {
    const { calls } = await enter("ARRIVAL", {}, 2000);
    await expectCalls("landmark", calls, 4);
    await atBothSizes("landmark", (box, size) => {
      expect(box.left).toBeGreaterThanOrEqual(300); // the panels end at x 300
      expect(box.right).toBeLessThanOrEqual(640 + edge(size));
      expect(box.top).toBeGreaterThanOrEqual(70); // under the title and subtitle
      expect(box.bottom).toBeLessThanOrEqual(420);
      expect(box.right - box.left).toBeGreaterThan(200);
    });
  }, 30000);

  // The drawn stone's name is the one text object reading exactly "Beth".
  const card = () => h.page.evaluate(() => {
    const k = window.k as any;
    const name = k.get().find((o: any) => o.text === "Beth");
    const cause = k.get("causeOfDeath")[0];
    return { name: name.hidden, cause: cause.hidden };
  });

  async function downloadTombstone() {
    await h.page.keyboard.press("d");
    const button = h.page.locator("#tombstone-overlay.active #tombstone-download");
    await button.waitFor({ timeout: 15000 });
    const download = h.page.waitForEvent("download", { timeout: 20000 });
    await button.click();
    const file = await readFile((await (await download).path())!);
    expect(file.subarray(1, 4).toString()).toBe("PNG");
    expect(file.length).toBeGreaterThan(5000);
    await h.page.click("#tombstone-close");
  }

  // The camp is mounted and unmounted every night of a run; what its fire made
  // has to go back to the GPU each time. The glow texture is shared and stays.
  it("the campfire frees its ground glow when the camp is taken down", async () => {
    // Sent as text: the imports belong to the page, and the test runner would
    // rewrite them if it saw them as code.
    const freed = await h.page.evaluate(`(async () => {
      const THREE = await import("three");
      const { createCampfire } = await import("/three/camp.mjs");
      const glowTexture = new THREE.Texture();
      const fire = createCampfire({ glowTexture });
      const glow = fire.group.children.find((o) => o.material && o.material.map === glowTexture);
      const out = { material: false, geometry: false, texture: false };
      glow.material.addEventListener("dispose", () => { out.material = true; });
      glow.geometry.addEventListener("dispose", () => { out.geometry = true; });
      glowTexture.addEventListener("dispose", () => { out.texture = true; });
      fire.dispose();
      return out;
    })()`);
    expect(freed).toEqual({ material: true, geometry: true, texture: false });
  });

  // First in this file to ask for the card, so neither script is on the page
  // yet. The scripts are held back long enough for a second press to land
  // while the first load is still in flight.
  it("a second press on Download Tombstone does not load the card's scripts again", async () => {
    const slow = /\/(tombstone\.js|html2canvas\.min\.js)$/;
    await h.page.route(slow, async (route) => {
      await new Promise((r) => setTimeout(r, 600));
      await route.continue();
    });
    await enter("DEATH", BETH, 420);
    await h.page.waitForTimeout(300);
    await h.page.keyboard.press("d");
    await h.page.waitForTimeout(100);
    await h.page.keyboard.press("d");
    await h.page.locator("#tombstone-overlay.active #tombstone-download").waitFor({ timeout: 15000 });
    const tags = await h.page.evaluate(() => ["/tombstone.js", "/html2canvas.min.js"]
      .map((src) => document.querySelectorAll(`script[src="${src}"]`).length));
    expect(tags).toEqual([1, 1]);
    await h.page.click("#tombstone-close");
    await h.page.unroute(slow);
  }, 45000);

  it("hides the drawn tombstone in 3D, and Download Tombstone gives an image", async () => {
    await enter("DEATH", BETH, 420);
    await h.page.waitForTimeout(300);
    expect(await card()).toEqual({ name: true, cause: true });
    await downloadTombstone();
  }, 45000);

  it("keeps the drawn tombstone and its download in 2D", async () => {
    await h.page.evaluate(() => (window as any).__three.downgrade());
    await h.goScene("death", BETH);
    expect(await card()).toEqual({ name: false, cause: false });
    await downloadTombstone();
    expect((await h.readStats()).pageErrors).toEqual([]);
  }, 45000);
});
