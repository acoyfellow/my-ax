import type { CanvasCard } from "./canvas-board";

/** Ends in a slash: bloodterm finds its files and its socket relative to this address. */
export const BLOODTERM_PATH = "/api/workspace/bloodterm/";

export function bloodtermCard(): CanvasCard {
  return { id: "bloodterm", kind: "embed", title: "Bloodterm", url: BLOODTERM_PATH, size: { cols: 2, rows: 4, full: false }, collapsed: false };
}

export function isBloodtermCard(card: Pick<CanvasCard, "kind" | "url">): boolean {
  return card.kind === "embed" && card.url === BLOODTERM_PATH;
}
