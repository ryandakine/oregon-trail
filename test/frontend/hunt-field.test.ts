import { describe, it, expect } from "vitest";
// The hunt's meadow is pure logic with no DOM and no three.js, so all of it is
// tested here in node: what a tap hits, what a shot costs, when a hunt ends.
import { EYE, KINDS, createField, groundUnder, project, runShare } from "../../public/lib/hunt-field.mjs";
import { GAME, HUNT_MS, MAX_ROUNDS, RELOAD_MS, scoreHunt } from "../../public/lib/hunt-plan.mjs";
import { CELL, SHEET, frameOf, poses } from "../../public/lib/game-sprites.mjs";

type Animal = { id: number; kind: "deer" | "rabbit" | "buffalo"; state: string; doing: string; u: number; d: number; speed: number; wounds: number };
type Field = ReturnType<typeof createField> & { animals: Animal[] };
const open = (signature: string, rounds = MAX_ROUNDS, aspect = 915 / 412) => {
  const f = createField({ signature, rounds }) as Field;
  f.setAspect(aspect);
  return f;
};
const run = (f: Field, ms: number) => { for (let t = 0; t < ms; t += 16) f.step(16); };
const standing = (f: Field) => f.animals.filter((a) => a.state === "in");
/** Fire at the middle of an animal nothing else stands in front of. */
function shoot(f: Field, a: Animal) { const b = f.boxOf(a); return f.fire(b.x, b.y, 1); }
const clear = (f: Field) => standing(f).find((a) => {
  const b = f.boxOf(a);
  return !standing(f).some((o) => { const c = f.boxOf(o); return o !== a && o.d < a.d && Math.abs(c.x - b.x) < c.hw + 2 && Math.abs(c.y - b.y) < c.hh + 2; });
})!;

