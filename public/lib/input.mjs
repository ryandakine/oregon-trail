// The one place the game listens to the keyboard.
//
// Every screen opens a layer with openKeys() and registers what its keys do.
// A dialog on top of a screen opens its own with openDialog(). Only the topmost
// layer hears keys, whatever has browser focus, so clicking a button and then
// using the keyboard cannot leave the game deaf. A layer stops hearing keys the
// moment the game moves on (closeScreen(), called on every state change), so a
// key meant for one screen cannot act on the next.
//
//   const keys = openKeys(k, { pausable: true });
//   keys.on("1", ford);                    // a letter, digit, "enter", "space"...
//   keys.menu([{ x, y, w, h, act }]);      // canvas buttons: arrows + Enter + ring
//   keys.list(overlayContent);             // the same for real page buttons

import { isTouchOnly } from "../render-mode.mjs";
import { PALETTE } from "./palette.mjs";

const NAMES = {
  Enter: "enter", " ": "space", Spacebar: "space", Escape: "escape", Esc: "escape",
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
};
const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
// A second Enter from a player hurrying through one screen must not pick
// something on the next before they have seen it.
const ENTER_GUARD_MS = 250;
const RING_PAD = 3;

let engine = null;
let canvas = null;
let screen = null;
const dialogs = [];
let ringOn = !isTouchOnly();

const top = () => dialogs[dialogs.length - 1] || screen;
const onPage = (el) => !!el?.isConnected && el.getClientRects().length > 0;
const isTextField = (el) => el?.tagName === "TEXTAREA" || el?.isContentEditable
  || (el?.tagName === "INPUT" && !/^(button|submit|checkbox|radio|range)$/.test(el.type));

// PURE. Which box an arrow key goes to from `from`: the nearest one that way,
// or, with nothing that way, the next or previous in order.
export function nextBox(boxes, from, dir) {
  const [dx, dy] = DIRS[dir];
  const mid = (b) => [b.x + b.w / 2, b.y + b.h / 2];
  const [fx, fy] = mid(boxes[from]);
  let best = -1, bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const [x, y] = mid(b);
    const ahead = (x - fx) * dx + (y - fy) * dy;
    if (ahead < 4) return;
    const aside = Math.abs((x - fx) * dy) + Math.abs((y - fy) * dx);
    const score = ahead + aside * 2;
    if (score < bestScore) { bestScore = score; best = i; }
  });
  if (best >= 0) return best;
  return (from + (dx + dy) + boxes.length) % boxes.length;
}

function canvasMenu(k, items, index, z) {
  let at = index;
  const usable = () => items.filter((it) => !it.off?.());
  const ring = k.add([
    k.rect(10, 10, { radius: 6, fill: false }), k.pos(0, 0), k.outline(3, k.rgb(...PALETTE.goldBright)),
    k.fixed(), k.z(z), "focusRing",
  ]);
  const place = () => {
    const it = items[at];
    ring.pos = k.vec2(it.x - RING_PAD, it.y - RING_PAD);
    ring.width = it.w + RING_PAD * 2;
    ring.height = it.h + RING_PAD * 2;
  };
  place();
  return {
    ring,
    move(dir) {
      const list = usable();
      if (!list.length) return;
      const from = list.indexOf(items[at]);
      at = items.indexOf(from < 0 ? list[0] : list[nextBox(list, from, dir)]);
      place();
    },
    activate() { if (!items[at].off?.()) items[at].act(); },
    focus() {
      const a = document.activeElement;
      if (a && a !== document.body && a !== canvas && onPage(a) && isTextField(a)) return;
      canvas?.focus({ preventScroll: true });
    },
    remove() { ring.destroy(); },
  };
}

function pageList(root, index) {
  let current = null;
  const items = () => [...root.querySelectorAll("button:not([disabled]), a[href]")].filter(onPage);
  const pick = () => (onPage(current) && !current.disabled ? current : items()[index] || items()[0]);
  const onFocus = (e) => { if (e.target.matches("button, a[href]")) current = e.target; };
  root.addEventListener("focusin", onFocus);
  return {
    move(dir) {
      const list = items();
      if (!list.length) return;
      const from = list.indexOf(document.activeElement);
      if (from < 0) { this.focus(); return; }
      const boxes = list.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
      list[nextBox(boxes, from, dir)].focus();
    },
    activate() { pick()?.click(); },
    focus() { if (!isTextField(document.activeElement) || !root.contains(document.activeElement)) pick()?.focus(); },
    remove() { root.removeEventListener("focusin", onFocus); },
  };
}

const NO_HANDLE = { cancel() {} };

