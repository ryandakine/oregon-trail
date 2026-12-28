// Types for hunt-plan.mjs, so the strict worker can import the plain-JS rules it
// shares with the game. The frontend has no build step and never reads this file.
export type HuntKind = "rabbit" | "deer" | "buffalo";
export interface HuntAnimal {
  id: number;
  kind: HuntKind;
  doe: boolean;
  side: -1 | 1;
  lane: number;
  gait: number;
  stop: number;
}
export interface HuntShot {
  t: number;
  animal: number | null;
}
export interface HuntScore {
  shots: number;
  hits: { rabbit: number; deer: number; buffalo: number; miss: number };
  food_gained: number;
}
export const HUNT_MS: number;
export const RELOAD_MS: number;
export const MAX_ROUNDS: number;
export const FOOD_CAP: number;
export const GAME: Record<HuntKind, { food: number; hits: number }>;
export function seedFromText(text: string): number;
export function huntDice(seed: number): (n: number) => number;
export function huntHerd(signature: string): HuntAnimal[];
export function scoreHunt(herd: HuntAnimal[], shots: readonly unknown[]): HuntScore;
export function rollHunt(signature: string, rounds: number): HuntScore;
