import * as draw from "../lib/draw.mjs";
import { addTopHud, addBottomHud, updateHud } from "../lib/hud.mjs";
import { openKeys } from "../lib/input.mjs";

const MOTION_OK = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const STING_DELTA_KEYS = ["food", "oxen", "spare_parts", "medicine", "clothing", "ammo", "morale"];

function isDangerDelta(deltas) {
  if (!deltas) return false;
  if (deltas.died?.length > 0 || (deltas.health ?? 0) < 0) return true;
  let net = 0;
  for (const key of STING_DELTA_KEYS) net += deltas[key] ?? 0;
  return net < 0;
}

const SKY_PHASES = {
  dawn:  { top: draw.PALETTE.skyDawn,  horizon: draw.PALETTE.skyPale },
  day:   { top: draw.PALETTE.sky,      horizon: draw.PALETTE.skyPale },
  dusk:  { top: draw.PALETTE.skyDusk,  horizon: draw.PALETTE.skyDawn },
  night: { top: draw.PALETTE.skyNight, horizon: draw.PALETTE.skyNightHorizon },
};

// Living dimmed backdrop behind the panel, instead of a flat black rect —
// sky + ground + a wagon silhouette, one slow-drifting cloud so the frame
// never reads frozen. Cheap on purpose (graphics-pop-research B5): no
// weather, no parallax layers.
function drawEventBackdrop(k, tone, dayPhase) {
  const sky = tone === "high"
    ? { top: draw.PALETTE.skyTwilight, horizon: draw.PALETTE.skyTwilightHorizon }
    : (SKY_PHASES[dayPhase] ?? SKY_PHASES.day);

  k.add([k.rect(640, 260), k.pos(0, 0),   k.color(...sky.top)]);
  k.add([k.rect(640, 60),  k.pos(0, 200), k.color(...sky.horizon), k.opacity(0.8)]);
  k.add([k.rect(640, 220), k.pos(0, 260), k.color(...draw.PALETTE.grassMid)]);
  k.add([k.rect(640, 6),   k.pos(0, 256), k.color(...draw.PALETTE.hillMid), k.opacity(0.5)]);

  const sc = draw.PALETTE.silhouetteNear;
  const wx = 320, wy = 340;
  k.add([k.rect(112, 34, { radius: 3 }), k.pos(wx - 56, wy - 8), k.color(...sc)]);
  k.add([draw.ellipseRect(k, 108, 46), k.pos(wx, wy - 34), k.color(...sc), k.anchor("center")]);
  k.add([k.circle(19), k.pos(wx - 38, wy + 22), k.color(...sc), k.anchor("center")]);
  k.add([k.circle(19), k.pos(wx + 38, wy + 22), k.color(...sc), k.anchor("center")]);

  if (MOTION_OK) {
    const baseX = 470;
    const cloud = draw.drawCloud(k, baseX, 68, 0.9, tone === "high" ? 0.35 : 0.55);
    cloud.onUpdate(() => { cloud.pos.x = baseX + Math.sin(k.time() * 0.06) * 36; });
  }

  k.add([k.rect(640, 480), k.pos(0, 0), k.color(0, 0, 0), k.opacity(0.4)]);
}

function getDayPhase(dateStr) {
  if (!dateStr) return "day";
  const d = new Date(dateStr + "T00:00:00");
  return ["dawn", "day", "day", "dusk"][d.getDate() % 4];
}

