// Keyboard switching between canvas panes: Ctrl+Alt with 1 to 9, [ or ].
// On a Mac that is Control+Option.
//
// The shorter combinations are taken. Alt+1..9 changes tabs in Chrome on Linux
// and types characters on a Mac. Command+Shift+[ and ] change tabs on a Mac.
// Command+Shift+3, 4 and 5 take screenshots on a Mac.
import type { CanvasCard } from "../canvas-board";

export type PaneMove = { kind: "jump"; index: number } | { kind: "cycle"; step: 1 | -1 };

type KeyLike = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "repeat" | "isComposing">;

export function isMacPlatform(platform: string): boolean {
  return /mac|iphone|ipad/i.test(platform);
}

export function paneMoveForKey(event: KeyLike, mac: boolean): PaneMove | null {
  if (!event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey || event.isComposing) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
  const bracket = event.code === "BracketLeft" ? "[" : event.code === "BracketRight" ? "]" : null;
  const own = digit ?? bracket;
  if (!own) return null;
  // Windows reports AltGr as Ctrl+Alt. When the key types something else, like { on a German keyboard, let it type.
  if (!mac && event.key.length === 1 && event.key !== own) return null;
  if (digit) return event.repeat ? null : { kind: "jump", index: Number(digit) - 1 };
  return { kind: "cycle", step: bracket === "[" ? -1 : 1 };
}

/** The panes in the order they are on screen. A folded Earlier shelf is left out. */
export function panesOnScreen(groups: { waiting: readonly CanvasCard[]; now: readonly CanvasCard[]; earlier: readonly CanvasCard[] }, earlierOpen: boolean): string[] {
  return [...groups.waiting, ...groups.now, ...(earlierOpen ? groups.earlier : [])].map((card) => card.id);
}

export function paneAfterMove(ids: readonly string[], current: string | null, move: PaneMove): string | null {
  if (move.kind === "jump") return ids[move.index] ?? null;
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return move.step === 1 ? ids[0]! : ids[ids.length - 1]!;
  return ids[(at + move.step + ids.length) % ids.length]!;
}

export function paneKeyLabel(index: number, mac: boolean): string | null {
  if (index < 0 || index > 8) return null;
  return mac ? `⌃⌥${index + 1}` : `Ctrl+Alt+${index + 1}`;
}

/** Puts the keyboard inside the pane. False when it has nothing to type into yet. */
export function focusPaneContent(root: ParentNode): boolean {
  const target = root.querySelector<HTMLElement>(".cloudterm-input, iframe");
  if (!target) return false;
  target.focus({ preventScroll: true });
  if (target.tagName === "IFRAME" && target.dataset.paneInput) {
    try {
      (target as HTMLIFrameElement).contentDocument?.querySelector<HTMLElement>(target.dataset.paneInput)?.focus({ preventScroll: true });
    } catch {}
  }
  return true;
}

/** Keys pressed inside a frame stay in it. This listens inside frames of our own origin; others cannot be reached. */
export function paneKeysInFrame(frame: HTMLIFrameElement, onKey: (event: KeyboardEvent) => void) {
  const listen = () => {
    try {
      frame.contentWindow?.addEventListener("keydown", onKey, true);
    } catch {}
  };
  frame.addEventListener("load", listen);
  listen();
  return { destroy: () => frame.removeEventListener("load", listen) };
}
