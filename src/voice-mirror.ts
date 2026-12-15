export type VoiceSnapshot = {
  type: 'voice_snapshot'; sessionId: string; revision: number;
  draft: string; caption: string;
};
export class VoiceMirror {
  private draft = '';
  private caption = '';
  private revision = 0;
  constructor(private readonly sessionId: string, private readonly publish: (s: VoiceSnapshot) => void) {}
  update(update: Partial<Pick<VoiceSnapshot, 'draft' | 'caption'>>) {
    const draft = update.draft ?? this.draft;
    const caption = update.caption ?? this.caption;
    if (this.draft === draft && this.caption === caption) return;
    this.draft = draft;
    this.caption = caption;
    this.revision = Math.max(Date.now() * 1000, this.revision + 1);
    this.publish({ type: 'voice_snapshot', sessionId: this.sessionId, revision: this.revision, draft, caption });
  }
}
export function acceptVoiceSnapshot(frame: unknown, sessionId: string, previous: VoiceSnapshot | null): frame is VoiceSnapshot {
  if (!frame || typeof frame !== 'object') return false;
  const f = frame as Partial<VoiceSnapshot>;
  return f.type === 'voice_snapshot' && !!sessionId && f.sessionId === sessionId &&
    typeof f.revision === 'number' && Number.isSafeInteger(f.revision) &&
    f.revision > (previous?.sessionId === sessionId ? previous.revision : 0) &&
    typeof f.draft === 'string' && typeof f.caption === 'string';
}

export class VoiceReplay {
  private revision = 0;
  private latest?: VoiceSnapshot;
  private timer?: ReturnType<typeof setTimeout>;
  accept(frame: unknown, session: string, now = Date.now()) {
    if (!acceptVoiceSnapshot(frame,session,null) || frame.revision <= this.revision) return false;
    const age = now - Math.floor(frame.revision / 1000);
    if (age >= 30000 || age < -1000) return false;
    this.revision = frame.revision;
    clearTimeout(this.timer);
    this.latest = frame.draft || frame.caption ? frame : undefined;
    if (this.latest) this.timer = setTimeout(() => {
      if (this.revision === frame.revision) this.latest = undefined;
    }, Math.min(30000,30000-age));
    return true;
  }
  read(session: string, now = Date.now()) {
    if (this.latest?.sessionId !== session) return;
    const remainingMs = 30000 - (now - Math.floor(this.latest.revision / 1000));
    if (remainingMs > 0) return {...this.latest, remainingMs: Math.min(30000,remainingMs)};
  }
}
