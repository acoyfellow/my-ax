// A busy moment in the tab (a big render, a garbage collection, another app) can
// make a few frames slow in a row. That must slow a Cosmic program down, not end it.

export type CosmicStopReason = "slow" | "error";

const RESTART_DELAYS_MS = [2_000, 5_000, 15_000];
const MAX_ERROR_RESTARTS = 3;

/** How long to wait before a stopped program runs again. Null means it stays off:
 *  a program that keeps throwing is broken, a slow one may only have met a busy tab. */
export function cosmicRestartDelay(reason: CosmicStopReason, restarts: number): number | null {
  if (reason === "error" && restarts >= MAX_ERROR_RESTARTS) return null;
  return RESTART_DELAYS_MS[Math.min(restarts, RESTART_DELAYS_MS.length - 1)];
}

const TOO_SLOW_MS = 40;

/** Next frame rate after three slow frames in a row. At the lowest rate a program keeps running
 *  unless its frames are long enough to make typing lag; null means take a break. */
export function fpsAfterStall(fps: number, frameMs: number): number | null {
  if (fps > 30) return 30;
  if (fps > 12) return 12;
  return frameMs > TOO_SLOW_MS ? null : 12;
}

/** A program that ran this long after a restart is healthy again, so the next stop starts from the short delay. */
export const COSMIC_HEALTHY_MS = 20_000;
