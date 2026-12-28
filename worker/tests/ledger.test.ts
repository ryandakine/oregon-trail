import { describe, it, expect, vi, afterEach } from "vitest";
import worker, { hashEvent, type Env } from "../src/index";
import { signState, verifyState } from "../src/hmac";
import historicalJson from "../src/historical-context.json";
import type { EventResponse, GameState, LedgerEntry, SignedGameState } from "../src/types";
import { createInitialState } from "../src/state";

const historical = historicalJson as any;
// The limiter turns every paid call away, so events are the stock ones, at once.
const env = {
  HMAC_SECRET: "ledger-test",
  ALLOWED_ORIGIN: "*",
  PAID_LIMITER: { limit: async () => ({ success: false }) },
} as unknown as Env;
let ip = 0;

type Answer = { signed_state: SignedGameState; ledger: LedgerEntry[] } & Record<string, any>;

async function post(path: string, body: unknown): Promise<Answer> {
  const res = await worker.fetch(new Request(`https://x.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": `10.1.${ip >> 8}.${ip++ & 255}` },
    body: JSON.stringify(body),
  }), env);
  const json = (await res.json()) as Answer;
  if (res.status !== 200) throw new Error(`${path}: ${JSON.stringify(json)}`);
  return json;
}

const sign = async (state: GameState): Promise<SignedGameState> => ({ state, signature: await signState(state, env.HMAC_SECRET) });

async function onTrail(change: (s: GameState) => void = () => {}): Promise<SignedGameState> {
  const { state } = await createInitialState("Ezra", ["Martha", "John", "Sarah", "Tom"], "banker", "medium", env.HMAC_SECRET);
  Object.assign(state.supplies, { food: 400, ammo: 100, spare_parts: 3, medicine: 6, clothing: 5, oxen: 6 });
  state.position.miles_traveled = 20;
  change(state);
  return sign(state);
}

// Every total that moved is reached, step by step, by entries that each name a cause.
function expectReconciles(before: GameState, after: GameState, ledger: LedgerEntry[]) {
  const rows: [string, number, number][] = [
    ...(Object.keys(before.supplies) as (keyof GameState["supplies"])[]).map((k) => [k, before.supplies[k], after.supplies[k]] as [string, number, number]),
    ...before.party.members.map((m, i) => [`health:${m.name}`, m.health, after.party.members[i].health] as [string, number, number]),
  ];
  for (const [key, from, to] of rows) {
    let total = from;
    for (const e of ledger.filter((e) => (e.member ? `health:${e.member}` : e.item) === key)) {
      expect(e.cause.trim(), key).not.toBe("");
      expect(e.date).toMatch(/^1848-\d\d-\d\d$/);
      total += e.delta;
      expect(total, `${key} after ${e.cause}`).toBeCloseTo(e.total, 1);
    }
    expect(total, key).toBeCloseTo(to, 1);
  }
}

const trade: EventResponse = {
  title: "Trade", description: "A family offers flour.",
  choices: [{ label: "Trade", description: "", consequences: { food: 25, clothing: -1 } }],
  personality_effects: {}, journal_entry: "Traded for flour.",
} as unknown as EventResponse;

async function choose(from: SignedGameState, event: EventResponse): Promise<Answer> {
  // Ask the server to hold this event the way /api/advance does.
  const state = structuredClone(from.state);
  state.simulation.pending_event_hash = await hashEvent(event);
  state.simulation.pending_event_trigger = "event";
  return post("/api/choice", { signed_state: await sign(state), event, choice_index: 0 });
}

afterEach(() => vi.restoreAllMocks());

describe("resource ledger", () => {
  it("a hunt then a trade reconciles to the pound, each step itemized", async () => {
    const start = await onTrail();
    const hunt = await post("/api/hunt", { signed_state: start, ammo_spent: 10 });
    expectReconciles(start.state, hunt.signed_state.state, hunt.ledger);
    expect(hunt.ledger.find((e) => e.item === "food")).toMatchObject({ cause: "Hunting", delta: hunt.results.food_gained, total: 400 + hunt.results.food_gained });
    expect(hunt.ledger.find((e) => e.item === "ammo")).toMatchObject({ cause: "Hunting", delta: -10, total: 90 });

    const traded = await choose(hunt.signed_state, trade);
    expectReconciles(hunt.signed_state.state, traded.signed_state.state, traded.ledger);
    expect(traded.ledger.find((e) => e.item === "food")).toMatchObject({ cause: "Trade", delta: 25, total: 425 + hunt.results.food_gained });
  });

  it("travel names each day's rations and dates them", async () => {
    const start = await onTrail((s) => { s.simulation.visited_landmarks = []; s.simulation.days_since_last_event = 0; });
    vi.spyOn(Math, "random").mockReturnValue(0.99); // no illness, no early event
    const day = await post("/api/advance", { signed_state: start });
    const rations = day.ledger.filter((e) => e.item === "food");
    expect(rations.length).toBe(day.days_advanced);
    expect(new Set(rations.map((e) => e.cause))).toEqual(new Set(["Trail rations"]));
    expect(rations.map((e) => e.date)).toEqual(day.summaries.map((s: { date: string }) => s.date));
    expectReconciles(start.state, day.signed_state.state, day.ledger);
  });

  // The PRD's run: 480 lbs after a hunt, +25 lbs from a trade, then 385 lbs on a
  // later screen. A tipped float takes 20-50% of the food and rations keep coming
  // out; neither was itemized.
  it("the unexplained 120 lbs: a tipped wagon and rations add up to it, and each is named", async () => {
    const start = await onTrail((s) => {
      s.supplies.food = 480;
      s.position.miles_traveled = 30;
      s.simulation.days_since_last_event = 0;
    });
    const traded = await choose(start, trade);
    expect(traded.signed_state.state.supplies.food).toBe(505);

    // success roll fails (0.7 or more); food loss 20% + 30% * roll; everything else harmless
    const rolls = [0.8, 0.0787];
    vi.spyOn(Math, "random").mockImplementation(() => rolls.shift() ?? 0.99);
    const seg = historical.segments.find((s: any) => s.river_crossings.some((r: any) => /Wakarusa/.test(r.name)));
    const river = seg.river_crossings.find((r: any) => /Wakarusa/.test(r.name));
    const atRiver = structuredClone(traded.signed_state.state);
    atRiver.position.current_segment_id = seg.id;
    atRiver.position.miles_traveled = river.mile_marker;
    const signed = await sign(atRiver);
    const crossing = await post("/api/river", { signed_state: signed, crossing_id: river.id, choice: "caulk" });
    const lost = crossing.ledger.find((e) => e.item === "food")!;
    expect(lost.cause).toBe(`Wagon tipped in ${river.name}`);
    expect(crossing.narrative).toContain(`Lost ${-lost.delta}lbs of food`);
    const day = await post("/api/advance", { signed_state: crossing.signed_state });
    const all = [...crossing.ledger, ...day.ledger].filter((e) => e.item === "food");
    expect(all.reduce((n, e) => n + e.delta, 0)).toBeCloseTo(day.signed_state.state.supplies.food - 505, 1);
    expect(day.ledger.filter((e) => e.item === "food").every((e) => e.cause === "Trail rations")).toBe(true);
    // One day after the crossing the party stands where the PRD's screen did.
    expect(all[1].total).toBeGreaterThan(375);
    expect(all[1].total).toBeLessThan(395);
  });

  it("the store, landmark rest and trade, camp and sickness all account for themselves", async () => {
    const { signed_state: fresh } = await post("/api/start", { leader_name: "Ezra", member_names: ["Martha", "John", "Sarah", "Tom"], profession: "banker", tone_tier: "medium" });
    const store = await post("/api/store", { signed_state: fresh, purchases: [{ item: "food", quantity: 40 }, { item: "oxen", quantity: 3 }] });
    expectReconciles(fresh.state, store.signed_state.state, store.ledger);

    const fort = historical.landmarks.find((l: any) => /Kearn/.test(l.name));
    const atFort = await onTrail((s) => {
      s.simulation.visited_landmarks.push(fort.id);
      s.party.members[1].health = 40;
      s.party.members[2].disease = { id: "cholera", days_sick: 1, stage: "active", medicine_used_today: false };
    });
    const rest = await post("/api/landmark", { signed_state: atFort, landmark_id: fort.id, action: "rest" });
    expectReconciles(atFort.state, rest.signed_state.state, rest.ledger);
    const bought = await post("/api/landmark", { signed_state: rest.signed_state, landmark_id: fort.id, action: "trade", trade_items: [{ item: "Flour (100 lb)", quantity: 1 }] });
    expectReconciles(rest.signed_state.state, bought.signed_state.state, bought.ledger);
    expect(bought.ledger.find((e) => e.item === "food")).toMatchObject({ delta: 100 });
    const camp = await post("/api/camp", { signed_state: bought.signed_state });
    expectReconciles(bought.signed_state.state, camp.signed_state.state, camp.ledger);
    expect(camp.ledger.some((e) => e.item === "medicine" && /John sick with/.test(e.cause))).toBe(true);
  });

  it("whole runs reconcile, whatever happens in them", async () => {
    for (let run = 0; run < 12; run++) {
      let at = await onTrail((s) => { s.settings.pace = run % 2 ? "grueling" : "steady"; s.supplies.food = 200 + run * 60; });
      for (let step = 0; step < 60; step++) {
        const res = await post("/api/advance", { signed_state: at });
        expectReconciles(at.state, res.signed_state.state, res.ledger);
        at = res.signed_state;
        if (res.trigger === "arrival" || res.trigger === "wipe") break;
        let next: Answer | null = null;
        if (res.trigger === "event") next = await post("/api/choice", { signed_state: at, event: res.trigger_data, choice_index: step % res.trigger_data.choices.length });
        else if (res.trigger === "river") {
          const river = historical.segments.flatMap((s: any) => s.river_crossings).find((r: any) => r.id === res.trigger_data.id);
          next = await post("/api/river", { signed_state: at, crossing_id: river.id, choice: step % 2 ? "ford" : "caulk" });
        }
        if (next) { expectReconciles(at.state, next.signed_state.state, next.ledger); at = next.signed_state; }
      }
    }
  });

  it("goods are sold whole", async () => {
    const fort = historical.landmarks.find((l: any) => /Kearn/.test(l.name));
    const at = await onTrail((s) => { s.simulation.visited_landmarks.push(fort.id); });
    await expect(post("/api/landmark", { signed_state: at, landmark_id: fort.id, action: "trade", trade_items: [{ item: "Flour (100 lb)", quantity: 0.01 }] }))
      .rejects.toThrow(/invalid_trade_item/);
  });

  it("the ledger never enters the signed state", async () => {
    const hunt = await post("/api/hunt", { signed_state: await onTrail(), ammo_spent: 5 });
    expect(hunt.signed_state.state).not.toHaveProperty("ledger");
    expect(await verifyState(hunt.signed_state.state, hunt.signed_state.signature, env.HMAC_SECRET)).toBe(true);
  });
});
