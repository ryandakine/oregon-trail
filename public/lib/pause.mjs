// Pause outside the travel screen: the on-screen button, and the PAUSED panel.
// Travel draws its own pause menu (pace, rations, camp), so it opens its keys
// with ownPause and this stays out of the way. The state itself is
// engine.paused; P and Escape reach it through input.mjs.

import { currentScreen, openDialog } from "./input.mjs";

export function installPause(k, engine) {
  const button = document.createElement("button");
  button.id = "pause-button";
  button.type = "button";
  button.setAttribute("aria-label", "Pause");
  button.textContent = "II";

  const panel = document.createElement("div");
  panel.id = "pause-overlay";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Game paused");
  panel.innerHTML = `
    <div class="pause-panel">
      <h2>PAUSED</h2>
      <p>The trail waits. Nothing moves until you resume.</p>
      <button type="button" class="choice-btn">Resume (P or Escape)</button>
    </div>`;
  document.body.append(button, panel);

  let dialog = null;
  // While an answer loads, a cover over the canvas hides travel's own button.
  let loading = false;
  button.addEventListener("click", () => engine.setPaused(true));
  panel.querySelector("button").addEventListener("click", () => engine.setPaused(false));

  const refresh = () => {
    const screen = currentScreen();
    const mine = !!screen?.pausable && !screen.ownPause;
    button.classList.toggle("active", (mine || (loading && screen?.pausable)) && !engine.paused);
    const show = mine && engine.paused;
    panel.classList.toggle("active", show);
    if (show && !dialog) {
      dialog = openDialog(k, { onClose: () => engine.setPaused(false) });
      dialog.list(panel);
    } else if (!show && dialog) {
      dialog.close();
      dialog = null;
    }
  };
  engine.on("loading", (on) => { loading = on; refresh(); });
  engine.on("pauseChanged", refresh);
  engine.on("screenOpened", refresh);
  engine.on("stateChange", refresh);
}