export default function register(k, engine) {
  k.scene("event", (sceneData) => {
    const keys = openKeys(k, { pausable: true });
    const eventData = sceneData || engine.currentEvent;
    const overlay = document.getElementById("html-overlay");
    const content = overlay.querySelector(".overlay-content");
    let autoTimer = null;
    let resolving = false;
    const choiceButtons = [];
    const choiceKeys = [];

    drawEventBackdrop(k, engine.tone ?? "medium", getDayPhase(engine.currentDate));

    // Decorative label — sits between HUD and HTML overlay; a whisper not a shout
    k.add([
      k.text("EVENT", { size: 12 }),
      k.pos(320, 420),
      k.anchor("center"),
      k.color(150, 130, 100),
      k.opacity(0.35),
      k.z(49),
    ]);

    const hud = { top: addTopHud(k, engine), bottom: addBottomHud(k, engine) };
    const onLedger = () => updateHud(k, engine, hud);
    engine.on("ledgerChanged", onLedger);
    k.onSceneLeave(() => engine.off("ledgerChanged", onLedger));

    // ── Show HTML overlay ──
    if (!eventData) {
      // No event data, go back to travel
      engine.transition("TRAVEL");
      return;
    }

    const title = eventData.title || eventData.name || "Trail Event";
    const description = eventData.description || eventData.text || "";
    const choices = eventData.choices || [];

    // Build overlay content
    let html = `<h2>${escapeHtml(title)}</h2>`;
    html += `<p id="event-typewriter"></p>`;
    html += `<div id="event-choices" style="margin-top: 20px;"></div>`;
    content.innerHTML = html;
    overlay.classList.add("active", "tableau");

    // Typewriter effect. Reduced motion: full text immediately, matching
    // bitter_path.js's convention (character-by-character reveal is motion).
    const typewriterEl = document.getElementById("event-typewriter");
    let charIdx = 0;
    const typeSpeed = 25;
    let typeTimer = null;
    let typingDone = false;
    let choicesEnabledAt = 0;
    const skipKeyHandlers = [];

    function clearTypeTimer() {
      if (typeTimer !== null) {
        typeTimer.cancel();
        typeTimer = null;
      }
    }

    function cancelSkipKeyHandlers() {
      for (const h of skipKeyHandlers) h?.cancel?.();
      skipKeyHandlers.length = 0;
    }

    function typeNext() {
      if (!MOTION_OK) {
        charIdx = description.length;
        typewriterEl.textContent = description;
        showChoices();
        return;
      }
      if (charIdx < description.length) {
        typewriterEl.textContent += description[charIdx];
        charIdx++;
        typeTimer = engine.after(typeSpeed, typeNext);
      } else {
        typeTimer = null;
        showChoices();
      }
    }

    // Click or Space/Enter to skip typewriter
    function skipTypewriter() {
      if (typingDone) return;
      typingDone = true;
      clearTypeTimer();
      cancelSkipKeyHandlers();
      overlay.removeEventListener("click", skipTypewriter);
      charIdx = description.length;
      typewriterEl.textContent = description;
      choicesEnabledAt = Date.now() + 180;
      showChoices();
    }
    overlay.addEventListener("click", skipTypewriter);
    skipKeyHandlers.push(keys.on(["space", "enter"], skipTypewriter));

    typeNext();

    // Picking a choice no longer wipes the panel — it disables the buttons and
    // waits for the engine's choiceResolved, which repaints this same panel as
    // the result beat. The old cleanup()-then-transition path meant the outcome
    // was never visible anywhere.
    function choose(idx) {
      if (MOTION_OK && Date.now() < choicesEnabledAt) return;
      if (resolving) return;
      resolving = true;
      clearAutoTimer();
      setChoicesDisabled(true);
      engine.makeChoice(idx);
    }

    function setChoicesDisabled(disabled) {
      for (const b of choiceButtons) {
        if (disabled) b.setAttribute("disabled", "true");
        else b.removeAttribute("disabled");
      }
      if (!disabled) choiceButtons[0]?.focus();
    }

    function clearAutoTimer() {
      if (!autoTimer) return;
      autoTimer.cancel();
      autoTimer = null;
    }

    function showChoices() {
      typingDone = true;
      clearTypeTimer();
      cancelSkipKeyHandlers();
      overlay.removeEventListener("click", skipTypewriter);
      const choicesEl = document.getElementById("event-choices");
      if (!choicesEl || choicesEl.dataset.shown) return;
      choicesEl.dataset.shown = "1";

      if (choices.length === 0) {
        // No choices — just a continue button
        const btn = document.createElement("button");
        btn.className = "choice-btn";
        btn.textContent = "Continue...";
        btn.addEventListener("click", () => choose(0));
        choicesEl.appendChild(btn);
        choiceButtons.push(btn);
        choiceKeys.push(keys.on("1", () => choose(0)));
        keys.list(choicesEl);
        return;
      }

      choices.forEach((choice, idx) => {
        const btn = document.createElement("button");
        btn.className = "choice-btn";
        btn.textContent = `${idx + 1}. ${choice.text || choice.label || choice}`;
        btn.addEventListener("click", () => choose(idx));
        choicesEl.appendChild(btn);
        choiceButtons.push(btn);
      });

      // Agency-steal: auto-select after 3s if sanity < 30 (High horror tier)
      const gs = engine.gameState;
      const sanity = gs?.party?.sanity ?? gs?.sanity ?? 100;
      if (sanity < 30 && choices.length > 0) {
        const countdownEl = document.createElement("p");
        countdownEl.style.color = "#cc4444";
        countdownEl.style.marginTop = "12px";
        countdownEl.style.fontSize = "13px";
        countdownEl.textContent = "Something compels you... (3s)";
        choicesEl.appendChild(countdownEl);

        let countdown = 3;
        const compel = () => {
          countdown--;
          if (countdown <= 0) {
            clearAutoTimer();
            // Auto-select worst choice (last one, typically)
            choose(choices.length - 1);
          } else {
            countdownEl.textContent = `Something compels you... (${countdown}s)`;
            autoTimer = engine.after(1000, compel);
          }
        };
        autoTimer = engine.after(1000, compel);
      }

      // Keyboard shortcuts
      choices.forEach((_, idx) => choiceKeys.push(keys.on(String(idx + 1), () => choose(idx))));
      keys.list(choicesEl);
    }

    // ── Result beat ──
    // The outcome of a choice used to be invisible: the engine transitioned to
    // travel the instant /api/choice resolved, and travel floated the text for
    // ~300ms before its own scene was torn down. Now the panel stays and
    // repaints with what happened, what it cost, and a Continue button.
    function showResultBeat({ choiceLabel, outcome, deltas, ledger = [] }) {
      clearAutoTimer();
      choiceButtons.length = 0;
      // With a ledger, each supply's line says what moved it since the last stop
      // (rations included), so only health is left to the short form.
      const deltaLine = [
        ...ledger,
        engine.formatDeltas?.(ledger.length ? { health: deltas?.health, died: deltas?.died } : deltas),
      ].filter(Boolean).join("\n");
      content.innerHTML =
        `<h2>${escapeHtml(title)}</h2>` +
        (choiceLabel
          ? `<p style="color:#b89b5e;font-style:italic;">You chose: ${escapeHtml(choiceLabel)}</p>`
          : "") +
        `<p>${escapeHtml(outcome || "The party moves on.")}</p>` +
        `<p style="color:#d4a017;font-size:14px;letter-spacing:0.3px;white-space:pre-line;">${escapeHtml(deltaLine || "Nothing in the wagon changed.")}</p>` +
        `<div id="event-continue" style="margin-top:20px;"></div>`;
      overlay.classList.add("active", "tableau");

      const btn = document.createElement("button");
      btn.className = "choice-btn";
      btn.textContent = "Continue";
      btn.addEventListener("click", () => engine.continueFromResult());
      document.getElementById("event-continue").appendChild(btn);
      for (const h of choiceKeys) h.cancel();
      keys.list(document.getElementById("event-continue"));

      const a11y = document.getElementById("a11y-status");
      if (a11y) a11y.textContent = `${outcome || ""} ${deltaLine}`.trim();

    }

    const onResolved = (payload) => {
      const data = payload || {};
      window.audio?.sting(isDangerDelta(data.deltas) ? "danger" : "good");
      showResultBeat(data);
    };
    engine.on("choiceResolved", onResolved);

    function cleanup() {
      clearTypeTimer();
      cancelSkipKeyHandlers();
      overlay.removeEventListener("click", skipTypewriter);
      clearAutoTimer();
      overlay.classList.remove("active", "tableau");
      content.innerHTML = "";
    }

    // Error recovery
    const onError = ({ message }) => {
      // Re-show overlay with choices and error message
      overlay.classList.add('active', 'tableau');
      resolving = false;
      setChoicesDisabled(false);
      const choicesEl = document.getElementById('event-choices');
      if (choicesEl) {
        const errP = document.createElement('p');
        errP.style.color = '#cc4444';
        errP.style.marginTop = '12px';
        errP.textContent = message || 'Something went wrong. Try again.';
        choicesEl.appendChild(errP);
      }
    };
    engine.on('error', onError);

    // Cleanup on scene leave
    k.onSceneLeave(() => {
      cleanup();
      engine.off('error', onError);
      engine.off('choiceResolved', onResolved);
    });
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}
