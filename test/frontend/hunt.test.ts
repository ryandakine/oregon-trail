// The hunt in a real browser, by finger, mouse and keys: a tap where an animal
// stands brings it down, at phone shapes and in the bars beside the 4:3 frame,
// in 3D and in the 2D backup. What the field decides is tested in
// hunt-field.test.ts; here it is that the screen, the lens and the field agree.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { startHarness, GPU_ARGS, type Harness } from "./harness";
import { huntHerd, scoreHunt } from "../../public/lib/hunt-plan.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const PHONE = { width: 915, height: 412 };
const UPRIGHT = { width: 412, height: 915 };

const stateFor = (ammo: number, miles = 100) => ({
  party: { leader_name: "Ryan", members: [{ name: "Beth", health: 100, alive: true, sanity: 90, morale: 80, disease: null }] },
  supplies: { food: 180, ammo, clothing: 3, spare_parts: 2, medicine: 2, money: 40000, oxen: 6 },
  position: { current_segment_id: "seg_01", miles_traveled: miles, date: "1848-05-01" },
  settings: { pace: "steady", rations: "filling", tone_tier: "medium", challenge_id: null }, journal: [], deaths: [],
  simulation: { starvation_days: 0, days_since_last_event: 0, resolved_crossings: [], visited_landmarks: [], pending_event_hash: null, pending_event_trigger: null, landmark_rest_used: [], bitter_path_taken: "none" },
  meta: { run_id: "test-run", event_count: 0 },
});

// A stand-in for the worker's /api/hunt: the same herd and the same count.
async function serveHunts(page: Page, sent: Any[], fail: { times: number; status?: number }) {
  await page.route("**/api/hunt", async (r) => {
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers });
    const body = r.request().postDataJSON();
    sent.push(body);
    if (fail.times-- > 0) return fail.status ? r.fulfill({ status: fail.status, headers, json: { error: "no" } }) : r.abort();
    const { signed_state, shots } = body;
    const results = scoreHunt(huntHerd(signed_state.signature), shots);
    signed_state.state.supplies.ammo -= shots.length;
    signed_state.state.supplies.food += results.food_gained;
    return r.fulfill({ headers, json: { signed_state: { state: signed_state.state, signature: "after" }, results } });
  });
}

// Drawn in software a tap can take a second to arrive, longer than the moment the
// hunt gives a tap that was meant for the screen before. Those cases stop its clock.
const holdClock = (page: Page) => page.evaluate(() => { const at = performance.now(); performance.now = () => at; });
const freeClock = (page: Page) => page.evaluate(() => { delete (performance as Any).now; });
/** Let the game draw: what a tap did shows a frame or two later. */
const frames = (page: Page, n = 3) => page.evaluate((m) => new Promise<void>((done) => { const f = () => (m-- > 0 ? requestAnimationFrame(f) : done()); f(); }), n);

async function openHunt(page: Page, { ammo = 48, signature = "b", miles = 100, settle = true } = {}) {
  if (!settle) await holdClock(page);
  await page.evaluate(([state, sig]) => {
    const e = window.engine as Any;
    if (e.state === "HUNTING") e.transition("TITLE");
    e.hunt = null; // the wait below is for the new one, once the curtain has dimmed the old
    e._busy = null;
    e.signedState = { state, signature: sig };
    e.pauseAdvance();
    e.transition("HUNTING");
  }, [stateFor(ammo, miles), signature] as [unknown, string]);
  await page.waitForFunction(() => (window.k as Any).getSceneName() === "hunting" && (window.engine as Any).hunt && document.getElementById("hunt-sight"), null, { timeout: 20000 });
  if (settle) await frames(page); // the first one in 3D can take a slow machine a second
  if (settle) await page.waitForTimeout(650); // the hunt ignores the tail of a double tap, and a second Enter
}
const field = (page: Page) => page.evaluate(() => {
  const f = (window.engine as Any).hunt?.field;
  return f && { shots: f.shots, over: f.over, why: f.why, left: f.roundsLeft, food: f.score.food_gained, limit: f.limit };
});
const texts = (page: Page) => page.evaluate(() => (window.k as Any).get("*").filter((o: Any) => o.text && !o.hidden).map((o: Any) => o.text) as string[]);
const sees = (page: Page, text: string) => page.waitForFunction((t) => (window.k as Any).get("*").some((o: Any) => !o.hidden && o.text === t), text, { timeout: 15000 });
/** Run the hunt on without waiting for it: software drawing is slow. */
const skip = (page: Page, ms: number) => page.evaluate((m) => { const f = (window.engine as Any).hunt.field; for (let t = 0; t < m; t += 25) f.step(25); }, ms);
/** Where an animal is on the page right now, in CSS pixels. */
const target = (page: Page) => page.evaluate(() => {
  const f = (window.engine as Any).hunt.field, s = Math.min(innerWidth / 640, innerHeight / 480);
  // One that is standing: drawn in software, a running one is gone between look and tap.
  const clear = f.animals.filter((a: Any) => a.state === "in" && a.speed < 0.2).map((a: Any) => ({ id: a.id, kind: a.kind, ...f.boxOf(a) }))
    .map((b: Any) => ({ ...b, px: innerWidth / 2 + (b.x - 320) * s, py: innerHeight / 2 + (b.y - 240) * s }))
    .filter((b: Any) => b.px > 12 && b.px < innerWidth - 12 && Math.abs(b.x - 320) < 190);
  return clear[0] ?? null;
});
const button = (page: Page, label: string) => page.evaluate((l) => {
  const s = Math.min(innerWidth / 640, innerHeight / 480);
  const all = (window.k as Any).get("*") as Any[];
  const words = all.find((o) => o.text === l && !o.hidden && o.pos);
  const bg = all.find((o) => o.is("hunt-button") && !o.hidden && words && Math.abs(o.pos.x + o.width / 2 - words.pos.x) < 2);
  if (!bg) return null;
  return { x: innerWidth / 2 + (bg.pos.x + bg.width / 2 - 320) * s, y: innerHeight / 2 + (bg.pos.y + bg.height / 2 - 240) * s, w: bg.width * s, h: bg.height * s };
}, label);

