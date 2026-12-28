// The rules of one hunt, shared word for word by the game and the worker: which
// animals are on the meadow, what they weigh, and what a list of shots earns.
//
// No DOM, no three.js, no Kaplay: worker/src/index.ts imports this file too.
// Whole numbers only, so every browser engine and the worker agree on each herd.
//
// The herd comes from the signature on the player's own signed state. The same
// saved day therefore always holds the same herd: asking the server again, or
// reloading the page, cannot roll a better one.

export const HUNT_MS = 45000;      // light left when the first shot is fired
export const RELOAD_MS = 1500;     // between two shots
export const MAX_ROUNDS = 20;      // most rounds one hunt can spend
export const FOOD_CAP = 300;       // most pounds one hunt can bring back

// Pounds and hits per kind. The weights are the ones the hunt has always used.
export const GAME = {
  rabbit:  { food: 5,  hits: 1 },
  deer:    { food: 15, hits: 1 },
  buffalo: { food: 40, hits: 2 },
};

/** A 32-bit seed from any text (FNV-1a with a final mix). */
export function seedFromText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** next(n): a whole number from 0 to n - 1. */
export function huntDice(seed) {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/**
 * The herd for one signed state, in the order it walks in: 16 animals, of which
 * up to 2 bison and 6 to 8 deer. `side` is where it enters (-1 left, 1 right),
 * `lane` 0 to 99 how far off it keeps inside its kind's band, `gait` 0 to 99 how
 * briskly it goes, `stop` 0 to 99 where along its way it likes to graze.
 */
export function huntHerd(signature) {
  const roll = huntDice(seedFromText(String(signature)));
  const bison = roll(3);
  const deer = 6 + roll(3);
  const kinds = [];
  for (let i = 0; i < 16; i++) kinds.push(i < bison ? 'buffalo' : i < bison + deer ? 'deer' : 'rabbit');
  for (let i = 15; i > 0; i--) { const j = roll(i + 1); [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
  // A deer stands in the meadow from the start, whatever the shuffle dealt.
  const first = kinds.indexOf('deer');
  [kinds[0], kinds[first]] = [kinds[first], kinds[0]];
  return kinds.map((kind, id) => ({
    id, kind, doe: roll(2) === 1, side: roll(2) ? 1 : -1, lane: roll(100), gait: roll(100), stop: roll(100),
  }));
}

/**
 * What a list of shots earns. `shots` is [{ t, animal }] in the order fired: t in
 * ms on the hunt's own clock, animal the herd id it hit or null for a miss.
 *
 * Every shot spends a round, even one that breaks a rule. A shot counts as a hit
 * only if it follows the one before by the reload time, falls inside the hunt,
 * and strikes an animal of this herd that is still standing.
 */
export function scoreHunt(herd, shots) {
  const hits = { rabbit: 0, deer: 0, buffalo: 0, miss: 0 };
  const wounds = new Map();
  let food = 0;
  let readyAt = 0;
  for (const shot of shots) {
    const t = shot?.t;
    const fair = Number.isInteger(t) && t >= readyAt && t <= HUNT_MS;
    if (fair) readyAt = t + RELOAD_MS;
    const id = shot?.animal;
    const animal = fair && Number.isInteger(id) ? herd[id] : undefined;
    const need = animal ? GAME[animal.kind].hits : 0;
    const had = animal ? wounds.get(id) ?? 0 : 0;
    if (!animal || had >= need) { hits.miss++; continue; }
    wounds.set(id, had + 1);
    if (had + 1 < need) continue;
    hits[animal.kind]++;
    food += GAME[animal.kind].food;
  }
  return { shots: shots.length, hits, food_gained: Math.min(FOOD_CAP, food) };
}

/**
 * The old hunt, still answered for a copy of the game saved on a phone before
 * the shooting hunt: dice for each round. The dice hang on the same signature,
 * so sending the same hunt twice gives the same result.
 */
export function rollHunt(signature, rounds) {
  const roll = huntDice(seedFromText(`rounds:${signature}`));
  const hits = { rabbit: 0, deer: 0, buffalo: 0, miss: 0 };
  let food = 0;
  for (let i = 0; i < rounds; i++) {
    const r = roll(10);
    const kind = r < 4 ? 'miss' : r < 7 ? 'rabbit' : r < 9 ? 'deer' : 'buffalo';
    hits[kind]++;
    if (kind !== 'miss') food += GAME[kind].food;
  }
  return { shots: rounds, hits, food_gained: Math.min(FOOD_CAP, food) };
}
