// Which renderer this page load gets. 3D is the game; 2D is the hidden backup
// for machines that cannot run it. Nothing here touches window at import time.
//
// Precedence, first match wins:
//   ?test            → 2D (the scene-smoke harness never wants 3D)
//   ?gfx=off         → 2D
//   ?gfx=high|low    → 3D at that tier, and forget a stored fallback
//   ?gfx (any other) → 3D, tier picked for the device, forget a stored fallback
//   stored fallback younger than 7 days → 2D
//   otherwise        → 3D if a hardware-backed WebGL2 context can be made, else 2D

// Holds the time (ms) the frame-rate ladder last gave up on 3D. The old
// `ot_render_mode` key is deliberately never read: it also recorded players the
// old gate dropped to 2D for good.
export const FALLBACK_KEY = "ot_3d_fallback";
export const FALLBACK_MS = 7 * 24 * 60 * 60 * 1000;

// PURE. `gfx` is the ?gfx value, or null when absent. `canWebGL2` is a function
// so the probe only runs when nothing earlier has decided.
export function decideRender({ hasTest, gfx = null, fallbackAt = null, now, canWebGL2 }) {
  const flat = (reason) => ({ use3D: false, forcedTier: null, clearFallback: false, reason });
  if (hasTest) return flat("test");
  if (gfx === "off") return flat("off");
  if (gfx !== null) {
    const forcedTier = gfx === "high" || gfx === "low" ? gfx : null;
    return { use3D: true, forcedTier, clearFallback: true, reason: "forced" };
  }
  const age = now - Number(fallbackAt);
  if (fallbackAt !== null && age >= 0 && age < FALLBACK_MS) return flat("fallback");
  if (!canWebGL2()) return flat("no-webgl2");
  return { use3D: true, forcedTier: null, clearFallback: false, reason: "auto" };
}

// PURE. Unknown figures (undefined) do not count against a device.
export function autoTier({ touchOnly, deviceMemory, cores }) {
  return touchOnly || deviceMemory <= 4 || cores <= 4 ? "low" : "high";
}

export function canWebGL2() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext(); // browsers cap live contexts
    return true;
  } catch {
    return false;
  }
}

function readFallback() {
  try { return localStorage.getItem(FALLBACK_KEY); } catch { return null; }
}

// Uncached: reads the address, storage and the device as they are now.
export function readPlan() {
  const params = new URLSearchParams(window.location.search);
  const decision = decideRender({
    hasTest: params.has("test"),
    gfx: params.get("gfx"),
    fallbackAt: readFallback(),
    now: Date.now(),
    canWebGL2,
  });
  if (decision.clearFallback) {
    try { localStorage.removeItem(FALLBACK_KEY); } catch { /* storage unavailable */ }
  }
  const tier = decision.forcedTier || autoTier({
    touchOnly: isTouchOnly(),
    deviceMemory: navigator.deviceMemory,
    cores: navigator.hardwareConcurrency,
  });
  return { ...decision, tier };
}

let plan = null;
let fellBack = false;

// The decision for this page load, made once.
export function renderPlan() {
  return (plan ??= readPlan());
}

// 3D gave up. `store` also keeps later visits on 2D for a week; without it the
// fallback lasts for this page load only.
export function noteFallback({ store = false } = {}) {
  fellBack = true;
  if (!store) return;
  try { localStorage.setItem(FALLBACK_KEY, String(Date.now())); } catch { /* storage unavailable */ }
}

// Is the 3D world going to draw (now, or once its bundle arrives)?
export function willDraw3D() {
  return renderPlan().use3D && !fellBack;
}

// The "clearly a desktop" test: a fine (mouse) pointer with no coarse (touch) one.
export function isDesktopPointer() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(pointer: fine)").matches
    && !window.matchMedia("(pointer: coarse)").matches;
}

// Clearly a touch-only device (phone/tablet).
export function isTouchOnly() {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(pointer: coarse)").matches
    && !window.matchMedia("(pointer: fine)").matches;
}

// Test hook: the frontend suite is Playwright-only (no Node import path), so the
// helpers are exercised via page.evaluate(window.__renderMode.*).
if (typeof window !== "undefined") {
  window.__renderMode = {
    FALLBACK_KEY, FALLBACK_MS, decideRender, autoTier, canWebGL2, readPlan, renderPlan,
    noteFallback, willDraw3D, isDesktopPointer, isTouchOnly,
  };
}
