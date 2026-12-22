import { defineConfig } from "vitest/config";

// Two projects — worker (existing fast unit tests) + frontend (Playwright
// scene smokes). Running `vitest run` runs both; filter with
// --project worker or --project frontend.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "worker",
          include: ["worker/tests/**/*.test.ts"],
        },
      },
      {
        test: {
          name: "frontend",
          include: ["test/frontend/**/*.test.ts"],
          // Playwright startup + per-test navigation takes time; the default
          // 5s is too tight for scene smokes that wait for typewriters etc.
          testTimeout: 30000,
          hookTimeout: 30000,
          // Each file starts its own server (free port) and its own chromium,
          // so files are independent. Three at a time keeps the suite inside
          // the commit gate's time limit. CI draws 3D on the CPU of a small
          // machine, where a second browser starves the tests that time a fade.
          pool: "forks",
          poolOptions: { forks: { minForks: 1, maxForks: process.env.CI ? 1 : 3 } },
        },
      },
    ],
  },
});
