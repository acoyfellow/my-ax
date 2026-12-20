export const ROW_SWITCH_IGNORE_SELECTOR =
  "button, a, input, textarea, select, [data-resize-handle], [data-bento-handle], [data-no-row-switch], .session-menu";

type ClosestCapable = {
  closest?: (selector: string) => unknown;
  parentElement?: ClosestCapable | null;
};

export function shouldIgnoreRowSwitchTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const candidate = target as ClosestCapable;
  const el = typeof candidate.closest === "function" ? candidate : candidate.parentElement ?? null;
  if (!el || typeof el.closest !== "function") return false;
  return Boolean(el.closest(ROW_SWITCH_IGNORE_SELECTOR));
}