function makeLayer(k, opts) {
  const keys = new Map();
  const layer = {
    ...opts,
    closed: false,
    nav: null,
    readyAt: performance.now() + ENTER_GUARD_MS,
    keys,
    // typing: also act while a text field has focus (Enter in the name box).
    on(names, fn, { typing = false } = {}) {
      if (layer.closed) return NO_HANDLE;
      const entry = { fn, typing };
      for (const name of [names].flat()) keys.set(name, entry);
      return { cancel() { for (const [name, e] of keys) if (e === entry) keys.delete(name); } };
    },
    menu(items, { index = 0, z = 200 } = {}) {
      if (layer.closed) return;
      setNav(items.length ? canvasMenu(k, items, index, z) : null, null); // [] takes the ring away
    },
    list(root, { index = 0 } = {}) {
      if (layer.closed) return;
      setNav(pageList(root, index), root);
    },
    // New choices on the same screen: Enter waits a moment again.
    guard() { layer.readyAt = performance.now() + ENTER_GUARD_MS; },
    close() {
      if (layer.closed) return;
      layer.closed = true;
      keys.clear();
      layer.nav?.remove();
      layer.nav = null;
      const i = dialogs.indexOf(layer);
      if (i >= 0) dialogs.splice(i, 1);
      if (screen === layer) screen = null;
      settle();
    },
  };
  function setNav(nav, root) {
    layer.nav?.remove();
    layer.nav = nav;
    layer.root = root;
    layer.guard();
    settle();
  }
  return layer;
}

// Put browser focus and the ring where the topmost layer wants them.
function settle() {
  const active = top();
  for (const l of [screen, ...dialogs]) if (l?.nav?.ring) l.nav.ring.hidden = !ringOn || l !== active;
  document.body.classList.toggle("no-focus-ring", !ringOn);
  if (!active) return;
  if (active.nav) active.nav.focus();
  else if (!onPage(document.activeElement) || document.activeElement === document.body) canvas?.focus({ preventScroll: true });
}

function setRing(on) {
  if (ringOn === on) return;
  ringOn = on;
  settle();
}

export function openKeys(k, opts = {}) {
  // A pause belongs to the screen it was made on.
  engine?.setPaused(false);
  closeScreen();
  screen = makeLayer(k, opts);
  const layer = screen;
  k.onSceneLeave(() => layer.close());
  engine?.emit("screenOpened", layer);
  settle();
  return layer;
}

// onClose runs on Escape. The caller closes the layer itself, since only it
// knows what else the dialog put on screen.
export function openDialog(k, opts = {}) {
  const layer = makeLayer(k, opts);
  dialogs.push(layer);
  settle();
  return layer;
}

export function closeScreen() {
  for (const d of [...dialogs]) d.close();
  screen?.close();
}

export const currentScreen = () => screen;

function onKeyDown(e) {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target?.closest?.("#phone-test")) return;
  const key = NAMES[e.key] || (e.key?.length === 1 ? e.key.toLowerCase() : null);
  if (!key) return;
  setRing(true);
  const typing = isTextField(e.target);
  const layer = top();

  // A held key acts once; only arrows keep going.
  if (e.repeat && !DIRS[key]) {
    if (!typing || key === "enter") e.preventDefault();
    return;
  }
  if (typing) {
    const bound = layer?.keys.get(key);
    if (bound?.typing) { e.preventDefault(); bound.fn(e); }
    return;
  }
  if (key === "escape") {
    e.preventDefault();
    if (dialogs.length) layer.onClose?.();
    else if (screen?.pausable) engine.togglePause();
    return;
  }
  const bound = layer?.keys.get(key);
  if (key === "enter" || key === "space") {
    const control = e.target?.closest?.("button, a[href]");
    const ours = control && (layer?.root?.contains(control) || control.closest("#rotate-hint"));
    e.preventDefault();
    if (layer && performance.now() < layer.readyAt) return;
    if (ours) control.click();
    else if (bound) bound.fn(e);
    else layer?.nav?.activate();
    return;
  }
  if (bound) { e.preventDefault(); bound.fn(e); return; }
  if (DIRS[key]) {
    if (layer?.nav) { e.preventDefault(); layer.nav.move(key); }
    return;
  }
  if (key === "p" && (engine.paused || screen?.pausable)) engine.togglePause();
  else if (key === "l" && screen?.pausable) engine.emit("openLedger");
  else if (key === "m") window.audio?.toggleMute();
}

export function installInput(k, theEngine) {
  engine = theEngine;
  canvas = k.canvas;
  window.addEventListener("keydown", onKeyDown, { capture: true });
  // Firefox clicks a focused button on Space's keyup, on top of the click above.
  window.addEventListener("keyup", (e) => {
    if (e.key === " " && !isTextField(e.target) && !e.target?.closest?.("#phone-test")) e.preventDefault();
  }, { capture: true });
  // Touch players get no ring until they press a key.
  window.addEventListener("pointerdown", (e) => setRing(e.pointerType !== "touch"), { capture: true });
  // A click on empty space, or on a button that then went away, leaves nothing
  // focused: hand focus back to the screen.
  window.addEventListener("click", () => setTimeout(() => {
    const a = document.activeElement;
    if (!a || a === document.body || !onPage(a)) settle();
  }, 0));
}
