// 3D mode has to be PLAYABLE, not just pretty: the 3D world draws behind, and
// every control the player needs stays visible and takes the click. Before
// this suite the 3D canvas sat on top of the game canvas and swallowed the
// pointer, so a player in 3D reached the first river and could not cross it.
//
// The normal ?test=1 harness never starts 3D, so this suite re-navigates with
// ?gfx=high (same approach as three-adapter.test.ts) and first PROVES the 3D
// world is really drawing — otherwise every "controls work" check below would
// pass trivially in a silent 2D fallback.
//
// Set OT_GPU=1 to run on the machine's real GPU; the default is the headless
// software renderer, which is what CI has.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness } from "./harness";
import * as riverFx from "./fixtures/river";
import * as landmarkFx from "./fixtures/landmark";

type Three = {
  ready: boolean;
  active: boolean;
  scrollZ: number;
  downgrade(): void;
  renderOnce(): unknown;
  renderer: { info: { render: { triangles: number } }; getContext(): { isContextLost(): boolean } };
};
const three = () => (window as unknown as { __three: Three }).__three;

const WORLD: Array<[scene: string, state: string, data: unknown]> = [
  ["travel", "TRAVEL", null],
  ["river", "RIVER", riverFx.happy],
  ["landmark", "LANDMARK", landmarkFx.fort],
  ["hunting", "HUNTING", null],
  ["death", "DEATH", { name: "Beth", cause: "cholera", date: "1848-05-12" }],
  ["arrival", "ARRIVAL", null],
];

describe("3D mode is playable", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness(process.env.OT_GPU ? { args: ["--enable-gpu", "--use-angle=gl", "--ignore-gpu-blocklist"] } : {});
    await h.page.goto(`${h.url}/?gfx=high`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => !!window.k && !!window.engine, { timeout: 15000 });
    await h.page.waitForFunction(() => (window as unknown as { __three?: { ready: boolean } }).__three?.ready === true, { timeout: 30000 });
    await h.seedEngine({ profession: "farmer", tone: "low" });
  }, 90000);

  afterAll(async () => { await h?.stop(); });

  // What real play does: the engine announces the state, main.js switches scene.
  async function enter(scene: string, state: string, data: unknown) {
    await h.page.evaluate(([s, st, d]) => {
      window.engine.emit("stateChange", { from: "TRAVEL", to: st, data: d || {} });
      (window.k as unknown as { go(n: string, d?: unknown): void }).go(s as string, d);
    }, [scene, state, data] as [string, string, unknown]);
    await h.page.waitForTimeout(600);
  }

  // Logical 640x480 game coordinates → real page pixels on the game canvas.
  async function gamePoint(x: number, y: number) {
    return h.page.evaluate(([lx, ly]) => {
      const r = document.querySelector("canvas:not(#three-canvas)")!.getBoundingClientRect();
      return { x: r.left + (lx / 640) * r.width, y: r.top + (ly / 480) * r.height };
    }, [x, y]);
  }

  // Record river choices instead of calling the story service.
  async function spyRiver() {
    await h.page.evaluate(() => {
      const w = window as unknown as { __riverChoices: string[]; engine: { resolveRiver(c: string): void } };
      w.__riverChoices = [];
      w.engine.resolveRiver = (c: string) => { w.__riverChoices.push(c); };
    });
  }
  const riverChoices = () => h.page.evaluate(() => (window as unknown as { __riverChoices: string[] }).__riverChoices);

  it("the 3D world is really drawing (not a silent 2D fallback)", async () => {
    await enter("travel", "TRAVEL", null);
    const s = await h.page.evaluate(() => {
      const t = (window as unknown as { __three: Three }).__three;
      t.renderOnce();
      return {
        active: t.active,
        triangles: t.renderer.info.render.triangles,
        lost: t.renderer.getContext().isContextLost(),
        display: getComputedStyle(document.getElementById("three-canvas")!).display,
      };
    });
    expect(s.active).toBe(true);
    expect(s.lost).toBe(false);
    expect(s.display).toBe("block");
    expect(s.triangles).toBeGreaterThan(1000);
  });

  for (const [scene, state, data] of WORLD) {
    it(`${scene}: game canvas is on top, 3D ignores the pointer, 2D scenery steps aside`, async () => {
      await enter(scene, state, data);
      const s = await h.page.evaluate(() => {
        const top = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        const tc = document.getElementById("three-canvas")!;
        const objs = (window.k as unknown as { get(t: string): Array<{ hidden: boolean }> }).get("*");
        return {
          top: top?.tagName + "#" + (top?.id || ""),
          pointer: getComputedStyle(tc).pointerEvents,
          active: (window as unknown as { __three: Three }).__three.active,
          hidden: objs.filter((o) => o.hidden).length,
          shown: objs.filter((o) => !o.hidden).length,
        };
      });
      expect(s.active).toBe(true);
      expect(s.top).not.toContain("three-canvas");
      expect(s.top.startsWith("CANVAS")).toBe(true);
      expect(s.pointer).toBe("none");
      expect(s.hidden).toBeGreaterThan(0); // the drawn backdrop is out of the way
      expect(s.shown).toBeGreaterThan(0);  // the controls and text are still there
      const stats = await h.readStats();
      expect(stats.pageErrors).toEqual([]);
      expect(stats.kaplayErrors).toEqual([]);
    });
  }

  it("river: a real mouse click on Ford reaches the game", async () => {
    await enter("river", "RIVER", riverFx.happy);
    await spyRiver();
    const p = await gamePoint(130, 436); // centre of the first choice button
    await h.page.mouse.click(p.x, p.y);
    await h.page.waitForTimeout(200);
    expect(await riverChoices()).toEqual(["ford"]);
  });

  it("river: the keyboard choice still works in 3D", async () => {
    await enter("river", "RIVER", riverFx.happy);
    await spyRiver();
    await h.page.keyboard.press("2");
    await h.page.waitForTimeout(200);
    expect(await riverChoices()).toEqual(["caulk"]);
  });

  it("story pop-ups and the loading notice still sit above both canvases", async () => {
    const z = await h.page.evaluate(() => {
      const zi = (sel: string) => Number(getComputedStyle(document.querySelector(sel)!).zIndex) || 0;
      return { game: zi("canvas:not(#three-canvas)"), three: zi("#three-canvas"), overlay: zi("#html-overlay"), loading: zi("#ai-loading") };
    });
    expect(z.loading).toBeGreaterThan(z.game);
    expect(z.game).toBeGreaterThan(z.three);
    expect(z.overlay).toBeGreaterThan(z.game);
  });

  it("travel: pausing stops the 3D wagon, resuming starts it again", async () => {
    await enter("travel", "TRAVEL", null);
    const scroll = () => h.page.evaluate(() => (window as unknown as { __three: Three }).__three.scrollZ);
    const a = await scroll();
    await h.page.waitForTimeout(500);
    expect(await scroll()).toBeGreaterThan(a); // rolling
    await h.page.keyboard.press("p");
    await h.page.waitForTimeout(200);
    const b = await scroll();
    await h.page.waitForTimeout(500);
    expect(await scroll()).toBe(b); // halted while paused
    await h.page.keyboard.press("p");
    await h.page.waitForTimeout(500);
    expect(await scroll()).toBeGreaterThan(b);
  });

  // LAST: this kills the 3D layer for the rest of the page load.
  it("after 3D gives up, the drawn scenery returns and a later screen does not revive it", async () => {
    await enter("river", "RIVER", riverFx.happy);
    const before = await h.page.evaluate(() =>
      (window.k as unknown as { get(t: string): Array<{ hidden: boolean }> }).get("*").filter((o) => o.hidden).length);
    expect(before).toBeGreaterThan(0);
    await h.page.evaluate(() => (window as unknown as { __three: Three }).__three.downgrade());
    await h.page.waitForTimeout(300);
    const after = await h.page.evaluate(() => ({
      hidden: (window.k as unknown as { get(t: string): Array<{ hidden: boolean }> }).get("*").filter((o) => o.hidden).length,
      active: (window as unknown as { __three: Three }).__three.active,
      display: document.getElementById("three-canvas")!.style.display,
    }));
    expect(after.active).toBe(false);
    expect(after.display).toBe("none");
    expect(await h.page.evaluate(() => document.body.classList.contains("three-on"))).toBe(false);
    expect(after.hidden).toBeLessThan(before); // 2D riverbank is back

    await enter("landmark", "LANDMARK", landmarkFx.fort);
    const later = await h.page.evaluate(() => ({
      active: (window as unknown as { __three: Three }).__three.active,
      display: document.getElementById("three-canvas")!.style.display,
    }));
    expect(later.active).toBe(false);
    expect(later.display).toBe("none");
  });
});

