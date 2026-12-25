/** How far the sheet follows a finger: all the way down, but only a little when pulled up. */
export function sheetOffset(dy: number): number {
  return dy >= 0 ? dy : Math.max(-14, dy * 0.2);
}

/** A long pull or a quick flick down closes the sheet. A small nudge lets it settle back. */
export function sheetCloses(offset: number, elapsedMs: number, height: number): boolean {
  if (offset > height * 0.35) return true;
  return offset > 24 && offset / Math.max(1, elapsedMs) > 0.45;
}
