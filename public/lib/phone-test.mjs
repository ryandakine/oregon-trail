// Phone frame-rate test (PRD OT-04). Loaded only when the address has
// ?phonetest, so a normal player never downloads or runs it.
//
// It watches a real play session and reports, per screen: average frame rate,
// 1% low (the average of the slowest 1% of frames), worst frame, input lag and
// layout trouble, plus load time. Figures are kept apart by renderer (3D high,
// 3D low, 2D) and by window size, so a fold phone's two screens do not mix.

export const REQUIRED = ["title", "store", "travel", "event", "river", "hunting"];
export const GATE = { avg: 30, low: 20 };

// PURE. Frame times in ms → the figures the gate is judged on.
export function frameStats(deltas) {
  if (!deltas.length) return null;
  const total = deltas.reduce((a, b) => a + b, 0);
  const slowest = [...deltas].sort((a, b) => b - a).slice(0, Math.max(1, Math.round(deltas.length / 100)));
  const slowAvg = slowest.reduce((a, b) => a + b, 0) / slowest.length;
  const r1 = (n) => Math.round(n * 10) / 10;
  return {
    frames: deltas.length,
    seconds: r1(total / 1000),
    avg: r1((deltas.length * 1000) / total),
    low: r1(1000 / slowAvg),
    worstMs: Math.round(slowest[0]),
  };
}

