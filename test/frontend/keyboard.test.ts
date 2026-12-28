// PRD OT-01: the whole game answers the keyboard, with no click first, after a
// click, and after every screen change. Played against the real Worker code.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { startHarness, type Harness } from "./harness";
import { useLiveWorker } from "./live-worker";
import * as landmarkFx from "./fixtures/landmark";
import * as riverFx from "./fixtures/river";
import * as eventFx from "./fixtures/event";

type Obj = { hidden: boolean; pos: { x: number; y: number } };
type Kap = { get(tag: string): Obj[]; getSceneName(): string };

describe("keyboard on every screen", () => {
  let h: Harness;
  let live: Awaited<ReturnType<typeof useLiveWorker>>;
  const press = async (...keys: string[]) => { for (const key of keys) { await h.page.keyboard.press(key); await h.page.waitForTimeout(60); } };
  const settle = () => h.page.waitForTimeout(320); // past the Enter guard on a new screen
  const state = () => h.page.evaluate(() => window.engine.state);
  const waitState = (s: string) => h.page.waitForFunction((x) => window.engine.state === x, s, { timeout: 8000 });
  const waitScene = (s: string) => h.page.waitForFunction((x) => (window.k as unknown as Kap).getSceneName() === x, s, { timeout: 8000 });
  // What the player sees marked: the ring on the canvas, or an outlined button.
  const marked = () => h.page.evaluate(() => {
    const rings = (window.k as unknown as Kap).get("focusRing").filter((r) => !r.hidden);
    const el = document.activeElement as HTMLElement | null;
    if (el && el !== document.body && el.getClientRects().length && getComputedStyle(el).outlineStyle === "solid") return el.id || el.textContent!.replace(/\s+/g, " ").trim().slice(0, 40);
    return rings.length === 1 ? `ring ${Math.round(rings[0].pos.x)},${Math.round(rings[0].pos.y)}` : null;
  });
  const open = async (scene: string, engineState: string, data: unknown) => {
    await h.page.evaluate((s) => { window.engine.state = s; }, engineState);
    await h.goScene(scene, data);
  };

  beforeAll(async () => {
    h = await startHarness({ blockServiceWorkers: true });
    live = await useLiveWorker(h.page);
    await h.waitForReady();
  }, 30000);
  afterAll(async () => { await h?.stop(); });
  beforeEach(async () => { await h.page.evaluate(() => { window.engine.cancelQueuedAdvance(); }); });

  it("T-key-title: a fresh load, no click: Enter starts the game", async () => {
    expect(await state()).toBe("TITLE");
    expect(await marked()).toMatch(/^ring/);
    await press("Enter");
    expect(await state()).toBe("PROFESSION");
  });

  it("T-key-setup: title to the trail with the keyboard alone", async () => {
    await waitScene("profession");
    await settle();
    expect(await marked()).toContain("Farmer");
    await press("ArrowDown");
    expect(await marked()).toContain("Carpenter");
    await press("3");
    await waitScene("names");
    expect(await h.page.evaluate(() => window.engine.profession)).toBe("banker");
    await settle();
    for (const name of ["Ann", "Bob", "Cal", "Dot", "Eve"]) {
      await h.page.keyboard.type(name);
      await press("Enter");
    }
    await waitScene("tone");
    expect(await h.page.evaluate(() => [window.engine.leaderName, ...window.engine.memberNames!])).toEqual(["Ann", "Bob", "Cal", "Dot", "Eve"]);
    await settle();
    expect(await marked()).toContain("Dark Frontier");
    await press("2");
    await waitScene("store");
    await settle();
    expect(await marked()).toBe("store-recommend");
    await press("Enter");
    await settle();
    // Redrawing the shelves keeps the player's place.
    expect(await marked()).toBe("store-recommend");
    await press("ArrowRight", "ArrowRight");
    expect(await marked()).toBe("store-buy");
    await press("Enter");
    await waitState("TRAVEL");
    await waitScene("travel");
    expect(await h.page.evaluate(() => window.engine.supplies!.food)).toBeGreaterThan(0);
    expect(await marked()).toMatch(/^ring/);
  });

  it("T-key-event: numbers answer an event after the mouse has been used, and Enter continues", async () => {
    await h.seedEngine({ profession: "farmer" });
    await h.page.evaluate(() => { window.engine.currentEvent = null; });
    await open("event", "EVENT", eventFx.threeChoice);
    // Click the panel: this is what used to take the keyboard away for good.
    await h.page.click("#overlay-content h2");
    await h.page.waitForSelector("#event-choices button");
    await h.page.evaluate(() => {
      const w = window as unknown as { __picked: number[] };
      w.__picked = [];
      const e = window.engine as unknown as { makeChoice(i: number): void; emit(n: string, d: unknown): void };
      e.makeChoice = (i) => { w.__picked.push(i); e.emit("choiceResolved", { choiceLabel: "x", outcome: "done", deltas: {} }); };
    });
    await h.page.waitForTimeout(250);
    expect(await marked()).toContain("1. Butcher");
    await press("ArrowDown");
    expect(await marked()).toContain("2. Leave");
    await press("3");
    await h.page.waitForSelector("#event-continue button");
    expect(await marked()).toBe("Continue");
    await press("1", "2"); // the old choices must be gone
    expect(await h.page.evaluate(() => (window as unknown as { __picked: number[] }).__picked)).toEqual([2]);
    expect(await state()).toBe("EVENT");
    await settle();
    await press("Enter");
    expect(await state()).toBe("TRAVEL");
    await h.page.evaluate(() => { delete (window.engine as unknown as Record<string, unknown>).makeChoice; });
  });

  it("T-key-landmark: every numbered action answers, Continue included, after a panel was closed by mouse", async () => {
    await waitScene("travel");
    await h.seedEngine({ profession: "farmer" });
    await open("landmark", "LANDMARK", landmarkFx.fort);
    expect(await marked()).toMatch(/^ring/);
    const start = await marked();
    await press("ArrowRight");
    expect(await marked()).not.toBe(start);
    await press("3");
    await h.page.click("#talk-close");
    await press("2");
    expect(await h.page.locator("#trade-close").isVisible()).toBe(true);
    await press("4"); // belongs to the landmark behind the panel
    expect(await state()).toBe("LANDMARK");
    await press("Escape"); // closes the panel, and only that
    expect(await h.page.locator("#trade-close").isVisible()).toBe(false);
    expect(await h.page.evaluate(() => window.engine.paused)).toBe(false);
    await press("4");
    expect(await state()).toBe("TRAVEL");
  });

  it("T-key-names: Enter on Back or Surprise me presses that button, whatever is typed", async () => {
    await h.page.evaluate(() => { window.engine.restart(); window.engine.transition("NAMES"); });
    await waitScene("names");
    expect(await h.page.evaluate(() => document.activeElement?.id)).toBe("name-input");
    await h.page.keyboard.type("Ezra");
    await h.page.focus("#name-back");
    await settle();
    await press("Enter");
    expect(await state()).toBe("PROFESSION");
    await h.page.evaluate(() => window.engine.transition("NAMES"));
    await waitScene("names");
    await h.page.focus("#name-random");
    await settle();
    await press("Enter");
    expect(await state()).toBe("TONE");
    await h.page.evaluate(() => window.engine.transition("TRAVEL"));
  });

  it("T-key-river: a key acts once and does not carry onto the next screen", async () => {
    await waitScene("travel");
    await h.seedEngine({ profession: "farmer" });
    await open("river", "RIVER", Object.values(riverFx)[0]);
    expect(await marked()).toMatch(/^ring/);
    const before = live.calls.length;
    await h.page.evaluate(() => {
      const w = window as unknown as { __rivers: string[] };
      w.__rivers = [];
      (window.engine as unknown as { resolveRiver(c: string): void }).resolveRiver = (c) => { w.__rivers.push(c); window.engine.transition("TRAVEL"); };
    });
    // Two presses inside one frame: the second lands before the new screen is up.
    await h.page.evaluate(() => {
      for (const key of ["1", "2"]) window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    await h.page.waitForTimeout(100);
    expect(await h.page.evaluate(() => (window as unknown as { __rivers: string[] }).__rivers)).toEqual(["ford"]);
    expect(live.calls.length).toBe(before);
    await h.page.evaluate(() => { delete (window.engine as unknown as Record<string, unknown>).resolveRiver; });
  });

  it("T-key-held: a held Enter does not run through the next screen", async () => {
    await h.page.evaluate(() => window.engine.restart());
    await waitScene("title");
    await settle();
    await h.page.keyboard.down("Enter");
    for (let i = 0; i < 8; i++) { await h.page.waitForTimeout(60); await h.page.keyboard.down("Enter"); }
    await h.page.keyboard.up("Enter");
    expect(await state()).toBe("PROFESSION");
  });

  for (const [scene, engineState, data] of [
    ["hunting", "HUNTING", null], ["death", "DEATH", { name: "Bob", cause: "cholera" }],
    ["arrival", "ARRIVAL", null], ["wipe", "WIPE", null],
    ["newspaper", "NEWSPAPER", { headline: "x", article_paragraphs: ["y"] }], ["share", "SHARE", null],
    ["bitter_path", "BITTER_PATH", eventFx.bitterPathScene],
  ] as const) {
    it(`T-key-marked-${scene}: shows which control the keyboard is on, and arrows move it`, async () => {
      await h.seedEngine({ profession: "farmer", tone: scene === "bitter_path" ? "high" : "medium" });
      await open(scene, engineState, data);
      await settle();
      const first = await marked();
      expect(first).toBeTruthy();
      if (scene === "arrival") return; // one button outside the daily trail
      await press("ArrowDown");
      const moved = await marked();
      expect(moved).toBeTruthy();
      expect(moved).not.toBe(first);
    });
  }
});
