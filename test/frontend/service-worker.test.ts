// The host answers a missing file with the home page and HTTP 200. If the
// service worker kept that under a model's or script's name, the file would
// stay broken for that visitor until the next deploy.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

type FetchEvent = { request: { url: string; mode: string }; respondWith(p: Promise<unknown>): void };

function worker(contentType: string) {
  const kept: string[] = [];
  const on: Record<string, (e: FetchEvent) => void> = {};
  const src = readFileSync(path.resolve(__dirname, "../../public/sw.js"), "utf8");
  vm.runInNewContext(src, {
    URL,
    self: { addEventListener: (n: string, f: (e: FetchEvent) => void) => { on[n] = f; }, location: { origin: "https://game.test" } },
    caches: { match: async () => undefined, open: async () => ({ put: (r: { url: string }) => { kept.push(r.url); } }) },
    fetch: async () => new Response("x", { status: 200, headers: { "content-type": contentType } }),
  });
  return async (url: string, mode = "cors") => {
    let answer: Promise<unknown> = Promise.resolve();
    on.fetch({ request: { url, mode }, respondWith: (p) => { answer = p; } });
    await answer;
    await new Promise((r) => setTimeout(r, 0));
    return kept.length > 0;
  };
}

describe("service worker cache", () => {
  it("keeps a real model file", async () => {
    expect(await worker("model/gltf-binary")("https://game.test/assets/models/wagon.glb")).toBe(true);
  });
  it("does not keep a web page that came back under a model's or script's name", async () => {
    expect(await worker("text/html; charset=utf-8")("https://game.test/assets/models/wagon.glb")).toBe(false);
    expect(await worker("text/html")("https://game.test/three/bootstrap.mjs")).toBe(false);
  });
  it("still keeps pages the player actually visits", async () => {
    expect(await worker("text/html")("https://game.test/", "navigate")).toBe(true);
  });
});
