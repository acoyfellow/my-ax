import { speakable } from './voice-speakable';
export function ownedPartial(run: unknown, id: unknown, message?: Record<string,unknown>): string {
  const inputs=(run as {inputs?:unknown})?.inputs;
  if (id == null || !Array.isArray(inputs) || inputs.length!==1 || inputs[0]!==id || message?.role!=='assistant' || !Array.isArray(message.content)) return '';
  return message.content.map(p=>p?.type==='text' && typeof p.text==='string'?p.text:'').join('');
}
export class VoicePrefix {
  private sent='';
  take(text:string, final=false):string {
    if (!final && /[`<>{}\[\]*_~]|https?:/iu.test(text)) return '';
    const clean=speakable(text);
    if(this.sent && clean!==this.sent && !clean.startsWith(this.sent+' ')) return '';
    const rest=clean.slice(this.sent.length).trim();
    const next=final?rest:rest.match(/^.{1,400}?[.!?](?=\s+\S)/u)?.[0]??'';
    if(next) this.sent=(this.sent+' '+next).trim();
    return next;
  }
}
