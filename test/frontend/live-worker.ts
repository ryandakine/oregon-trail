// Answers the game's API calls with the real Worker code, so a test can play an
// actual run (signed states, attrition, events) with no network. The live writer
// is unplugged, so events come from the Worker's own fallback stories.
import type { Page } from "playwright";
import worker from "../../worker/src/index";
import { signState } from "../../worker/src/hmac";
import type { GameState } from "../../worker/src/types";

const env = {
  HMAC_SECRET: "test-secret-for-frontend-runs",
  ALLOWED_ORIGIN: "*",
  LLM_PROVIDER: "workers-ai",
  AI: { run: async () => { throw new Error("no live writer in tests"); } },
} as unknown as Parameters<typeof worker.fetch>[1];

let player = 0;

export async function useLiveWorker(page: Page) {
  const ip = `10.0.0.${++player}`; // each suite gets its own rate-limit counter
  const calls: string[] = [];
  let gate: Promise<void> | null = null;
  await page.route("**/api/*", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.continue();
    calls.push(new URL(req.url()).pathname);
    const res = await worker.fetch(new Request(req.url(), {
      method: req.method(),
      headers: { "content-type": "application/json", "CF-Connecting-IP": ip },
      body: req.postData() ?? undefined,
    }), env);
    const body = await res.text();
    await gate;
    await route.fulfill({
      status: res.status,
      headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
      body,
    });
  });
  return {
    calls,
    // Keep the next answers back until the returned function is called.
    hold() {
      let release = () => {};
      gate = new Promise((r) => { release = () => { gate = null; r(); }; });
      return release;
    },
    sign: async (state: GameState) => ({ state, signature: await signState(state, env.HMAC_SECRET) }),
  };
}
