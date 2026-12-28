// PRD OT-03: every change to a supply or to someone's health is written down
// with its cause, shown short on the result, and in full one tap away. Played
// against the real Worker code.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness } from "./harness";
import { useLiveWorker } from "./live-worker";
import historical from "../../worker/src/historical-context.json";

type Obj = { text?: string; pos: { x: number; y: number } };
type Kap = { get(tag: string): Obj[]; getSceneName(): string };
type Entry = { date: string; cause: string; item: string; member?: string; delta: number; total: number };

describe("ledger", () => {
  let h: Harness;
  let live: Awaited<ReturnType<typeof useLiveWorker>>;
  const press = async (key: string) => { await h.page.keyboard.press(key); await h.page.waitForTimeout(80); };
  const waitScene = (s: string) => h.page.waitForFunction((x) => (window.k as unknown as Kap).getSceneName() === x, s, { timeout: 8000 });
  const entries = () => h.page.evaluate(() => (window.engine as any).ledger as Entry[]);
  const engine = (body: string) => h.page.evaluate(`(async () => { const e = window.engine; ${body} })()`);

  // The food figure painted on the status bar, the engine's total, and the
  // ledger's running total are one number.
  const expectAgreement = async () => {
    const r = await h.page.evaluate(() => {
      const e = window.engine as any;
      const last: Record<string, number> = {};
      for (const x of e.ledger) last[x.member ? `health:${x.member}` : x.item] = x.total;
      const now = e._totals();
      const texts = (window.k as unknown as Kap).get("hud-top").map((o) => o.text);
      return { bad: Object.keys(last).filter((key) => Math.abs(last[key] - now[key]) > 0.05), texts, food: e.formatCount(e.supplies.food), causes: e.ledger.map((x: Entry) => x.cause) };
    });
    expect(r.bad).toEqual([]);
    expect(r.causes.filter((c: string) => !c || c === "Unexplained change")).toEqual([]);
    if (r.texts.length) expect(r.texts).toContain(r.food);
  };

  const trail = async (change: (s: any) => void = () => {}) => {
    await engine(`
      e.restart();
      e.profession = "banker"; e.leaderName = "Ann"; e.memberNames = ["Bob", "Cal", "Dot", "Eve"];
      await e.selectTone("medium");
      await e.purchaseSupplies([{ item: "oxen", quantity: 3 }, { item: "food", quantity: 40 }, { item: "ammo", quantity: 5 }]);
      e.pauseAdvance();
    `);
    await waitScene("travel");
    const state = await h.page.evaluate(() => structuredClone(window.engine.signedState!.state)) as any;
    state.position.miles_traveled = 20;
    change(state);
    const signed = await live.sign(state);
    await h.page.evaluate((s) => { window.engine.signedState = s as never; (window.engine as any).resetLedger(); }, signed);
  };

  beforeAll(async () => {
    h = await startHarness({ blockServiceWorkers: true });
    live = await useLiveWorker(h.page);
    await h.waitForReady();
  }, 30000);
  afterAll(async () => { await h?.stop(); });

  it("T-ledger-hunt-event: hunt, travel and an event are itemized on the result, to the pound", async () => {
    await trail((s) => { s.simulation.days_since_last_event = 3; });
    await engine(`e.startHunt();`);
    await waitScene("hunting");
    await press("1");
    await h.page.waitForFunction(() => (window.engine as any).ledger.some((x: Entry) => x.cause === "Hunting"));
    const afterHunt = await h.page.evaluate(() => window.engine.supplies!.food);
    await h.page.waitForTimeout(300);
    await press("Enter");
    await waitScene("travel");
    // Whatever stops come first, go on until an event has been answered.
    let line = "";
    for (let i = 0; i < 12 && !line; i++) {
      await engine(`if (e.state === "TRAVEL") { e.resumeAdvance(); await e.advance(); }
        if (e.state === "LANDMARK") { e.resolveLandmark("continue"); }`);
      const state = await h.page.evaluate(() => window.engine.state);
      if (state === "RIVER") {
        await engine(`await e.resolveRiver("caulk"); e.continueFromResult();`);
      } else if (state === "EVENT") {
        await waitScene("event");
        await expectAgreement();
        await engine(`await e.makeChoice(0);`);
        await h.page.waitForSelector("#event-continue button");
        line = await h.page.locator("#html-overlay").innerText();
      }
    }
    const all = await entries();
    const food = all.filter((e) => e.item === "food");
    expect(food[0]).toMatchObject({ cause: "Hunting", total: afterHunt });
    let total = afterHunt;
    for (const e of food.slice(1)) { total += e.delta; expect(total).toBeCloseTo(e.total, 1); }
    expect(line).toMatch(/Trail rations: −[\d.]+ lbs food/);
    expect(line).toContain(`Total: ${Math.round(total * 10) / 10} lbs.`);
    await expectAgreement();
    await engine(`e.continueFromResult(); e.pauseAdvance();`);
  }, 40000);

  it("T-ledger-river: a tipped wagon says how much food and ammunition went", async () => {
    const seg = historical.segments.find((s) => s.river_crossings.length)!;
    const river = seg.river_crossings[0];
    // Keep crossing until one goes wrong (3 in 10).
    for (let i = 0; i < 40; i++) {
      await trail((s) => { s.position.current_segment_id = seg.id; s.position.miles_traveled = river.mile_marker; });
      await h.page.evaluate((r) => { const e = window.engine as any; e.currentRiver = r; e.transition("RIVER", r); }, river as never);
      await waitScene("river");
      await engine(`await e.resolveRiver("caulk");`);
      const tipped = (await entries()).find((e) => e.item === "food");
      if (!tipped) continue;
      expect(tipped.cause).toBe(`Wagon tipped in ${river.name}`);
      const shown = await h.page.evaluate(() => (window.k as any).get("*").map((o: Obj) => o.text).filter(Boolean).join("\n"));
      expect(shown).toContain(`Wagon tipped in ${river.name}: −${-tipped.delta} lbs food. Total: ${tipped.total} lbs.`);
      expect(shown).toMatch(/Wagon tipped in .*: −\d+ rounds?\. Total/);
      await expectAgreement();
      return;
    }
    throw new Error("no crossing went wrong in 40 tries");
  }, 60000);

  it("T-ledger-trade: a fort's goods show what they add, cost what they say, and are bought by key", async () => {
    const fort = historical.landmarks.find((l) => /Kearn/.test(l.name))!;
    await trail((s) => { s.simulation.visited_landmarks = [fort.id]; });
    const lm = { ...fort, trade_inventory: fort.trade_inventory.map((t) => ({ ...t, gives: /Flour|Bacon/.test(t.item) ? { supply: "food", amount: 100 } : null })) };
    await h.page.evaluate((l) => { const e = window.engine as any; e.currentLandmark = l; e.transition("LANDMARK", l); }, lm as never);
    await waitScene("landmark");
    const before = await h.page.evaluate(() => ({ ...window.engine.supplies! }));
    await press("2");
    const panel = h.page.locator("#html-overlay");
    expect(await panel.innerText()).toContain("Flour (100 lb) +100 lbs food");
    expect(await panel.innerText()).not.toContain("Whiskey");
    await press("1");
    await h.page.waitForFunction(() => /\+100 lbs food, −\$4\.00/.test(document.querySelector("#trade-status")?.textContent || ""));
    const after = await h.page.evaluate(() => ({ ...window.engine.supplies! }));
    expect(after.food).toBe(before.food + 100);
    expect(after.money).toBe(before.money - 400);
    await expectAgreement();
    await press("Escape");
    await press("1"); // a day of rest
    await h.page.waitForFunction(() => (window.engine as any).ledger.some((e: Entry) => e.cause === "Rations while resting"));
    await expectAgreement();
  }, 30000);

  it("T-ledger-view: one tap or L opens it, it holds every total, and nothing moves meanwhile", async () => {
    // Still at the fort, with a trade and a rest written down.
    await h.page.click("#ledger-button");
    const view = h.page.locator("#ledger-overlay");
    expect(await view.isVisible()).toBe(true);
    expect(await h.page.evaluate(() => window.engine.paused)).toBe(true);
    const text = await view.innerText();
    for (const label of ["Food", "Cash", "Ammunition", "Spare parts", "Ann", "Eve"]) expect(text).toContain(label);
    expect(text).toMatch(/Bought Flour \(100 lb\) at Fort Kearn/);
    expect(text).toContain("Rations while resting");
    expect(await view.locator('[data-item="food"] dd').innerText()).toBe(
      await h.page.evaluate(() => (window.engine as any).formatTotal("food", window.engine.supplies!.food)));
    await press("Escape");
    expect(await view.isVisible()).toBe(false);
    expect(await h.page.evaluate(() => window.engine.paused)).toBe(false);

    // On the trail: L, over an existing pause, leaves the pause as it was.
    await press("4");
    await waitScene("travel");
    await press("l");
    expect(await view.isVisible()).toBe(true);
    await press("l");
    expect(await h.page.evaluate(() => window.engine.paused)).toBe(false);
    await press("p");
    await press("l");
    await press("Escape");
    expect(await view.isVisible()).toBe(false);
    expect(await h.page.evaluate(() => window.engine.paused)).toBe(true);
    await press("p");
    await engine("e.pauseAdvance();");
  }, 20000);

  it("T-ledger-gap: a change the server did not explain is written down as exactly that", async () => {
    await trail();
    const r = await h.page.evaluate(() => {
      const e = window.engine as any;
      const next = structuredClone(e.signedState);
      next.state.supplies.food -= 120;
      e._accept({ signed_state: next, ledger: [] }, "On the trail");
      return e.ledger;
    });
    expect(r).toEqual([expect.objectContaining({ cause: "Unexplained change", item: "food", delta: -120 })]);
  });

  it("T-ledger-saved: the ledger comes back with a resumed run", async () => {
    await trail();
    await engine(`await e.makeCamp();`);
    const saved = await entries();
    expect(saved.some((e) => e.cause === "Trail rations")).toBe(true);
    await h.page.reload();
    await h.waitForReady();
    await press("r");
    await waitScene("travel");
    await engine("e.pauseAdvance();");
    expect((await entries()).slice(0, saved.length)).toEqual(saved);
  }, 30000);

  it("raised no page errors", async () => {
    const { pageErrors, kaplayErrors } = await h.readStats();
    expect([...pageErrors, ...kaplayErrors]).toEqual([]);
  });
});
