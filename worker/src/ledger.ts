import type { GameState, LedgerEntry, LedgerItem, Supplies } from "./types";

const SUPPLIES: (keyof Supplies)[] = [
  "food", "money", "ammo", "spare_parts", "medicine", "clothing", "oxen",
];

type Totals = { item: LedgerItem; member?: string; person?: number; total: number }[];

function totals(state: GameState): Totals {
  return [
    ...SUPPLIES.map((item) => ({ item, total: state.supplies[item] })),
    ...state.party.members.map((m, person) => ({
      item: "health" as const,
      member: m.name,
      person,
      total: m.health,
    })),
  ];
}

// Rations are fractions of a pound, so sums pick up float dust.
const tidy = (n: number): number => Math.round(n * 100) / 100;

// Writes down why each supply and each person's health changed. It watches the
// state rather than being told amounts: after every step that may change it,
// call note() with the cause and whatever moved since the last note is recorded.
// Entries go back to the client in the response and are never part of GameState.
export class Ledger {
  readonly entries: LedgerEntry[] = [];
  private seen: Totals;

  constructor(state: GameState) {
    this.seen = totals(state);
  }

  note(state: GameState, cause: string, date: string = state.position.date): this {
    const now = totals(state);
    now.forEach((row, i) => {
      const delta = tidy(row.total - this.seen[i].total);
      if (delta !== 0) this.entries.push({ date, cause, ...row, delta, total: tidy(row.total) });
    });
    this.seen = now;
    return this;
  }
}

// The whole difference between two states has one cause.
export function ledgerFor(before: GameState, after: GameState, cause: string): LedgerEntry[] {
  return new Ledger(before).note(after, cause, before.position.date).entries;
}
