// 3D is the default game. A player who installed the game and opens it with no
// network gets only what the service worker stored at install time, so a 3D
// module, model or three.js file missing from its lists means that player
// drops to the 2D backup (or to nothing) for no reason they can see.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const PUBLIC = path.resolve(__dirname, "../../public");

function listed(): Set<string> {
  const src = readFileSync(path.join(PUBLIC, "sw.js"), "utf8");
  const lists = src.slice(src.indexOf("const STATIC_ASSETS"), src.indexOf("const fresh"));
  const code = lists.replace(/\/\/.*$/gm, ""); // a path named only in a comment is not listed
  return new Set([...code.matchAll(/'(\/[^']*)'/g)].map((m) => m[1]));
}

function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(PUBLIC, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(PUBLIC, rel)).isDirectory()) out.push(...filesUnder(rel, keep));
    else if (keep(name)) out.push(`/${rel}`);
  }
  return out;
}

describe("service worker stores the whole 3D game for offline play", () => {
  const inLists = listed();
  const cases: Array<[string, string[]]> = [
    ["3D modules", filesUnder("three", (n) => n.endsWith(".mjs"))],
    ["3D models", filesUnder("assets/models", (n) => n.endsWith(".glb"))],
    ["three.js library files", filesUnder("vendor/three", (n) => n.endsWith(".js"))],
  ];
  for (const [what, files] of cases) {
    it(`lists every one of the ${what}`, () => {
      expect(files.length).toBeGreaterThan(0);
      expect(files.filter((f) => !inLists.has(f))).toEqual([]);
    });
  }

  it("lists no 3D file that does not exist", () => {
    const gone = [...inLists]
      .filter((p) => /^\/(three|assets\/models|vendor\/three)\//.test(p))
      .filter((p) => { try { return !statSync(path.join(PUBLIC, p)).isFile(); } catch { return true; } });
    expect(gone).toEqual([]);
  });
});
