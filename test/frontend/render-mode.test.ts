// Which renderer a page load gets. 3D is the default; 2D is the backup for
// machines that cannot run it, so every branch that can send a player to 2D is
// pinned here. The frontend suite is Playwright-only, so the helpers in
// public/render-mode.mjs are exercised via the window.__renderMode hook.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness } from "./harness";

type Args = { hasTest: boolean; gfx?: string | null; fallbackAt?: string | null; now?: number; webgl2?: boolean };
type Decision = { use3D: boolean; forcedTier: string | null; clearFallback: boolean; reason: string; tier?: string };

declare global {
  interface Window {
    __renderMode: {
      FALLBACK_KEY: string;
      FALLBACK_MS: number;
      decideRender(args: Record<string, unknown>): Decision;
      autoTier(facts: Record<string, unknown>): string;
      canWebGL2(): boolean;
      readPlan(): Decision;
      renderPlan(): Decision;
      noteFallback(o?: { store: boolean }): void;
      willDraw3D(): boolean;
    };
  }
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const stored = (daysAgo: number) => String(NOW - daysAgo * DAY);

describe("render-mode decision", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
    await h.waitForReady();
  }, 30000);

  afterAll(async () => { await h?.stop(); });

  const decide = (args: Args): Promise<Decision & { probed: boolean }> =>
    h.page.evaluate((a) => {
      let probed = false;
      const d = window.__renderMode.decideRender({ ...a, canWebGL2: () => { probed = true; return a.webgl2 !== false; } });
      return { ...d, probed };
    }, { now: NOW, ...args });

  const TABLE: Array<[name: string, args: Args, use3D: boolean, forcedTier: string | null, clears: boolean]> = [
    ["?test beats everything", { hasTest: true, gfx: "high", fallbackAt: null }, false, null, false],
    ["?gfx=off is 2D", { hasTest: false, gfx: "off" }, false, null, false],
    ["?gfx=off keeps a stored fallback", { hasTest: false, gfx: "off", fallbackAt: stored(1) }, false, null, false],
    ["?gfx=high forces high and clears a fallback", { hasTest: false, gfx: "high", fallbackAt: stored(1) }, true, "high", true],
    ["?gfx=low forces low and clears a fallback", { hasTest: false, gfx: "low", fallbackAt: stored(1) }, true, "low", true],
    ["a bare ?gfx still forces 3D", { hasTest: false, gfx: "", fallbackAt: stored(1), webgl2: false }, true, null, true],
    ["a fresh fallback is 2D", { hasTest: false, fallbackAt: stored(6.9) }, false, null, false],
    ["a 7-day-old fallback has expired", { hasTest: false, fallbackAt: stored(7) }, true, null, false],
    ["a fallback dated in the future is ignored", { hasTest: false, fallbackAt: stored(-30) }, true, null, false],
    ["a garbage fallback is ignored", { hasTest: false, fallbackAt: "soon" }, true, null, false],
    ["nothing set: 3D", { hasTest: false }, true, null, false],
    ["no hardware WebGL2: 2D", { hasTest: false, webgl2: false }, false, null, false],
  ];
  for (const [name, args, use3D, forcedTier, clears] of TABLE) {
    it(name, async () => {
      expect(await decide(args)).toMatchObject({ use3D, forcedTier, clearFallback: clears });
    });
  }

  it("does not spend a WebGL context when something earlier has decided", async () => {
    for (const args of [{ hasTest: true }, { hasTest: false, gfx: "off" }, { hasTest: false, gfx: "high" }, { hasTest: false, fallbackAt: stored(1) }]) {
      expect((await decide(args)).probed).toBe(false);
    }
  });

  it("picks low for touch-only, little memory or few cores; high otherwise", async () => {
    const tiers = await h.page.evaluate(() => [
      { touchOnly: false, deviceMemory: 8, cores: 8 },
      { touchOnly: false, deviceMemory: undefined, cores: undefined },
      { touchOnly: true, deviceMemory: 8, cores: 8 },
      { touchOnly: false, deviceMemory: 4, cores: 8 },
      { touchOnly: false, deviceMemory: 8, cores: 4 },
    ].map((f) => window.__renderMode.autoTier(f)));
    expect(tiers).toEqual(["high", "high", "low", "low", "low"]);
  });

  it("the probe asks for hardware WebGL2 and gives the context back", async () => {
    const r = await h.page.evaluate(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      const asked: unknown[] = [];
      let released = 0;
      const stub = (gl: unknown) => {
        HTMLCanvasElement.prototype.getContext = function (type: string, attrs?: unknown) { asked.push([type, attrs]); return gl; } as typeof real;
      };
      stub({ getExtension: (n: string) => (n === "WEBGL_lose_context" ? { loseContext: () => { released++; } } : null) });
      const yes = window.__renderMode.canWebGL2();
      stub(null);
      const none = window.__renderMode.canWebGL2();
      HTMLCanvasElement.prototype.getContext = function () { throw new Error("blocked"); } as typeof real;
      const threw = window.__renderMode.canWebGL2();
      HTMLCanvasElement.prototype.getContext = real;
      return { yes, none, threw, released, asked: asked[0] };
    });
    expect(r).toEqual({ yes: true, none: false, threw: false, released: 1, asked: ["webgl2", { failIfMajorPerformanceCaveat: true }] });
  });

  // readPlan() on a changed address: the page stays loaded.
  const plan = (search: string, items: Record<string, string>) =>
    h.page.evaluate(([s, i]) => {
      const home = location.pathname + location.search;
      localStorage.clear();
      for (const [k, v] of Object.entries(i)) localStorage.setItem(k, v);
      history.replaceState(null, "", s);
      const d = window.__renderMode.readPlan();
      history.replaceState(null, "", home);
      const left = localStorage.getItem(window.__renderMode.FALLBACK_KEY);
      localStorage.clear();
      return { reason: d.reason, use3D: d.use3D, tier: d.tier, left };
    }, [search, items] as [string, Record<string, string>]);

  it("ignores the old ot_render_mode key: players the old gate dropped get 3D again", async () => {
    for (const old of ["2d", "3d"]) {
      const d = await plan("/", { ot_render_mode: old });
      expect(["auto", "no-webgl2"]).toContain(d.reason); // decided by the device alone
    }
  });

  it("reads the fallback from storage, and ?gfx=high removes it", async () => {
    const fresh = String(Date.now() - DAY);
    expect(await plan("/", { ot_3d_fallback: fresh })).toMatchObject({ reason: "fallback", use3D: false, left: fresh });
    expect(await plan("/?gfx=high", { ot_3d_fallback: fresh })).toMatchObject({ use3D: true, tier: "high", left: null });
    expect(await plan("/?gfx=low", {})).toMatchObject({ use3D: true, tier: "low" });
  });

  it("noteFallback stores only when asked, and stops 3D for this page either way", async () => {
    const r = await h.page.evaluate(() => {
      const key = window.__renderMode.FALLBACK_KEY;
      localStorage.removeItem(key);
      window.__renderMode.noteFallback();
      const quiet = localStorage.getItem(key);
      const before = Date.now();
      window.__renderMode.noteFallback({ store: true });
      const at = Number(localStorage.getItem(key));
      localStorage.removeItem(key);
      return { quiet, stamped: at >= before && at <= Date.now(), draws: window.__renderMode.willDraw3D() };
    });
    expect(r).toEqual({ quiet: null, stamped: true, draws: false });
  });
});