// The authored wagon is an upgrade, never a dependency: with the file there it
// swaps in; with the file blocked the built-in wagon stays and 3D carries on
// without a single error.
describe("3D hero wagon model", () => {
  const args = { blockServiceWorkers: true, ...(process.env.OT_GPU ? { args: ["--enable-gpu", "--use-angle=gl", "--ignore-gpu-blocklist"] } : {}) };
  const errorsOf = (h: Harness) => h.page.evaluate(() => ((window as unknown as { __ERRORS?: unknown[] }).__ERRORS || []).map(String));

  async function boot(h: Harness) {
    await h.page.goto(`${h.url}/?gfx=high`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => !!window.k && !!window.engine, { timeout: 15000 });
    await h.page.waitForFunction(() => (window as unknown as { __three?: { ready: boolean } }).__three?.ready === true, { timeout: 30000 });
    await h.seedEngine({ profession: "farmer", tone: "low" });
    await h.page.evaluate(() => {
      window.engine.emit("stateChange", { from: "TRAVEL", to: "TRAVEL", data: {} });
      (window.k as unknown as { go(n: string): void }).go("travel");
    });
  }

  it("swaps in when the file loads, and its wheels turn with distance", async () => {
    const h = await startHarness(args);
    try {
      await boot(h);
      await h.page.waitForFunction(() => (window as unknown as { __three: { wagonModel: string } }).__three.wagonModel === "glb", { timeout: 20000 });
      const turn = () => h.page.evaluate(() => {
        const t = (window as unknown as { __three: { wagon: { group: { getObjectByName(n: string): { rotation: { z: number } } } } } }).__three;
        return t.wagon.group.getObjectByName("wheel_rl").rotation.z;
      });
      const a = await turn();
      await h.page.waitForTimeout(500);
      expect(await turn()).not.toBe(a);
      expect(await errorsOf(h)).toEqual([]);
      expect((await h.readStats()).pageErrors).toEqual([]);
    } finally { await h.stop(); }
  }, 90000);

  it("keeps the built-in wagon, with no errors, when the file is blocked", async () => {
    const h = await startHarness(args);
    try {
      await h.page.route("**/assets/models/**", (r) => r.abort());
      await boot(h);
      await h.page.waitForTimeout(1500);
      const s = await h.page.evaluate(() => {
        const t = (window as unknown as { __three: { wagonModel: string; active: boolean } }).__three;
        return { model: t.wagonModel, active: t.active };
      });
      expect(s.model).toBe("procedural");
      expect(s.active).toBe(true);
      expect(await errorsOf(h)).toEqual([]);
      expect((await h.readStats()).pageErrors).toEqual([]);
    } finally { await h.stop(); }
  }, 90000);
});
