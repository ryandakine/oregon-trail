// PRD OT-02: P, Escape and the on-screen button are one pause, and it stops
// everything: travel, date, event timers, consumption, and answers on their way
// from the server. Played against the real Worker code.
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { startHarness, type Harness } from "./harness";
import { useLiveWorker } from "./live-worker";
import * as eventFx from "./fixtures/event";
import * as riverFx from "./fixtures/river";

type Kap = { get(tag: string): unknown[]; getSceneName(): string; canvas: HTMLCanvasElement };

describe("pause stops everything", () => {
  let h: Harness;
  let live: Awaited<ReturnType<typeof useLiveWorker>>;
  const press = async (key: string) => { await h.page.keyboard.press(key); await h.page.waitForTimeout(80); };
  const waitScene = (s: string) => h.page.waitForFunction((x) => (window.k as unknown as Kap).getSceneName() === x, s, { timeout: 8000 });
  const advances = () => live.calls.filter((c) => c === "/api/advance").length;
  const snap = () => h.page.evaluate(() => {
    const e = window.engine;
    return JSON.stringify([e.state, e.currentDate, e.milesTraveled, e.supplies, e.party?.members, e.signedState]);
  });
  const shown = () => h.page.evaluate(() => (window.k as unknown as Kap).get("pauseTag").length > 0
    || !!document.querySelector("#pause-overlay.active"));

  // A real run standing on the trail, with days ticking quickly.
  const newRun = async () => {
    await h.page.evaluate(async () => {
      const e = window.engine as unknown as Record<string, any>;
      e.restart();
      e.setTravelSpeed(2);
      e.profession = "banker"; e.leaderName = "Ann"; e.memberNames = ["Bob", "Cal", "Dot", "Eve"];
      await e.selectTone("medium");
      await e.purchaseSupplies([{ item: "oxen", quantity: 3 }, { item: "food", quantity: 50 }, { item: "ammo", quantity: 5 }]);
    });
    await waitScene("travel");
    await h.page.waitForTimeout(150);
  };

  beforeAll(async () => {
    h = await startHarness({ blockServiceWorkers: true });
    live = await useLiveWorker(h.page);
    await h.waitForReady();
  }, 30000);
  afterAll(async () => { await h?.stop(); });
  afterEach(async () => { await h.page.evaluate(() => { window.engine.setPaused?.(false); window.engine.cancelQueuedAdvance(); }); });

  it("T-pause-travel: P, Escape and the button are one switch, and nothing moves while it is on", async () => {
    await newRun();
    const before = await snap();
    const calls = advances();
    await press("p");
    expect(await shown()).toBe(true);
    await h.page.waitForTimeout(4500); // more than two travel days at this speed
    expect(await snap()).toBe(before);
    expect(advances()).toBe(calls);
    await press("Escape");
    expect(await shown()).toBe(false);
    await press("Escape");
    expect(await shown()).toBe(true);
    // The same button now says Resume.
    const box = await h.page.evaluate(() => { const r = (window.k as unknown as Kap).canvas.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const scale = Math.min(box.w / 640, box.h / 480);
    await h.page.mouse.click(box.x + (box.w - 640 * scale) / 2 + 584 * scale, box.y + (box.h - 480 * scale) / 2 + 417 * scale);
    await h.page.waitForTimeout(100);
    expect(await shown()).toBe(false);
  });

  it("T-pause-in-flight: a day already asked for waits for the player, and is applied once", async () => {
    await newRun();
    const release = live.hold();
    const calls = advances();
    await h.page.waitForFunction(() => window.engine._advancing === true, null, { timeout: 8000 });
    const before = await snap();
    await press("p");
    release();
    await h.page.waitForTimeout(600);
    expect(await snap()).toBe(before);
    // The trail is still there behind the pause: no event, river or page of writing over it.
    expect(await h.page.evaluate(() => getComputedStyle(document.getElementById("ai-loading")!).display)).toBe("none");
    await press("p");
    await h.page.waitForFunction((b) => JSON.stringify(window.engine.signedState) !== b, JSON.stringify(JSON.parse(before)[5]), { timeout: 3000 });
    expect(advances()).toBe(calls + 1);
  });

  it("T-pause-rapid: hammering P neither skips a day nor asks for one twice", async () => {
    await newRun();
    await h.page.evaluate(() => window.engine.pauseAdvance()); // count only what the toggling causes
    await h.page.evaluate(() => window.engine.resumeAdvance());
    const calls = advances();
    const before = await snap();
    for (let i = 0; i < 20; i++) await h.page.keyboard.press(i % 2 ? "Escape" : "p");
    expect(await h.page.evaluate(() => window.engine.paused)).toBe(false);
    expect(advances()).toBe(calls);
    expect(await snap()).toBe(before);
    await h.page.waitForFunction(() => window.engine.milesTraveled > 0 || window.engine.state !== "TRAVEL", null, { timeout: 8000 });
    expect(advances()).toBe(calls + 1);
  });

  it("T-pause-event: pausing an event stops its clock and brings back the same event and choices", async () => {
    await h.seedEngine({ profession: "farmer", tone: "high", signedStateOverrides: {
      party: { leader_name: "Ann", sanity: 10, members: [{ name: "Ann", health: 80, alive: true, sanity: 10, morale: 50, disease: null }] },
    } });
    await h.page.evaluate((ev) => {
      const w = window as unknown as { __picked: number[]; engine: Record<string, unknown> };
      w.__picked = [];
      w.engine.makeChoice = (i: number) => { w.__picked.push(i); };
      w.engine.state = "EVENT";
      w.engine.currentEvent = ev;
    }, eventFx.threeChoice);
    await h.goScene("event", eventFx.threeChoice);
    // Mid-sentence: the writing stops too.
    await press("Escape");
    expect(await shown()).toBe(true);
    const partial = await h.page.locator("#event-typewriter").textContent();
    await h.page.waitForTimeout(400);
    expect(await h.page.locator("#event-typewriter").textContent()).toBe(partial);
    await press("Escape");
    await press("Enter");
    const choices = await h.page.locator("#event-choices button").allTextContents();
    expect(choices.length).toBe(3);
    // At this sanity the event picks for the player after three seconds.
    await press("p");
    await press("1"); // nothing behind the pause can be chosen
    await h.page.waitForTimeout(4000);
    expect(await h.page.evaluate(() => (window as unknown as { __picked: number[] }).__picked)).toEqual([]);
    await h.page.click("#pause-overlay button");
    expect(await shown()).toBe(false);
    expect(await h.page.locator("#event-choices button").allTextContents()).toEqual(choices);
    expect(await h.page.evaluate(() => window.engine.state)).toBe("EVENT");
    await h.page.waitForFunction(() => (window as unknown as { __picked: number[] }).__picked.length === 1, null, { timeout: 5000 });
    await h.page.evaluate(() => { delete (window.engine as unknown as Record<string, unknown>).makeChoice; });
  });

  for (const [scene, engineState, data] of [["river", "RIVER", Object.values(riverFx)[0]], ["hunting", "HUNTING", null]] as const) {
    it(`T-pause-${scene}: all three controls work, and the screen comes back as it was`, async () => {
      await h.seedEngine({ profession: "farmer" });
      await h.page.evaluate((s) => { window.engine.state = s; }, engineState);
      await h.goScene(scene, data);
      const before = await snap();
      for (const [on, off] of [["p", "Escape"], ["Escape", "Enter"]]) {
        await press(on);
        expect(await shown()).toBe(true);
        await press("1");
        await h.page.waitForTimeout(260);
        await press(off);
        expect(await shown()).toBe(false);
      }
      await h.page.click("#pause-button");
      expect(await shown()).toBe(true);
      expect(await h.page.locator("#pause-overlay").textContent()).toMatch(/PAUSED[\s\S]*Resume/);
      await h.page.click("#pause-overlay button");
      expect(await shown()).toBe(false);
      expect(await snap()).toBe(before);
    });
  }

  it("T-pause-menus: the title and setup screens have nothing to pause", async () => {
    await h.page.evaluate(() => window.engine.restart());
    await waitScene("title");
    await press("p");
    await press("Escape");
    expect(await shown()).toBe(false);
    expect(await h.page.locator("#pause-button").isVisible()).toBe(false);
  });
});