for (const mode of ["2D backup", "3D"] as const) {
  describe(`hunting on a phone, ${mode}`, () => {
    let h: Harness, browser: Browser, context: BrowserContext, page: Page;
    const sent: Any[] = [], fail: { times: number; status?: number } = { times: 0 };
    const errors: string[] = [];

    beforeAll(async () => {
      h = await startHarness();
      browser = await chromium.launch({ args: GPU_ARGS });
      context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, serviceWorkers: "block" });
      page = await context.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/api/**", (r) => r.abort());
      await serveHunts(page, sent, fail);
      await page.goto(`${h.url}/${mode === "3D" ? "?gfx=low" : "?test=1"}`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => (window.k as Any)?.getSceneName?.() === "title", null, { timeout: 30000 });
      if (mode === "3D") {
        // Software drawing is under the frame-rate ladder's floor: it must not judge this, or the later cases run in 2D.
        await page.evaluate(() => Object.defineProperty(document, "hidden", { get: () => true }));
        await page.waitForFunction(() => Object.values((window as Any).__three?.gameModels ?? { a: 0 }).every((m) => m === "glb"), null, { timeout: 60000 });
      }
    }, 120000);
    afterAll(async () => { await browser?.close(); await h?.stop(); });

    it("a tap on an animal brings meat, and the results count the same shots", async () => {
      await openHunt(page);
      sent.length = 0;
      expect(await texts(page)).toContain("20 rounds");
      expect(await texts(page)).toContain("Tap an animal to shoot");
      let food = 0;
      for (let i = 0; i < 3; i++) {
        const a = await target(page);
        if (!a) { await skip(page, 400); i--; continue; }
        await page.touchscreen.tap(a.px, a.py);
        await page.waitForTimeout(250);
        const f = await field(page);
        expect(f.shots).toHaveLength(i + 1);
        expect(f.shots[i].animal, `shot ${i}`).not.toBeNull();
        food = f.food;
        await skip(page, 1600);
      }
      expect(food).toBeGreaterThan(0);
      expect(await texts(page)).toContain("17 rounds");
      expect(await texts(page)).not.toContain("Tap an animal to shoot");

      const done = (await button(page, "Done"))!;
      expect(Math.min(done.w, done.h)).toBeGreaterThanOrEqual(44); // a thumb
      await page.touchscreen.tap(done.x, done.y);
      await page.waitForFunction((t) => {
        if (!(window.k as Any).get("*").some((o: Any) => !o.hidden && o.text === t)) return false;
        const at = performance.now(); // holdClock, in the frame that shows them
        performance.now = () => at;
        return true;
      }, `You brought back ${food} lb of meat`, { timeout: 15000 });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ ammo_spent: 3, signed_state: { signature: "b" } });
      expect(sent[0].shots).toHaveLength(3);
      // A tap still meant for an animal does not close the results.
      const go = (await button(page, "Continue"))!;
      await page.touchscreen.tap(go.x, go.y);
      await frames(page);
      expect(await page.evaluate(() => (window.engine as Any).state)).toBe("HUNTING");
      await freeClock(page);
      await page.waitForTimeout(1100);
      await page.touchscreen.tap(go.x, go.y);
      await page.waitForFunction(() => (window.engine as Any).state === "TRAVEL" && (window.engine as Any).hunt === null, null, { timeout: 5000 });
      expect(await page.evaluate(() => !!document.getElementById("hunt-sight"))).toBe(false);
      expect(await page.evaluate(() => (window.engine as Any).supplies.ammo)).toBe(45);
      expect(errors).toEqual([]);
    }, 60000);

    it("leaving before the first shot sends nothing and costs nothing", async () => {
      await openHunt(page);
      sent.length = 0;
      const out = (await button(page, "Leave"))!;
      // Just outside the button is still the button, not a shot.
      await page.touchscreen.tap(out.x - out.w / 2 - 6, out.y);
      await frames(page);
      expect((await field(page)).shots).toEqual([]);
      await page.touchscreen.tap(out.x, out.y);
      await page.waitForFunction(() => (window.engine as Any).state === "TRAVEL", null, { timeout: 5000 });
      expect(sent).toEqual([]);
      expect(await page.evaluate(() => (window.engine as Any).supplies.ammo)).toBe(48);
    }, 40000);

    it("the second tap of a double tap on Hunt is not a shot", async () => {
      await openHunt(page, { settle: false });
      await page.touchscreen.tap(400, 250);
      await frames(page);
      expect((await field(page)).shots).toEqual([]);
      expect(await texts(page)).toContain("Leave");
      await freeClock(page);
    }, 40000);

    it("a dropped connection keeps the shots, and Try again sends the same ones", async () => {
      await openHunt(page, { ammo: 5 });
      expect((await field(page)).limit).toBe(5);
      sent.length = 0;
      fail.times = 1;
      await page.touchscreen.tap(PHONE.width / 2, 90); // into the sky
      await page.waitForTimeout(200);
      const done = (await button(page, "Done"))!;
      await page.touchscreen.tap(done.x, done.y);
      await sees(page, "The meat is not counted yet");
      await page.waitForTimeout(500);
      const again = (await button(page, "Try again"))!;
      await page.touchscreen.tap(again.x, again.y);
      await sees(page, "No meat this time");
      expect(sent).toHaveLength(2);
      expect(sent[1].shots).toEqual(sent[0].shots);
      expect(sent[0].shots).toEqual([{ t: 0, animal: null }]);
      await page.waitForTimeout(1100);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => (window.engine as Any).state === "TRAVEL", null, { timeout: 5000 });
    }, 40000);

    it("by keys: arrows aim, space shoots", async () => {
      await openHunt(page);
      await page.keyboard.down("ArrowRight");
      await page.waitForTimeout(400);
      await page.keyboard.up("ArrowRight");
      const at = await page.evaluate(() => document.getElementById("hunt-sight")!.getBoundingClientRect().left);
      expect(at).toBeGreaterThan(PHONE.width / 2 - 20);
      await page.keyboard.press("Space");
      await page.waitForTimeout(200);
      expect((await field(page)).shots).toHaveLength(1);
      expect(await page.evaluate(() => (window.k as Any).get("focusRing").length)).toBe(0); // arrows aim here; no button is marked
      // D is the Done button, then the arrows and Enter have the results.
      await page.keyboard.press("d");
      await page.waitForFunction(() => (window.k as Any).get("focusRing").some((r: Any) => !r.hidden), null, { timeout: 15000 });
      expect(await button(page, "Continue")).not.toBeNull();
      await page.waitForTimeout(1100);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => (window.engine as Any).state === "TRAVEL", null, { timeout: 5000 });
      expect(errors).toEqual([]);
    }, 40000);

    it("paused, the meadow stands still and nothing can be shot", async () => {
      await openHunt(page);
      await page.click("#pause-button");
      const clock = () => page.evaluate(() => (window.engine as Any).hunt.field.now as number);
      const at = await clock();
      await page.waitForTimeout(350); // a panel ignores the first moment of keys
      await page.keyboard.press("Space"); // on the panel's own button: resume
      await page.waitForFunction(() => !(window.engine as Any).paused, null, { timeout: 5000 });
      expect((await field(page)).shots).toHaveLength(0);
      await page.keyboard.press("p");
      const held = await clock();
      expect(held).toBeGreaterThanOrEqual(at);
      await page.touchscreen.tap(PHONE.width / 2, 90);
      await page.waitForTimeout(700);
      expect(await clock()).toBe(held);
      expect((await field(page)).shots).toHaveLength(0);
      await page.keyboard.press("p");
      await page.waitForFunction((c) => (window.engine as Any).hunt.field.now > c, held, { timeout: 5000 });
    }, 40000);

    if (mode === "2D backup") {
      it("a tap beside the drawn meadow costs nothing", async () => {
        await openHunt(page);
        await page.touchscreen.tap(20, PHONE.height / 2);
        await frames(page);
        expect((await field(page)).shots).toHaveLength(0);
        await page.touchscreen.tap(PHONE.width / 2, PHONE.height / 2);
        await page.waitForFunction(() => (window.engine as Any).hunt.field.shots.length === 1, null, { timeout: 5000 });
      }, 30000);
      return;
    }

    it("an animal in the bar beside the game's frame can be shot too", async () => {
      await openHunt(page);
      expect(await page.evaluate(() => (window as Any).__three.active)).toBe(true); // 2D has no bars to shoot in
      // The bars are where animals come in and run off, and drawn in software one
      // is gone between look and tap: hold the meadow still for the shot.
      const a = await page.evaluate(() => {
        const f = (window.engine as Any).hunt.field, s = Math.min(innerWidth / 640, innerHeight / 480);
        for (let t = 0; t < 30000 && !f.over; t += 25) {
          f.step(25);
          for (const x of f.animals) {
            const b = f.boxOf(x), px = innerWidth / 2 + (b.x - 320) * s;
            if (x.state !== "in" || Math.abs(b.x - 320) < 345 || px < 12 || px > innerWidth - 12) continue;
            f.step = () => {};
            return { id: x.id, px, py: innerHeight / 2 + (b.y - 240) * s };
          }
        }
        return null;
      });
      expect(a).not.toBeNull();
      await page.touchscreen.tap(a!.px, a!.py);
      await page.waitForFunction(() => (window.engine as Any).hunt.field.shots.length === 1, null, { timeout: 10000 });
      expect((await field(page)).shots[0].animal).toBe(a!.id);
    }, 90000);

    it("each animal stands on the screen where the field has it, at every window shape", async () => {
      const off: string[] = [];
      for (const size of [PHONE, UPRIGHT, { width: 640, height: 480 }, { width: 1280, height: 800 }]) {
        await page.setViewportSize(size);
        await openHunt(page, { signature: `shape ${size.width}` });
        await skip(page, 4000);
        await page.waitForTimeout(300);
        off.push(...await page.evaluate(() => {
          const t = (window as Any).__three, f = (window.engine as Any).hunt.field, s = Math.min(innerWidth / 640, innerHeight / 480);
          t.freezeAt(120);
          t.camera.updateMatrixWorld(true);
          const v = new t.THREE.Vector3(), bad: string[] = [];
          const drawn = t.scene.getObjectByName("game").children.filter((o: Any) => o.visible);
          const up = f.animals.filter((a: Any) => a.state === "in");
          if (drawn.length !== up.length) bad.push(`${drawn.length} drawn, ${up.length} in the field`);
          for (const a of up) {
            const b = f.boxOf(a), tall = { deer: 1.65, buffalo: 1.95, rabbit: 0.73 }[a.kind as "deer"];
            const near = Math.min(...drawn.map((o: Any) => {
              v.copy(o.position); v.y += tall / 2; v.project(t.camera);
              return Math.hypot((v.x * innerWidth) / 2 - (b.x - 320) * s, (-v.y * innerHeight) / 2 - (b.y - 240) * s);
            }));
            if (near > 1.5) bad.push(`${innerWidth}x${innerHeight} ${a.kind}: ${near.toFixed(1)} px off`);
          }
          t.unfreeze();
          return bad;
        }));
      }
      await page.setViewportSize(PHONE);
      expect(off).toEqual([]);
    }, 90000);

    it("the whole meadow is level, and a hunt stays well inside the phone's draw calls", async () => {
      const r = await page.evaluate(() => {
        const t = (window as Any).__three, out: string[] = [];
        let calls = 0;
        for (const miles of [0, 100, 594, 950, 1250, 1424, 1550, 1800]) {
          const at = -miles / 3; // the trail runs down the Z axis
          t.setMiles(miles); t.preset("travel"); t.freezeAt(at);
          t.preset("hunting");
          calls = Math.max(calls, t.freezeAt(at).calls);
          const g = t.scene.getObjectByName("game").children.filter((o: Any) => o.visible);
          for (const o of g) {
            const gap = t.terrain.heightAt(o.position.x, at + o.position.z) - o.position.y;
            if (Math.abs(gap) > 0.02) out.push(`mile ${miles}: ${gap.toFixed(2)}`);
          }
        }
        t.preset("travel"); t.unfreeze();
        return { out, calls };
      });
      expect(r.out).toEqual([]);
      expect(r.calls).toBeLessThanOrEqual(193); // what the old hunt cost
    }, 60000);
  });
}
