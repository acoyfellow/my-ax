import type { Attachment } from "../types";

export type QueuedMessageInput = {
  id: string;
  text: string;
  display?: string;
  attachments?: Attachment[];
  model?: string;
  reasoning?: unknown;
  layers?: unknown;
};

export type QueuedMessageView = { id: string; display: string; attachments: Attachment[] };
export type MessageQueueView = { rev: number; items: QueuedMessageView[]; error: string | null };
export type QueuedTurn = { operationId: string; text: string; attachments: Attachment[]; model?: string; reasoning?: unknown; layers?: unknown };

type Claim = { operationId: string; ids: string[] };
type StoredQueue = {
  rev: number;
  items: QueuedMessageInput[];
  /** The batch being handed to the agent. Saved first, so a retry after a crash reuses its operationId and cannot send twice. */
  claim: Claim | null;
  error: string | null;
  /** Ids already sent or taken back, so a late or repeated add is ignored. */
  settled: Array<{ id: string; sent: boolean }>;
};

export type QueueStore = { get<T>(key: string): T | undefined; put(key: string, value: unknown): void };

const QUEUE_KEY = "message-queue";
const SETTLED_LIMIT = 200;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
export const MESSAGE_QUEUE_MAX_BYTES = 1_500_000;
export const TURN_MAX_IMAGES = 32;
export const TURN_MAX_IMAGE_BYTES = 12 * 1024 * 1024;

/** Read an untrusted request body. Null means it is not a message that can be queued. */
export function readQueuedMessage(body: unknown): QueuedMessageInput | null {
  if (!body || typeof body !== "object") return null;
  const { id, text, display, attachments, model, reasoning, layers } = body as Record<string, unknown>;
  if (typeof id !== "string" || !ID_PATTERN.test(id) || typeof text !== "string") return null;
  const images = attachments === undefined ? [] : attachments;
  if (!Array.isArray(images) || images.some((item) => !item || typeof item !== "object" || typeof (item as Attachment).key !== "string")) return null;
  if (!text.trim() && !images.length) return null;
  return {
    id,
    text,
    ...(typeof display === "string" ? { display } : {}),
    ...(images.length ? { attachments: images as Attachment[] } : {}),
    ...(typeof model === "string" && model ? { model } : {}),
    ...(typeof reasoning === "string" ? { reasoning } : {}),
    ...(Array.isArray(layers) ? { layers } : {}),
  };
}

const EMPTY: StoredQueue = { rev: 0, items: [], claim: null, error: null, settled: [] };

function imageBytes(message: QueuedMessageInput): number {
  return (message.attachments ?? []).reduce((total, item) => total + ((item as { visionBytes?: number }).visionBytes ?? 0), 0);
}

export class MessageQueue {
  private sending = false;

  constructor(private readonly store: QueueStore) {}

  private read(): StoredQueue {
    return this.store.get<StoredQueue>(QUEUE_KEY) ?? EMPTY;
  }

  private write(next: Omit<StoredQueue, "rev">, rev: number): void {
    this.store.put(QUEUE_KEY, { ...next, settled: next.settled.slice(-SETTLED_LIMIT), rev: rev + 1 });
  }

  get size(): number {
    return this.read().items.length;
  }

  get blocked(): boolean {
    return this.read().error !== null;
  }

  view(): MessageQueueView {
    const { rev, items, error } = this.read();
    return { rev, error, items: items.map((item) => ({ id: item.id, display: item.display ?? item.text, attachments: item.attachments ?? [] })) };
  }

  add(input: QueuedMessageInput): void {
    const queue = this.read();
    if (queue.items.some((item) => item.id === input.id) || queue.settled.some((item) => item.id === input.id)) return;
    const items = [...queue.items, input];
    if (new TextEncoder().encode(JSON.stringify(items)).byteLength > MESSAGE_QUEUE_MAX_BYTES) throw new Error("The queue is full. Wait for the current turn to finish.");
    this.write({ ...queue, items, error: null }, queue.rev);
  }

  /** Take messages back. Returns the ids that were already sent and so could not be taken back. */
  remove(ids: readonly string[]): { sent: string[] } {
    const queue = this.read();
    const held = new Set(this.sending ? queue.claim?.ids ?? [] : []);
    const sent = ids.filter((id) => held.has(id) || queue.settled.some((item) => item.id === id && item.sent));
    const taken = ids.filter((id) => !sent.includes(id));
    if (taken.length) {
      const known = new Set(queue.settled.map((item) => item.id));
      this.write({
        items: queue.items.filter((item) => !taken.includes(item.id)),
        claim: queue.claim,
        error: null,
        settled: [...queue.settled, ...taken.filter((id) => !known.has(id)).map((id) => ({ id, sent: false }))],
      }, queue.rev);
    }
    return { sent };
  }

