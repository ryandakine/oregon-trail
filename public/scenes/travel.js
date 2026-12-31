import { willDraw3D } from "../render-mode.mjs";
import * as draw from "../lib/draw.mjs";
import { segmentBlend, segmentForMiles } from "../lib/segments.mjs";
import { addTopHud, addBottomHud, addActionPill, updateHud, attachResizeRebuild, attachStatCorruption, attachZenFade } from "../lib/hud.mjs";
import { applyToneOverlay } from "../lib/tone.mjs";
import { createJuice } from "../lib/juice.mjs";
import { openKeys, openDialog } from "../lib/input.mjs";
import { createHorrorFx } from "../lib/horror-fx.mjs";
import { threeActive, yieldSceneryTo3D } from "../three/active.mjs";

const MOTION_OK = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const isMotionOk = () => (window.__VFX_OPTS?.motionOk !== undefined ? Boolean(window.__VFX_OPTS.motionOk) : MOTION_OK);

// Mood-arc dressing: which of the existing draw helpers the biome puts on
// screen, keyed off the segment's dressing[] hints. Prairie is the historical
// layout unchanged; open country loses the cottonwood, rock country grows its
// stones, forest gains fir. Fixed coordinates, so this stays repaint-stable.
const DRESSING = {
  prairie:      { trees: [[560, 330]],                        rocks: [[70, 360, 36, 22], [110, 455, 24, 14]],                          tufts: [[60, 390], [90, 430], [540, 380], [580, 440]] },
  river_valley: { trees: [[560, 330]],                        rocks: [[92, 452, 22, 12]],                                              tufts: [[60, 390], [90, 430], [540, 380], [580, 440]] },
  bluffs:       { trees: [],                                  rocks: [[64, 352, 58, 34], [116, 455, 30, 17], [566, 344, 44, 26]],      tufts: [[540, 380], [580, 440]] },
  foothills:    { trees: [],                                  rocks: [[70, 360, 40, 24], [112, 452, 26, 15], [560, 350, 30, 18]],      tufts: [[60, 390], [90, 430], [540, 380], [580, 440]] },
  snow:         { trees: [],                                  rocks: [[66, 356, 52, 26], [114, 456, 28, 14], [560, 348, 38, 20]],      tufts: [] },
  desert:       { trees: [],                                  rocks: [[60, 350, 66, 30], [118, 458, 34, 16], [556, 342, 50, 24]],      tufts: [] },
  forest:       { trees: [[560, 330], [56, 322], [148, 306]], rocks: [[104, 452, 30, 18]],                                             tufts: [[540, 380]] },
  arrival:      { trees: [[560, 330], [72, 324]],             rocks: [[110, 455, 24, 14]],                                             tufts: [[60, 390], [90, 430], [540, 380], [580, 440]] },
};

