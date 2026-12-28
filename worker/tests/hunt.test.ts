import { describe, it, expect } from "vitest";
import { handleHunt } from "../src/index";
import { createInitialState } from "../src/state";
import { signState } from "../src/hmac";
import type { GameState, HuntResult, SignedGameState } from "../src/types";
import {
  FOOD_CAP, GAME, HUNT_MS, MAX_ROUNDS, RELOAD_MS, huntHerd, rollHunt, scoreHunt, type HuntAnimal,
} from "../../public/lib/hunt-plan.mjs";

const SECRET = "test-secret";
const ENV = { HMAC_SECRET: SECRET } as never;
const SIGNATURES = Array.from({ length: 1000 }, (_, i) => `signature ${i}`);

/** Every animal of a herd shot dead, one shot per reload. */
function perfect(herd: HuntAnimal[]) {
  const aim = herd.flatMap((a) => Array.from({ length: GAME[a.kind].hits }, () => a.id));
  return aim.map((animal, i) => ({ t: i * RELOAD_MS, animal }));
}
const worth = (herd: HuntAnimal[]) => herd.reduce((lb, a) => lb + GAME[a.kind].food, 0);

describe("the herd", () => {
  it("is the same every time for one signature, and differs between signatures", () => {
    for (const s of SIGNATURES) expect(huntHerd(s)).toEqual(huntHerd(s));
    expect(new Set(SIGNATURES.map((s) => JSON.stringify(huntHerd(s)))).size).toBe(1000);
  });

  // Written down, not worked out: an engine that counts differently (the phone
  // and the worker are not the same one) has to fail here.
  it("is exactly this one for a known signature", () => {
    expect(huntHerd("test-signature").map((a) => `${a.kind[0]}${a.side > 0 ? "R" : "L"}${a.lane}`).join(" "))
      .toBe("dR19 rR50 rL70 rL85 dR56 rR46 rL79 dR54 dL16 dL22 rL70 dL75 rL94 dL30 rL36 rR60");
  });

  it("holds 16 animals, 6 to 8 deer and at most 2 bison, and opens on a deer", () => {
    for (const s of SIGNATURES) {
      const herd = huntHerd(s);
      const count = (kind: string) => herd.filter((a) => a.kind === kind).length;
      expect(herd.map((a) => a.id)).toEqual([...herd.keys()]);
      expect(herd).toHaveLength(16);
      expect(herd[0].kind).toBe("deer");
      expect(count("deer")).toBeGreaterThanOrEqual(6);
      expect(count("deer")).toBeLessThanOrEqual(8);
      expect(count("buffalo")).toBeLessThanOrEqual(2);
      expect(worth(herd)).toBeLessThanOrEqual(230);
    }
  });

  it("brings about the meat the old dice did for 20 rounds", () => {
    const mean = (f: (s: string) => number) => SIGNATURES.reduce((sum, s) => sum + f(s), 0) / SIGNATURES.length;
    const old = mean((s) => rollHunt(s, 20).food_gained);
    expect(old).toBeGreaterThan(160);
    expect(old).toBeLessThan(180);
    expect(mean((s) => worth(huntHerd(s)))).toBeGreaterThan(old);
    expect(mean((s) => worth(huntHerd(s)))).toBeLessThan(old * 1.2);
  });
});

describe("scoreHunt", () => {
  const herd = SIGNATURES.map(huntHerd).find((h) => h.some((a) => a.kind === "buffalo"))!;
  const deer = herd.find((a) => a.kind === "deer")!.id;
  const bison = herd.find((a) => a.kind === "buffalo")!.id;

  it("pays each animal's weight once", () => {
    const r = scoreHunt(herd, [{ t: 0, animal: deer }, { t: RELOAD_MS, animal: deer }, { t: 2 * RELOAD_MS, animal: null }]);
    expect(r).toEqual({ shots: 3, hits: { rabbit: 0, deer: 1, buffalo: 0, miss: 2 }, food_gained: 15 });
  });

  it("wants two hits on a bison", () => {
    expect(scoreHunt(herd, [{ t: 0, animal: bison }]).food_gained).toBe(0);
    expect(scoreHunt(herd, [{ t: 0, animal: bison }, { t: RELOAD_MS, animal: bison }])).toEqual(
      { shots: 2, hits: { rabbit: 0, deer: 0, buffalo: 1, miss: 0 }, food_gained: 40 });
  });

  it.each([
    ["before the rifle is loaded", { t: RELOAD_MS - 1, animal: 1 }],
    ["earlier than the shot before it", { t: -5, animal: 1 }],
    ["after dark", { t: HUNT_MS + 1, animal: 1 }],
    ["at no time at all", { animal: 1 }],
    ["at half a millisecond", { t: 2000.5, animal: 1 }],
    ["at an animal that is not in the herd", { t: 2000, animal: 16 }],
    ["at a negative animal", { t: 2000, animal: -1 }],
    ["at a named animal", { t: 2000, animal: "deer" }],
    ["at the list's own length", { t: 2000, animal: "length" }],
    ["nothing", null],
    ["a number", 7],
  ])("a shot %s spends its round and earns nothing", (_what, shot) => {
    const r = scoreHunt(herd, [{ t: 0, animal: null }, shot]);
    expect(r.shots).toBe(2);
    expect(r.food_gained).toBe(0);
    expect(r.hits.miss).toBe(2);
  });

  it("a shot that breaks a rule does not hold up the honest one after it", () => {
    const r = scoreHunt(herd, [{ t: 0, animal: null }, { t: 10, animal: deer }, { t: RELOAD_MS, animal: deer }]);
    expect(r.hits.deer).toBe(1);
  });
});

