import type { MessageQueueView } from "../pi-engine/message-queue";

export type QueuedAttachment = { key: string; name?: string; mime?: string };
export type QueuedMessage = { id: string; display: string; attachments: QueuedAttachment[] };
export type OutgoingQueuedMessage = QueuedMessage & { text: string; model?: string; reasoning?: string; layers?: string[] };

type SavedMessages = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export type ServerQueueDeps = {
  fetch: (path: string, init: RequestInit) => Promise<Response>;
  storage: SavedMessages | null;
  changed: () => void;
  /** The server refused this message for good, so it will never be sent. */
  refused: (sessionId: string, message: OutgoingQueuedMessage, reason: string) => void;
  later: (task: () => void, delayMs: number) => void;
};

const UNSAVED_PREFIX = "my-ax-queue-unsaved:";
const KEEPALIVE_LIMIT = 60_000;
const RETRYABLE = new Set([401, 403, 408, 425, 429]);

const queuePath = (sessionId: string) => `/api/pi/chats/${encodeURIComponent(sessionId)}/queue`;
const unsavedKey = (sessionId: string, id: string) => `${UNSAVED_PREFIX}${sessionId}:${id}`;

/**
 * The browser's view of the queue each chat keeps on the server. Messages show
 * at once, and copies the server has not confirmed are kept in localStorage and
 * sent again, so closing the tab or losing the network does not drop them.
 */
export class ServerQueue {
  private readonly saved = new Map<string, MessageQueueView>();
  private readonly unsaved = new Map<string, OutgoingQueuedMessage[]>();
  private readonly takenBack = new Set<string>();
  private readonly posting = new Set<string>();
  private readonly preparing = new Set<string>();
  private retryDelay = 1_000;
  private retryScheduled = false;

  constructor(private readonly deps: ServerQueueDeps) {}

  messages(sessionId: string | null | undefined): QueuedMessage[] {
    if (!sessionId) return [];
    const saved = (this.saved.get(sessionId)?.items ?? []).filter((item) => !this.takenBack.has(item.id));
    const known = new Set(saved.map((item) => item.id));
    return [...saved, ...(this.unsaved.get(sessionId) ?? []).filter((item) => !known.has(item.id))];
  }

  /** Accept the server's copy unless a newer one has already arrived. */
  apply(sessionId: string, view: MessageQueueView | null | undefined): void {
    if (!view || !Array.isArray(view.items)) return;
    const current = this.saved.get(sessionId);
    if (current && current.rev >= view.rev) return;
    this.saved.set(sessionId, view);
    this.deps.changed();
  }

  /** Queue a message. `prepare` may expand its text first. It resolves to null to drop the message. */
  async add(sessionId: string, message: OutgoingQueuedMessage, prepare?: () => Promise<string | null>): Promise<void> {
    this.unsaved.set(sessionId, [...(this.unsaved.get(sessionId) ?? []), message]);
    this.persist(sessionId, message);
    this.deps.changed();
    if (prepare) {
      this.preparing.add(message.id);
      const text = await prepare().catch(() => message.text);
      this.preparing.delete(message.id);
      if (text === null) return this.forget(sessionId, message.id);
      message.text = text;
      if (this.takenBack.has(message.id)) return;
      this.persist(sessionId, message);
    }
    await this.post(sessionId, message);
  }

