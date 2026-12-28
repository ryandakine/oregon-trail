// 3D is the default and 2D the hidden backup. These pin what a player actually
// gets: 3D with no query string, the low tier on a phone, and, on a machine that
// cannot keep up, a step down and then 2D in the middle of a run with nothing
// lost. None of it may reload the page.
//
// Each case opens its own context (empty storage). The frame-rate ladder is
// driven by feeding it frame times; nothing here really slows the machine.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { BrowserContextOptions, Page } from "playwright";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";

type Three = {
  ready: boolean; active: boolean; tier: string; composer: unknown;
  renderer: { getPixelRatio(): number; getContext(): { getExtension(n: string): { loseContext(): void; restoreContext(): void } } };
  sun: { shadow: { mapSize: { x: number } } };
  sampleFrame(dt: number): void; preset(n: string): void; setTier(t: string): void;
};
type W = { __three?: Three; __stayed?: boolean; __ERRORS: Array<{ msg: string }> };

const KEY = "ot_3d_fallback";
const DAY = 24 * 60 * 60 * 1000;

describe("3D by default, 2D as the backup", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness({ args: GPU_ARGS, blockServiceWorkers: true });
  }, 60000);

  afterAll(async () => { await h?.stop(); });

  async function open(query: string, opts: { context?: BrowserContextOptions; fallbackAge?: number; blockBoot?: boolean } = {}) {
    const context = await h.page.context().browser()!.newContext({
      viewport: SMALL_3D_WINDOW, serviceWorkers: "block", ...opts.context,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    const paintings: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => { if (r.url().includes("/assets/overland/")) paintings.push(r.url()); });
    // The same verdict on CI (software drawing, few cores) as on a real desktop.
    await page.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: object) {
        return get.call(this, type, attrs && { ...attrs, failIfMajorPerformanceCaveat: false });
      } as typeof get;
      Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 8 });
      Object.defineProperty(navigator, "deviceMemory", { get: () => 8 });
    });
    if (opts.fallbackAge !== undefined) {
      await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [KEY, String(Date.now() - opts.fallbackAge)]);
    }
    if (opts.blockBoot) await page.route("**/three/bootstrap.mjs", (r) => r.abort());
    await page.goto(`${h.url}/${query}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => (window as unknown as { k?: { getSceneName?(): string } }).k?.getSceneName?.() === "title", null, { timeout: 60000 });
    return { page, context, errors, paintings };
  }

  const threeReady = (page: Page) =>
    page.waitForFunction(() => (window as unknown as W).__three?.ready === true, null, { timeout: 60000 });
  const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k), KEY);

  async function travel(page: Page) {
    await page.evaluate(() => {
      const e = window.engine as unknown as Record<string, unknown> & { transition(s: string): void };
      e.queueAdvance = () => {};
      e.signedState = { signature: "t", state: {
        party: { members: [{ name: "Mae", health: 100, alive: true }] },
        supplies: { food: 340, oxen: 6, money: 7000 },
        settings: { pace: "steady", rations: "filling", tone_tier: "low" },
        position: { miles_traveled: 130, date: "1848-05-18" },
        simulation: {}, deaths: [],
      } };
      e.transition("TRAVEL");
    });
    await page.waitForFunction(() => (window as unknown as { k: { getSceneName(): string } }).k.getSceneName() === "travel");
    await page.waitForTimeout(800);
  }

  const look = (page: Page) => page.evaluate(() => {
    const t = (window as unknown as W).__three!;
    return { tier: t.tier, ratio: t.renderer.getPixelRatio(), composer: !!t.composer, shadow: t.sun.shadow.mapSize.x };
  });
  const LOW = { tier: "low", ratio: 1, composer: false, shadow: 1024 };

  const hidden = (page: Page) => page.evaluate(() =>
    (window as unknown as { k: { get(t: string): Array<{ hidden: boolean }> } }).k.get("*").filter((o) => o.hidden).length);

  // Feed bad frames (about 12 fps) until the ladder takes one step.
  const slowUntilStep = (page: Page) => page.evaluate(() => {
    const t = (window as unknown as W).__three!;
    const from = t.tier;
    let n = 0;
    while (t.tier === from && t.active && n < 2000) { t.sampleFrame(0.08); n++; }
    return n;
  });

  it("no query string on a desktop starts 3D on the high tier and downloads no painting", async () => {
    const s = await open("");
    try {
      await threeReady(s.page);
      expect((await look(s.page)).tier).toBe("high");
      expect((await look(s.page)).composer).toBe(true);
      await travel(s.page);
      expect(await s.page.evaluate(() => (window as unknown as W).__three!.active)).toBe(true);
      expect(await s.page.$("#painted-trail")).toBeNull();
      expect(s.paintings).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 120000);

  it("a touch-only page starts 3D on the low tier from the first frame", async () => {
    const s = await open("", { context: { viewport: { width: 915, height: 412 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } });
    try {
      await threeReady(s.page);
      expect(await look(s.page)).toEqual(LOW);
      await travel(s.page);
      expect(await s.page.evaluate(() => (window as unknown as W).__three!.active)).toBe(true);
      expect(s.paintings).toEqual([]);
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 120000);

  it("?gfx=off is 2D with the painted backdrop", async () => {
    const s = await open("?gfx=off");
    try {
      await travel(s.page);
      await s.page.waitForSelector("#painted-trail", { state: "attached", timeout: 30000 });
      expect(await s.page.evaluate(() => !!(window as unknown as W).__three)).toBe(false);
      expect(s.paintings.length).toBeGreaterThan(0);
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 120000);

  it("a slow machine steps high → low → 2D in place, keeping the run", async () => {
    const s = await open("");
    try {
      await threeReady(s.page);
      await travel(s.page);
      const run = () => s.page.evaluate(() => JSON.stringify([
        (window.engine as unknown as { signedState: unknown }).signedState,
        (window.engine as unknown as { state: string }).state,
        (window as unknown as W).__stayed,
      ]));
      await s.page.evaluate(() => { (window as unknown as W).__stayed = true; });
      const before = await run();

      await slowUntilStep(s.page);
      expect(await look(s.page)).toEqual(LOW);
      expect(await s.page.evaluate(() => (window as unknown as W).__three!.active)).toBe(true);
      expect(await stored(s.page)).toBeNull(); // the low tier is not a fallback
      const drawnAway = await hidden(s.page);
      expect(drawnAway).toBeGreaterThan(0);

      // The low tier is measured afresh: warm-up, then three whole windows.
      expect(await slowUntilStep(s.page)).toBeGreaterThan(100);
      await s.page.waitForTimeout(500);
      const gone = await s.page.evaluate(() => ({
        active: (window as unknown as W).__three!.active,
        display: document.getElementById("three-canvas")!.style.display,
        bodyOn: document.body.classList.contains("three-on"),
      }));
      expect(gone).toEqual({ active: false, display: "none", bodyOn: false });
      expect(await hidden(s.page)).toBeLessThan(drawnAway); // drawn scenery is back
      expect(Number(await stored(s.page))).toBeGreaterThan(Date.now() - 60000);
      expect(await run()).toBe(before);

      // The next time the travel screen is entered it is the painted one.
      await s.page.evaluate(() => (window as unknown as { k: { go(n: string): void } }).k.go("travel"));
      await s.page.waitForSelector("#painted-trail", { state: "attached", timeout: 30000 });
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 150000);

  it("the ladder ignores a hitch and a screen change, but not a machine under 10 fps", async () => {
    const s = await open("");
    try {
      await threeReady(s.page);
      await travel(s.page);
      const r = await s.page.evaluate(() => {
        const t = (window as unknown as W).__three!;
        // Warm-up after the screen change, then isolated long frames.
        t.preset("travel");
        for (let i = 0; i < 30; i++) t.sampleFrame(0.5);
        for (let i = 0; i < 40; i++) { t.sampleFrame(0.5); t.sampleFrame(1 / 60); }
        const afterHitches = t.tier;
        for (let i = 0; i < 300; i++) t.sampleFrame(0.2); // 5 fps, every frame long
        return { afterHitches, afterCrawl: t.tier };
      });
      expect(r).toEqual({ afterHitches: "high", afterCrawl: "low" });
    } finally { await s.context.close(); }
  }, 120000);

  it("a machine under 1 fps still steps down, and a step down in the middle of a hunt drops the animals' shadow pass", async () => {
    const s = await open("");
    try {
      await threeReady(s.page);
      // The budget is for the authored models; the built-in stand-ins that cover
      // until they arrive draw more pieces (about 230 with the stand-in oxen).
      await s.page.waitForFunction(() => {
        const t = (window as unknown as W).__three as unknown as { wagonModel: string; teamModel: string; walkerModels: string[]; gameModels: Record<string, string> };
        return [t.wagonModel, t.teamModel, ...t.walkerModels, ...Object.values(t.gameModels)].every((m) => m === "glb");
      }, null, { timeout: 60000 });
      await travel(s.page);
      const r = await s.page.evaluate(() => {
        const t = (window as unknown as W).__three! as Three & { freezeAt(d: number): { calls: number } };
        t.preset("hunting");
        const high = t.freezeAt(100).calls;
        // Warm-up, then nothing but frames of a second and a half.
        for (let i = 0; i < 30; i++) t.sampleFrame(1.5);
        let n = 0;
        while (t.tier === "high" && n < 60) { t.sampleFrame(1.5); n++; }
        return { tier: t.tier, high, low: t.freezeAt(100).calls };
      });
      expect(r.tier).toBe("low");
      // The hunting budget on the low tier.
      expect(r.low).toBeLessThanOrEqual(220);
      expect(r.low).toBeLessThan(r.high);
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 120000);

  it("a fresh stored fallback gives 2D, an expired one gives 3D, and ?gfx=high clears it", async () => {
    const fresh = await open("", { fallbackAge: DAY });
    try {
      await travel(fresh.page);
      await fresh.page.waitForSelector("#painted-trail", { state: "attached", timeout: 30000 });
      expect(await fresh.page.evaluate(() => !!(window as unknown as W).__three)).toBe(false);
    } finally { await fresh.context.close(); }

    const old = await open("", { fallbackAge: 8 * DAY });
    try { await threeReady(old.page); } finally { await old.context.close(); }

    const forced = await open("?gfx=high", { fallbackAge: DAY });
    try {
      await threeReady(forced.page);
      expect(await stored(forced.page)).toBeNull();
    } finally { await forced.context.close(); }
  }, 180000);

  it("a 3D bundle that fails to load leaves a working 2D game and stores nothing", async () => {
    const s = await open("", { blockBoot: true });
    try {
      await s.page.waitForFunction(() => (window as unknown as W).__ERRORS.some((e) => e.msg.startsWith("3d-init-failed")));
      await travel(s.page);
      await s.page.waitForSelector("#painted-trail", { state: "attached", timeout: 30000 });
      expect(await s.page.$("#three-canvas")).toBeNull();
      expect(await stored(s.page)).toBeNull();
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 120000);

  it("a graphics context that stays lost for 5 s ends 3D for this page only", async () => {
    const s = await open("");
    try {
      await threeReady(s.page);
      await travel(s.page);
      await s.page.evaluate(() => {
        const w = window as unknown as W & { __lose: { loseContext(): void; restoreContext(): void } };
        w.__lose = w.__three!.renderer.getContext().getExtension("WEBGL_lose_context");
        w.__lose.loseContext();
      });
      await s.page.waitForTimeout(6000);
      await s.page.evaluate(() => (window as unknown as { __lose: { restoreContext(): void } }).__lose.restoreContext());
      await s.page.waitForTimeout(1000);
      expect(await s.page.evaluate(() => (window as unknown as W).__three!.active)).toBe(false);
      expect(await stored(s.page)).toBeNull();
      expect(await s.page.evaluate(() => (window as unknown as { __renderMode: { willDraw3D(): boolean } }).__renderMode.willDraw3D())).toBe(false);
      expect(s.errors).toEqual([]);
    } finally { await s.context.close(); }
  }, 120000);
});
