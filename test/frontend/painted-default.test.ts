// The painted trail is what every player gets unless they opt out. If the
// default flips back, or the opt-out stops working, players lose the art or
// lose the way back to the drawn scenery.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { startHarness, type Harness } from "./harness";

describe("painted trail default", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness();
    await h.waitForReady();
  }, 30000);

  afterAll(async () => { await h?.stop(); });

  async function openTravel(search: string) {
    await h.page.evaluate((s) => history.replaceState(null, "", s), search);
    await h.seedEngine({ profession: "farmer", tone: "low", supplies: { food: 180 } });
    await h.goScene("travel");
  }

  it("mounts the painted canvas with no address switch", async () => {
    await openTravel("/?test=1");
    await h.page.waitForSelector("#painted-trail", { state: "attached", timeout: 15000 });
    const stats = await h.readStats();
    expect(stats.pageErrors).toEqual([]);
    expect(stats.kaplayErrors).toEqual([]);
  });

  it("removes the painted canvas when the travel scene is left", async () => {
    await h.goScene("title");
    expect(await h.page.$("#painted-trail")).toBeNull();
  });

  it("?illustrated=0 keeps the drawn scenery", async () => {
    await openTravel("/?test=1&illustrated=0");
    await h.page.waitForTimeout(1500);
    expect(await h.page.$("#painted-trail")).toBeNull();
    const stats = await h.readStats();
    expect(stats.pageErrors).toEqual([]);
    await h.page.evaluate(() => history.replaceState(null, "", "/?test=1"));
  });
});