  /**
   * Take messages out of the queue. `sent` lists the ones the agent already has.
   * `failed` means the server could not be reached and the messages stay queued.
   */
  async takeBack(sessionId: string, ids: readonly string[]): Promise<{ sent: string[]; failed: boolean }> {
    if (!ids.length) return { sent: [], failed: false };
    for (const id of ids) this.takenBack.add(id);
    const dropped = (this.unsaved.get(sessionId) ?? []).filter((item) => ids.includes(item.id));
    for (const id of ids) this.forget(sessionId, id);
    this.deps.changed();
    try {
      const response = await this.deps.fetch(queuePath(sessionId), { method: "DELETE", credentials: "include", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { result: { sent: string[]; queue: MessageQueueView } };
      this.apply(sessionId, body.result.queue);
      return { sent: body.result.sent, failed: false };
    } catch {
      for (const id of ids) this.takenBack.delete(id);
      for (const item of dropped) {
        this.unsaved.set(sessionId, [...(this.unsaved.get(sessionId) ?? []), item]);
        this.persist(sessionId, item);
      }
      if (dropped.length) this.retryLater();
      this.deps.changed();
      return { sent: [], failed: true };
    }
  }

  /** Send everything an earlier page load or a dropped connection left behind. */
  resume(): void {
    const { storage } = this.deps;
    if (storage) {
      const keys: string[] = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(UNSAVED_PREFIX)) keys.push(key);
      }
      for (const key of keys) {
        const at = key.lastIndexOf(":");
        const sessionId = key.slice(UNSAVED_PREFIX.length, at);
        const id = key.slice(at + 1);
        if (this.takenBack.has(id) || this.unsaved.get(sessionId)?.some((item) => item.id === id)) continue;
        try {
          const message = JSON.parse(storage.getItem(key) ?? "") as OutgoingQueuedMessage;
          this.unsaved.set(sessionId, [...(this.unsaved.get(sessionId) ?? []), message]);
        } catch {
          storage.removeItem(key);
        }
      }
      if (keys.length) this.deps.changed();
    }
    for (const [sessionId, items] of this.unsaved) void this.postInOrder(sessionId, items);
  }

  private async postInOrder(sessionId: string, items: readonly OutgoingQueuedMessage[]): Promise<void> {
    for (const item of items) await this.post(sessionId, item);
  }

  private async post(sessionId: string, message: OutgoingQueuedMessage): Promise<void> {
    if (this.posting.has(message.id) || this.preparing.has(message.id) || this.takenBack.has(message.id)) return;
    this.posting.add(message.id);
    try {
      const body = JSON.stringify(message);
      const response = await this.deps.fetch(queuePath(sessionId), { method: "POST", credentials: "include", keepalive: body.length * 3 < KEEPALIVE_LIMIT, headers: { "content-type": "application/json" }, body });
      if (response.ok) {
        const result = (await response.json()) as { result: { queue: MessageQueueView } };
        this.retryDelay = 1_000;
        this.apply(sessionId, result.result.queue);
        this.forget(sessionId, message.id);
        return;
      }
      if (response.status >= 500 || RETRYABLE.has(response.status)) throw new Error(`HTTP ${response.status}`);
      const refusal = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      this.forget(sessionId, message.id);
      if (!this.takenBack.has(message.id)) this.deps.refused(sessionId, message, refusal?.error?.message ?? `HTTP ${response.status}`);
    } catch {
      this.retryLater();
    } finally {
      this.posting.delete(message.id);
    }
  }

  private retryLater(): void {
    if (this.retryScheduled) return;
    this.retryScheduled = true;
    this.deps.later(() => {
      this.retryScheduled = false;
      this.resume();
    }, this.retryDelay);
    this.retryDelay = Math.min(30_000, this.retryDelay * 2);
  }

  private persist(sessionId: string, message: OutgoingQueuedMessage): void {
    try { this.deps.storage?.setItem(unsavedKey(sessionId, message.id), JSON.stringify(message)); } catch {}
  }

  private forget(sessionId: string, id: string): void {
    try { this.deps.storage?.removeItem(unsavedKey(sessionId, id)); } catch {}
    const left = (this.unsaved.get(sessionId) ?? []).filter((item) => item.id !== id);
    if (left.length) this.unsaved.set(sessionId, left);
    else this.unsaved.delete(sessionId);
    this.deps.changed();
  }
}

export function queuedLabel(message: QueuedMessage): string {
  const images = message.attachments.length;
  const note = images ? `[${images} ${images === 1 ? "image" : "images"}]` : "";
  return [message.display.trim(), note].filter(Boolean).join("\n");
}

type RecallKey = { key: string; composerText: string; queued: number; modifier: boolean };

const isRecallKey = (input: RecallKey) => input.key === "ArrowUp" && !input.modifier && input.composerText.trim() === "";

export function shouldRecallQueue(input: RecallKey): boolean {
  return isRecallKey(input) && input.queued > 0;
}

/** With nothing queued, the same key brings back the last message that was sent. */
export function shouldRecallLastMessage(input: RecallKey): boolean {
  return isRecallKey(input) && input.queued === 0;
}
