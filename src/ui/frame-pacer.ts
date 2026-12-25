// Picks how often the glow is drawn, from how long drawing takes.
//
// Every rate divides 60 evenly. The old 24 did not: a 60Hz screen can only show it as 20.

export const FRAME_RATES = [15, 30, 60, 120] as const;

const SMOOTH_MS = 400;
const SLOW_FOR_MS = 500;
const CLIMB_AFTER_MS = 1_500;
const CLIMB_WAIT_MAX_MS = 24_000;
/** Falling again this soon after speeding up means the faster rate did not hold. */
const RELAPSE_MS = 5_000;
/** Share of a frame drawing may use before slowing down, and must stay under to speed up. */
const SLOW_SHARE = 0.4;
const CLIMB_SHARE = 0.3;

export interface FramePacer {
  readonly target: number;
  /** Smoothed drawing time. */
  readonly drawMs: number;
  note(drawMs: number, now: number): number;
  reset(target?: number): void;
}

export function createFramePacer(options: { max?: number; start?: number } = {}): FramePacer {
  const max = options.max ?? 60;
  const start = Math.min(max, options.start ?? 60);
  let target = start;
  let average = 0;
  let last = 0;
  let slowSince = 0;
  let easySince = 0;
  let climbedAt = -Infinity;
  let climbWait = CLIMB_AFTER_MS;

  const slower = () => [...FRAME_RATES].reverse().find((rate) => rate < target);
  const faster = () => FRAME_RATES.find((rate) => rate > target && rate <= max);

  return {
    get target() { return target; },
    get drawMs() { return average; },
    note(drawMs, now) {
      const gap = last ? now - last : 1;
      last = now;
      average += (drawMs - average) * (1 - Math.exp(-Math.max(1, gap) / SMOOTH_MS));

      if (average > (1_000 / target) * SLOW_SHARE) {
        easySince = 0;
        slowSince ||= now;
        const next = slower();
        if (next && now - slowSince >= SLOW_FOR_MS) {
          climbWait = now - climbedAt < RELAPSE_MS ? Math.min(CLIMB_WAIT_MAX_MS, climbWait * 2) : CLIMB_AFTER_MS;
          target = next;
          slowSince = 0;
        }
        return target;
      }
      slowSince = 0;

      const next = faster();
      if (!next || average > (1_000 / next) * CLIMB_SHARE) {
        easySince = 0;
        return target;
      }
      easySince ||= now;
      if (now - easySince >= climbWait) {
        target = next;
        climbedAt = now;
        easySince = 0;
      }
      return target;
    },
    reset(next = start) {
      target = Math.min(max, next);
      average = last = slowSince = easySince = 0;
      climbedAt = -Infinity;
      climbWait = CLIMB_AFTER_MS;
    },
  };
}
