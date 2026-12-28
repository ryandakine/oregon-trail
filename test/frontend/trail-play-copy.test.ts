// The wait screen and the service-worker stamp are what a returning player
// actually gets. A mismatched placeholder skips the stamp, so the old game
// stays in the browser after a deploy.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("trail play copy", () => {
  it("deploy stamps the cache name that is committed in sw.js", () => {
    const sw = readFileSync("public/sw.js", "utf8");
    const deploy = readFileSync("scripts/deploy-pages.sh", "utf8");
    const cache = sw.match(/const CACHE_NAME = '([^']+)'/);
    const placeholder = deploy.match(/SW_PLACEHOLDER="([^"]+)"/);
    expect(cache?.[1]).toBeTruthy();
    expect(placeholder?.[1]).toBe(cache?.[1]);
  });

  it("the wait screen does not name Claude", () => {
    const lines = readFileSync("public/lib/wait-line.mjs", "utf8");
    expect(lines).toContain("Writing what happens next…");
    expect(lines + readFileSync("public/main.js", "utf8")).not.toMatch(/by Claude/i);
  });
});
