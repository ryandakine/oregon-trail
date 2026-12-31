import {
  PALETTE,
  mixColor,
  seedFrom,
  seededRng,
  ellipseRect,
  drawGlow,
  drawCloud,
  drawRock,
  drawGrassTuft,
} from "../lib/draw.mjs";
import { createJuice, MOTION_OK } from "../lib/juice.mjs";
import { openKeys } from "../lib/input.mjs";
import { isDesktopPointer } from "../render-mode.mjs";
import { threeActive, yieldSceneryTo3D } from "../three/active.mjs";
import { createField } from "../lib/hunt-field.mjs";
import { drawGame } from "../lib/game-sprites.mjs";
import { createSight, framePerPixel } from "../lib/hunt-sight.mjs";
import { MAX_ROUNDS } from "../lib/hunt-plan.mjs";

const NAMES = { buffalo: ["buffalo", "buffalo"], deer: ["deer", "deer"], rabbit: ["rabbit", "rabbits"] };
const ENDINGS = {
  light: "The light is gone.",
  rounds: "That was your last round for this hunt.",
  herd: "The meadow is empty.",
  done: "You head back to the wagon.",
};

/** "2 deer and 1 rabbit", from the server's count of what fell. */
export function bagText(hits = {}) {
  const parts = Object.entries(NAMES).filter(([k]) => hits[k] > 0).map(([k, [one, many]]) => `${hits[k]} ${hits[k] === 1 ? one : many}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] || "";
}

export default function register(k, engine) {
  k.scene("hunting", () => {
    const keys = openKeys(k, { pausable: true });
    const W = 640;
    const H = 480;
    const juice = createJuice(k);

    // ── Sky gradient & atmosphere ──
    const SKY_BANDS = 14;
    const skyH = 188;
    const bandH = skyH / SKY_BANDS;
    for (let i = 0; i < SKY_BANDS; i++) {
      const col = mixColor(PALETTE.sky, PALETTE.skyPale, i / (SKY_BANDS - 1));
      k.add([k.rect(W, bandH + 0.5), k.pos(0, i * bandH), k.color(...col), k.z(1)]);
    }
    // Horizon haze strip
    k.add([k.rect(W, 22), k.pos(0, skyH - 12), k.color(...PALETTE.hazePlatte), k.opacity(0.6), k.z(2)]);

    // Sun disc & glow
    const celestial = k.add([k.pos(530, 52), k.z(3)]);
    drawGlow(k, celestial, 0, 0, 32, PALETTE.sunGlow, { rings: 5, opacity: 0.35 });
    celestial.add([k.circle(13), k.color(...PALETTE.sunCore), k.anchor("center")]);

    // Distant drifting clouds
    drawCloud(k, 110, 48, 0.9, 0.85);
    drawCloud(k, 370, 38, 0.75, 0.8);

    // ── Distant rolling hills ──
    const hillSeed = seedFrom(W, 175);
    const hillRng = seededRng(hillSeed);
    // Backing ridge
    k.add([k.rect(W, 30), k.pos(0, 168), k.color(...PALETTE.farDivide), k.opacity(0.85), k.z(3)]);
    // Rounded rolling hills
    const roundedHill = (cx, cy, w, h, col, z = 4) => k.add([
      k.rect(w, h, { radius: [h, h, 0, 0] }),
      k.pos(cx - w / 2, cy - h),
      k.color(...col),
      k.z(z),
    ]);
    roundedHill(110, 192, 230, 26, PALETTE.farDivide, 3);
    roundedHill(340, 194, 270, 32, PALETTE.farDivide, 3);
    roundedHill(560, 192, 220, 24, PALETTE.farDivide, 3);
    roundedHill(210, 195, 250, 20, PALETTE.hillMid, 4);
    roundedHill(460, 195, 260, 22, PALETTE.hillMid, 4);

    // ── Meadow ground ──
    k.add([k.rect(W, H - 190), k.pos(0, 190), k.color(...PALETTE.grassMid), k.z(4)]);
    // Soft horizon seam
    k.add([k.rect(W, 6), k.pos(0, 188), k.color(...PALETTE.grassDeep), k.opacity(0.4), k.z(4)]);

    // Subtle meadow texture patches
    for (let i = 0; i < 10; i++) {
      const px = hillRng() * W;
      const py = 205 + hillRng() * 240;
      const pw = 45 + hillRng() * 70;
      const ph = 12 + hillRng() * 14;
      const pCol = hillRng() < 0.5 ? PALETTE.grassLight : PALETTE.grassDeep;
      k.add([
        ellipseRect(k, pw, ph),
        k.pos(px, py),
        k.color(...pCol),
        k.opacity(0.25),
        k.anchor("center"),
        k.z(5),
      ]);
    }

    // Midground prairie shrubs / cottonwoods
    const treeSeed = seedFrom(W, 195);
    const treeRng = seededRng(treeSeed);
    for (let i = 0; i < 9; i++) {
      const tx = 20 + i * 70 + (treeRng() - 0.5) * 25;
      const th = 24 + treeRng() * 18;
      const tw = 18 + treeRng() * 14;
      // Trunk
      k.add([
        k.rect(4, 14),
        k.pos(tx + tw / 2 - 2, 192),
        k.color(...PALETTE.wood),
        k.z(5),
      ]);
      // Canopy (shrub/tree)
      const foliageCol = i % 2 === 0 ? PALETTE.hillMid : PALETTE.coniferMid;
      k.add([
        ellipseRect(k, tw, th),
        k.pos(tx + tw / 2, 192 - th * 0.4),
        k.color(...foliageCol),
        k.outline(1.5, k.rgb(...PALETTE.outline)),
        k.anchor("center"),
        k.z(6),
      ]);
    }

    // Midground prairie rocks
    for (let i = 0; i < 5; i++) {
      const rx = 50 + i * 130 + (treeRng() - 0.5) * 40;
      const ry = 220 + treeRng() * 120;
      drawRock(k, rx, ry, 18 + treeRng() * 12, 10 + treeRng() * 6);
    }

    // Prairie grass tufts across the meadow
    for (let i = 0; i < 16; i++) {
      const gx = 30 + (treeRng() * (W - 60));
      const gy = 210 + treeRng() * 210;
      drawGrassTuft(k, gx, gy);
    }

    // ── Foreground framing tall grass blades ──
    const grassBlades = [];
    const bladeSeed = seedFrom(W, H);
    const bladeRng = seededRng(bladeSeed);

    // Left cluster framing
    for (let i = 0; i < 14; i++) {
      const gx = 8 + i * 9 + (bladeRng() - 0.5) * 6;
      const gh = 65 + bladeRng() * 65;
      const baseAng = -5 + i * 1.5 + (bladeRng() - 0.5) * 8;
      const col = i % 3 === 0 ? PALETTE.grassBorder : (i % 3 === 1 ? PALETTE.grassDeep : PALETTE.dryTip);
      const blade = k.add([
        k.rect(2.5, gh, { radius: 1 }),
        k.pos(gx, H),
        k.color(...col),
        k.anchor("bot"),
        k.rotate(baseAng),
        k.opacity(0.85),
        k.z(45),
      ]);
      grassBlades.push({ blade, baseAng, phase: bladeRng() * Math.PI * 2 });
    }

    // Right cluster framing
    for (let i = 0; i < 14; i++) {
      const gx = W - 130 + i * 9 + (bladeRng() - 0.5) * 6;
      const gh = 65 + bladeRng() * 65;
      const baseAng = -15 + i * 1.5 + (bladeRng() - 0.5) * 8;
      const col = i % 3 === 0 ? PALETTE.grassBorder : (i % 3 === 1 ? PALETTE.grassDeep : PALETTE.dryTip);
      const blade = k.add([
        k.rect(2.5, gh, { radius: 1 }),
        k.pos(gx, H),
        k.color(...col),
        k.anchor("bot"),
        k.rotate(baseAng),
        k.opacity(0.85),
        k.z(45),
      ]);
      grassBlades.push({ blade, baseAng, phase: bladeRng() * Math.PI * 2 });
    }

    // Center subtle stalks
    for (let i = 0; i < 8; i++) {
      const gx = 180 + i * 36 + (bladeRng() - 0.5) * 12;
      const gh = 25 + bladeRng() * 25;
      const baseAng = (bladeRng() - 0.5) * 16;
      const col = i % 2 === 0 ? PALETTE.grassDeep : PALETTE.dryTip;
      const blade = k.add([
        k.rect(2, gh, { radius: 1 }),
        k.pos(gx, H),
        k.color(...col),
        k.anchor("bot"),
        k.rotate(baseAng),
        k.opacity(0.7),
        k.z(45),
      ]);
      grassBlades.push({ blade, baseAng, phase: bladeRng() * Math.PI * 2 });
    }

    if (MOTION_OK) {
      k.onUpdate(() => {
        const t = k.time() * 2.2;
        for (const gb of grassBlades) {
          gb.blade.angle = gb.baseAng + Math.sin(t + gb.phase) * 2.5;
        }
      });
    }

    // Sky, meadow and grass are backdrop; the 3D meadow replaces them while it
    // draws. The animals are drawn by whichever of the two is on the screen.
    yieldSceneryTo3D(k, k.get().slice());

    // ── The hunt ──
    // main.js opens it with the screen, from the signed state the herd hangs on.
    // A screen opened with no run behind it (a test, a preview) gets a meadow too.
    const hunt = engine.hunt || (engine.hunt = { field: createField({ rounds: engine.supplies?.ammo || MAX_ROUNDS }), signed: engine.signedState });
    const { field, signed } = hunt;
    k.onSceneLeave(() => { if (engine.hunt === hunt) engine.hunt = null; });

    const animals2D = drawGame(k, field);
    const sight = createSight();
    k.setCursor("crosshair");
    k.onSceneLeave(() => { sight.remove(); k.setCursor("default"); });
    // hunt → ending → sending → done | failed.
    // Timed by the clock on the wall: on a slow phone the game's own runs behind.
    let stage = "hunt", began = performance.now();
    const enter = (next) => { stage = next; began = performance.now(); };
    const inStage = () => (performance.now() - began) / 1000;

    // ── What the player reads: rounds, daylight, meat ──
    const label = (text, x, y, size, anchor = "left", z = 52) => k.add([
      k.text(text, { size }), k.pos(x, y), k.anchor(anchor), k.color(...PALETTE.cloud), k.z(z),
    ]);
    const panel = (x, y, w, h, z = 51, opacity = 0.72) => k.add([
      k.rect(w, h, { radius: 6 }), k.pos(x, y), k.color(24, 26, 44), k.opacity(opacity), k.z(z),
    ]);
    const topBar = [panel(8, 8, 624, 44)];
    const roundsText = label("", 22, 30, 20);
    const meatText = label("", 618, 30, 20, "right");
    // Daylight: a bar the sun slides down as the hunt's 45 seconds go.
    const BAR = { x: 232, y: 30, w: 176, h: 8 };
    topBar.push(k.add([k.rect(BAR.w, BAR.h, { radius: 4 }), k.pos(BAR.x, BAR.y), k.anchor("left"), k.color(70, 74, 104), k.z(52)]));
    const light = k.add([k.rect(BAR.w, BAR.h, { radius: 4 }), k.pos(BAR.x, BAR.y), k.anchor("left"), k.color(...PALETTE.flowerGold), k.z(53)]);
    const sunDisc = k.add([k.circle(9), k.pos(BAR.x + BAR.w, BAR.y), k.anchor("center"), k.color(...PALETTE.sunCore), k.outline(2, k.rgb(...PALETTE.outline)), k.z(54)]);
    topBar.push(roundsText, meatText, light, sunDisc);

    const hint = k.add([k.text("", { size: 18, width: 560, align: "center" }), k.pos(W / 2, 78), k.anchor("center"), k.color(...PALETTE.cloud), k.z(52), k.opacity(1)]);
    const hintBack = panel(0, 62, 10, 32);
    function say(text) {
      hint.text = text;
      hint.hidden = hintBack.hidden = !text;
      hintBack.width = hint.width > 0 && text ? Math.min(600, text.length * 11 + 28) : 10;
      hintBack.pos.x = (W - hintBack.width) / 2;
    }
    say(`${isDesktopPointer() ? "Click" : "Tap"} an animal to shoot`);

    // ── Buttons ── big enough for a thumb at any window size.
    const buttons = [];
    function button(text, place, onPress, { color = PALETTE.hpGreen, key } = {}) {
      const bg = k.add([k.rect(10, 10, { radius: 8 }), k.pos(0, 0), k.color(...color), k.outline(2, k.rgb(...PALETTE.outline)), k.opacity(0.94), k.area(), k.z(60), "hunt-button"]);
      const words = label(text, 0, 0, 20, "center", 61);
      const b = {
        bg, words,
        // A shot this near the edge of a button was meant for the button.
        covers: (x, y) => { const m = 10 * framePerPixel(); return !bg.hidden && x > bg.pos.x - m && x < bg.pos.x + bg.width + m && y > bg.pos.y - m && y < bg.pos.y + bg.height + m; },
        lay() {
          const h = Math.max(46, 46 * framePerPixel());
          bg.width = Math.max(place.w || 0, words.text.length * 12.5 + 34, h * 1.7);
          bg.height = h;
          bg.pos = place.at(bg.width, h);
          words.pos = k.vec2(bg.pos.x + bg.width / 2, bg.pos.y + h / 2 + 1);
        },
        show(on) { bg.hidden = words.hidden = bg.paused = !on; },
        name(next) { if (words.text !== next) { words.text = next; b.lay(); } },
        // For the keyboard's gold ring (lib/input.mjs).
        spot: () => ({ x: bg.pos.x, y: bg.pos.y, w: bg.width, h: bg.height, act: press }),
      };
      const press = () => { if (!bg.hidden) onPress(); };
      bg.onClick(press);
      if (key) keys.on(key, press);
      b.lay();
      buttons.push(b);
      return b;
    }
    // On the left: Pause and the ledger have the window's right corner.
    const corner = { at: (w, h) => k.vec2(8, H - h - 8) };
    const named = (word) => (isDesktopPointer() ? `(D) ${word}` : word);
    const doneButton = button(named("Leave"), corner, () => {
      if (stage !== "hunt") return;
      if (field.shots.length === 0) leave(); // nothing fired: no rounds, no day, nothing to send
      else field.stop();
    }, { color: PALETTE.stone, key: "d" });

    // The results take the top bar's place, clear of the fallen animals.
    const PANEL = { x: 60, y: 10, w: 520, h: 128 }; // as tall as what it holds
    const board = panel(PANEL.x, PANEL.y, PANEL.w, PANEL.h, 56, 0.88);
    const title = k.add([k.text("", { size: 24, width: PANEL.w - 30, align: "center" }), k.pos(W / 2, PANEL.y + 32), k.anchor("center"), k.color(...PALETTE.flowerGold), k.z(57)]);
    const body = k.add([k.text("", { size: 18, width: PANEL.w - 20, align: "center", lineSpacing: 6 }), k.pos(W / 2, PANEL.y + 58), k.anchor("top"), k.color(...PALETTE.cloud), k.z(57)]);
    // What moved the food and ammunition since the last stop (engine.ledger).
    const moved = k.add([k.text("", { size: 15, width: PANEL.w - 20, align: "center", lineSpacing: 4 }), k.pos(W / 2, 0), k.anchor("top"), k.color(...PALETTE.parchment), k.z(57)]);
    const under = { w: 190, at: (w) => k.vec2((W - w) / 2, PANEL.y + PANEL.h + 10) };
    const goOn = button("Continue", under, () => {
      // A last tap at an animal must not close the results before they are read.
      if (inStage() > 1) leave();
    }, { key: "c" });
    const again = button("Try again", { w: 170, at: (w) => k.vec2(W / 2 - w - 6, PANEL.y + PANEL.h + 10) }, () => { if (inStage() > 0.4) send(); }, { key: "t" });
    const giveUp = button("Leave it", { w: 170, at: () => k.vec2(W / 2 + 6, PANEL.y + PANEL.h + 10) }, () => { if (inStage() > 0.4) leave(); }, { color: PALETTE.stone });
    const tall = (text, size, lineSpacing) => (text ? k.formatText({ text, size, width: PANEL.w - 20, lineSpacing }).height : 0);
    let choices = [];
    const mark = () => keys.menu(choices.map((b) => b.spot()));
    function showBoard(head, text, lines, ...which) {
      choices = which;
      board.hidden = title.hidden = body.hidden = moved.hidden = !head;
      for (const o of topBar) o.hidden = !!head;
      title.text = head;
      body.text = text;
      moved.text = lines.join("\n");
      moved.pos.y = body.pos.y + tall(text, 18, 6) + 8;
      board.height = PANEL.h = (moved.text ? moved.pos.y + tall(moved.text, 15, 4) : moved.pos.y - 8) + 14 - PANEL.y;
      for (const b of [goOn, again, giveUp]) { b.show(which.includes(b)); b.lay(); }
      mark();
    }
    showBoard("", "", []);

    function leave() {
      if (stage === "left") return;
      enter("left");
      engine.resumeAdvance();
      engine.transition("TRAVEL");
    }

    function send() {
      enter("sending");
      showBoard("", "", []);
      say("Bringing in the meat…");
      engine.submitHunt(field.shots, signed);
    }

    // ── Shooting ──
    let marksman = isDesktopPointer(); // a sight that stays: a mouse or the arrow keys
    let shotAt = -9;
    const floats = [];
    function floatText(text, x, y, color = PALETTE.goldBright) {
      const at = k.vec2(Math.min(570, Math.max(70, x)), Math.max(112, y));
      const dark = k.add([k.text(text, { size: 24 }), k.pos(at.add(2, 2)), k.anchor("center"), k.color(...PALETTE.outline), k.opacity(1), k.z(55)]);
      const o = k.add([k.text(text, { size: 24 }), k.pos(at), k.anchor("center"), k.color(...color), k.opacity(1), k.z(56)]);
      floats.push({ both: [dark, o], born: k.time() });
    }

    // The rifle's own smoke, at the foot of the frame.
    function smoke() {
      if (!MOTION_OK) return;
      for (let i = 0; i < 5; i++) {
        const puff = k.add([k.circle(12 + i * 4), k.pos(W / 2 + (i - 2) * 16, H - 6), k.anchor("center"), k.color(...PALETTE.cloud), k.opacity(0.34), k.z(47)]);
        puff.onUpdate(() => {
          puff.pos.y -= (46 + i * 9) * k.dt();
          puff.radius += 22 * k.dt();
          puff.opacity -= 0.5 * k.dt();
          if (puff.opacity <= 0) puff.destroy();
        });
      }
    }

    function shoot(x, y) {
      if (stage !== "hunt" || engine.paused) return;
      sight.aim(x, y);
      const shot = field.fire(x, y, framePerPixel());
      if (!shot.fired) { window.audio?.sting("reload"); return; }
      shotAt = k.time();
      window.audio?.sting("gunshot");
      juice.minor({ intensity: 2.5 });
      smoke();
      if (field.shots.length === 1) { say(""); doneButton.name(named("Done")); }
      if (shot.hit) {
        window.audio?.sting("hit");
        if (shot.killed) floatText(`+${shot.food} lb`, x, y - 34);
        else floatText("Hit! One more", x, y - 34, PALETTE.cloud);
      }
    }

    k.onClick(() => {
      // A tap already on its way when the screen changed was meant for the trail.
      if (stage !== "hunt" || (field.shots.length === 0 && inStage() < 0.5)) return;
      const p = k.mousePos();
      if (buttons.some((b) => b.covers(p.x, p.y))) return;
      if (!threeActive() && (p.x < 0 || p.x > W || p.y < 0 || p.y > H)) return; // the 2D meadow ends with the frame
      shoot(p.x, p.y);
    });
    k.onMouseMove((p) => {
      if (!isDesktopPointer()) return;
      marksman = true;
      sight.aim(p.x, p.y);
    });
    // By keyboard: arrows aim for as long as they are held, space shoots.
    const AIM = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const held = new Set();
    const hold = (e) => { if (AIM[e.key]) held.add(e.key); };
    const letGo = (e) => held.delete(e.key);
    const letAll = () => held.clear();
    window.addEventListener("keydown", hold);
    window.addEventListener("keyup", letGo);
    window.addEventListener("blur", letAll);
    k.onSceneLeave(() => {
      window.removeEventListener("keydown", hold);
      window.removeEventListener("keyup", letGo);
      window.removeEventListener("blur", letAll);
    });
    function aimByKeys() {
      if (!held.size || stage !== "hunt") return;
      marksman = true;
      const by = 300 * k.dt(), side = (window.innerWidth * framePerPixel() - W) / 2;
      let { x, y } = sight.at;
      for (const key of held) { x += AIM[key][0] * by; y += AIM[key][1] * by; }
      sight.aim(Math.min(W + side, Math.max(-side, x)), Math.min(H, Math.max(60, y)));
    }
    const trigger = keys.on("space", () => { marksman = true; shoot(sight.at.x, sight.at.y); });

    // The "turn your phone sideways" page lies over the game: wait for the hunter.
    const covered = () => {
      const page = window.innerHeight > window.innerWidth && document.getElementById("rotate-hint");
      return !!page && window.getComputedStyle(page).display !== "none";
    };

    // ── Every frame ──
    let wasOver = false, shaped = "";
    k.onUpdate(() => {
      const now = k.time();
      const in3D = threeActive(), shape = `${window.innerWidth}x${window.innerHeight}:${in3D}`;
      if (shape !== shaped) {
        shaped = shape;
        field.setAspect(in3D ? window.innerWidth / window.innerHeight : W / H);
        for (const b of buttons) b.lay();
        if (choices.length) mark();
        sight.aim(sight.at.x, sight.at.y);
      }
      if (!covered() && !engine.paused) { field.step(k.dt() * 1000); aimByKeys(); }
      animals2D(!in3D);

      roundsText.text = `${field.roundsLeft} round${field.roundsLeft === 1 ? "" : "s"}`;
      meatText.text = `${field.score.food_gained} lb meat`;
      const left = field.timeLeft / (field.timeLeft + field.clock);
      light.width = Math.max(1, BAR.w * left);
      sunDisc.pos.x = BAR.x + BAR.w * left;
      if (left < 0.25) light.color = k.rgb(...PALETTE.hpRed);

      sight.load(field.loaded);
      sight.show(stage === "hunt" && (marksman || now - shotAt < 1.7));

      for (let i = floats.length - 1; i >= 0; i--) {
        const { both, born } = floats[i], t = (now - born) / 1.3;
        for (const o of both) {
          if (MOTION_OK) o.pos.y -= 26 * k.dt();
          o.opacity = Math.min(1, 2 - 2 * t);
          if (t >= 1) o.destroy();
        }
        if (t >= 1) floats.splice(i, 1);
      }

      if (field.over && !wasOver && stage === "hunt") {
        wasOver = true;
        trigger.cancel(); // Space is for the buttons from here on
        doneButton.show(false);
        if (field.shots.length === 0) {
          enter("done");
          showBoard("You held your fire", "No rounds used, and no day lost.", [], goOn);
        } else {
          enter("ending");
          say(ENDINGS[field.why]);
        }
      }
      // Let the last animal fall before the meat is counted.
      if (stage === "ending" && inStage() > 0.9 && !engine.paused) send();
    });

    const onResults = (results) => {
      if (stage !== "sending") return;
      enter("done");
      say("");
      const food = results?.food_gained || 0, used = results?.shots || field.shots.length, left = engine.supplies?.ammo || 0;
      if (food > 0) window.audio?.sting("good");
      const bag = bagText(results?.hits), lines = results?.ledger || [];
      showBoard(
        food > 0 ? `You brought back ${food} lb of meat` : "No meat this time",
        [
          bag && `${bag[0].toUpperCase()}${bag.slice(1)}.`,
          !lines.length && `${used} round${used === 1 ? "" : "s"} used, ${left} left.`, // the ledger lines say it too
          "The hunt took a day.",
        ].filter(Boolean).join(" "),
        lines,
        goOn,
      );
    };
    // The shots are kept: the same ones can be sent again and count the same.
    const onFailed = ({ status } = {}) => {
      if (stage !== "sending") return;
      enter("failed");
      say("");
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) { // a no, not a dropped line
        showBoard("This hunt could not be counted", "You keep your rounds and lose no day.", [], goOn);
        return;
      }
      showBoard("The meat is not counted yet", "The connection dropped. Your shots are saved.\nLeaving loses the meat but costs nothing.", [], again, giveUp);
    };
    engine.on("huntResults", onResults);
    engine.on("huntFailed", onFailed);
    k.onSceneLeave(() => { engine.off("huntResults", onResults); engine.off("huntFailed", onFailed); });
  });
}
