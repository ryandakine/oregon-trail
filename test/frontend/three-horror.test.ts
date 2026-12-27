// The horror tone on the low graphics tier (what phones run). There is no grade
// pass there: the browser drains the 3D canvas and lays a cold lift, a vignette
// and film grain over it. The bar is the high tier's own frame, taken here at
// the same mile, weather and time, so a phone player gets the same horror.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Page } from "playwright";
import { startHarness, GPU_ARGS, type Harness } from "./harness";

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = { __three: any };
type Look = { bands: number[][]; corner: number; centre: number; sd: number[]; hash: number };
const SCROLL = 200;
const STORM: Record<number, string> = { 120: "rain", 975: "dust", 1500: "snow" };
// Drawn in software (CI), the browser rounds every see-through layer down, which
// leaves the whole low-tier picture 1 to 1.5 levels of 255 darker than a
// graphics card leaves it (measured). That is let pass there and nowhere else.
const ROUNDING = GPU_ARGS ? 0 : 1.5;
const BANDS = ["sky", "middle", "ground"], CHANNELS = ["red", "green", "blue"];

describe("3D horror tone on the low tier", () => {
  let highGame: Harness, lowGame: Harness, high: Page, low: Page;

  const open = async ({ page, url }: Harness, gfx: string) => {
    // Small until it is loaded and held still: CI draws in software, where the
    // moving world would starve the model downloads.
    await page.setViewportSize({ width: 320, height: 200 });
    await page.goto(`${url}/?gfx=${gfx}`, { waitUntil: "domcontentloaded" });
    // Every model swaps in when it lands; wait, or two "same" frames may differ.
    await page.waitForFunction(() => {
      const t = (window as unknown as W).__three;
      return t?.ready && t.wagonModel === "glb" && t.teamModel === "glb" && t.walkerModels.every((m: string) => m === "glb");
    }, null, { timeout: 60000, polling: 250 });
    // Only the 3D picture and what is laid over it, without the title screen.
    await page.addStyleTag({ content: "canvas:not(#three-canvas):not(#probe), #html-overlay, #rotate-hint { visibility: hidden !important; }" });
    // Both worlds stand still, and the title screen stops drawing, between frames.
    await page.evaluate(() => { (window as any).k.quit(); (window as unknown as W).__three.freezeAt(0); });
    await page.setViewportSize({ width: 915, height: 412 });
    await page.waitForFunction(() => Math.abs((window as unknown as W).__three.camera.aspect - 915 / 412) < 0.01, null, { polling: 100 });
    return page;
  };

  const pose = (page: Page, miles: number, what: string, tone = "high", d = SCROLL) => page.evaluate(([m, w, kind, tn, dd]) => {
    const t = (window as unknown as W).__three;
    t.show(); t.setGrade(tn); t.setMiles(m);
    t.preset(w === "death" ? "death" : "travel", { name: "Beth", date: "May 1, 1848", cause: "Cholera" });
    t.setWeather(w === "storm" ? kind : "none", w === "storm" ? 1 : 0);
    return t.freezeAt(dd).calls as number;
  }, [miles, what, STORM[miles] ?? "rain", tone, d] as [number, string, string, string, number]);

  // The page as the player sees it, layers and all.
  const look = async (page: Page): Promise<Look> => {
    const png = (await page.screenshot()).toString("base64");
    return page.evaluate(async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext("2d", { willReadFrequently: true })!; g.drawImage(bmp, 0, 0);
      const { width: w, height: ht } = c;
      const box = (x: number, y: number, bw: number, bh: number) => {
        const px = g.getImageData(x, y, bw, bh).data, n = px.length / 4, rgb = [0, 0, 0];
        let sum = 0, sq = 0, hash = 0;
        for (let i = 0; i < px.length; i += 4) {
          for (let j = 0; j < 3; j++) rgb[j] += px[i + j] / n;
          const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
          sum += l / n; sq += l * l / n;
          hash = (Math.imul(hash, 31) + (px[i] << 16) + (px[i + 1] << 8) + px[i + 2]) | 0;
        }
        return { rgb, mean: sum, sd: Math.sqrt(Math.max(0, sq - sum * sum)), hash };
      };
      const q = Math.floor(ht / 4), third = Math.floor(ht * 2 / 3);
      const corners = [[0, 0], [w - 64, 0], [0, ht - 64], [w - 64, ht - 64]].map(([x, y]) => box(x, y, 64, 64).mean);
      const sd: number[] = [];
      for (let x = 0; x + 64 <= w; x += 32) sd.push(box(x, 0, 64, 64).sd);
      return {
        bands: [box(0, 0, w, q).rgb, box(0, q, w, third - q).rgb, box(0, third, w, ht - third).rgb],
        corner: corners.reduce((a, b) => a + b) / 4,
        centre: box((w >> 1) - 32, (ht >> 1) - 32, 64, 64).mean,
        sd, hash: box(0, 0, w, ht).hash,
      };
    }, png);
  };
  const shot = async (page: Page, ...args: [number, string, string?, number?]) => { await pose(page, ...args); return look(page); };

  beforeAll(async () => {
    // A browser each: two pages of one browser starve each other where it draws in software.
    highGame = await startHarness({ args: GPU_ARGS, blockServiceWorkers: true });
    high = await open(highGame, "high");
    lowGame = await startHarness({ args: GPU_ARGS, blockServiceWorkers: true });
    low = await open(lowGame, "low");
  }, 150000);

  afterAll(async () => { await highGame?.stop(); await lowGame?.stop(); });

  for (const miles of [120, 975, 1500]) for (const what of ["clear", "storm", "death"]) {
    it(`mile ${miles}, ${what}: the colour, falloff and grain of the high tier`, async () => {
      const a = await shot(low, miles, what), b = await shot(high, miles, what);
      const off: string[] = [];
      BANDS.forEach((band, i) => CHANNELS.forEach((ch, j) => {
        const got = a.bands[i][j], want = b.bands[i][j];
        const limit = (want < 40 ? 6 : want * 0.08) + ROUNDING;
        if (Math.abs(got - want) > limit) off.push(`${band} ${ch}: ${got.toFixed(1)}, high tier ${want.toFixed(1)}`);
      }));
      expect(off).toEqual([]);
      // The corner level that would give this centre the high tier's falloff.
      const corner = a.centre * b.corner / b.centre;
      expect(Math.abs(a.corner - corner), `corner to centre ${(a.corner / a.centre).toFixed(3)}, high tier ${(b.corner / b.centre).toFixed(3)}`)
        .toBeLessThanOrEqual(corner * 0.1 + ROUNDING);
      const patch = b.sd.indexOf(Math.min(...b.sd)); // the flattest sky
      expect(a.sd[patch]).toBeGreaterThanOrEqual(Math.max(1.5, 0.6 * b.sd[patch]));
    });
  }

  it("a dust storm hides the wagon no more than it does on the high tier", async () => {
    // How far the pale cover stands out from the murk beside it, as the player sees it.
    const contrast = async (page: Page) => {
      await pose(page, 975, "storm");
      const png = (await page.screenshot()).toString("base64");
      return page.evaluate(async (b64) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
        const g = c.getContext("2d")!; g.drawImage(bmp, 0, 0);
        const mean = (x: number) => { const px = g.getImageData(x, 110, 130, 50).data; let l = 0; for (let i = 0; i < px.length; i += 4) l += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; return l / (px.length / 4); };
        return mean(400) - mean(60);
      }, png);
    };
    const a = await contrast(low), b = await contrast(high);
    expect(b).toBeGreaterThan(20);
    expect(a, `cover against murk ${a.toFixed(1)}, high tier ${b.toFixed(1)}`).toBeGreaterThan(b * 0.8);
  });

  it("the fog wall is the high tier's own colour, and other tones keep theirs", async () => {
    // Fog so thick that nothing else is left, read straight off the 3D canvas,
    // with the high tier's own grade out of the way.
    const wall = (page: Page, miles: number, what: string, tone: string) => pose(page, miles, what, tone).then(() => page.evaluate(() => {
      const t = (window as unknown as W).__three, grade = t.composer?.passes.at(-1), out = t.composer?.passes.at(-2);
      if (grade) { grade.enabled = false; out.renderToScreen = true; }
      if (t.scene.fog.isFogExp2) t.scene.fog.density = 10; else { t.scene.fog.near = 0; t.scene.fog.far = 0.01; }
      t.renderOnce();
      if (grade) grade.enabled = true;
      const c = document.createElement("canvas"); c.width = innerWidth; c.height = innerHeight;
      const g = c.getContext("2d")!; g.drawImage(document.getElementById("three-canvas") as HTMLCanvasElement, 0, 0, c.width, c.height);
      return { seen: [...g.getImageData(20, 200, 1, 1).data].slice(0, 3), set: t.scene.fog.color.toArray() as number[] };
    }));
    for (const miles of [120, 975, 1500]) {
      const a = (await wall(low, miles, "storm", "high")).seen, b = (await wall(high, miles, "storm", "high")).seen;
      a.forEach((v, i) => expect(Math.abs(v - b[i]), `mile ${miles} ${CHANNELS[i]}: ${v}, high tier ${b[i]}`).toBeLessThanOrEqual(2));
      expect((await wall(low, miles, "storm", "medium")).set).toEqual((await wall(high, miles, "storm", "medium")).set);
    }
    // Drawn again and again, it stays the same colour.
    const once = (await wall(low, 975, "storm", "high")).set;
    expect((await wall(low, 975, "storm", "high")).set).toEqual(once);
  });

  it("the grain itself is there: the same sky without it is flatter", async () => {
    const hide = (on: boolean) => low.evaluate((v) => { document.getElementById("three-grain")!.style.visibility = v ? "hidden" : ""; }, on);
    const grainy = await shot(low, 1500, "clear");
    await hide(true);
    const bare = await look(low);
    await hide(false);
    const patch = bare.sd.indexOf(Math.min(...bare.sd));
    // Independent spreads add as squares; the high tier's grain alone is about 3 levels.
    const added = Math.sqrt(grainy.sd[patch] ** 2 - bare.sd[patch] ** 2);
    expect(added).toBeGreaterThan(1.5);
    expect(added).toBeLessThan(4.5);
  });

  it("a storm and the death screen close in further than clear weather", async () => {
    const storm = async (what: string) => {
      await pose(low, 1500, what);
      return low.evaluate(() => Number(document.getElementById("three-grade")!.style.getPropertyValue("--storm")));
    };
    expect(await storm("clear")).toBe(0);
    expect(await storm("storm")).toBe(0.5);  // full snow
    expect(await storm("death")).toBe(0.6);
  });

  it("a frozen frame is the same picture every time, and the grain moves with the loop's clock", async () => {
    const first = (await shot(low, 975, "clear")).hash;
    await shot(low, 120, "storm", "high", 60);
    await shot(low, 120, "clear", "medium", 10);
    expect((await shot(low, 975, "clear")).hash).toBe(first);
    const at = (d: number) => low.evaluate((dd) => { (window as unknown as W).__three.freezeAt(dd); return document.getElementById("three-grain")!.style.transform; }, d);
    const still = await at(200), next = await at(200.2);
    expect(next).not.toBe(still);
    expect(await at(200)).toBe(still);
    // Never so far that the layer's own edge comes into the window.
    const bad = await low.evaluate(() => {
      const t = (window as unknown as W).__three, out: string[] = [];
      for (let i = 0; i < 100; i++) {
        t.freezeAt(i / 12 + 0.01);
        const r = document.getElementById("three-grain")!.getBoundingClientRect();
        if (r.left > 0 || r.top > 0 || r.right < innerWidth || r.bottom < innerHeight) out.push(`${i}: ${r.left},${r.top}`);
      }
      return out;
    });
    expect(bad).toEqual([]);
  });

  it("the page is told only when there is a step to see", async () => {
    await pose(low, 975, "clear");
    const writes = await low.evaluate(() => {
      const t = (window as unknown as W).__three;
      const seen = { storm: 0, grain: 0 };
      const watch = (id: string, key: "storm" | "grain") => {
        const o = new MutationObserver(() => {}); o.observe(document.getElementById(id)!, { attributes: true });
        return () => { seen[key] += o.takeRecords().length; };
      };
      const a = watch("three-grade", "storm"), b = watch("three-grain", "grain");
      // One second at 30 frames, while a storm thickens by a hair.
      for (let i = 0; i < 30; i++) { t.setWeather("rain", 0.5 + i * 0.0002); t.freezeAt(200 + i / 30); a(); b(); }
      t.setWeather("none", 0);
      return seen;
    });
    expect(writes.storm).toBeLessThanOrEqual(1);
    expect(writes.grain).toBeGreaterThan(5);
    expect(writes.grain).toBeLessThanOrEqual(13);
  }, GPU_ARGS ? 30000 : 90000); // thirty frozen frames: 28 s when drawn in software on CI

  it("nothing is laid over the game's own controls", async () => {
    await pose(low, 975, "storm");
    // A canvas like the game's: the page's own rule gives it its place in the stack.
    const rgb = await low.evaluate(() => {
      const c = document.createElement("canvas"); c.id = "probe"; c.width = c.height = 64;
      c.style.cssText = "position:fixed;left:0;top:0;width:64px;height:64px;border-radius:0;";
      const g = c.getContext("2d")!; g.fillStyle = "rgb(212,160,23)"; g.fillRect(0, 0, 64, 64);
      document.body.appendChild(c);
      const layer = getComputedStyle(document.getElementById("three-grade")!);
      return { events: layer.pointerEvents, z: layer.zIndex };
    });
    expect(rgb).toEqual({ events: "none", z: "0" });
    const png = (await low.screenshot({ clip: { x: 8, y: 8, width: 40, height: 40 } })).toString("base64");
    const px = await low.evaluate(async (b64) => {
      document.getElementById("probe")!.remove();
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = document.createElement("canvas"); c.width = c.height = 40;
      const g = c.getContext("2d")!; g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, 40, 40).data, seen = new Set<string>();
      for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
      return [...seen];
    }, png);
    expect(px).toEqual(["212,160,23"]);
  });

  it("the other tones, and the high tier, stay unfiltered", async () => {
    const read = (page: Page) => page.evaluate(() => ({
      crush: document.body.classList.contains("three-crush"),
      filter: getComputedStyle(document.getElementById("three-canvas")!).filter,
      layer: getComputedStyle(document.getElementById("three-grade")!).display,
    }));
    const plain = { crush: false, filter: "none", layer: "none" };
    for (const tone of ["low", "medium"]) { await pose(low, 120, "storm", tone); expect(await read(low), tone).toEqual(plain); }
    await pose(high, 120, "storm");
    expect(await read(high)).toEqual(plain);
    await pose(low, 120, "storm");
    expect(await read(low)).toEqual({ crush: true, filter: expect.stringContaining("saturate"), layer: "block" });
    // Leaving the 3D world takes the layers with it.
    await low.evaluate(() => (window as unknown as W).__three.hide());
    expect((await read(low)).layer).toBe("none");
  });

  it("costs no draw calls and no post chain", async () => {
    for (const what of ["clear", "storm", "death"]) {
      const calls = await pose(low, 975, what);
      const without = await low.evaluate((d) => {
        document.body.classList.remove("three-crush");
        const n = (window as unknown as W).__three.freezeAt(d).calls;
        document.body.classList.add("three-crush");
        return n;
      }, SCROLL);
      expect(calls).toBe(without);
      expect(calls).toBeLessThanOrEqual(220);
    }
    expect(await low.evaluate(() => (window as unknown as W).__three.composer)).toBeNull();
  });

  it("a high-tier game that steps down gets the same layers", async () => {
    await pose(high, 975, "storm");
    const r = await high.evaluate((d) => {
      const t = (window as unknown as W).__three;
      t.setTier("low"); t.freezeAt(d);
      const g = document.getElementById("three-grade")!, n = document.getElementById("three-grain")!;
      return { layer: getComputedStyle(g).display, storm: g.style.getPropertyValue("--storm"), grain: n.style.backgroundImage.startsWith("url("), moved: n.style.transform !== "" };
    }, SCROLL);
    expect(r).toEqual({ layer: "block", storm: "0.8", grain: true, moved: true });
  });

  it("reduced motion: the grain stands still", async () => {
    // Last: it loads the low-tier page again, which reads the setting once.
    await low.emulateMedia({ reducedMotion: "reduce" });
    const page = await open(lowGame, "low");
    const at = async (d: number) => {
      await pose(page, 975, "clear", "high", d);
      return page.evaluate(() => { const s = document.getElementById("three-grain")!.style; return { where: s.transform, drawn: s.backgroundImage.startsWith("url(") }; });
    };
    const first = await at(10);
    expect(first.drawn).toBe(true);
    expect(first.where).not.toBe("");
    for (const d of [10.5, 57, 200]) expect(await at(d)).toEqual(first);
  }, 90000);
});
