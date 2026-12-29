import { seededRng } from "../lib/draw.mjs";
import { openKeys, openDialog } from "../lib/input.mjs";
import { threeActive, yieldSceneryTo3D, backingFor3D } from "../three/active.mjs";

function hashSeed(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return h;
}

function humanize(str) {
  if (!str) return str;
  return str.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// The shareable image lives in two scripts the game does not load up front:
// tombstone.js draws the card, html2canvas turns it into the PNG.
// One load per script, shared by every press: a second press while the first
// is still loading waits on the same tag. A failed load is forgotten, so the
// next press tries again.
const scriptLoads = new Map();
function loadScript(src) {
  let load = scriptLoads.get(src);
  if (load) return load;
  load = new Promise((resolve, reject) => {
    const done = document.querySelector(`script[src="${src}"]`);
    if (done?.dataset.loaded) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => { s.dataset.loaded = "1"; resolve(); };
    s.onerror = () => { s.remove(); scriptLoads.delete(src); reject(new Error(`could not load ${src}`)); };
    document.head.appendChild(s);
  });
  scriptLoads.set(src, load);
  return load;
}

let cardRequest = 0;
let cardDialog = null;

async function showTombstoneCard(k, deathData, engine) {
  const request = ++cardRequest;
  try {
    await Promise.all([loadScript("/tombstone.js"), loadScript("/html2canvas.min.js")]);
  } catch (e) {
    console.warn(e.message);
    return;
  }
  const overlay = document.getElementById("tombstone-overlay");
  if (request !== cardRequest || !overlay) return; // the player has moved on
  window.renderTombstone(overlay, deathData, engine);
  overlay.classList.add("active");
  overlay.querySelector("#tombstone-close")?.addEventListener("click", hideTombstoneCard);
  cardDialog?.close();
  cardDialog = openDialog(k, { onClose: hideTombstoneCard });
  cardDialog.list(overlay);
}

function hideTombstoneCard() {
  cardRequest++;
  const overlay = document.getElementById("tombstone-overlay");
  if (!overlay) return;
  cardDialog?.close();
  cardDialog = null;
  overlay.classList.remove("active");
  overlay.innerHTML = "";
}

export default function register(k, engine) {
  k.scene("death", (data) => {
    const keys = openKeys(k, { pausable: true });
    const W = 640;
    const H = 480;
    const death = data || {};
    const name = death.name || "Unknown";
    const cause = humanize(death.cause || "unknown causes");
    const date = death.date || engine.currentDate;

    // Vibrate on death
    navigator.vibrate?.([200]);

    // Very dark background
    k.add([k.rect(W, H), k.pos(0, 0), k.color(12, 10, 16)]);

    // Dim ground
    k.add([k.rect(W, 120), k.pos(0, 360), k.color(30, 25, 20)]);

    // Top/bottom vignette — stacked bands, decreasing size, no hard edge
    const vign = [[26, 0.16], [16, 0.10], [8, 0.06]];
    for (const [vh, op] of vign) {
      k.add([k.rect(W, vh), k.pos(0, 0), k.color(0, 0, 0), k.opacity(op)]);
      k.add([k.rect(W, vh), k.pos(0, H - vh), k.color(0, 0, 0), k.opacity(op)]);
    }


    // Tombstone
    const stoneW = 120;
    const stoneH = 160;
    const stoneX = W / 2 - stoneW / 2;
    const stoneY = 140;

    // Drop shadow behind the stone (physicality)
    k.add([
      k.rect(stoneW + 20, stoneH + 20, { radius: 8 }),
      k.pos(stoneX - 10 + 3, stoneY - 4 + 4),
      k.color(0, 0, 0),
      k.opacity(0.3),
    ]);

    // Base
    k.add([
      k.rect(stoneW + 20, 16),
      k.pos(stoneX - 10, stoneY + stoneH),
      k.color(80, 80, 80),
    ]);

    // Stone body
    k.add([
      k.rect(stoneW, stoneH, { radius: 8 }),
      k.pos(stoneX, stoneY),
      k.color(120, 120, 120),
    ]);

    // Rounded top accent
    k.add([
      k.rect(stoneW - 8, 20, { radius: 10 }),
      k.pos(stoneX + 4, stoneY - 4),
      k.color(130, 130, 130),
    ]);

    // Aged stone: seeded ink specks + edge blotches (run-stable, keyed on
    // name/cause/date so re-entering this scene never flickers).
    const stoneRng = seededRng(hashSeed(`${name}|${cause}|${date}`));
    const speckCount = 20 + Math.floor(stoneRng() * 21);
    for (let i = 0; i < speckCount; i++) {
      const sx = stoneX + stoneRng() * stoneW;
      const sy = stoneY - 4 + stoneRng() * (stoneH + 24);
      k.add([
        k.circle(0.6 + stoneRng() * 0.5),
        k.pos(sx, sy),
        k.color(30, 26, 22),
        k.opacity(0.1 + stoneRng() * 0.12),
        k.anchor("center"),
      ]);
    }
    const blotchCount = 2 + Math.floor(stoneRng() * 2);
    for (let i = 0; i < blotchCount; i++) {
      const bx = stoneX + stoneRng() * stoneW;
      const by = stoneY + stoneRng() * stoneH;
      k.add([
        k.circle(6 + stoneRng() * 6),
        k.pos(bx, by),
        k.color(60, 58, 56),
        k.opacity(0.08),
        k.anchor("center"),
      ]);
    }

    // Cross on tombstone
    const crossCx = W / 2;
    const crossTop = stoneY + 20;
    // Vertical
    k.add([
      k.rect(6, 40),
      k.pos(crossCx - 3, crossTop),
      k.color(80, 80, 80),
    ]);
    // Horizontal
    k.add([
      k.rect(24, 6),
      k.pos(crossCx - 12, crossTop + 10),
      k.color(80, 80, 80),
    ]);

    // Name on stone
    k.add([
      k.text(name, { size: 16 }),
      k.pos(W / 2, stoneY + 80),
      k.anchor("center"),
      k.color(40, 40, 40),
    ]);

    // Date on stone
    k.add([
      k.text(engine.formatDate(date), { size: 12 }),
      k.pos(W / 2, stoneY + 105),
      k.anchor("center"),
      k.color(50, 50, 50),
    ]);

    // Cause of death — hangs down from under the date. A cause can be a whole
    // event title, so long ones get smaller, then lose words, to stay on the stone.
    const causeTop = stoneY + 115;
    const fitCause = (text, size) =>
      k.formatText({ text, size, width: stoneW - 8, align: "center" }).height <= stoneY + stoneH - causeTop;
    let causeText = `Died of ${cause}`;
    const causeSize = fitCause(causeText, 13) ? 13 : 10;
    while (!fitCause(causeText, causeSize) && causeText.includes(" ")) {
      causeText = `${causeText.slice(0, causeText.lastIndexOf(" "))}...`;
    }
    k.add([
      k.text(causeText, { size: causeSize, width: stoneW - 8, align: "center" }),
      k.pos(W / 2, causeTop),
      k.anchor("top"),
      k.color(50, 50, 50),
      "causeOfDeath",
    ]);

    // The night ground and the drawn card are the 2D picture. In 3D the grave in
    // the world carries the inscription, so all of it steps aside.
    yieldSceneryTo3D(k, k.get().slice());

    // Header text
    backingFor3D(k, { x: W / 2 - 120, y: 30, w: 240, h: 40 });
    const header = k.add([
      k.text("REST IN PEACE", { size: 24 }),
      k.pos(W / 2, 50),
      k.anchor("center"),
      k.color(178, 34, 34),
    ]);
    // The words below the grave, over the 3D picture.
    backingFor3D(k, { x: 60, y: 342, w: W - 120, h: 124 });

    // Epitaph area — typewriter effect
    const epitaphObj = k.add([
      k.text("", { size: 14, width: W - 120 }),
      k.pos(W / 2, 360),
      k.anchor("center"),
      k.color(222, 184, 135),
    ]);

    let epitaphFull = "";
    let epitaphIndex = 0;
    let epitaphLoading = true;

    // Fetch epitaph from engine
    engine.generateEpitaph(name).then((text) => {
      const raw = text || `Here lies ${name}, taken too soon on the Oregon Trail.`;
      epitaphFull = raw.replace(/\d{4}-\d{2}-\d{2}/g, (iso) => engine.formatDate(iso));
      epitaphLoading = false;
    });

    k.onUpdate(() => {
      if (epitaphLoading) return;
      if (epitaphIndex < epitaphFull.length) {
        epitaphIndex += Math.max(1, Math.floor(k.dt() * 40));
        if (epitaphIndex > epitaphFull.length) epitaphIndex = epitaphFull.length;
        epitaphObj.text = epitaphFull.substring(0, epitaphIndex);
      }
    });

    // "Download Tombstone" prompt — tappable area so it works on a phone
    // (IMPROVEMENT_ROADMAP §1.1).
    const download = () => {
      const deathData = { name, date, cause, epitaph: epitaphFull };
      engine.emit("downloadTombstone", deathData);
      showTombstoneCard(k, deathData, engine);
    };
    k.onSceneLeave(hideTombstoneCard);
    const dlText = k.add([
      k.text("(D) Download Tombstone", { size: 12 }),
      k.pos(W / 2, 420),
      k.anchor("center"),
      k.color(100, 100, 100),
      k.area(),
    ]);
    dlText.onClick(download);
    keys.on("d", download);

    // Continue prompt
    const continueText = k.add([
      k.text("Press ENTER or tap to continue", { size: 13 }),
      k.pos(W / 2, 450),
      k.anchor("center"),
      k.color(150, 150, 150),
    ]);

    // Brighter type over the 3D world, the drawn colours without it.
    let in3D = null;
    const tint = () => {
      if (threeActive() === in3D) return;
      in3D = threeActive();
      header.color = in3D ? k.rgb(240, 110, 100) : k.rgb(178, 34, 34);
      dlText.color = in3D ? k.rgb(190, 190, 200) : k.rgb(100, 100, 100);
      continueText.color = in3D ? k.rgb(215, 215, 222) : k.rgb(150, 150, 150);
    };
    tint();
    k.onUpdate(tint);

    const proceed = () => {
      const alive = engine.aliveMembers;
      if (alive.length === 0) {
        engine.transition("WIPE");
      } else {
        engine.transition("TRAVEL");
      }
    };
    keys.menu([
      { x: W / 2 - 130, y: 438, w: 260, h: 24, act: proceed },
      { x: W / 2 - 95, y: 410, w: 190, h: 20, act: download },
    ]);
    // Tap anywhere (outside the download label) advances. The download label's
    // own onClick fires first when tapped, and download() doesn't transition,
    // so the two don't conflict in practice.
    k.onClick(() => {
      if (dlText.isHovering?.()) return;
      proceed();
    });
  });
}