export function startPhoneTest(engine, { build = null } = {}) {
  const buckets = new Map();
  const load = { title: null, world3D: null };
  let last = null;

  const scene = () => window.k?.getSceneName?.() || "loading";
  const renderer = () => {
    if (!document.body.classList.contains("three-on")) return "2D";
    return `3D ${window.__three?.tier || window.__renderMode?.renderPlan?.().tier || ""}`.trim();
  };
  const bucket = () => {
    const parts = { scene: scene(), renderer: renderer(), size: `${innerWidth}x${innerHeight}` };
    const key = Object.values(parts).join("|");
    if (!buckets.has(key)) {
      buckets.set(key, { ...parts, deltas: [], lags: [], layout: null });
      const made = buckets.get(key);
      // Give the screen time to finish drawing itself before judging its layout.
      setTimeout(() => { if (scene() === made.scene) made.layout = checkLayout(); }, 900);
    }
    return buckets.get(key);
  };

  function tick(now) {
    const b = bucket();
    if (last !== null && !document.hidden) b.deltas.push(now - last);
    last = document.hidden ? null : now;
    if (load.title === null && b.scene === "title") load.title = Math.round(now);
    if (load.world3D === null && b.renderer !== "2D") load.world3D = Math.round(now);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  document.addEventListener("visibilitychange", () => { last = null; });

  // From the finger or key landing to the second frame after it: the first frame
  // reacts, the second is when that reaction is on the glass.
  const lag = (e) => {
    if (e.target?.closest?.("#phone-test")) return;
    const b = bucket();
    requestAnimationFrame(() => requestAnimationFrame((t) => b.lags.push(t - e.timeStamp)));
  };
  addEventListener("pointerdown", lag, { capture: true, passive: true });
  addEventListener("keydown", lag, { capture: true, passive: true });

  function checkLayout() {
    const bad = [];
    const canvas = document.querySelector("canvas:not(#three-canvas)")?.getBoundingClientRect();
    if (canvas && (canvas.right > innerWidth + 1 || canvas.bottom > innerHeight + 1 || canvas.left < -1 || canvas.top < -1)) bad.push("game cut off by the screen edge");
    const panel = document.querySelector("#html-overlay.active .overlay-content");
    if (panel) {
      if (panel.scrollWidth > panel.clientWidth + 1) bad.push("panel wider than its box");
      for (const el of panel.querySelectorAll("button, a, input")) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > innerWidth + 1 || r.left < -1)) { bad.push("a control is off the side"); break; }
      }
    }
    return bad;
  }

  function report() {
    return [...buckets.values()]
      .filter((b) => b.scene !== "loading" && b.deltas.length > 20)
      .map((b) => {
        const lags = [...b.lags].sort((x, y) => x - y);
        return {
          scene: b.scene, renderer: b.renderer, size: b.size, ...frameStats(b.deltas),
          lagMs: lags.length ? Math.round(lags[Math.floor(lags.length / 2)]) : null,
          layout: b.layout === null ? "not checked" : b.layout.length ? b.layout.join("; ") : "ok",
        };
      });
  }
  const missing = () => { const seen = new Set(report().map((r) => r.scene)); return REQUIRED.filter((s) => !seen.has(s)); };

  function asText() {
    const plan = window.__renderMode?.renderPlan?.();
    return [
      `Oregon Trail phone test, build ${build || engine.build}`,
      `${screen.width}x${screen.height} at ${devicePixelRatio}x, ${navigator.hardwareConcurrency ?? "?"} cores, ${navigator.deviceMemory ?? "?"} GB; 3D plan: ${plan?.use3D ? plan.tier : "off"} (${plan?.reason})`,
      `Load: title ${load.title ?? "?"} ms, 3D world ${load.world3D ?? "never"} ms`,
      ...report().map((r) => `${r.scene} | ${r.renderer} | ${r.size} | avg ${r.avg} | 1% low ${r.low} | worst ${r.worstMs} ms | ${r.seconds} s | lag ${r.lagMs ?? "-"} ms | layout ${r.layout}`),
      missing().length ? `Not visited: ${missing().join(", ")}` : "All screens visited",
      navigator.userAgent,
    ].join("\n");
  }

  // ── The chip and the results sheet ──
  const root = document.createElement("div");
  root.id = "phone-test";
  root.innerHTML = `
    <button type="button" class="pt-chip" style="position:fixed;left:8px;bottom:8px;z-index:400;min-height:44px;padding:6px 12px;border-radius:8px;border:1px solid #d4a017;background:rgba(10,8,6,.88);color:#f5e6c8;font:13px/1.3 monospace;text-align:left;max-width:80vw"></button>
    <div class="pt-sheet" hidden style="position:fixed;inset:0;z-index:410;overflow:auto;padding:16px;background:rgba(10,8,6,.97);color:#f5e6c8;font:14px/1.5 monospace">
      <p class="pt-note" style="margin:0 0 12px"></p>
      <textarea readonly rows="14" style="width:100%;font:12px/1.4 monospace;background:#1b140b;color:#f5e6c8;border:1px solid #8b6914;padding:8px"></textarea>
      <p style="margin-top:12px"><button type="button" class="pt-copy" style="min-height:44px;padding:8px 16px;font-size:15px">Copy results</button>
      <button type="button" class="pt-close" style="min-height:44px;padding:8px 16px;font-size:15px">Back to the game</button></p>
    </div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);
  // The game listens for taps on the window; keep ours to ourselves.
  for (const ev of ["pointerdown", "mousedown", "touchstart", "keydown"]) root.addEventListener(ev, (e) => e.stopPropagation());

  setInterval(() => {
    const b = bucket();
    const recent = frameStats(b.deltas.slice(-90));
    const left = missing();
    // Stay in the empty strip beside the game: at the side when the window is
    // wide, underneath when it is tall.
    const side = (innerWidth - Math.min(innerWidth, innerHeight * 4 / 3)) / 2;
    $(".pt-chip").style.maxWidth = side > 60 ? `${Math.max(96, side - 16)}px` : "80vw";
    $(".pt-chip").textContent = `${recent ? Math.round(recent.avg) : "--"} fps, ${b.renderer}. ${left.length ? "To visit: " + left.join(", ") : "Done. Tap for results"}`;
  }, 1000);
  $(".pt-chip").addEventListener("click", () => {
    const left = missing();
    $(".pt-note").textContent = left.length ? `Still to visit: ${left.join(", ")}. You can copy what there is, or go back and play on.` : "Every screen is measured. Copy the results and paste them in the thread.";
    $("textarea").value = asText();
    $(".pt-sheet").hidden = false;
  });
  $(".pt-close").addEventListener("click", () => { $(".pt-sheet").hidden = true; });
  $(".pt-copy").addEventListener("click", async () => {
    const box = $("textarea");
    box.select();
    try { await navigator.clipboard.writeText(box.value); } catch { document.execCommand("copy"); }
    $(".pt-copy").textContent = "Copied";
    setTimeout(() => { $(".pt-copy").textContent = "Copy results"; }, 2000);
  });

  const api = { report, missing, asText, frameStats };
  window.__phoneTest = api;
  return api;
}
