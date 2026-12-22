export type ParsedByteRange =
  | { kind: "ok"; start: number; end: number; length: number }
  | { kind: "invalid" };

export function parseByteRange(header: string | null, totalSize: number): ParsedByteRange | null {
  if (!header || totalSize <= 0) return null;
  const trimmed = header.trim();
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return { kind: "invalid" };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { kind: "invalid" };
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: "invalid" };
    const length = Math.min(suffix, totalSize);
    const start = totalSize - length;
    return { kind: "ok", start, end: totalSize - 1, length };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) return { kind: "invalid" };
  const end = rawEnd ? Math.min(Number(rawEnd), totalSize - 1) : totalSize - 1;
  if (!Number.isSafeInteger(end) || end < start) return { kind: "invalid" };
  return { kind: "ok", start, end, length: end - start + 1 };
}
