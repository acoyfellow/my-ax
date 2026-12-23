import type { PiSnapshot } from "./pi-transcript";

const KEY_PREFIX = "my-ax-pi-snapshot:";
const INDEX_KEY = "my-ax-pi-snapshot-index";

type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function piSnapshotFingerprint(snapshot: PiSnapshot): string {
  const entries = snapshot.entries;
  const count = entries.length;
  const firstId = count > 0 ? entries[0].id : 0;
  const last = count > 0 ? entries[count - 1] : null;
  const lastId = last ? last.id : 0;
  const lastKind = last ? last.kind : "";
  const older = snapshot.olderCount ?? 0;
  const busy = snapshot.busy ? 1 : 0;
  const compacting = snapshot.compacting ? 1 : 0;
  const tools = snapshot.tools?.length ?? 0;
  const partialLen = snapshot.partial ? JSON.stringify(snapshot.partial).length : 0;
  return `${count}:${firstId}:${lastId}:${lastKind}:${older}:${busy}:${compacting}:${tools}:${partialLen}`;
}

export class PiSnapshotStore {
  private readonly memory = new Map<string, PiSnapshot>();
  private readonly fingerprints = new Map<string, string>();
  private readonly pendingWrites = new Map<string, PiSnapshot>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastIndexRaw: string | null = null;

  constructor(private readonly storage: KeyValueStore | null, private readonly capacity = 24, private readonly flushDelayMs = 1_200) {}

  has(sessionId: string): boolean {
    if (!this.storage) return false;
    if (this.memory.has(sessionId)) return true;
    try {
      return this.storage.getItem(KEY_PREFIX + sessionId) !== null;
    } catch {
      return false;
    }
  }

  read(sessionId: string): PiSnapshot | null {
    if (!this.storage) return null;
    const mem = this.memory.get(sessionId);
    if (mem) {
      this.memory.delete(sessionId);
      this.memory.set(sessionId, mem);
      return mem;
    }
    try {
      const raw = this.storage.getItem(KEY_PREFIX + sessionId);
      if (!raw) return null;
      const snapshot = JSON.parse(raw) as PiSnapshot;
      if (!Array.isArray(snapshot.entries) || !snapshot.entries.length) return null;
      this.remember(sessionId, snapshot, piSnapshotFingerprint(snapshot));
      return snapshot;
    } catch {
      return null;
    }
  }

  write(sessionId: string, snapshot: PiSnapshot): void {
    if (!this.storage || !snapshot.entries.length) return;
    const fp = piSnapshotFingerprint(snapshot);
    const unchanged = this.fingerprints.get(sessionId) === fp && this.memory.has(sessionId);
    this.remember(sessionId, snapshot, fp);
    if (unchanged) return;
    this.persistOne(sessionId, snapshot);
  }

  writeDeferred(sessionId: string, snapshot: PiSnapshot): void {
    if (!this.storage || !snapshot.entries.length) return;
    const fp = piSnapshotFingerprint(snapshot);
    const unchanged = this.fingerprints.get(sessionId) === fp && this.memory.has(sessionId);
    this.remember(sessionId, snapshot, fp);
    if (unchanged) return;
    this.pendingWrites.set(sessionId, snapshot);
    this.scheduleFlush();
  }

  flushPending(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.storage || this.pendingWrites.size === 0) return;
    const entries = [...this.pendingWrites.entries()];
    this.pendingWrites.clear();
    for (const [sessionId, snapshot] of entries) {
      this.persistOne(sessionId, snapshot);
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;
    const run = () => {
      this.flushTimer = null;
      const idle = typeof window !== "undefined"
        ? (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
        : undefined;
      if (idle) {
        idle(() => this.flushNext(), { timeout: 2_500 });
      } else {
        this.flushNext();
      }
    };
    this.flushTimer = setTimeout(run, this.flushDelayMs);
  }

  private flushNext(): void {
    const next = this.pendingWrites.entries().next();
    if (next.done) return;
    const [sessionId, snapshot] = next.value;
    this.pendingWrites.delete(sessionId);
    this.persistOne(sessionId, snapshot);
    if (this.pendingWrites.size > 0) this.scheduleFlush();
  }

  private remember(sessionId: string, snapshot: PiSnapshot, fp: string): void {
    this.memory.delete(sessionId);
    this.memory.set(sessionId, snapshot);
    this.fingerprints.set(sessionId, fp);
    while (this.memory.size > this.capacity) {
      const oldest = this.memory.keys().next().value;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
      this.fingerprints.delete(oldest);
      this.pendingWrites.delete(oldest);
    }
  }

  private persistOne(sessionId: string, snapshot: PiSnapshot): void {
    if (!this.storage) return;
    const prevIndexRaw = this.indexRaw();
    const index = this.parseIndex(prevIndexRaw).filter((id) => id !== sessionId);
    index.push(sessionId);
    while (index.length > this.capacity) this.remove(index.shift()!);
    try {
      this.storage.setItem(KEY_PREFIX + sessionId, JSON.stringify(snapshot));
    } catch {
      for (const id of index.splice(0, Math.max(1, index.length - 2))) if (id !== sessionId) this.remove(id);
      try { this.storage.setItem(KEY_PREFIX + sessionId, JSON.stringify(snapshot)); } catch { return; }
    }
    const nextIndexRaw = JSON.stringify(index);
    if (nextIndexRaw !== prevIndexRaw) {
      try {
        this.storage.setItem(INDEX_KEY, nextIndexRaw);
        this.lastIndexRaw = nextIndexRaw;
      } catch {}
    } else {
      this.lastIndexRaw = prevIndexRaw;
    }
  }

  private remove(sessionId: string): void {
    this.memory.delete(sessionId);
    this.fingerprints.delete(sessionId);
    this.pendingWrites.delete(sessionId);
    try { this.storage?.removeItem(KEY_PREFIX + sessionId); } catch {}
  }

  private indexRaw(): string {
    if (this.lastIndexRaw !== null) return this.lastIndexRaw;
    try {
      return this.storage?.getItem(INDEX_KEY) ?? "[]";
    } catch {
      return "[]";
    }
  }

  private parseIndex(raw: string): string[] {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  }
}
