/** What a Cosmic program chose to remember (`state.kernel.scratch.keep`), saved per chat so it survives a reload. */
const STORAGE_KEY = "my-ax-cosmic-keep-v1";
const MAX_KEEP_CHARS = 8_000;
const MAX_ENTRIES = 24;

type Entry = { keep: unknown; at: number };

function readAll(): Record<string, Entry> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, Entry>) : {};
  } catch {
    return {};
  }
}

export function loadCosmicKeep(key: string): unknown {
  return Object.hasOwn(readAll(), key) ? (readAll()[key]?.keep ?? undefined) : undefined;
}

/** Saves plain JSON up to 8,000 characters. Returns false when there was nothing to save or it did not fit. */
export function saveCosmicKeep(key: string, keep: unknown): boolean {
  if (!keep || typeof keep !== "object") return false;
  try {
    const text = JSON.stringify(keep);
    if (!text || text.length > MAX_KEEP_CHARS) return false;
    const all = readAll();
    all[key] = { keep: JSON.parse(text), at: Date.now() };
    const newest = Object.entries(all).sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(0, MAX_ENTRIES);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(newest)));
    return true;
  } catch {
    return false;
  }
}
