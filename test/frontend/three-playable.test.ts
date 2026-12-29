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
// Runs on the real GPU locally and in software on CI (see GPU_ARGS).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Route } from "playwright";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";
import * as riverFx from "./fixtures/river";
import * as landmarkFx from "./fixtures/landmark";
// @ts-expect-error browser module without types
import { seededRng, seedFrom } from "../../public/lib/draw.mjs";
// @ts-expect-error browser module without types
import { segmentForMiles } from "../../public/lib/segments.mjs";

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
    h = await startHarness({ args: GPU_ARGS });
    await h.page.setViewportSize(SMALL_3D_WINDOW);
    await h.page.goto(`${h.url}/?gfx=high`, { waitUntil: "domcontentloaded" });
    await h.page.waitForFunction(() => !!window.k && !!window.engine, { timeout: 15000 });
    await h.page.waitForFunction(() => (window as unknown as { __three?: { ready: boolean } }).__three?.ready === true, { timeout: 30000 });
    await h.seedEngine({ profession: "farmer", tone: "low" });
  }, 90000);

  afterAll(async () => { await h?.stop(); });

  // What real play does: the engine announces the state and main.js alone
  // switches the scene. Checking the scene name keeps that bridge honest.
  async function enter(scene: string, state: string, data: unknown) {
    await h.page.evaluate(([st, d]) => {
      window.engine.emit("stateChange", { from: "TRAVEL", to: st, data: d || {} });
    }, [state, data] as [string, unknown]);
    await h.page.waitForTimeout(600);
    expect(await h.page.evaluate(() => (window.k as unknown as { getSceneName(): string }).getSceneName())).toBe(scene);
  }

  // Swap an engine method for a recorder, click a point, return what was called.
  async function clickCalls(method: string, x: number, y: number) {
    await h.page.evaluate((m) => {
      const w = window as unknown as { __calls: unknown[][]; engine: Record<string, unknown> };
      w.__calls = [];
      w.engine[m] = (...a: unknown[]) => { w.__calls.push(a); };
    }, method);
    const p = await gamePoint(x, y);
    await h.page.mouse.click(p.x, p.y);
    await h.page.waitForTimeout(200);
    return h.page.evaluate((m) => {
      const w = window as unknown as { __calls: unknown[][]; engine: Record<string, unknown> };
      delete w.engine[m]; // back to the real method on the prototype
      return w.__calls;
    }, method);
  }

  // Logical 640x480 game coordinates → real page pixels. The canvas fills the
  // window and the game sits centred inside it at 4:3, with bars at the sides.
  async function gamePoint(x: number, y: number) {
    return h.page.evaluate(([lx, ly]) => {
      const r = document.querySelector("canvas:not(#three-canvas)")!.getBoundingClientRect();
      const f = Math.min(r.width / 640, r.height / 480);
      return { x: r.left + r.width / 2 + (lx - 320) * f, y: r.top + r.height / 2 + (ly - 240) * f };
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

  // One control per remaining screen, by real mouse. Coordinates are the centre
  // of the drawn button in the game's 640x480 frame.
  const CLICKS: Array<[scene: string, state: string, data: unknown, what: string, method: string, x: number, y: number, args: unknown[]]> = [
    ["travel", "TRAVEL", null, "Hunt", "startHunt", 54, 417, []],
    ["landmark", "LANDMARK", landmarkFx.fort, "Continue", "resolveLandmark", 567, 407, ["continue"]],
    ["hunting", "HUNTING", null, "Quick (5)", "submitHunt", 104, 167, [5]],
    ["death", "DEATH", WORLD[4][2], "tap to continue", "transition", 320, 450, ["TRAVEL"]],
    ["arrival", "ARRIVAL", null, "Read Newspaper", "generateNewspaper", 210, 445, []],
  ];
  for (const [scene, state, data, what, method, x, y, args] of CLICKS) {
    it(`${scene}: a real mouse click on ${what} reaches the game`, async () => {
      await enter(scene, state, data);
      expect(await clickCalls(method, x, y)).toEqual([args]);
    });
  }

  it("death: the cause stays on the stone, under the date, however long it is", async () => {
    // Centred text grew upward as it wrapped and printed over the name and date.
    const causes = ["cholera", "exhaustion after fording the swollen river in a late spring storm", "x ".repeat(200).trim()];
    for (const cause of causes) {
      await enter("death", "DEATH", { name: "Bartholomew", cause, date: "1848-07-12" });
      const box = await h.page.evaluate(() => {
        const [o] = (window.k as unknown as { get(tag: string): Array<{ pos: { y: number }; height: number; anchor: string; text: string }> }).get("causeOfDeath");
        return { top: o.pos.y, bottom: o.pos.y + o.height, anchor: o.anchor, text: o.text };
      });
      expect(box.anchor).toBe("top");
      expect(box.top).toBeGreaterThanOrEqual(252); // the date is centred on 245, 12 tall
      expect(box.bottom).toBeLessThanOrEqual(300); // foot of the stone
      expect(box.text).toMatch(/^Died of \w/);
    }
  });

  it("nothing the player came to see is behind a hill, and the river stays in its bed", async () => {
    // Both spots were broken: at this hunt a hill hid every animal, and this
    // river stood a metre above the ground the wagon was parked on.
    const s = await h.page.evaluate(() => {
      type V = { x: number; y: number; z: number };
      const t = (window as unknown as { __three: {
        setMiles(m: number): void; preset(n: string, o?: unknown): void; freezeAt(d: number): void; unfreeze(): void;
        camera: { position: V }; scene: { children: Array<{ position: V; isGroup?: boolean }> };
        terrain: { heightAt(x: number, z: number): number }; caravanY: number; river: { waterY: number } | null;
      } }).__three;
      // The second spot needs the camera's check of each single animal; the
      // first is cleared by the general camera raise alone.
      const hunts = [[0, 17.5], [800, 175]].map(([miles, d]) => {
        t.setMiles(miles); t.preset("travel"); t.freezeAt(d);
        const before = new Set(t.scene.children);
        t.preset("hunting"); t.freezeAt(d);
        const animals = t.scene.children.filter((o) => !before.has(o) && o.isGroup);
        const c = t.camera.position;
        const hidden = animals.filter((a) => {
          for (let f = 0; f < 0.9; f += 0.02) {
            const at = (k: "x" | "z") => c[k] + (a.position[k] - c[k]) * f;
            if (t.terrain.heightAt(at("x"), d + at("z")) > c.y + (a.position.y + 1 - c.y) * f) return true;
          }
          return false;
        }).length;
        return { animals: animals.length, hidden };
      });
      t.setMiles(0); t.preset("travel"); t.freezeAt(22);
      t.preset("river", { widthFt: 900, fordDifficulty: 3 }); t.freezeAt(22);
      const wide = { water: t.river!.waterY, wagon: t.caravanY };
      t.preset("river", { widthFt: 60, fordDifficulty: 1 }); // straight on to the next river
      const narrow = t.river!.waterY;
      t.preset("travel"); t.unfreeze();
      return { hunts, wide, narrow };
    });
    expect(s.hunts).toEqual([{ animals: 4, hidden: 0 }, { animals: 4, hidden: 0 }]);
    expect(s.wide.water).toBeLessThan(s.wide.wagon);
    expect(s.narrow).not.toBe(s.wide.water); // the second river really replaced the first
  });

  it("losing the graphics context stands 3D down, and getting it back resumes", async () => {
    await enter("travel", "TRAVEL", null);
    type W = { __three: Three; __lose: { loseContext(): void; restoreContext(): void } };
    const look = () => h.page.evaluate(() => {
      const t = (window as unknown as W).__three;
      return { active: t.active, scroll: t.scrollZ, display: document.getElementById("three-canvas")!.style.display };
    });
    await h.page.evaluate(() => {
      const w = window as unknown as W;
      w.__lose = (w.__three.renderer.getContext() as unknown as { getExtension(n: string): W["__lose"] }).getExtension("WEBGL_lose_context");
      w.__lose.loseContext();
    });
    await h.page.waitForTimeout(300);
    const lost = await look();
    await h.page.waitForTimeout(500);
    expect(lost).toMatchObject({ active: false, display: "none" });
    expect((await look()).scroll).toBe(lost.scroll); // no hidden wagon rolling on
    await h.page.evaluate(() => (window as unknown as W).__lose.restoreContext());
    await h.page.waitForFunction(() => (window as unknown as W).__three.active, null, { timeout: 10000 });
    await h.page.waitForTimeout(1500);
    const back = await look();
    expect(back.display).toBe("block");
    expect(back.scroll).toBeLessThan(lost.scroll);
    expect((await h.readStats()).pageErrors).toEqual([]);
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
    expect(await scroll()).toBeLessThan(a); // rolling: forward is -Z
    await h.page.keyboard.press("p");
    await h.page.waitForTimeout(200);
    const b = await scroll();
    await h.page.waitForTimeout(500);
    expect(await scroll()).toBe(b); // halted while paused
    await h.page.keyboard.press("p");
    await h.page.waitForTimeout(500);
    expect(await scroll()).toBeLessThan(b);
  });

  // The party once faced one way while the ground carried it the other, so
  // everyone walked backwards.
  it("travel: the party moves the way it faces, and the wheels roll that way", async () => {
    await enter("travel", "TRAVEL", null);
    const look = () => h.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const t = (window as any).__three;
      const at = (o: unknown, v = [0, 0, 0]) => (o as any).localToWorld(new t.THREE.Vector3(...v));
      const ground = t.terrain.group.children.map((c: any) => [c.uuid, at(c).z]);
      const facing = t.walkers.map((w: any) => at(w.group, [0, 0, -1]).z - at(w.group).z);
      return { ground: Object.fromEntries(ground) as Record<string, number>, facing: facing as number[], wheel: t.wagon.group.getObjectByName("wheel_rl").rotation.z as number };
    });
    const a = await look();
    await h.page.waitForTimeout(600);
    const b = await look();
    const slid = Object.keys(a.ground).map((id) => b.ground[id] - a.ground[id]).sort((x, y) => x - y)[Math.floor(Object.keys(a.ground).length / 2)];
    expect(slid).toBeGreaterThan(0.2); // the ground slides to +Z...
    for (const f of a.facing) expect(f).toBeLessThan(-0.9); // ...and they face -Z
    // The wagon's front is its local -X. Turning by +z takes the top of a wheel there.
    expect(b.wheel - a.wheel).toBeGreaterThan(0.2);
  });

  it("travel: 3D that finishes loading while the player is paused does not start the wagon", async () => {
    await enter("travel", "TRAVEL", null);
    await h.page.keyboard.press("p");
    await h.page.waitForTimeout(200);
    // A freshly built world starts with the wagon rolling and never heard the pause;
    // then comes the same call it makes for the screen already open.
    await h.page.evaluate(() => { (window as unknown as { __three: { setMoving(m: boolean): void } }).__three.setMoving(true); for (const fn of window.engine.listeners.stateChange.slice(-1)) fn({ to: "TRAVEL" }); });
    const scroll = () => h.page.evaluate(() => (window as unknown as { __three: Three }).__three.scrollZ);
    const a = await scroll();
    await h.page.waitForTimeout(400);
    expect(await scroll()).toBe(a);
    await h.page.keyboard.press("p");
  });

  it("travel: drawn rain already falling is cleared when 3D starts on that screen", async () => {
    // A mile whose seeded roll gives moving weather, found with the game's own modules.
    let miles = 0;
    for (let m = 1; m < 1764 && !miles; m++) {
      const s = segmentForMiles(m);
      if (s.weatherBias.kind !== "none" && seededRng(seedFrom(m, s.index))() < s.weatherBias.intensity) miles = m;
    }
    expect(miles).toBeGreaterThan(0);
    await h.page.evaluate(() => (window as unknown as { __three: { hide(): void } }).__three.hide());
    await h.seedEngine({ profession: "farmer", tone: "low", signedStateOverrides: { position: { miles_traveled: miles } } });
    await h.page.evaluate(() => (window.k as unknown as { go(s: string): void }).go("travel"));
    const particles = () => h.page.evaluate(() =>
      (window.k as unknown as { get(t: string): Array<{ z: number; hidden: boolean }> }).get("*").filter((o) => o.z === 40 && !o.hidden).length);
    await h.page.waitForTimeout(1200);
    expect(await particles()).toBeGreaterThan(3);
    await h.page.evaluate(() => (window as unknown as { __three: { show(): void } }).__three.show());
    await h.page.waitForTimeout(300);
    expect(await particles()).toBe(0);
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

    // A dead renderer does no more work: nothing mounted, no mood change.
    const work = () => h.page.evaluate(() => {
      const t = (window as unknown as { __three: { scene: { children: unknown[] }; segment: { miles: number } } }).__three;
      return { mounted: t.scene.children.length, miles: t.segment.miles };
    });
    const idle = await work();
    await h.page.evaluate(() => {
      (window.engine as unknown as { signedState: { state: { position: { miles_traveled: number } } } }).signedState.state.position.miles_traveled = 1200;
      window.engine.emit("daysAdvanced", { summaries: [], days: 1 });
    });
    await enter("landmark", "LANDMARK", landmarkFx.fort);
    expect(await work()).toEqual(idle);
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
  const args = { blockServiceWorkers: true, args: GPU_ARGS };
  const errorsOf = (h: Harness) => h.page.evaluate(() => ((window as unknown as { __ERRORS?: unknown[] }).__ERRORS || []).map(String));

  async function boot(h: Harness) {
    await h.page.setViewportSize(SMALL_3D_WINDOW);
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

  it("rejects a wagon with an empty body, and keeps every material of a good one", async () => {
    const h = await startHarness(args);
    try {
      await h.page.route("**/assets/models/**", (r) => r.abort());
      await boot(h);
      const s = await h.page.evaluate(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { THREE, wagon } = (window as any).__three;
        const build = (withBody: boolean) => {
          const root = new THREE.Group();
          const body = new THREE.Group(); body.name = "body"; root.add(body);
          const box = new THREE.BoxGeometry(1, 1, 1);
          if (withBody) body.add(new THREE.Mesh(box, [new THREE.MeshBasicMaterial({ color: 0xff0000 }), new THREE.MeshBasicMaterial({ color: 0x0000ff })]));
          for (const n of ["rl", "rr", "fl", "fr"]) { const w = new THREE.Mesh(box, new THREE.MeshBasicMaterial()); w.name = "wheel_" + n; root.add(w); }
          return { root, body };
        };
        let refused = "";
        try { wagon.adoptModel(build(false).root); } catch (e) { refused = String(e); }
        const afterBad = wagon.model;
        const good = build(true);
        wagon.adoptModel(good.root);
        return { refused, afterBad, model: wagon.model, colors: good.body.children[0].material.map((m: { color: { getHex(): number } }) => m.color.getHex()) };
      });
      expect(s.refused).toContain("empty `body`");
      expect(s.afterBad).toBe("procedural");
      expect(s.model).toBe("glb");
      expect(s.colors).toEqual([0xff0000, 0x0000ff]);
    } finally { await h.stop(); }
  }, 90000);

  for (const [how, route] of [
    ["is blocked", (r: Route) => r.abort()],
    ["comes back as a web page", (r: Route) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>home</title>" })],
  ] as Array<[string, (r: Route) => Promise<void>]>) it(`keeps the built-in wagon, with no errors, when the file ${how}`, async () => {
    const h = await startHarness(args);
    try {
      await h.page.route("**/assets/models/**", route);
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
