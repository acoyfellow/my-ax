// Pure text formatters extracted from Chat.svelte. No component state, no DOM.

const pad2 = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD HH:MM:SS` in local time; "" for missing/invalid input. */
export function formatLedgerTimestamp(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** `3:07 pm` today, otherwise `Dec 4 · 3:07 pm`; "" for invalid dates. */
export function formatMsgTime(d: Date, now: Date = new Date()): string {
  if (!(d instanceof Date) || isNaN(d.getTime())) return "";
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const h24 = d.getHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const period = h24 < 12 ? "am" : "pm";
  const time = `${h12}:${pad2(d.getMinutes())} ${period}`;
  if (sameDay) return time;
  const month = d.toLocaleString(undefined, { month: "short" });
  return `${month} ${d.getDate()} · ${time}`;
}

/** `42s`, `3m07s`. Negative input clamps to `0s`. */
export function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return totalSec + "s";
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m + "m" + String(s).padStart(2, "0") + "s";
}

/** First non-empty line of reasoning, truncated to 72 chars with an ellipsis. */
export function thinkingSummary(text: string): string {
  const first = text.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  return first.length > 72 ? `${first.slice(0, 71).trimEnd()}…` : first;
}

/** Tool name from a historical `[functions.x]: name` transcript line. */
export function historicalToolName(content: string): string {
  return content.split("\n", 1)[0].replace(/^\[functions\.[^\]]+\]:\s*/, "").trim() || "tool result";
}
