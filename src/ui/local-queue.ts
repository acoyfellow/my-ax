export type QueuedMessage = { id: string; text: string };

const DEFAULT_SESSION_KEY = "__default__";

export class LocalMessageQueue {
  private readonly bySession = new Map<string, QueuedMessage[]>();
  private activeSession = DEFAULT_SESSION_KEY;

  constructor(private readonly makeId: () => string) {}

  setSession(sessionId: string | null | undefined): void {
    this.activeSession = sessionId && sessionId.trim() ? sessionId : DEFAULT_SESSION_KEY;
  }

  get session(): string {
    return this.activeSession;
  }

  private get items(): QueuedMessage[] {
    return this.bySession.get(this.activeSession) ?? [];
  }

  private set items(next: QueuedMessage[]) {
    if (next.length === 0) this.bySession.delete(this.activeSession);
    else this.bySession.set(this.activeSession, next);
  }

  get messages(): readonly QueuedMessage[] {
    return this.items;
  }

  get size(): number {
    return this.items.length;
  }

  add(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.items = [...this.items, { id: this.makeId(), text: trimmed }];
  }

  remove(id: string): void {
    this.items = this.items.filter((item) => item.id !== id);
  }

  clear(): void {
    this.items = [];
  }

  takeForEditing(): string {
    const combined = this.combined();
    this.items = [];
    return combined;
  }

  takeForSending(): string | null {
    if (this.items.length === 0) return null;
    const combined = this.combined();
    this.items = [];
    return combined;
  }

  private combined(): string {
    return this.items.map((item) => item.text).join("\n\n");
  }
}

export function shouldRecallQueue(input: { key: string; composerText: string; queued: number; modifier: boolean }): boolean {
  return input.key === "ArrowUp" && !input.modifier && input.queued > 0 && input.composerText.trim() === "";
}