  clear(): void {
    this.remove(this.read().items.map((item) => item.id));
  }

  /** Join the waiting messages into one turn, using the newest message's model settings. */
  claim(): QueuedTurn | null {
    const queue = this.read();
    const claimed = queue.claim ? queue.items.filter((item) => queue.claim!.ids.includes(item.id)) : [];
    const batch = claimed.length ? claimed : this.nextBatch(queue.items);
    if (!batch.length) return null;
    const operationId = claimed.length ? queue.claim!.operationId : `queue-${batch[0]!.id}`;
    this.write({ ...queue, claim: { operationId, ids: batch.map((item) => item.id) }, error: null }, queue.rev);
    this.sending = true;
    const { model, reasoning, layers } = batch[batch.length - 1]!;
    return {
      operationId,
      text: batch.map((item) => item.text).filter((text) => text.trim()).join("\n\n"),
      attachments: batch.flatMap((item) => item.attachments ?? []),
      ...(model ? { model } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(layers !== undefined ? { layers } : {}),
    };
  }

  private static isChildEnvelope(item: QueuedMessageInput): boolean {
    const t = item.text.trimStart();
    return t.startsWith("[message from child conversation ") || t.startsWith("[Child idle:");
  }

  private nextBatch(items: readonly QueuedMessageInput[]): QueuedMessageInput[] {
    const batch: QueuedMessageInput[] = [];
    let images = 0;
    let bytes = 0;
    const firstIsChild = items.length > 0 ? MessageQueue.isChildEnvelope(items[0]!) : false;
    for (const item of items) {
      if (batch.length && MessageQueue.isChildEnvelope(item) !== firstIsChild) break;
      images += item.attachments?.length ?? 0;
      bytes += imageBytes(item);
      if (batch.length && (images > TURN_MAX_IMAGES || bytes > TURN_MAX_IMAGE_BYTES)) break;
      batch.push(item);
    }
    return batch;
  }

  sent(): void {
    this.sending = false;
    const queue = this.read();
    const ids = queue.claim?.ids ?? [];
    this.write({
      items: queue.items.filter((item) => !ids.includes(item.id)),
      claim: null,
      error: null,
      settled: [...queue.settled, ...ids.map((id) => ({ id, sent: true }))],
    }, queue.rev);
  }

  failed(message: string): void {
    this.sending = false;
    const queue = this.read();
    this.write({ ...queue, error: message }, queue.rev);
  }
}

export type MessageQueueReleaseHost = {
  /** True while a turn is running or being stopped. */
  busy(): Promise<boolean>;
  /** `joining` puts the message into the turn that is running instead of starting one. */
  submit(turn: QueuedTurn, joining: boolean): Promise<unknown>;
  changed(): void;
  failed(turn: QueuedTurn, message: string): void;
};

/** Hands waiting messages to the agent at a pause in the turn, or once no turn is running. Works with no browser connected. */
export class MessageQueueRelease {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly queue: MessageQueue, private readonly host: MessageQueueReleaseHost) {}

  /** A batch that failed waits for `retry`: the end of another turn, or a change to the queue. */
  run(options: { retry?: boolean } = {}): Promise<void> {
    this.chain = this.chain.then(() => this.release(options.retry === true)).catch((error) => console.error("pi_message_queue_failed", { err: String(error) }));
    return this.chain;
  }

  /** The running turn is between two steps: hand over what is waiting, to be read before the next step. */
  join(): Promise<void> {
    this.chain = this.chain.then(() => this.release(false, true)).catch((error) => console.error("pi_message_queue_failed", { err: String(error) }));
    return this.chain;
  }

  private async release(retry: boolean, joining = false): Promise<void> {
    if (!this.queue.size || (this.queue.blocked && !retry)) return;
    if (!joining && await this.host.busy()) return;
    const turn = this.queue.claim();
    if (!turn) return;
    try {
      await this.host.submit(turn, joining);
      this.queue.sent();
      this.host.changed();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.queue.failed(message);
      this.host.changed();
      // The turn it would have joined goes on, and its end tries this message again.
      if (!joining) this.host.failed(turn, message);
    }
  }
}
