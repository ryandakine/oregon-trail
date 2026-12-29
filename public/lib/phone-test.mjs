// Phone frame-rate test (PRD OT-04). Loaded only when the address has
// ?phonetest, so a normal player never downloads or runs it.
//
// One tap runs it: startTour() below walks the game through every screen by
// itself and then shows the figures. It can also just watch someone play.
//
// It reports, per screen: average frame rate,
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

// Stand-ins for the two screens a short run may not reach by itself.
const EVENT = {
  title: "Broken Axle", description: "The rear axle split on a rock shelf. It will hold if you bind it, or you can lose a day cutting a new one.",
  choices: [{ label: "Bind it and roll on", consequences: {} }, { label: "Stop and cut a new axle", consequences: {} }],
  personality_effects: {}, journal_entry: "Split the rear axle.",
};
const RIVER = {
  id: "phone-test", name: "Kansas River", mile_marker: 102, width_ft: 230, depth_ft_summer: 2, depth_ft_spring: 4, ford_difficulty: 3,
  ferry_available: true, ferry_cost_1848_dollars: 200, description: "A wide, slow river. The ferry is a log raft.",
};

const TRAVEL_S = 25;

// save(text, rows): optional, keeps the figures somewhere; resolves when kept.
export function startPhoneTest(engine, { build = null, save = null } = {}) {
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
    if (e.target?.closest?.("#phone-test") && !e.target.matches(".pt-shield")) return;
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

  // ── The hands-off run ──
  let touring = null; // what is on screen now, in words
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const reach = async (name, ms = 15000) => {
    for (const end = performance.now() + ms; scene() !== name;) {
      if (performance.now() > end) throw new Error(`the ${name} screen did not open`);
      await wait(100);
    }
  };
  const secondsOn = (name) => report().filter((r) => r.scene === name).reduce((t, r) => t + r.seconds, 0);

  async function tour() {
    let hold = null;
    try {
      if (scene() !== "title") { engine.restart(); await reach("title"); }
      touring = "title"; await wait(5000);
      touring = "store";
      engine.selectProfession("banker"); await wait(1200);
      engine.submitNames("Ann", ["Ben", "Cal", "Dot", "Eve"]); await wait(1200);
      await engine.selectTone("medium");
      await reach("store"); await wait(6000);
      touring = "travel";
      await engine.purchaseSupplies([{ item: "oxen", quantity: 3 }, { item: "food", quantity: 50 }, { item: "ammo", quantity: 5 }]);
      await reach("travel");
      // Real days go by until something stops the wagon. After that it only
      // rolls, so every run spends the same time on the trail.
      for (const end = performance.now() + 60000; secondsOn("travel") < TRAVEL_S && performance.now() < end;) {
        if (scene() !== "travel" && !hold) {
          await wait(5000);
          engine.currentRiver = engine.currentLandmark = engine.currentEvent = null;
          hold = setInterval(() => engine.cancelQueuedAdvance(), 100);
          engine.transition("TRAVEL");
          await reach("travel");
        }
        await wait(250);
      }
      hold ??= setInterval(() => engine.cancelQueuedAdvance(), 100);
      engine.pauseAdvance();
      for (const [name, state, data] of [["hunting", "HUNTING", null], ["event", "EVENT", EVENT], ["river", "RIVER", RIVER]]) {
        touring = name;
        if (state === "EVENT") engine.currentEvent = data;
        if (state === "RIVER") engine.currentRiver = data;
        engine.transition(state, data);
        await reach(name); await wait(7000);
      }
    } finally {
      clearInterval(hold);
      touring = null;
    }
    const text = asText(), rows = report();
    let kept = false;
    try { if (save) { await save(text, rows); kept = true; } } catch (err) { console.warn("results not saved:", err?.message); }
    engine.restart();
    return { text, kept };
  }

  // ── The start card, the chip and the results sheet ──
  const root = document.createElement("div");
  root.id = "phone-test";
  const big = "min-height:52px;padding:10px 20px;font:700 17px/1.3 sans-serif;border-radius:10px;border:1px solid #d4a017;margin:6px 8px 0 0";
  root.innerHTML = `
    <div class="pt-shield" hidden style="position:fixed;inset:0;z-index:390"></div>
    <div class="pt-start" style="position:fixed;inset:0;z-index:420;overflow:auto;padding:20px;background:#0e0a06;color:#f5e6c8;font:17px/1.5 sans-serif">
      <div style="max-width:560px;margin:0 auto">
        <p style="font:700 22px/1.3 sans-serif;margin:0 0 8px">Phone speed test</p>
        <p style="margin:0 0 8px">Turn your phone sideways and tap Start. The game plays itself for a little over a minute, then shows your numbers.</p>
        <p style="margin:0 0 8px">Tap the screen a few times while it runs, so it can time how fast it answers you.</p>
        <button type="button" class="pt-go" style="${big};background:#d4a017;color:#1b140b">Start the test</button>
        <button type="button" class="pt-play" style="${big};background:#1b140b;color:#f5e6c8">Just play the game</button>
      </div>
    </div>
    <button type="button" class="pt-chip" style="position:fixed;left:8px;bottom:8px;z-index:400;min-height:44px;padding:6px 12px;border-radius:8px;border:1px solid #d4a017;background:rgba(10,8,6,.88);color:#f5e6c8;font:13px/1.3 monospace;text-align:left;max-width:80vw"></button>
    <div class="pt-sheet" hidden style="position:fixed;inset:0;z-index:410;overflow:auto;padding:16px;background:rgba(10,8,6,.97);color:#f5e6c8;font:14px/1.5 monospace">
      <p class="pt-note" style="margin:0 0 12px;font:17px/1.5 sans-serif"></p>
      <p class="pt-big" style="margin:0 0 12px;white-space:pre-line;font-size:16px"></p>
      <textarea readonly rows="8" style="width:100%;font:12px/1.4 monospace;background:#1b140b;color:#f5e6c8;border:1px solid #8b6914;padding:8px"></textarea>
      <p style="margin-top:12px"><button type="button" class="pt-copy" style="min-height:44px;padding:8px 16px;font-size:15px">Copy results</button>
      <button type="button" class="pt-close" style="min-height:44px;padding:8px 16px;font-size:15px">Back to the game</button></p>
    </div>`;
  document.body.appendChild(root);
  const $ = (s) => root.querySelector(s);
  // The game listens for taps on the window; keep ours to ourselves.
  for (const ev of ["pointerdown", "mousedown", "touchstart", "keydown"]) root.addEventListener(ev, (e) => e.stopPropagation());

  const showResults = (note) => {
    const done = report();
    const text = asText();
    $(".pt-note").textContent = note;
    $("textarea").value = text;
    $(".pt-big").textContent = ["travel", ...REQUIRED.filter((n) => n !== "travel")]
      .map((name) => done.filter((r) => r.scene === name).sort((a, b) => b.seconds - a.seconds)[0]).filter(Boolean)
      .map((r) => `${r.scene} (${r.renderer}): ${Math.round(r.avg)} fps, slowest moments ${Math.round(r.low)}`).join("\n");
    $(".pt-sheet").hidden = false;
  };

  $(".pt-play").addEventListener("click", () => { $(".pt-start").hidden = true; });
  $(".pt-go").addEventListener("click", async () => {
    $(".pt-start").hidden = true;
    $(".pt-shield").hidden = false; // taps are timed, but press nothing
    try {
      const { kept } = await tour();
      showResults(kept ? "Done, thank you. Your numbers are saved and there is nothing to copy. You can close this page." : "Done, thank you. Tap Copy results and paste them in the chat, or send a screenshot of this page.");
    } catch (err) {
      showResults(`The test stopped early: ${err.message}. Please send a screenshot of this page.`);
    } finally {
      $(".pt-shield").hidden = true;
    }
  });

  setInterval(() => {
    const b = bucket();
    const recent = frameStats(b.deltas.slice(-90));
    // Stay in the empty strip beside the game: at the side when the window is
    // wide, underneath when it is tall.
    const side = (innerWidth - Math.min(innerWidth, innerHeight * 4 / 3)) / 2;
    $(".pt-chip").style.maxWidth = side > 60 ? `${Math.max(96, side - 16)}px` : "80vw";
    const fps = `${recent ? Math.round(recent.avg) : "--"} fps`;
    $(".pt-chip").textContent = touring ? `Testing ${touring}, screen ${REQUIRED.length - missing().length} of ${REQUIRED.length}. ${fps}` : `${fps}. Tap for numbers`;
  }, 1000);
  $(".pt-chip").addEventListener("click", () => {
    if (touring) return;
    showResults("These are the numbers so far.");
  });
  $(".pt-close").addEventListener("click", () => { $(".pt-sheet").hidden = true; });
  $(".pt-copy").addEventListener("click", async () => {
    const box = $("textarea");
    box.select();
    try { await navigator.clipboard.writeText(box.value); } catch { document.execCommand("copy"); }
    $(".pt-copy").textContent = "Copied";
    setTimeout(() => { $(".pt-copy").textContent = "Copy results"; }, 2000);
  });

  const api = { report, missing, asText, frameStats, tour };
  window.__phoneTest = api;
  return api;
}
