// The ledger: where every pound, dollar and point of health went. The entries
// are engine.ledger (written by the server, kept by _accept in engine.js); this
// is only the view. L or one tap opens it on any screen that can be paused, and
// the game stands still while it is open.

import { currentScreen, openDialog } from "./input.mjs";

const MAX_ROWS = 300;
const TOTALS = [
  ["food", "Food"], ["money", "Cash"], ["ammo", "Ammunition"], ["spare_parts", "Spare parts"],
  ["medicine", "Medicine"], ["clothing", "Clothing"], ["oxen", "Oxen"],
];

const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

// Entries with the same day and cause read as one line, newest first.
function rows(ledger) {
  const out = [];
  for (const e of ledger) {
    const last = out[out.length - 1];
    if (last && last.date === e.date && last.cause === e.cause) last.entries.push(e);
    else out.push({ date: e.date, cause: e.cause, entries: [e] });
  }
  return out.slice(-MAX_ROWS).reverse();
}

function paint(engine, totals, list) {
  totals.replaceChildren();
  const cell = (label, value, item) => {
    const box = el("div");
    box.dataset.item = item;
    box.append(el("dt", "", label), el("dd", "", value));
    totals.append(box);
  };
  for (const [item, label] of TOTALS) cell(label, engine.formatTotal(item, engine.supplies?.[item] ?? 0), item);
  for (const m of engine.party?.members ?? []) cell(m.name, m.alive ? `${m.health} health` : "Died", `health:${m.name}`);

  list.replaceChildren();
  const all = rows(engine.ledger);
  if (!all.length) list.append(el("li", "", "Nothing has changed since this record began."));
  for (const row of all) {
    const li = el("li");
    li.append(el("span", "ledger-date", engine.formatDate(row.date)), el("strong", "", row.cause));
    for (const e of row.entries) {
      li.append(el("span", e.delta < 0 ? "ledger-loss" : "ledger-gain",
        `${e.member ? `${e.member} ` : ""}${engine.formatChange(e.item, e.delta)}, now ${engine.formatTotal(e.item, e.total)}`));
    }
    list.append(li);
  }
}

export function installLedger(k, engine) {
  const button = el("button", "", "$");
  button.id = "ledger-button";
  button.type = "button";
  button.setAttribute("aria-label", "Ledger");

  const panel = el("div");
  panel.id = "ledger-overlay";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Ledger");
  const box = el("div", "ledger-panel");
  const totals = el("dl", "ledger-totals");
  const list = el("ol", "ledger-rows");
  const done = el("button", "choice-btn", "Close (L or Escape)");
  done.type = "button";
  box.append(el("h2", "", "Ledger"), totals, list, done);
  panel.append(box);
  document.body.append(button, panel);

  let dialog = null;
  let resumeAfter = false;

  const close = () => {
    if (!dialog) return;
    const d = dialog;
    dialog = null;
    panel.classList.remove("active");
    d.close();
    if (resumeAfter) engine.setPaused(false);
  };

  const open = () => {
    if (dialog || !engine.gameState || !currentScreen()?.pausable) return;
    resumeAfter = !engine.paused;
    engine.setPaused(true);
    paint(engine, totals, list);
    panel.classList.add("active");
    list.scrollTop = 0;
    dialog = openDialog(k, { onClose: close });
    dialog.list(box);
    dialog.on("l", close);
    dialog.on("down", () => list.scrollBy(0, 60));
    dialog.on("up", () => list.scrollBy(0, -60));
  };

  button.addEventListener("click", open);
  done.addEventListener("click", close);
  engine.on("openLedger", open);
  // Camp, on the pause menu, changes totals while the game is paused.
  engine.on("ledgerChanged", () => { if (dialog) paint(engine, totals, list); });

  const refresh = () => {
    const screen = currentScreen();
    button.classList.toggle("active", !!screen?.pausable && !screen.ownPause);
    if (!engine.paused) { resumeAfter = false; close(); }
  };
  engine.on("pauseChanged", refresh);
  engine.on("screenOpened", refresh);
  engine.on("stateChange", refresh);
}
