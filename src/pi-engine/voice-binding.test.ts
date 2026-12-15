import assert from 'node:assert/strict';
import test from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai';
import { createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { PiChatAgent } from './pi-chat-agent';
import { PiTranscript } from '../ui/pi-transcript';
import { viewEvents, type WatchedView } from './view-events';
import { VoicePrefix } from '../voice-prefix';

test('live Pi submission identity binds speech to visible text across queued keyboard work', {timeout:12000}, async()=>{
  const faux=fauxProvider({tokensPerSecond:24,tokenSize:{min:3,max:3}});
  const answer='First sentence. Next sentence with a longer ending.';
  const other='Keyboard only. Do not speak this.';
  faux.setResponses([answer,other].map(s=>fauxAssistantMessage([fauxText(s)])));
  const models=createModels(); models.setProvider(faux.provider);
  const raw=await Harness.open(new MemoryStorage(),{models,registry:createRegistry()},ctx);
  const m=faux.getModel();
  const root=await raw.root(ctx,{agent:{model:{provider:m.provider,modelId:m.id}}});
  const watch=await root.watch(ctx);
  const state={rawHarness: Promise.resolve(raw), watchedView:watch.value as unknown as WatchedView};
  const read=(id:string)=>PiChatAgent.prototype.voicePartial.call(state as unknown as PiChatAgent,id);
  const ui=new PiTranscript(),speech=new VoicePrefix(),segments:string[]=[],pairs:[string,string][]=[];
  const id='voice-'+crypto.randomUUID();
  let keyboardObserved=false, settled=false;
  const leaks:string[]=[];
  watch.start(async call=>{
    if(call.kind!=='value')return;
    const next=call.value as unknown as WatchedView;
    ui.applyEvents(viewEvents(state.watchedView,next,call.ops));
    state.watchedView=next;
    const rendered=ui.messages().find(msg=>msg.streaming)?.parts.flatMap(p=>p.kind==='text'?[p.text]:[]).join('')??'';
    const partial=await read(id);
    if(rendered.startsWith('Keyboard')) keyboardObserved=true;
    if(partial){
      pairs.push([partial,rendered]);
      const sentence=speech.take(partial);
      if(sentence&&!settled)segments.push(sentence);
    }
    const wrong=await read('voice-unrelated'); if(wrong)leaks.push(wrong);
  });
  try {
    const prompt={type:'input' as const,content:'voice question',requestId:id,whenBusy:'followUp' as const};
    const voice=await root.submit(prompt,ctx);
    const retry=await root.submit(prompt,ctx);
    assert.equal(retry.id,voice.id);
    const typed=await root.submit({...prompt,requestId:'typed',content:'typed question'},ctx);
    await voice.wait(ctx); settled=true;
    assert.deepEqual(segments,['First sentence.']);
    await typed.wait(ctx);
    await new Promise(r=>setTimeout(r,50));
    const replies=ui.messages().filter(msg=>msg.role==='assistant').map(msg=>msg.parts.flatMap(p=>p.kind==='text'?[p.text]:[]).join(''));
    assert.deepEqual(replies,[answer,other]);
    const tail=speech.take(replies[0]!,true); if(tail)segments.push(tail);
    assert.ok(keyboardObserved,'must observe keyboard stream');
    assert.ok(pairs.length>1,'no voice deltas');
    assert.deepEqual(pairs.filter(([s,t])=>s!==t || !answer.startsWith(s)),[]);
    assert.deepEqual(leaks,[]);
    assert.deepEqual(segments,['First sentence.','Next sentence with a longer ending.']);
    console.log('matched UI partials:',pairs.length,'spoken segments:',segments.length);
  } finally { await watch.stop(); await raw.close(ctx); }
});

test('contact replies commit one matching visible pair without a second model turn',async()=>{
 const faux=fauxProvider(); const models=createModels(); models.setProvider(faux.provider);
 const raw=await Harness.open(new MemoryStorage(),{models,registry:createRegistry()},ctx);
 const m=faux.getModel();const root=await raw.root(ctx,{agent:{model:{provider:m.provider,modelId:m.id}}});
 const watch=await root.watch(ctx);let current=watch.value as unknown as WatchedView;
 const ui=new PiTranscript();watch.start(async call=>{if(call.kind==='value'){const next=call.value as unknown as WatchedView;ui.applyEvents(viewEvents(current,next,call.ops));current=next;}});
 const state={rawHarness:Promise.resolve(raw),isBusy:async()=>false};
 const answer=(input:string)=>PiChatAgent.prototype.voiceContact.call(state as unknown as PiChatAgent,input);
 try{
   assert.equal(await answer('Hey. What\'s up?'),'I’m here. What’s up?');
   assert.equal(await answer('Can you hear me?'),'Yes, I can hear you.');
   assert.equal(await answer('Can you hear me? Send a text.'),null);
   state.isBusy=async()=>true;assert.equal(await answer('Hello'),null);
   await new Promise(r=>setTimeout(r,60));
   assert.deepEqual(ui.messages().map(m=>[m.role,m.content || m.parts.flatMap(p=>p.kind==='text'?[p.text]:[]).join('')]),[['user',"Hey. What's up?"],['assistant','I’m here. What’s up?'],['user','Can you hear me?'],['assistant','Yes, I can hear you.']]);
   assert.equal((await raw.inspect(ctx)).submissions.length,0);
 }finally{await watch.stop();await raw.close(ctx)}
});
