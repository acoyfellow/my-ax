import {slimEvent} from './slim-entries';
import assert from 'node:assert/strict';
import test from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxText } from '@earendil-works/pi-ai';
import { createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { PiChatAgent } from './pi-chat-agent';
import { PiTranscript } from '../ui/pi-transcript';
import { agentModel, viewEvents, type WatchedView } from './view-events';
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
    ui.applyEvents(viewEvents(state.watchedView,next,call.ops).map(slimEvent));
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
    const voice=await root.submit({...prompt, entry:{kind:'voice.user',data:{voiceId:id}}},ctx);
    const retry=await root.submit(prompt,ctx);
    assert.equal(retry.id,voice.id);
    const typed=await root.submit({...prompt,requestId:'typed',content:'typed question'},ctx);
    await voice.wait(ctx); settled=true;
    assert.deepEqual(segments,['First sentence.']);
    await typed.wait(ctx);
    await new Promise(r=>setTimeout(r,50));
    const replies=ui.messages().filter(msg=>msg.role==='assistant').map(msg=>msg.parts.flatMap(p=>p.kind==='text'?[p.text]:[]).join(''));
    assert.deepEqual(replies,[answer,other]);
    assert.deepEqual(ui.messages().filter(m=>m.role==='user').map(m=>m.voiceId),[id,undefined]);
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
 const state={rawHarness:Promise.resolve(raw),rootConversation:async()=>root,isBusy:async()=>false};
 const answer=(input:string)=>PiChatAgent.prototype.voiceContact.call(state as unknown as PiChatAgent,input,`voice-${crypto.randomUUID()}`);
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

test('speech uses configured Pi front layer before receipt; retry does not start a second worker or layer',async()=>{
 const jobs:Promise<unknown>[]=[];const early:string[]=[];let admitted=0;
 const id='voice-'+crypto.randomUUID();let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve});
 const agent=Object.create(PiChatAgent.prototype);
 Object.defineProperties(agent,{
  voiceAdmissions:{value:new Map()},voiceTurnLines:{value:new Map()},state:{value:{}},
  env:{value:{AI:{run:async()=>({answers:{topic:{choice:'files'}}})}}},
  ctx:{value:{waitUntil:(p:Promise<unknown>)=>jobs.push(p)}},
  readAgentSettings:{value:()=>({model:'unit',layers:['clef-flash'],classifier:{enabled:false}})},
  applyModelChoice:{value:async()=>{}},applyThinkingLevel:{value:async()=>{}},
  emitLayerFrame:{value:(frame:{kind:string;text:string;turnId:string})=>{if(frame.kind==='opener' && frame.turnId===id)early.push(frame.text)}},
  submitInput:{value:async(_:string,__:unknown,operationId:string,voice:boolean)=>{assert(voice);admitted++;await hold;return {operationId,accepted:true}}},
 });
 const first=agent.submitVoice('Read my files',id);const again=agent.submitVoice('Read my files',id);
 await new Promise(r=>setTimeout(r,30));await Promise.all(jobs);
 assert.deepEqual(early,['Checking your files now.']);assert.equal(admitted,1);release();
 assert.equal((await first).accepted,true);assert.equal((await again).accepted,false);
 await assert.rejects(agent.submitVoice('Different words',id),/Conflicting/);
});

test('setting the reasoning level on a brand-new chat keeps a model, so the chat can run',async()=>{
 const faux=fauxProvider();const models=createModels();models.setProvider(faux.provider);
 const raw=await Harness.open(new MemoryStorage(),{models,registry:createRegistry()},ctx);
 const m=faux.getModel();const kv=new Map<string,unknown>();
 const agent=Object.create(PiChatAgent.prototype);
 Object.defineProperties(agent,{
  rawHarness:{value:Promise.resolve(raw)},
  harness:{value:{session:()=>({}),conversation:()=>raw.root(ctx,{agent:{model:{provider:m.provider,modelId:m.id}}})}},
  ctx:{value:{storage:{kv:{get:(k:string)=>kv.get(k),put:(k:string,v:unknown)=>kv.set(k,v)}}}},
 });
 try{
  await agent.applyThinkingLevel('low');
  const watch=await (await raw.root(ctx)).watch(ctx);
  assert.equal(agentModel(watch.value as unknown as WatchedView),m.id);
  await watch.stop();
  assert.equal(kv.get('thinking-level'),'low');
 }finally{await raw.close(ctx)}
});

test('a chat that was already created without a model gets the default before its next turn',async()=>{
 const set:string[]=[];
 const agent=Object.create(PiChatAgent.prototype);
 Object.defineProperties(agent,{
  env:{value:{}},
  currentView:{value:async()=>({entries:[],docs:{},live:{}})},
  agentDefaults:{value:()=>({model:{provider:'p',id:'default-model'},thinkingLevel:'medium'})},
  setModel:{value:async(provider:string,id:string)=>{set.push(provider+'/'+id)}},
  live:{value:async()=>({model:'default-model'})},
 });
 await agent.ensureAvailableModel();
 assert.deepEqual(set,['p/default-model']);
});
