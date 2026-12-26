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
const BETH = { name: "Beth", cause: "cholera", date: "1848-05-12" };

type Box = { left: number; right: number; top: number; bottom: number };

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