describe("hunt field", () => {
  it("a point on the ground and its place in the frame agree both ways", () => {
    for (const [u, d] of [[0, 7], [-4, 9], [6, 12.5], [-11, 18]]) {
      const at = project(u, 0, d), back = groundUnder(at.x, at.y)!;
      expect(back.u).toBeCloseTo(u, 6);
      expect(back.d).toBeCloseTo(d, 6);
    }
    expect(groundUnder(320, 60)).toBeNull(); // the sky
    expect(EYE.fov).toBe(46); // the hunting preset's lens
  });

  it("opens on animals already in view, never leaves the meadow empty, never crowds it", () => {
    for (const signature of ["a", "b", "c", "d", "e", "f"]) {
      const f = open(signature);
      expect(standing(f)).toHaveLength(3);
      for (const a of standing(f)) expect(Math.abs(f.boxOf(a).x - 320)).toBeLessThan(320);
      for (let t = 0; t < HUNT_MS; t += 250) {
        run(f, 250);
        if (f.over) break;
        expect(standing(f).length).toBeGreaterThanOrEqual(2); // a third is on its way in
        expect(standing(f).length).toBeLessThanOrEqual(5);
      }
    }
  });

  it("the same signed state gives the same hunt", () => {
    const [a, b] = [open("same"), open("same")];
    for (const f of [a, b]) { run(f, 3000); f.fire(320, 300, 1); run(f, 5000); }
    expect(a.animals).toEqual(b.animals);
    expect(open("other").herd).not.toEqual(a.herd);
  });

  it("a tap on a deer drops it; a buffalo takes two; the pounds are the server's", () => {
    const seen = new Set<string>();
    for (let n = 0; n < 12 && seen.size < 3; n++) {
      const f = open(`herd ${n}`);
      while (!f.over) {
        const a = clear(f), before = a?.wounds;
        if (!a) { run(f, 200); continue; }
        const shot = shoot(f, a);
        expect(shot).toMatchObject({ fired: true, hit: true, kind: a.kind, killed: before + 1 === GAME[a.kind].hits });
        expect(shot.food).toBe(shot.killed ? GAME[a.kind].food : 0);
        if (shot.killed) seen.add(a.kind);
        run(f, RELOAD_MS + 20);
      }
      // What the player was shown is what the server counts from the same shots.
      expect(f.score).toEqual(scoreHunt(f.herd, f.shots));
      expect(f.score.food_gained).toBeGreaterThan(0);
    }
    expect([...seen].sort()).toEqual(["buffalo", "deer", "rabbit"]);
  });

  it("a miss costs a round, and no shot leaves the rifle while it is being loaded", () => {
    const f = open("miss");
    expect(f.fire(320, 20, 1)).toMatchObject({ fired: true, hit: false });
    expect(f.roundsLeft).toBe(MAX_ROUNDS - 1);
    expect(f.loaded).toBe(0);
    run(f, RELOAD_MS / 2);
    expect(f.fire(320, 20, 1)).toEqual({ fired: false });
    expect(f.roundsLeft).toBe(MAX_ROUNDS - 1);
    run(f, RELOAD_MS / 2 + 20);
    expect(f.loaded).toBe(1);
    expect(f.fire(320, 20, 1).fired).toBe(true);
  });

  it("every animal is at least a 44 pixel target on the smallest phone, a near miss included", () => {
    for (const [w, h] of [[915, 412], [667, 375], [375, 667]]) {
      const per = 1 / Math.min(w / 640, h / 480);
      const f = open("thumb", MAX_ROUNDS, w / h);
      const a = [...standing(f)].sort((p, q) => q.d - p.d)[0];
      const b = f.boxOf(a);
      for (const [dx, dy] of [[21, 0], [-21, 0], [0, 21], [0, -21]]) {
        const g = open("thumb", MAX_ROUNDS, w / h);
        expect(g.fire(b.x + dx * per, b.y + dy * per, per).hit, `${w}x${h} ${dx},${dy}`).toBe(true);
      }
      expect(b.hw * 2).toBeGreaterThan(24);
    }
  });

  it("ends when the light goes, when the rounds go, or when the hunter stops, and not before", () => {
    const light = open("light");
    run(light, 5100); // it starts by itself
    expect(light.running).toBe(true);
    run(light, HUNT_MS - 1000);
    expect(light.over).toBe(false);
    run(light, 1500);
    expect(light).toMatchObject({ over: true, why: "light", timeLeft: 0 });
    expect(light.fire(320, 300, 1)).toEqual({ fired: false });

    const rounds = open("rounds", 2);
    rounds.fire(320, 20, 1); run(rounds, 1600);
    expect(rounds.over).toBe(false);
    rounds.fire(320, 20, 1);
    expect(rounds).toMatchObject({ over: true, why: "rounds", roundsLeft: 0 });

    const done = open("done");
    done.stop();
    expect(done).toMatchObject({ over: true, why: "done" });
    expect(done.shots).toEqual([]);
  });

  it("a hidden tab does not eat the light", () => {
    const f = open("tab");
    f.fire(320, 20, 1);
    f.step(30000);
    expect(f.timeLeft).toBeGreaterThan(HUNT_MS - 200);
  });

  it("a shot close by makes the rest of them bolt", () => {
    let bolted = 0;
    for (let n = 0; n < 10; n++) {
      const f = open(`bolt ${n}`);
      const a = clear(f);
      if (!standing(f).some((b) => b !== a && Math.hypot(b.u - a.u, b.d - a.d) < 3)) continue;
      shoot(f, a);
      run(f, 300);
      for (const b of standing(f)) if (b.doing === "run") { bolted++; expect(b.speed).toBeGreaterThan(KINDS[b.kind].walk); }
    }
    expect(bolted).toBeGreaterThan(0);
  });
});

describe("the 2D hunt's pictures", () => {
  it("there is one for every way an animal can stand", () => {
    const still = { kind: "deer", speed: 0, step: 0.4, graze: 0, fall: 0, reel: 0 };
    const cells = SHEET.cols * SHEET.rows;
    for (const kind of ["deer", "buffalo", "rabbit"] as const) {
      expect(poses(kind)).toHaveLength(cells);
      const { walk, trot } = KINDS[kind];
      expect(runShare(kind, walk)).toBe(0);
      expect(runShare(kind, trot)).toBe(1);
      const frames = [{}, { graze: 1 }, { reel: 1 }, { fall: 0.1 }, { fall: 1 }, { speed: walk }, { speed: trot }].map((p) => frameOf({ ...still, kind, ...p }));
      expect(new Set(frames).size).toBe(frames.length);
      for (const n of frames) { expect(n).toBeGreaterThanOrEqual(0); expect(n).toBeLessThan(cells); }
      for (let step = 0; step < 9; step += 0.07) expect(frameOf({ ...still, kind, speed: walk, step })).toBeLessThan(cells);
    }
    expect(Object.keys(CELL).sort()).toEqual(["buffalo", "deer", "doe", "rabbit"]);
  });
});
