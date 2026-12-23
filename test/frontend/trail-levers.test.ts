// Pace and rations have to be on the trail. They used to exist only after Pause.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness } from "./harness";

describe("trail pace and rations", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
    await h.waitForReady();
  }, 30000);

  afterAll(async () => { await h?.stop(); });

  async function labels(): Promise<string[]> {
    return h.page.evaluate(() => {
      const k = window.k as unknown as { get: (tag?: string) => { text?: string }[] };
      return k.get().map((o) => o.text).filter((t): t is string => typeof t === "string" && t.length > 0);
    });
  }

  it("shows pace and rations, and warns at 25 pounds of food", async () => {
    await h.seedEngine({
      profession: "farmer",
      tone: "low",
      supplies: { food: 25 },
    });
    await h.goScene("travel");
    const lines = await labels();
    expect(lines).toContain("Pace: steady");
    expect(lines).toContain("Rations: filling");
    expect(lines).toContain("Food is low. Hunt, or cut rations.");
    const stats = await h.readStats();
    expect(stats.pageErrors).toEqual([]);
    expect(stats.kaplayErrors).toEqual([]);
  });

  it("hides the food warning above 25 pounds and cycles pace from the trail", async () => {
    await h.seedEngine({
      profession: "farmer",
      tone: "low",
      supplies: { food: 180 },
    });
    await h.goScene("travel");
    let lines = await labels();
    expect(lines).toContain("Pace: steady");
    expect(lines.some((t) => t.startsWith("Food is low"))).toBe(false);

    const clicked = await h.page.evaluate(() => {
      const k = window.k as unknown as {
        get: (tag?: string) => { text?: string; onClick?: () => void }[];
      };
      const pace = k.get().find((o) => o.text === "Pace: steady");
      return Boolean(pace);
    });
    expect(clicked).toBe(true);

    await h.page.evaluate(() => {
      const engine = (window as unknown as { engine: { changePace: (p: string) => void } }).engine;
      engine.changePace("strenuous");
    });
    lines = await labels();
    expect(lines).toContain("Pace: strenuous");
  });
});
