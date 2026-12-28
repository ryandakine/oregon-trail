// A whole trip in 3D, trail to Oregon City, with a scripted story service: the
// real engine, the real scene switching, and a real mouse on every control.
// The live game nearly always ends in a wipe before Oregon, so a playthrough
// against the real service cannot prove the ending works; this does. Low graphics
// setting here; three-playable.test.ts covers high.
import { describe, it, expect } from "vitest";
import { startHarness, GPU_ARGS, SMALL_3D_WINDOW, type Harness } from "./harness";
import * as riverFx from "./fixtures/river";
import * as landmarkFx from "./fixtures/landmark";

type Win = { __three: { ready: boolean; active: boolean }; engine: { state: string; milesTraveled: number } };

const LEGS = [
  { trigger: "river", miles: 180, data: riverFx.happy },
  { trigger: "landmark", miles: 320, data: landmarkFx.fort },
  { trigger: "death", miles: 900, data: { name: "Beth", cause: "cholera", date: "1848-07-12" } },
  { trigger: "arrival", miles: 1764, data: null },
];

describe("3D journey", () => {
  it("runs from the trail to Oregon City by mouse, with a reload at the river", async () => {
    const h: Harness = await startHarness({ blockServiceWorkers: true, args: GPU_ARGS });
    const page = h.page;
    let leg = 0;
    try {
      await page.setViewportSize(SMALL_3D_WINDOW);
      await page.addInitScript(() => localStorage.setItem("ot_travel_speed", "2")); // the game's own 2x setting
      await page.route("**/api/**", async (route) => {
        const req = route.request();
        const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
        if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        const path = new URL(req.url()).pathname;
        const signed = structuredClone(req.method() === "POST" ? req.postDataJSON().signed_state : null);
        let body: Record<string, unknown> = { signed_state: signed };
        if (path === "/api/advance") {
          const l = LEGS[Math.min(leg++, LEGS.length - 1)];
          signed.state.position.miles_traveled = l.miles;
          if (l.trigger === "death") signed.state.party.members[0].alive = false;
          body = { signed_state: signed, summaries: [], days_advanced: 3, trigger: l.trigger, trigger_data: l.data };
        } else if (path === "/api/river") body.narrative = "The wagon made it across.";
        else if (path === "/api/hunt") { signed.state.supplies.food += 60; body.results = { food_gained: 60, shots: 5, hits: { deer: 4, rabbit: 0, buffalo: 0, miss: 1 } }; }
        else if (path === "/api/epitaph") body = { epitaph: "Rest easy." };
        else if (path === "/api/newspaper") body = { headline: "PARTY ARRIVES", byline: "Test", article: "They made it.", survivors: [], deaths: [] };
        else body = { prices: null };
        return route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify(body) });
      });

      const boot = async () => {
        await page.goto(`${h.url}/?gfx=low`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => (window as unknown as Win).__three?.ready === true && !!window.k, null, { timeout: 40000 });
      };
      // On screen and actually drawn in 3D, then settle for a frame or two.
      const on = async (state: string, is3D = true) => {
        await page.waitForFunction((s) => (window as unknown as Win).engine.state === s, state, { timeout: 30000 });
        await page.waitForTimeout(500);
        expect(await page.evaluate(() => (window as unknown as Win).__three.active)).toBe(is3D);
      };
      const click = async (x: number, y: number) => {
        const p = await page.evaluate(([lx, ly]) => {
          const r = document.querySelector("canvas:not(#three-canvas)")!.getBoundingClientRect();
          const f = Math.min(r.width / 640, r.height / 480); // 4:3 game centred in the window
          return { x: r.left + r.width / 2 + (lx - 320) * f, y: r.top + r.height / 2 + (ly - 240) * f };
        }, [x, y]);
        await page.mouse.click(p.x, p.y);
      };
      // Middle of the drawn label, for controls whose place depends on the text.
      const clickLabel = async (label: string) => {
        const at = await page.waitForFunction((l) => {
          const o = (window.k as unknown as { get(t: string): Array<{ text?: string; pos: { x: number; y: number } }> }).get("*").find((t) => t.text?.includes(l));
          return o ? [o.pos.x, o.pos.y] : null;
        }, label, { timeout: 15000 });
        const [x, y] = (await at.jsonValue()) as number[];
        await click(x, y);
      };

      await boot();
      await h.seedEngine({ profession: "farmer", tone: "low" });
      await page.evaluate(() => { (window.engine as unknown as { transition(s: string): void }).transition("TRAVEL"); });

      await on("RIVER");
      // Leave and come back: a saved game must reopen at the river, in 3D.
      await boot();
      // 3D can be ready a moment before the title screen is there to hear the key.
      await page.waitForFunction(() => (window.k as unknown as { getSceneName(): string }).getSceneName() === "title", null, { timeout: 15000 });
      await page.waitForTimeout(200);
      await page.keyboard.press("r");
      await on("RIVER");
      await click(130, 436); // Ford
      // The wagon rolls on by itself after a beat, which on a slow machine can be
      // sooner than the click on Hunt. Hold it until the hunt is open.
      await page.evaluate(() => { (window.engine as unknown as { queueAdvance(): void }).queueAdvance = () => {}; });
      await clickLabel("Continue");

      await on("TRAVEL");
      await click(54, 417); // Hunt
      await on("HUNTING");
      await page.evaluate(() => { delete (window.engine as unknown as { queueAdvance?: unknown }).queueAdvance; }); // back to the real one
      // Shoot at the animal nearest the middle, then call it a day.
      const deer = await page.evaluate(() => {
        type F = { animals: Array<{ state: string }>; boxOf(a: unknown): { x: number; y: number } };
        const { field } = (window.engine as unknown as { hunt: { field: F } }).hunt;
        return field.animals.filter((a) => a.state === "in").map((a) => field.boxOf(a)).sort((a, b) => Math.abs(a.x - 320) - Math.abs(b.x - 320))[0];
      });
      await click(deer.x, deer.y);
      await clickLabel("Done");
      await page.waitForFunction(() => (window.k as unknown as { get(t: string): Array<{ text?: string }> }).get("*").some((o) => o.text === "You brought back 60 lb of meat"), null, { timeout: 20000 });
      await page.waitForTimeout(1200); // the results ignore a tap meant for an animal
      await clickLabel("Continue");

      await on("LANDMARK");
      await click(567, 407); // Continue
      await on("DEATH");
      await click(320, 450);
      await on("ARRIVAL");
      expect(await page.evaluate(() => (window as unknown as Win).engine.milesTraveled)).toBe(1764);
      await click(210, 445); // Read Newspaper
      await on("NEWSPAPER", false);

      const stats = await h.readStats();
      expect(stats.pageErrors).toEqual([]);
      expect(stats.kaplayErrors).toEqual([]);
    } finally { await h.stop(); }
  }, 180000);
});
