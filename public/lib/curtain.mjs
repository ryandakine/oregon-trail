// Eases one screen into the next. The old screen dims away, the new one is put
// up behind the dark, and then it brightens, so nothing appears in the player's
// face at once. The dark also hides the hitch of building the new screen.
//
// engine.transition() changes engine.state straight away and hands the drawing
// of the new screen here.

import { closeScreen } from "./input.mjs";

export const DIM_MS = 280;
export const BRIGHTEN_MS = 480;

export function installCurtain(engine) {
  const el = document.createElement("div");
  el.id = "curtain";
  el.setAttribute("aria-hidden", "true");
  // Over the screen and its panels, under the pause menu and the ledger.
  el.style.cssText = "position:fixed;inset:0;z-index:240;background:#0e0a06;opacity:0;pointer-events:none";
  document.body.appendChild(el);
  // A tap meant for the old screen must not reach anything.
  for (const ev of ["pointerdown", "mousedown", "touchstart", "click"]) el.addEventListener(ev, (e) => e.stopPropagation());

  const fade = (to, ms) => { el.style.transition = `opacity ${ms}ms ease-in-out`; el.style.opacity = String(to); };
  const waiting = [];

  engine.curtain = (show) => {
    waiting.push(show); // a second change while it is dimming follows the first
    if (waiting.length > 1) return;
    closeScreen(); // the old screen's keys stop now
    el.style.pointerEvents = "auto";
    fade(1, DIM_MS);
    setTimeout(() => {
      try {
        for (const next of waiting.splice(0)) next();
      } finally {
        el.style.pointerEvents = "none";
        // Two frames, so the new screen has been drawn before it is uncovered.
        requestAnimationFrame(() => requestAnimationFrame(() => { if (!waiting.length) fade(0, BRIGHTEN_MS); }));
      }
    }, DIM_MS);
  };
}