export default function register(k, engine) {
  k.scene("travel", () => {
    let paused = false;
    const keys = openKeys(k, { pausable: true, ownPause: true });
    const params = new URLSearchParams(window.location.search);
    // The paintings are the 2D backup's backdrop, asked at every entry: 3D can
    // give up mid-run. While 3D is still loading, the drawn scenery covers.
    // ?illustrated=0 keeps the drawn scenery in 2D as well.
    const illustrated = params.get("illustrated") !== "0" && !willDraw3D();
    let painting = null, departed = false;

    const listeners = [];
    const loops = [];
    const weatherParticles = new Set();
    let detachResize = null;
    let detachCorruption = null;
    let detachZenFade = null;
    let journalDialog = null;
    function closeJournal() {
      if (!journalDialog) return;
      journalDialog.close();
      journalDialog = null;
      const overlay = document.getElementById("html-overlay");
      const content = document.getElementById("overlay-content");
      if (overlay) overlay.classList.remove("active");
      if (content) content.innerHTML = "";
    }
    const juice = createJuice(k);
    // Wires the horror shader's two previously-dead channels (review finding):
    // dread scales aberration/grain with the party's actual desperation, and
    // stingers slam CRT distortion on bad-news beats. High tier only.
    const horrorFx = engine.tone === "high" ? createHorrorFx(k) : null;
    function computeDread() {
      const food = engine.supplies?.food ?? 0;
      const members = (engine.party?.members ?? []).filter((m) => m.alive);
      const foodFactor = food <= 25 ? (1 - food / 25) * 0.8 : 0;
      const anyDying = members.some((m) => m.health > 0 && m.health <= 20);
      const anyIll = members.some((m) => m.disease);
      const healthFactor = anyDying ? 0.7 : anyIll ? 0.3 : 0;
      return Math.min(1, Math.max(foodFactor, healthFactor));
    }
    if (horrorFx) horrorFx.setDread(computeDread());
    function engineOn(event, fn) { engine.on(event, fn); listeners.push({ event, fn }); }

    k.onSceneLeave(() => {
      departed = true;
      painting?.dispose();
      for (const { event, fn } of listeners) engine.off(event, fn);
      for (const l of loops) l?.cancel?.();
      weatherParticles.clear();
      k.destroyAll("vfx-ambient");
      detachResize?.();
      detachCorruption?.();
      detachZenFade?.();
      window.audio?.setWeather("none", 0);
      closeJournal();
      // A dwell queued by this scene must not outlive it — every route back to
      // travel re-queues on mount.
      engine.cancelQueuedAdvance();
    });

    // ── Scene setup ──
    const tone = engine.tone ?? "medium";
    const dayPhase = getDayPhase(engine.currentDate);

    // Mood arc: 1,764 miles read as 8 looks, cross-faded over a 40-mile window
    // so no advance ever jumps the palette. Colors come from the blend; the
    // discrete choices (props, weather) come from whichever segment owns this
    // mile, which flips at the same place the blend passes t=0.5.
    const miles = engine.milesTraveled ?? 0;
    const segment = segmentBlend(miles);
    const here = segmentForMiles(miles);

    const sky = draw.drawSky(k, tone, dayPhase, { segment });
    const mountains = draw.drawMountains(k, { segment });
    draw.drawGodRays(k, dayPhase, tone, { animate: true, isPaused: () => paused, motionOk: isMotionOk() });
    const hills = draw.drawHills(k, { segment });
    const ground = draw.drawGround(k, { tone, segment });
    // The trail itself stays churned earth in every biome — like the shared
    // darks in segments.mjs, it's the through-line that keeps this one game.
    draw.drawTrail(k);

    // Environment
    const dressing = DRESSING[here.biome] ?? DRESSING.prairie;
    for (const [tx, ty] of dressing.trees) draw.drawTree(k, tx, ty, { biome: here.biome });
    for (const [rx, ry, rw, rh] of dressing.rocks) draw.drawRock(k, rx, ry, rw, rh);
    for (const [gx, gy] of dressing.tufts) draw.drawGrassTuft(k, gx, gy);

    // Ground-hugging haze bands: valley mist on arrival, wind-packed snow on
    // the divide. Low-opacity rects over the meadow and the head of the trail.
    if (here.biome === "arrival" || here.biome === "snow") {
      const mist = here.biome === "snow"
        ? draw.PALETTE.snow
        : draw.segmentColor(segment, "horizon", draw.PALETTE.skyPale);
      const bands = here.biome === "snow"
        ? [[268, 9, 0.5], [292, 7, 0.38], [332, 6, 0.26]]
        : [[262, 10, 0.3], [280, 8, 0.22], [304, 7, 0.15]];
      for (const [by, bh, bop] of bands) {
        k.add([k.rect(640, bh), k.pos(0, by), k.color(...mist), k.opacity(bop)]);
      }
    }

    // HIGH-tier atmospheric horror
    if (tone === "high") {
      draw.drawCrow(k, 200, 120);
      draw.drawCrow(k, 420, 95);
      draw.drawCrow(k, 330, 75);
      draw.drawDeadTree(k, 90, 340);
      draw.drawDeadTree(k, 610, 345);
    }

    // Ambient birds — light birds normally, slow crows on the horror tier.
    const birds = [];
    if (MOTION_OK) {
      const crow = tone === "high";
      for (const [bx, by, ph] of [[110, 92, 0], [148, 104, 2.1], [420, 72, 4.4]]) {
        const b = draw.drawBird(k, bx, by, { crow, scale: crow ? 1.2 : 1 });
        b.birdPhase = ph;
        b.birdSpeed = crow ? 0.22 : 0.38;
        birds.push(b);
      }
    }

    // HIGH-tier temporal wrongness: roughly once per 40-70s, one distant
    // bird holds motionless mid-air for 1.5-2s then resumes — rare enough
    // to be felt, not staged.
    if (tone === "high" && MOTION_OK && birds.length) {
      let freezeTimer = null;
      const scheduleFreeze = () => {
        freezeTimer = k.wait(40 + k.rand(0, 30), () => {
          const b = birds[Math.floor(k.rand(0, birds.length))];
          b.frozenUntil = k.time() + 1.5 + k.rand(0, 0.5);
          scheduleFreeze();
        });
      };
      scheduleFreeze();
      loops.push({ cancel: () => freezeTimer?.cancel?.() });
    }

    // ── Hero convoy ──
    const WAGON_X = 300, WAGON_Y = 360;
    const wagon = draw.drawWagon(k, WAGON_X, WAGON_Y, { rolling: MOTION_OK });

    // HIGH-tier temporal wrongness: the right wheel's spokes are 6-fold
    // symmetric, so rotation *rate* is invisible from the spokes alone — a
    // small rim rivet reveals true phase and lets one wheel run ~0.92x the
    // other be felt over time without a still frame ever looking wrong.
    let wheelRivet = null;
    if (tone === "high" && MOTION_OK) {
      const rivetPivot = k.add([k.pos(WAGON_X + 42, WAGON_Y + 26), k.rotate(-90)]);
      rivetPivot.add([k.circle(1.6), k.pos(0, -17), k.color(...draw.PALETTE.outline), k.opacity(0.8), k.anchor("center")]);
      wheelRivet = { pivot: rivetPivot, phase: -90 };
    }

    // Drop shadow
    k.add([
      draw.ellipseRect(k, 130, 12),
      k.pos(WAGON_X, WAGON_Y + 48),
      k.color(...draw.PALETTE.dropShadow),
      k.opacity(0.35),
      k.anchor("center"),
    ]);

    // Yoke beam + hitch rod first — the oxen paint over it, so it reads as
    // sitting on the necks behind the heads, horns poking above.
    k.add([k.rect(88, 5, { radius: 2 }), k.pos(WAGON_X - 248, WAGON_Y - 4), k.color(...draw.PALETTE.outline)]);
    k.add([k.rect(84, 2), k.pos(WAGON_X - 246, WAGON_Y - 3), k.color(...draw.PALETTE.woodLight)]);
    k.add([k.rect(18, 3), k.pos(WAGON_X - 163, WAGON_Y - 1), k.color(...draw.PALETTE.outline), k.anchor("left"), k.rotate(28)]);

    const oxen = [
      draw.drawOx(k, WAGON_X - 218, WAGON_Y + 13, { animate: MOTION_OK, phase: 1.6 }),
      draw.drawOx(k, WAGON_X - 138, WAGON_Y + 13, { animate: MOTION_OK, phase: 0 }),
    ];
    // HIGH-tier temporal wrongness: one ox stretched ~1.18x on its long
    // (horizontal) axis only — draw.mjs exposes no scale opt on drawOx, so
    // this scales the returned group directly. y-scale stays 1, so the leg
    // swap (which only moves leg.pos.y) is untouched — no shear.
    if (tone === "high") oxen[1].use(k.scale(1.18, 1));

    const pioneers = [
      draw.drawPioneer(k, WAGON_X + 90, WAGON_Y + 24, { hat: "felt",   body: draw.PALETTE.vest,      legs: draw.PALETTE.trousers, animate: MOTION_OK, phase: 0.6 }),
      draw.drawPioneer(k, WAGON_X - 85, WAGON_Y + 26, { hat: "bonnet", body: draw.PALETTE.dressBlue, legs: draw.PALETTE.dressBlue, animate: MOTION_OK, phase: 2.8 }),
    ];

    // Snapshot only the original scenic objects, before adding interactive UI.
    const scenery = k.get().slice();
    // ── HUDs ──
    const hudState = { top: addTopHud(k, engine), bottom: addBottomHud(k, engine) };
    detachResize = attachResizeRebuild(k, engine, hudState);
    detachCorruption = attachStatCorruption(k, engine, hudState);
    detachZenFade = attachZenFade(k, engine, hudState);

    // ── Tone overlay ──
    applyToneOverlay(k, tone);

    // ── Animation loop ──
    // Pioneers + oxen self-animate (opts.animate); pause toggles their
    // .walking flags below. This loop drives parallax + bird drift only.
    k.onUpdate(() => {
      if (paused || !MOTION_OK) return;

      for (const c of sky.clouds) { c.pos.x -= 0.15; if (c.pos.x < -100) c.pos.x = 700; }
      for (const h of hills.far)  { h.pos.x -= 0.2;  if (h.pos.x < -80)  h.pos.x = 720; }
      for (const h of hills.near) { h.pos.x -= 0.4;  if (h.pos.x < -60)  h.pos.x = 700; }

      for (const b of birds) {
        if (b.frozenUntil && k.time() < b.frozenUntil) continue;
        b.pos.x -= b.birdSpeed;
        b.pos.y += Math.sin(k.time() * 0.7 + b.birdPhase) * 0.08;
        if (b.pos.x < -20) { b.pos.x = 680; }
        b.flap(k.time() * 7 + b.birdPhase);
      }

      if (wheelRivet) {
        wheelRivet.phase = (wheelRivet.phase + 0.92 * k.dt() * 360) % 360;
        wheelRivet.pivot.angle = wheelRivet.phase;
      }
    });

    // Ambient wind sway on the 4 sky clouds, independent of pause state so
    // the sky never reads frozen even mid-pause. Additive delta on top of
    // the forward-parallax scroll above so it doesn't fight that loop's
    // wrap-around reset. Amplitude/period/phase seeded from each cloud's
    // spawn position (no Math.random) — drift phase itself runs off
    // k.time(), which is fine here since this scene isn't screenshot-pinned.
    if (MOTION_OK) {
      const cloudSway = sky.clouds.map((c) => {
        const rng = draw.seededRng(draw.seedFrom(c.pos.x, c.pos.y));
        return { amp: 15 + rng() * 10, period: 40 + rng() * 20, phase: rng() * Math.PI * 2, prev: 0 };
      });
      k.onUpdate(() => {
        sky.clouds.forEach((c, i) => {
          const s = cloudSway[i];
          const offset = Math.sin((k.time() / s.period + s.phase) * Math.PI * 2) * s.amp;
          c.pos.x += offset - s.prev;
          s.prev = offset;
        });
      });
    }

    // Dust puffs kicked up behind the wheels while traveling.
    if (MOTION_OK) {
      loops.push(k.loop(0.4, () => {
        if (paused || painting || threeActive()) return;
        draw.spawnDustPuff(k, WAGON_X - 50 + Math.random() * 100, WAGON_Y + 44 + Math.random() * 5);
      }));
    }

    const beforeWeather = new Set(k.get());
    // 3D can start while this screen is open and brings its own weather. Drops
    // already falling stop updating then, so clear them or they hang in the air.
    k.onUpdate(() => {
      if (!weatherParticles.size || !threeActive()) return;
      for (const p of weatherParticles) p.destroy?.();
      weatherParticles.clear();
    });
    // ── Weather FX ──
    // Kind and odds come from the segment's weatherBias (the same pair the 3D
    // layer feeds vfx.setWeather), not a mile threshold. The roll is seeded off
    // the mile so a given position always draws the same sky.
    const bias = here.weatherBias;
    const weatherRoll = draw.seededRng(draw.seedFrom(miles, here.index));
    const weather = bias.kind !== "none" && weatherRoll() < bias.intensity ? bias.kind : "clear";
    window.audio?.setWeather(weather === "clear" ? "none" : weather, weather === "clear" ? 0 : (bias?.intensity ?? 0));

    if (weather === "rain" && MOTION_OK) {
      loops.push(k.loop(0.05, () => {
        if (paused || painting || threeActive()) return;
        const startY = -10;
        const speed = 5 + k.rand(0, 3);
        const drop = k.add([k.rect(1, 8), k.pos(Math.random() * 640, startY), k.color(96, 120, 180), k.opacity(0.6), k.z(40)]);
        weatherParticles.add(drop);
        drop.onUpdate(() => {
          if (paused || painting || threeActive()) return;
          drop.pos.y += speed; drop.pos.x -= 0.5;
          const t = k.clamp((drop.pos.y - startY) / (480 - startY), 0, 1);
          drop.opacity = 0.6 * (1 - k.easings.easeInQuad(t));
          if (drop.pos.y > 480) { weatherParticles.delete(drop); drop.destroy(); }
        });
      }));
    } else if (weather === "snow" && MOTION_OK) {
      loops.push(k.loop(0.1, () => {
        if (paused || painting || threeActive()) return;
        const startY = -10;
        const speed = 1 + k.rand(0, 1);
        const flake = k.add([k.circle(2), k.pos(Math.random() * 640, startY), k.color(248, 248, 255), k.opacity(0.7), k.z(40)]);
        weatherParticles.add(flake);
        flake.onUpdate(() => {
          if (paused || painting || threeActive()) return;
          flake.pos.y += speed; flake.pos.x += Math.sin(k.time() * 3 + flake.pos.y * 0.1) * 0.5;
          const t = k.clamp((flake.pos.y - startY) / (480 - startY), 0, 1);
          flake.opacity = 0.7 * (1 - k.easings.easeInQuad(t));
          if (flake.pos.y > 480) { weatherParticles.delete(flake); flake.destroy(); }
        });
      }));
    } else if (weather === "dust" && MOTION_OK) {
      loops.push(k.loop(0.08, () => {
        if (paused || painting || threeActive()) return;
        const startX = 660;
        const speed = 2 + k.rand(0, 2);
        const p = k.add([k.circle(2), k.pos(startX, 250 + Math.random() * 200), k.color(...draw.PALETTE.dirtLight), k.opacity(0.4), k.z(40)]);
        weatherParticles.add(p);
        p.onUpdate(() => {
          if (paused || painting || threeActive()) return;
          p.pos.x -= speed; p.pos.y += Math.sin(k.time() * 2) * 0.3;
          const t = k.clamp((startX - p.pos.x) / (startX + 20), 0, 1);
          p.opacity = 0.4 * (1 - k.easings.easeInQuad(t));
          if (p.pos.x < -20 || p.opacity <= 0) { weatherParticles.delete(p); p.destroy(); }
        });
      }));
    }

    // ── Ambient Prairie VFX (Phase 3) ──
    // When weather is clear and motion is enabled, spawn a lightweight, fixed
    // pool of floating prairie particles (dandelion fluff on day/dawn, fireflies
    // at dusk/night, drifting ash on high horror tier).
    if (weather === "clear" && isMotionOk()) {
      const isNightOrDusk = dayPhase === "dusk" || dayPhase === "night";
      const isHighTone = tone === "high";
      const count = isHighTone ? 8 : (isNightOrDusk ? 7 : 9);

      for (let i = 0; i < count; i++) {
        const seed = draw.seedFrom(miles * 7 + i * 31, i * 47);
        const rng = draw.seededRng(seed);

        let color, radius, baseOp, startX, startY;

        if (isHighTone) {
          // Horror tier: descending charcoal soot / ash flakes
          color = draw.PALETTE.outline;
          radius = 1.2;
          baseOp = 0.45;
          startX = rng() * 640;
          startY = 180 + rng() * 260;
        } else if (isNightOrDusk) {
          // Dusk / Night: gentle golden twilight fireflies
          color = draw.PALETTE.goldBright;
          radius = 1.6;
          baseOp = 0.65;
          startX = 40 + rng() * 560;
          startY = 260 + rng() * 160;
        } else {
          // Day / Dawn: floating prairie dandelion seeds / dry straw fluff
          color = i % 2 === 0 ? draw.PALETTE.straw : draw.PALETTE.flowerCream;
          radius = 1.3;
          baseOp = 0.40;
          startX = rng() * 640;
          startY = 260 + rng() * 170;
        }

        const p = k.add([
          k.circle(radius),
          k.pos(startX, startY),
          k.color(...color),
          k.opacity(baseOp),
          k.z(42),
          "vfx-ambient",
          "vfx-particle",
        ]);

        const speedX = 0.35 + rng() * 0.35;
        const speedY = isHighTone ? (0.45 + rng() * 0.35) : (isNightOrDusk ? -(0.18 + rng() * 0.15) : 0);
        const swayAmp = 0.3 + rng() * 0.3;
        const swayFreq = 1.5 + rng() * 1.5;
        const swayPhase = rng() * Math.PI * 2;
        const pulsePhase = rng() * Math.PI * 2;

        p.onUpdate(() => {
          if (paused || painting || threeActive()) return;
          const t = k.time();

          if (isHighTone) {
            // Ash drifts down, swaying slightly sideways
            p.pos.y += speedY;
            p.pos.x += Math.sin(t * swayFreq + swayPhase) * swayAmp;
            if (p.pos.y > 470) {
              p.pos.y = 180;
              p.pos.x = Math.random() * 640;
            }
          } else if (isNightOrDusk) {
            // Fireflies wander upwards, breathing light
            p.pos.y += speedY;
            p.pos.x += Math.sin(t * swayFreq + swayPhase) * 0.4;
            p.opacity = baseOp * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 2.2 + pulsePhase)));
            if (p.pos.y < 230) {
              p.pos.y = 420;
              p.pos.x = 40 + Math.random() * 560;
            }
          } else {
            // Dandelion seeds drift left with the prairie breeze, bobbing gently
            p.pos.x -= speedX;
            p.pos.y += Math.sin(t * swayFreq + swayPhase) * 0.25;
            if (p.pos.x < -20) {
              p.pos.x = 660;
              p.pos.y = 260 + Math.random() * 170;
            }
          }
        });
      }
    }

    scenery.push(...k.get().filter(o => !beforeWeather.has(o)));
    // The 3D world, when it is drawing, replaces the drawn scenery outright;
    // the HUD and levers stay. It hands the scenery back if it stops.
    if (!illustrated) yieldSceneryTo3D(k, scenery);
    if (illustrated) {
      const visible = scenery.filter(o => !o.hidden);
      const fallback = (error) => {
        if (departed) return;
        painting?.dispose();
        painting = null;
        for (const o of visible) o.hidden = false;
        console.warn("Using standard travel scenery", error);
      };
      const tick = () => painting.draw(engine, k.dt(), paused, !isMotionOk());
      import("../lib/overland-scene.mjs").then(m => m.createScenery(() => departed)).then(layer => {
        if (departed || !layer) return;
        painting = layer;
        tick();
        painting.mount();
        for (const o of visible) o.hidden = true;
        for (const p of weatherParticles) p.destroy?.();
        weatherParticles.clear();
      }).catch(fallback);
      k.onUpdate(() => {
        if (!painting || departed) return;
        try { tick(); } catch (error) { fallback(error); }
      });
    }

    // ── Floating text ──
    // Deaths and illnesses arrive in batches, and at the old 0.008/frame fade
    // they overwrote each other at a single position and were gone in ~2s.
    // Hold each one legible, then stack: newest at the bottom, older pushed up.
    const FLOAT_HOLD = 2.6;
    const FLOAT_FADE = 1.0;
    const FLOAT_BASE_Y = 418;
    const FLOAT_LINE_H = 17;
    const FLOAT_MAX = 5;
    const floats = [];

    function layoutFloats() {
      floats.forEach((f, i) => { f.slotY = FLOAT_BASE_Y - (floats.length - 1 - i) * FLOAT_LINE_H; });
    }

    function dropFloat(ft) {
      const i = floats.indexOf(ft);
      if (i >= 0) floats.splice(i, 1);
      ft.destroy();
      layoutFloats();
    }

    function showFloatingText(msg) {
      window.__zenHud?.notifyActivity?.();
      const ft = k.add([k.text(msg, { size: 12, width: 400 }), k.pos(320, FLOAT_BASE_Y), k.anchor("center"), k.color(...draw.PALETTE.parchment), k.opacity(1), k.z(60)]);
      ft.age = 0;
      ft.slotY = FLOAT_BASE_Y;
      ft.onUpdate(() => {
        if (paused) return;
        ft.age += k.dt();
        const fading = Math.max(0, ft.age - FLOAT_HOLD);
        ft.opacity = 1 - Math.min(1, fading / FLOAT_FADE);
        ft.pos.y = ft.slotY - (MOTION_OK ? fading * 12 : 0);
        if (ft.opacity <= 0) dropFloat(ft);
      });
      floats.push(ft);
      if (floats.length > FLOAT_MAX) dropFloat(floats[0]);
      layoutFloats();
    }

    // ── Engine handlers ──
    engineOn("daysAdvanced", ({ summaries }) => {
      const curMiles = engine.milesTraveled ?? 0;
      const curSegment = segmentBlend(curMiles);
      const curDayPhase = getDayPhase(engine.currentDate);
      sky?.update?.(curDayPhase, { segment: curSegment });
      mountains?.update?.({ segment: curSegment });
      hills?.update?.({ segment: curSegment });
      ground?.update?.({ segment: curSegment });

      const curHere = segmentForMiles(curMiles);
      const curBias = curHere.weatherBias;
      const curWeatherRoll = draw.seededRng(draw.seedFrom(curMiles, curHere.index));
      const curWeather = curBias.kind !== "none" && curWeatherRoll() < curBias.intensity ? curBias.kind : "clear";
      window.audio?.setWeather(curWeather === "clear" ? "none" : curWeather, curWeather === "clear" ? 0 : (curBias?.intensity ?? 0));

      updateHud(k, engine, hudState);
      refreshLevers();
      window.__zenHud?.notifyActivity?.();
      // One juice call per advance, escalated to the worst outcome in the
      // batch — firing per event stacks flashes/shake queues (4 illnesses in
      // one 5-day advance = 4 overlapping horror() flashes).
      let worst = 0; // 0 none, 1 minor, 2 death
      for (const s of summaries) {
        for (const evt of (s.events ?? [])) {
          // Day events are plain strings (attrition + fired delayed effects);
          // older code only handled {text|description} objects, so strings
          // rendered nothing. Coerce both shapes.
          const msg = typeof evt === "string" ? evt : (evt && (evt.text || evt.description));
          if (!msg) continue;
          showFloatingText(msg);
          // Juice only on the deterministic worker-authored strings
          // (simulation.ts applyDailyAttrition) — LLM delayed-effect
          // journal_entry text (e.g. oxen loss) is free-form and not
          // reliably pattern-matchable, so it's left un-juiced rather than
          // guessed at.
          const isDeath = / has died$/.test(msg);
          const isBadOutcome = isDeath || /fell ill with|starvation taking its toll/i.test(msg);
          if (isDeath) worst = 2;
          else if (isBadOutcome) worst = Math.max(worst, 1);
        }
      }
      if (worst === 2) (tone === "high" ? juice.horror() : juice.major());
      else if (worst === 1) (tone === "high" ? juice.horror() : juice.minor());
      if (tone === "high" && worst > 0) horrorFx?.stinger(worst === 2 ? 1 : 0.5);
      if (tone === "high") horrorFx?.setDread(computeDread());
    });
    engineOn("ledgerChanged", () => updateHud(k, engine, hudState));
    engineOn("error", ({ message }) => {
      // Forced renders (visual QA, smoke tests) have no game state; never
      // paint an error string onto the canvas in that case.
      if (!engine.gameState) return;
      // The browser's own words for a dropped line mean nothing to a player.
      const dropped = /fetch|network|timeout|load failed|offline/i.test(String(message));
      showFloatingText(dropped ? "The next day didn't load." : "Error: " + message);
    });

    // A day that failed twice leaves nothing to set the wagon going again, so
    // the player gets a button for it.
    const clearRetry = () => k.destroyAll("day-retry");
    const again = () => { if (paused) return; clearRetry(); engine.queueAdvance(0); };
    engineOn("dayFailed", () => {
      clearRetry();
      if (!engine.gameState) return;
      addActionPill(k, { x: 240, y: 356, w: 160, h: 34, label: "(T) Try again", onClick: again, tag: "day-retry", z: 62 });
    });
    keys.on("t", () => { if (k.get("day-retry").length) again(); });
    engineOn("loading", (on) => { if (on) clearRetry(); });

    // ── Travel HUD action pills (touch + keyboard affordances) ──
    // Bottom-left: (H) Hunt. Bottom-right: (P) Pause, with (M) Sound/Muted
    // stacked cleanly above it — all clear of the floating text column
    // (x=120..520) and bottom party panel (y=440..480).
    const goHunt = () => {
      if (paused) return;
      if (engine._pendingHuntOnTravel) return; // already waiting for this day to load
      engine.track('hunt_started');
      engine.startHunt();
    };
    const huntPill = addActionPill(k, {
      x: 8, y: 404, w: 92, h: 26,
      label: "(H) Hunt",
      onClick: goHunt,
      z: 60,
    });
    keys.on("h", goHunt);
    // Pressed while the day is loading, the hunt opens once the day is in.
    const huntWaits = () => { huntPill.labelText.text = "Hunt next"; };
    if (engine._pendingHuntOnTravel) huntWaits();
    engineOn("huntWaiting", huntWaits);
    engineOn("huntRefused", ({ message }) => { huntPill.labelText.text = "(H) Hunt"; showFloatingText(message); });

    const openLedger = () => engine.emit("openLedger");
    addActionPill(k, { x: 536, y: 340, w: 96, h: 26, label: "(L) Ledger", onClick: openLedger, z: 60 });

    const soundLabelFor = () => (window.audio?.isMuted?.() ? "(M) Muted" : "(M) Sound");
    const soundPill = addActionPill(k, {
      x: 536, y: 372, w: 96, h: 26,
      label: soundLabelFor(),
      onClick: () => {
        window.__zenHud?.notifyActivity?.();
        window.audio?.toggleMute();
      },
      z: 60,
    });
    k.onUpdate(() => {
      const label = soundLabelFor();
      if (soundPill.labelText.text !== label) soundPill.labelText.text = label;
    });

    function openJournal() {
      const overlay = document.getElementById("html-overlay");
      const content = document.getElementById("overlay-content");
      if (!overlay || !content) return;
      content.innerHTML = "";

      const h2 = document.createElement("h2");
      h2.className = "overlay-title";
      h2.textContent = "Trail Journal";
      content.appendChild(h2);

      const raw = Array.isArray(engine.fullJournal) ? engine.fullJournal : [];
      const entries = raw.slice(-8).map((evt) => {
        if (typeof evt === "string") return evt;
        if (evt && typeof evt === "object") {
          const text = evt.text || evt.description || evt.summary || "";
          return evt.date ? `${evt.date}: ${text}` : text;
        }
        return "";
      }).filter(Boolean);

      if (entries.length === 0) {
        const empty = document.createElement("p");
        empty.textContent = "No journal entries yet.";
        empty.style.textAlign = "center";
        empty.style.opacity = "0.75";
        content.appendChild(empty);
      } else {
        const list = document.createElement("div");
        list.style.cssText = "max-height:50vh;overflow-y:auto;margin-bottom:16px;";
        for (const line of entries) {
          const p = document.createElement("p");
          p.textContent = line;
          p.style.cssText = "border-bottom:1px solid rgba(212,160,23,0.18);padding-bottom:8px;margin-bottom:8px;font-size:14px;";
          list.appendChild(p);
        }
        content.appendChild(list);
      }

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "overlay-choice overlay-choice-primary";
      closeBtn.style.cssText = "display:block;width:100%;margin-top:12px;";
      closeBtn.textContent = "Close";
      closeBtn.addEventListener("click", closeJournal);
      content.appendChild(closeBtn);

      overlay.classList.add("active");
      journalDialog = openDialog(k, { onClose: closeJournal });
      journalDialog.list(content);
    }

    // Pace and rations used to live only inside Pause. A player who never
    // pauses could not slow down or eat less. The row starts at y=62 so it
    // stays clear of the top-left pause shortcut (y < 60).
    const PACES = ["steady", "strenuous", "grueling"];
    const RATIONS = ["filling", "meager", "bare_bones"];
    const prettyLever = (s) => String(s).replace(/_/g, " ");
    const currentPace = () => engine.pendingPace || engine.settings?.pace || "steady";
    const currentRations = () => engine.pendingRations || engine.settings?.rations || "filling";
    // y=62 sits below the top-left pause shortcut (clicks with y < 60).
    const pacePill = addActionPill(k, {
      x: 8, y: 62, w: 176, h: 26,
      label: "Pace: steady",
      onClick: () => { if (!paused) cyclePace(); },
      z: 60,
    });
    const rationsPill = addActionPill(k, {
      x: 192, y: 62, w: 200, h: 26,
      label: "Rations: filling",
      onClick: () => { if (!paused) cycleRations(); },
      z: 60,
    });
    const foodWarn = k.add([
      k.text("", { size: 13 }),
      k.pos(320, 104),
      k.anchor("center"),
      k.color(...draw.PALETTE.hpRed),
      k.fixed(),
      k.z(61),
    ]);
    function refreshLevers() {
      pacePill.labelText.text = "Pace: " + prettyLever(currentPace());
      rationsPill.labelText.text = "Rations: " + prettyLever(currentRations());
      const food = engine.supplies?.food;
      foodWarn.text = typeof food === "number" && food <= 25
        ? "Food is low. Hunt, or cut rations."
        : "";
    }
    function cycleList(list, cur, apply) {
      // Unknown current value lands on the first entry: (-1 + 1) % n === 0.
      const next = list[(list.indexOf(cur) + 1) % list.length];
      apply(next);
      refreshLevers();
    }
    function cyclePace() { cycleList(PACES, currentPace(), (pace) => engine.changePace(pace)); }
    function cycleRations() { cycleList(RATIONS, currentRations(), (rations) => engine.changeRations(rations)); }
    refreshLevers();
    engineOn("settingsChanged", refreshLevers);

    // ── Pause ──
    let pauseOverlay = null;
    let pauseDialog = null;
    // Pace, rations, journal, speed, camp and resume, in reading order.
    const pauseMenu = [];
    const resume = () => engine.setPaused(false);
    engineOn("pauseChanged", (e) => showPaused(e.paused));
    function showPaused(nowPaused) {
      window.__zenHud?.notifyActivity?.();
      if (paused === nowPaused) return;
      paused = nowPaused;
      pausePill.labelText.text = paused ? "(P) Resume" : "(P) Pause";
      pausePill.bg.z = paused ? 102 : 60;
      pausePill.labelText.z = paused ? 103 : 62;
      window.audio?.setMoving(!paused);
      for (const p of pioneers) p.walking = !paused;
      for (const o of oxen) o.walking = !paused;
      wagon.wheels.setSpeed(!paused && MOTION_OK ? 1 : 0);
      if (paused) {
        engine.pauseAdvance();
        pauseOverlay = k.add([k.rect(640, 480), k.pos(0, 0), k.color(0, 0, 0), k.opacity(0.7), k.z(100)]);
        k.add([k.text("PAUSED", { size: 32 }), k.pos(320, 52), k.anchor("center"), k.color(...draw.PALETTE.gold), k.z(101), "pauseTag"]);
        const buildStatsLines = () => {
          const party = engine.party;
          const sup2 = engine.supplies;
          return [
            `Date: ${engine.formatDate(engine.currentDate)}`,
            `Miles: ${engine.milesTraveled} / 1764`,
            `Food: ${engine.formatTotal("food", sup2?.food)}`,
            `Oxen: ${sup2?.oxen ?? 0}`,
            `Money: ${engine.formatMoney(sup2?.money ?? 0)}`,
            "",
            "Party:",
            ...(party?.members ?? []).map(m => `  ${m.name}: ${m.alive ? m.health + "/100" : "DEAD"}`),
          ];
        };
        const statsText = k.add([k.text(buildStatsLines().join("\n"), { size: 12, width: 400 }), k.pos(320, 168), k.anchor("center"), k.color(...draw.PALETTE.parchment), k.z(101), "pauseTag"]);

        // Same levers as the trail row. Pause reads engine.pendingPace so a
        // change here and a change on the trail cannot drift apart.
        const makeCycle = (label, getCur, onCycle, y) => {
          const rowY = y;
          k.add([k.text(label, { size: 13 }), k.pos(170, rowY), k.anchor("left"), k.color(...draw.PALETTE.parchment), k.z(101), "pauseTag"]);
          const valText = k.add([k.text(prettyLever(getCur()), { size: 14 }), k.pos(330, rowY), k.anchor("left"), k.color(...draw.PALETTE.gold), k.z(102), "pauseTag"]);
          const btn = k.add([
            k.rect(28, 24, { radius: 4 }), k.pos(290, rowY - 12), k.color(46, 139, 87), k.opacity(0.9), k.area(), k.z(102), "pauseTag",
          ]);
          k.add([k.text(">", { size: 16 }), k.pos(304, rowY), k.anchor("center"), k.color(255, 255, 255), k.z(103), "pauseTag"]);
          const cycle = () => { onCycle(); valText.text = prettyLever(getCur()); };
          btn.onClick(cycle);
          pauseMenu.push({ x: 290, y: rowY - 12, w: 28, h: 24, act: cycle });
        };

        pauseMenu.length = 0;
        makeCycle("Pace:", currentPace, cyclePace, 278);
        makeCycle("Rations:", currentRations, cycleRations, 308);

        // ── Journal viewer + Travel speed toggle ──
        const utilY = 334, utilH = 26, utilW = 112;
        const journalBtn = k.add([
          k.rect(utilW, utilH, { radius: 4 }),
          k.pos(202, utilY),
          k.color(110, 82, 34),
          k.opacity(0.9),
          k.area(),
          k.z(102),
          "pauseTag",
        ]);
        k.add([
          k.text("Journal", { size: 13 }),
          k.pos(202 + utilW / 2, utilY + utilH / 2),
          k.anchor("center"),
          k.color(255, 255, 255),
          k.z(103),
          "pauseTag",
        ]);
        journalBtn.onClick(() => { openJournal(); });

        let curSpeed = engine.travelSpeed ?? 1;
        const speedBtn = k.add([
          k.rect(utilW, utilH, { radius: 4 }),
          k.pos(326, utilY),
          k.color(46, 139, 87),
          k.opacity(0.9),
          k.area(),
          k.z(102),
          "pauseTag",
        ]);
        const speedLabel = k.add([
          k.text(`Speed: ${curSpeed}x`, { size: 13 }),
          k.pos(326 + utilW / 2, utilY + utilH / 2),
          k.anchor("center"),
          k.color(255, 255, 255),
          k.z(103),
          "pauseTag",
        ]);
        const cycleSpeed = () => {
          const nextSpeed = curSpeed === 2 ? 1 : 2;
          curSpeed = nextSpeed;
          engine.setTravelSpeed?.(nextSpeed);
          if (typeof engine.travelSpeed === "number") curSpeed = engine.travelSpeed;
          speedLabel.text = `Speed: ${curSpeed}x`;
        };
        speedBtn.onClick(cycleSpeed);
        pauseMenu.push(
          { x: 202, y: utilY, w: utilW, h: utilH, act: openJournal },
          { x: 326, y: utilY, w: utilW, h: utilH, act: cycleSpeed },
        );

        // ── Make Camp (PHASE2_BIG_BETS_PLAN Bet 3) ──
        // One rest day via POST /api/camp: real per-day attrition + rest
        // healing, miles unchanged. Disabled while an event is pending
        // (server would reject resolve_pending_event anyway — don't offer
        // a dead button). Errors surface via the pause-overlay notice, not
        // silence; success shows a brief day summary.
        const eventPending = !!engine.gameState?.simulation?.pending_event_hash;
        const campW = 200, campH = 26, campY = 370;
        const campBtn = k.add([
          k.rect(campW, campH, { radius: 4 }),
          k.pos(320 - campW / 2, campY),
          k.color(...(eventPending ? [90, 90, 90] : [46, 139, 87])),
          k.opacity(eventPending ? 0.5 : 0.9),
          k.area(),
          k.z(102),
          "pauseTag", "campBtn",
        ]);
        k.add([
          k.text("Make Camp (1 day)", { size: 13 }),
          k.pos(320, campY + campH / 2),
          k.anchor("center"),
          k.color(255, 255, 255),
          k.opacity(eventPending ? 0.6 : 1),
          k.z(103), "pauseTag",
        ]);

        const showCampMsg = (msg) => {
          k.destroyAll("campMsg");
          k.add([k.text(msg, { size: 11, width: 480 }), k.pos(320, 452), k.anchor("center"), k.color(...draw.PALETTE.gold), k.z(103), "pauseTag", "campMsg"]);
        };

        const campSummaryText = (s) => {
          if (!s) return "The party makes camp for the night.";
          const bits = [];
          if (typeof s.food_consumed === "number") bits.push(`${engine.formatCount(s.food_consumed)} lbs of food eaten`);
          const healed = Array.isArray(s.healed) ? s.healed.length : 0;
          if (healed > 0) bits.push(`${healed} ${healed === 1 ? "member" : "members"} rested easier`);
          const head = `Camped for a day${bits.length ? " — " + bits.join(", ") : ""}.`;
          const note = Array.isArray(s.notes) && s.notes.length ? " " + s.notes[0] : "";
          return head + note;
        };

        let campBusy = false;
        const attemptCamp = async () => {
          if (campBtn.campDisabled || campBusy) return;
          campBusy = true;
          try {
            const summary = await engine.makeCamp();
            updateHud(k, engine, hudState);
            statsText.text = buildStatsLines().join("\n");
            if (paused) showCampMsg(campSummaryText(summary));
          } catch (e) {
            const code = e?.message || "unknown";
            const friendly = code.includes("resolve_pending_event")
              ? "Resolve the pending event before making camp."
              : code.includes("day_in_progress")
                ? "Today's travel is already under way. Resume, then camp at the next stop."
              : code.includes("wrong_phase")
                ? "You can only make camp while on the trail."
                : "Camp failed: " + code;
            if (paused) showCampMsg(friendly);
          } finally {
            campBusy = false;
          }
        };
        campBtn.campDisabled = eventPending;
        campBtn.doCamp = attemptCamp;
        campBtn.onClick(() => { attemptCamp(); });

        k.add([k.text("(changes apply as you travel on)", { size: 10 }), k.pos(320, 410), k.anchor("center"), k.color(...draw.PALETTE.parchment), k.opacity(0.7), k.z(101), "pauseTag"]);
        const resumeText = k.add([k.text("Press P or Escape, or tap here, to resume", { size: 12 }), k.pos(320, 428), k.anchor("center"), k.color(...draw.PALETTE.parchment), k.area(), k.z(101), "pauseTag"]);
        resumeText.onClick(resume);
        pauseMenu.push(
          { x: 320 - campW / 2, y: campY, w: campW, h: campH, act: attemptCamp, off: () => campBtn.campDisabled },
          { x: 160, y: 418, w: 320, h: 20, act: resume },
        );
        pauseDialog = openDialog(k, { onClose: resume });
        pauseDialog.menu(pauseMenu, { index: pauseMenu.length - 1 });
      } else {
        closeJournal();
        pauseDialog?.close();
        pauseDialog = null;
        engine.resumeAdvance();
        k.destroyAll("pauseTag");
        pauseOverlay?.destroy();
        pauseOverlay = null;
        // A hunt asked for before the pause goes first. If its day is still
        // loading, startHunt() keeps the request and the engine opens it then.
        // This scene still hears keys for a moment after a river or event has
        // taken over: leave the request alone, or it is spent for nothing.
        if (engine.state === "TRAVEL" && engine.consumePendingHunt?.()) engine.startHunt();
        if (engine.state !== "HUNTING") engine.queueAdvance();
      }
    }
    const pausePill = addActionPill(k, {
      x: 536, y: 404, w: 96, h: 26,
      label: "(P) Pause",
      onClick: () => engine.togglePause(),
      z: 60,
    });
    k.onClick(() => { if (k.mousePos().x < 100 && k.mousePos().y < 60) engine.togglePause(); });
    keys.menu([
      { x: 536, y: 404, w: 96, h: 26, act: () => engine.togglePause() },
      { x: 8, y: 404, w: 92, h: 26, act: goHunt },
      { x: 536, y: 372, w: 96, h: 26, act: () => window.audio?.toggleMute() },
      { x: 536, y: 340, w: 96, h: 26, act: openLedger },
      { x: 8, y: 62, w: 176, h: 26, act: cyclePace },
      { x: 192, y: 62, w: 200, h: 26, act: cycleRations },
    ]);

    // If a landmark requested a hunt, route straight to HUNTING instead of
    // auto-advancing (IMPROVEMENT_ROADMAP §1.3). startHunt() pauses advance +
    // transitions, so we never kick off a travel advance this frame.
    // A hunt that cannot open (no rounds left) says so, and the wagon goes on.
    if (engine.consumePendingHunt?.() && engine.startHunt()) return;

    // No signed state means a forced render (QA/smoke) — auto-advancing would
    // hit the API with a null state and paint an error. Render statically.
    // Otherwise queue rather than fire: this scene is the only place the art
    // lives, so it gets a paced beat of rolling before the next advance.
    if (engine.gameState) {
      engine.resumeAdvance();
      engine.queueAdvance();
    }
  });
}

function getDayPhase(dateStr) {
  if (!dateStr) return "day";
  const d = new Date(dateStr + "T00:00:00");
  return ["dawn", "day", "day", "dusk"][d.getDate() % 4];
}
