// Screens ease into each other: the old one dims, the new one is put up behind
// the dark, then it brightens. Played on the real page (the ?test page has no
// curtain) against the real Worker code.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, sceneUp, type Harness } from "./harness";
import { useLiveWorker } from "./live-worker";

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = { engine: any; k: any; __seen: any[]; __ERRORS: any[] };

describe("the change from one screen to the next", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness({ blockServiceWorkers: true });
    await useLiveWorker(h.page);
    await h.page.goto(`${h.url}/?gfx=off`, { waitUntil: "domcontentloaded" });
    await scene("title");
  }, 40000);
  afterAll(async () => { await h?.stop(); });

  const scene = (s: string) => sceneUp(h.page, s);
  const settled = () => h.page.waitForFunction(() => getComputedStyle(document.getElementById("curtain")!).opacity === "0", null, { timeout: 5000 });
  const start = async () => {
    await h.page.evaluate(async () => {
      const e = (window as unknown as W).engine;
      e.profession = "banker"; e.leaderName = "Ann"; e.memberNames = ["Bob", "Cal", "Dot", "Eve"];
      await e.selectTone("medium");
      await e.purchaseSupplies([{ item: "oxen", quantity: 3 }, { item: "food", quantity: 50 }, { item: "ammo", quantity: 5 }]);
    });
    await scene("travel");
  };

  it("the opening screen is never covered", async () => {
    const page = await h.page.context().newPage();
    try {
      await page.addInitScript(() => {
        const w = window as any; w.__darkest = 0;
        const watch = () => { const el = document.getElementById("curtain"); if (el && el.style.display !== "none") w.__darkest = 1; requestAnimationFrame(watch); };
        watch();
      });
      await page.goto(`${h.url}/?gfx=off`, { waitUntil: "domcontentloaded" });
      await sceneUp(page, "title", 10000);
      await page.waitForTimeout(800);
      expect(await page.evaluate(() => [!!document.getElementById("curtain"), (window as any).__darkest])).toEqual([true, 0]);
    } finally { await page.close(); }
  });

  it("never swaps the picture while the player can see it", async () => {
    await settled();
    const seen = await h.page.evaluate(async () => {
      const w = window as unknown as W;
      const el = document.getElementById("curtain")!;
      const out: Array<{ scene: string; dark: number }> = [];
      const until = performance.now() + 1500;
      w.engine.transition("PROFESSION");
      while (performance.now() < until) {
        out.push({ scene: w.k.getSceneName(), dark: Number(getComputedStyle(el).opacity) });
        await new Promise((r) => requestAnimationFrame(r));
      }
      return out;
    });
    const swap = seen.findIndex((s) => s.scene === "profession");
    expect(seen[0]).toMatchObject({ scene: "title" });
    expect(swap).toBeGreaterThan(0);
    expect(seen[swap].dark).toBeGreaterThan(0.95);
    expect(seen.at(-1)).toEqual({ scene: "profession", dark: 0 });
  });

  it("a key or a tap during the change does nothing", async () => {
    await settled();
    await h.page.evaluate(() => { (window as unknown as W).engine.transition("TITLE"); });
    await h.page.keyboard.press("1");
    await h.page.keyboard.press("Enter");
    await h.page.mouse.click(400, 300);
    await scene("title");
    await settled();
    expect(await h.page.evaluate(() => (window as unknown as W).engine.state)).toBe("TITLE");
  });

  it("is out of the page when nothing is changing", async () => {
    await settled();
    await h.page.waitForFunction(() => document.getElementById("curtain")!.style.display === "none", null, { timeout: 3000 });
  });

  it("two changes close together arrive in order, and the page is uncovered", async () => {
    await h.page.evaluate(() => { const e = (window as unknown as W).engine; e.transition("PROFESSION"); e.transition("NAMES"); });
    await scene("names");
    await settled();
  });

  it("starting over from any screen of a run leaves no errors behind", async () => {
    const data: Record<string, unknown> = {
      TRAVEL: null, HUNTING: null, DEATH: { name: "Bob", cause: "cholera", date: "1848-05-12" },
      RIVER: { id: "r", name: "Kansas River", width_ft: 600, depth_ft: 4, ford_difficulty: "moderate" },
      LANDMARK: { name: "Fort Kearney", type: "fort", id: "f" },
    };
    for (const [state, d] of Object.entries(data)) {
      await h.page.evaluate(() => { (window as unknown as W).engine.restart(); });
      await scene("title");
      await start();
      await settled();
      await h.page.evaluate(([s, x]) => { const e = (window as unknown as W).engine; e.pauseAdvance?.(); e.cancelQueuedAdvance(); if (s !== "TRAVEL") e.transition(s, x); }, [state, d] as const);
      await h.page.waitForTimeout(500);
      await settled();
      await h.page.evaluate(() => { (window as unknown as W).engine.restart(); });
      await scene("title");
      expect(await h.page.evaluate(() => (window as unknown as W).__ERRORS), state).toEqual([]);
    }
    expect((await h.readStats()).pageErrors).toEqual([]);
  }, 60000);
});