describe("POST /api/hunt with aimed shots", () => {
  async function signed(ammo = 80, change: (s: GameState) => void = () => {}): Promise<SignedGameState> {
    const { state } = await createInitialState("Alice", ["Ben", "Cora", "Dan", "Eve"], "farmer", "medium", SECRET);
    state.position.miles_traveled = 100;
    state.supplies.ammo = ammo;
    change(state);
    return { state, signature: await signState(state, SECRET) };
  }
  async function hunt(body: unknown) {
    const res = await handleHunt(
      new Request("https://x/api/hunt", { method: "POST", body: JSON.stringify(body) }), ENV, "*");
    const json = await res.json() as { error?: string; results: HuntResult; signed_state: SignedGameState };
    return { status: res.status, ...json };
  }

  it("pays for the animals of this state's own herd, takes the rounds and one day", async () => {
    const s = await signed();
    const herd = huntHerd(s.signature);
    const shots = perfect(herd).slice(0, 5);
    const r = await hunt({ signed_state: s, ammo_spent: 5, shots });
    expect(r.status).toBe(200);
    expect(r.results).toEqual(scoreHunt(herd, shots));
    expect(r.results.food_gained).toBeGreaterThan(0);
    expect(r.signed_state.state.supplies.ammo).toBe(75);
    expect(r.signed_state.state.supplies.food).toBe(s.state.supplies.food + r.results.food_gained);
    expect(Date.parse(r.signed_state.state.position.date) - Date.parse(s.state.position.date)).toBe(86_400_000);
    expect(r.signed_state.signature).toBe(await signState(r.signed_state.state, SECRET));
  });

  it("counts the rounds from the list, not from what the phone says it spent", async () => {
    const s = await signed();
    const r = await hunt({ signed_state: s, ammo_spent: 1, shots: Array.from({ length: 10 }, (_, i) => ({ t: i * RELOAD_MS, animal: null })) });
    expect(r.signed_state.state.supplies.ammo).toBe(70);
  });

  it("gives the same answer to the same hunt sent again, however the signature is spelled", async () => {
    const s = await signed();
    const shots = perfect(huntHerd(s.signature)).slice(0, 8);
    const first = await hunt({ signed_state: s, ammo_spent: 8, shots });
    const again = await hunt({ signed_state: { ...s, signature: s.signature.toUpperCase() }, ammo_spent: 8, shots });
    expect(again.results).toEqual(first.results);
    expect(again.signed_state).toEqual(first.signed_state);
  });

  it("a run saved before the state had a version is paid for the herd its player saw", async () => {
    const s = await signed(80, (st) => {
      const old = st as { state_version?: number; simulation: Partial<GameState["simulation"]> };
      delete old.state_version;
      delete old.simulation.recent_event_titles;
      delete old.simulation.pending_effects;
    });
    const herd = huntHerd(s.signature), shots = perfect(herd).slice(0, 12);
    const r = await hunt({ signed_state: s, ammo_spent: 12, shots });
    expect(r.status).toBe(200);
    expect(r.results).toEqual(scoreHunt(herd, shots));
  });

  it("the most anyone can claim is the one herd, and never over the cap", async () => {
    const s = await signed();
    const herd = huntHerd(s.signature);
    const r = await hunt({ signed_state: s, ammo_spent: 20, shots: perfect(herd).slice(0, MAX_ROUNDS) });
    expect(r.results.food_gained).toBeLessThanOrEqual(Math.min(worth(herd), FOOD_CAP));
  });

  it("refuses more rounds than a hunt or the wagon holds, no rounds, and anything but a list", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i * RELOAD_MS, animal: null }));
    expect(await hunt({ signed_state: await signed(), ammo_spent: 1, shots: many(21) })).toMatchObject({ status: 400, error: "ammo_cap_exceeded: max 20 per hunt" });
    expect(await hunt({ signed_state: await signed(3), ammo_spent: 1, shots: many(4) })).toMatchObject({ status: 400, error: "insufficient_ammo" });
    expect(await hunt({ signed_state: await signed(), ammo_spent: 5, shots: [] })).toMatchObject({ status: 400, error: "invalid_ammo_spent" });
    for (const shots of ["1", 5, { length: 3 }, null]) {
      expect(await hunt({ signed_state: await signed(), ammo_spent: 5, shots })).toMatchObject({ status: 400, error: "invalid_shots" });
    }
  });

  it("still refuses the no-hunting challenge", async () => {
    const s = await signed(80, (st) => { st.settings.challenge_id = "pacifist"; });
    expect(await hunt({ signed_state: s, ammo_spent: 1, shots: [{ t: 0, animal: null }] })).toMatchObject({ status: 400, error: "hunting_not_allowed" });
  });

  it("an older copy of the game, which sends no shots, still gets its dice, and cannot re-roll them", async () => {
    const s = await signed();
    const first = await hunt({ signed_state: s, ammo_spent: 10 });
    expect(first.status).toBe(200);
    expect(first.results).toEqual(rollHunt(s.signature, 10));
    expect((await hunt({ signed_state: { ...s, signature: s.signature.toUpperCase() }, ammo_spent: 10 })).results).toEqual(first.results);
    expect(await hunt({ signed_state: s, ammo_spent: 2.5 })).toMatchObject({ status: 400, error: "invalid_ammo_spent" });
  });
});
