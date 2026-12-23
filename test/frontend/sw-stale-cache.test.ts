// /lib/* used to be served as immutable for a year. A returning player's browser
// still holds those old modules, and a new service worker that filled its cache
// from them paired old modules with new scenes: a missing export, a blank screen.
// Runs the real public/sw.js in a real browser, since the bug lives in how the
// service worker and the browser's HTTP cache interact.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";

const PUBLIC = path.resolve(__dirname, "../../public");
const PRECACHED = "/lib/draw.mjs";
const RUNTIME = "/lib/juice.mjs"; // not in either sw.js list
const OLD = "export const old = true;";

describe("a returning player with year-old /lib files", () => {
  let server: Server, browser: Browser, page: Page;
  let updated = false;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = (req.url ?? "/").split("?")[0];
      if (url === "/blank") return void res.writeHead(200, { "content-type": "text/html" }).end("<p>");
      const file = path.join(PUBLIC, url === "/" ? "index.html" : url);
      if (!existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end();
      const lib = url.startsWith("/lib/");
      res.writeHead(200, {
        "content-type": /\.m?js$/.test(url) ? "text/javascript" : "application/octet-stream",
        "cache-control": lib ? "public, max-age=31536000, immutable" : "no-cache",
      });
      res.end(lib && !updated ? OLD : readFileSync(file));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/blank`);
  });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const read = (url: string) => page.evaluate((u) => fetch(u).then((r) => r.text()), url);

  it("gets the current files once the new service worker takes over", async () => {
    await read(PRECACHED);
    await read(RUNTIME);
    updated = true;
    // The trap is set: without a service worker the browser still answers from its own copy.
    expect(await read(PRECACHED)).toBe(OLD);
    expect(await read(RUNTIME)).toBe(OLD);

    await page.evaluate(async () => {
      const taken = new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true }));
      await navigator.serviceWorker.register("/sw.js");
      await taken;
    });
    expect(await read(PRECACHED)).toBe(readFileSync(path.join(PUBLIC, PRECACHED), "utf8"));
    expect(await read(RUNTIME)).toBe(readFileSync(path.join(PUBLIC, RUNTIME), "utf8"));
  });
});
