export type VoiceLine = { id:string; text:string };
export type VoiceSnapshot = {
  draftId?:string; finals?:VoiceLine[];
  type: 'voice_snapshot'; sessionId: string; revision: number;
  draft: string; caption: string;
};
export class VoiceMirror {
  private draftId='';
  private finals: VoiceLine[]=[];
  seal(text:string){
    const id=this.draftId || `voice-${crypto.randomUUID()}`;
    this.finals=[...this.finals.slice(-15),{id,text}];
    this.draftId='';
    this.update({draft:''},true);
    return id;
  }
  settle(id:string){
    if(!this.finals.some(line=>line.id===id))return;
    this.finals=this.finals.filter(line=>line.id!==id);
    this.update({},true);
  }
  private draft = '';
  private caption = '';
  private revision = 0;
  constructor(private readonly sessionId: string, private readonly publish: (s: VoiceSnapshot) => void) {}
  update(update: Partial<Pick<VoiceSnapshot, 'draft' | 'caption'>>,force=false) {
    const draft = update.draft ?? this.draft;
    const caption = update.caption ?? this.caption;
    if (!force && this.draft === draft && this.caption === caption) return;
    this.draftId=draft ? this.draftId || `voice-${crypto.randomUUID()}` : '';
    this.draft = draft;
    this.caption = caption;
    this.revision = Math.max(Date.now() * 1000, this.revision + 1);
    this.publish({ type: 'voice_snapshot', sessionId: this.sessionId, revision: this.revision, draft, caption, draftId:this.draftId, finals:this.finals });
  }
}
export function acceptVoiceSnapshot(frame: unknown, sessionId: string, previous: VoiceSnapshot | null): frame is VoiceSnapshot {
  if (!frame || typeof frame !== 'object') return false;
  const f = frame as Partial<VoiceSnapshot>;
  return f.type === 'voice_snapshot' && !!sessionId && f.sessionId === sessionId &&
    typeof f.revision === 'number' && Number.isSafeInteger(f.revision) &&
    f.revision > (previous?.sessionId === sessionId ? previous.revision : 0) &&
    (f.draftId===undefined || typeof f.draftId==='string') &&
    (f.finals===undefined || (Array.isArray(f.finals) && f.finals.length<=16 && f.finals.every(line=>line && typeof line.id==='string' && line.id.startsWith('voice-') && typeof line.text==='string'))) &&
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
    this.latest = frame.draft || frame.caption || frame.finals?.length ? frame : undefined;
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
