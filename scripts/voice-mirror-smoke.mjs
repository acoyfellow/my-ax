import {mock} from 'bun:test';
import assert from 'node:assert/strict';
const tasks=[],submitted=[],spoken=[],frames=[];
class Agent {
  state={identity:{email:'test@example.org',sub:'a'},sessionId:'blue',layers:['clef-flash']};
  env={DB:{prepare:()=>({bind:()=>({first:async()=>({engine:'pi'})})})},AI:{}};
  ctx={waitUntil:p=>tasks.push(p)};
  async speak(c,text){spoken.push(text);this.afterSynthesize(new ArrayBuffer(1),text,c)}
}
const chat={publishVoiceSnapshot:async s=>frames.push(JSON.parse(s)),voiceTurnProgress:async()=>({lastEntryId:1}),submit:async (t,id)=>{assert.match(id,/^voice-/);submitted.push(t);return {accepted:true,operationId:id}},wait:async()=>({text:'One actual answer.'})};
mock.module('agents',()=>({Agent}));
mock.module('@cloudflare/voice',()=>({withVoice:x=>x,WorkersAIFluxSTT:class {}}));
mock.module('../src/pi-engine/routes',()=>({openPiChat:async()=>chat}));
mock.module('../src/pi-engine/model-layers-runner',()=>({runFrontLayerOpener:async()=>({text:'Wait.'})}));
mock.module('../src/voice-check-prompt',()=>({checkVoicePrompt:async()=>({safe:true})}));
mock.module('../src/llm',()=>({gatewayConfig:()=>null}));
mock.module('../src/voice-dual-brain',()=>({matchFastVoiceCommand:()=>null,routeVoiceUtterance:async()=>({intent:'quick_reply',opener:'Do not speak me'}),extractPendingVoiceQuestion:()=>null,extractRecentToolCalls:()=>[],describeLiveWorkStatus:()=>''}));
const {VoiceThinkAgent}=await import('../src/voice-think-agent');
const a=new VoiceThinkAgent(),connection={id:'c',send:frame=>assert.equal(JSON.parse(frame).revision,'timeline-s1-1')};
await a.onCallStart(connection);
const opener=await a.onTurn('Can you see me?',{connection,signal:new AbortController().signal});
assert.notEqual(opener,'Do not speak me');
async function drain(stream){assert.notEqual(typeof stream,'string');for await(const line of stream)await a.speak(connection,line.trim())}
await drain(opener);
for(const t of tasks) await t;
assert.deepEqual(submitted,['Can you see me?']);
assert.equal(spoken.at(-1),'One actual answer.');
assert(frames.every(f=>!f.caption));
assert.equal(frames.at(-1).sessionId,'blue');
console.log('PASS quick reply → 1 submit → same answer, no caption');
let finish,op;
chat.wait=id=>{op=id;return new Promise(resolve=>{finish=resolve})};
chat.voicePartial=async id=>id===op?'First sentence. Next':'Foreign reply. Wrong';
const pumping=drain(await a.onTurn('Two sentences please.',{connection,signal:new AbortController().signal}));
await Bun.sleep(650);
assert.equal(spoken.at(-1),'First sentence.');
finish({text:'First sentence. Next sentence.'});
await pumping; for(const task of tasks) await task;
assert.deepEqual(spoken.slice(-2),['First sentence.','Next sentence.']);
console.log('PASS first sentence before final resolution, suffix only on completion');
const {SwappableWorkersAITTS}=await import('../src/voice-tts');
const {contactLines,contactReply}=await import('../src/voice-contact');
let calls=0,speaker='asteria';
const tts=new SwappableWorkersAITTS({run:async()=>{calls++;await Bun.sleep(45);return new Response(new Uint8Array([7,8,9]))}},()=>({model:'@cf/deepgram/aura-2-en',speaker}),undefined,fetch,true);
await tts.prepare(contactLines);
assert.equal(calls,3);
chat.voiceContact=async text=>contactReply(text);
const t=performance.now();
for(const input of ["Hey. What's up?",'Can you hear me?']){
 const reply=await a.onTurn(input,{connection,signal:new AbortController().signal});
 assert.equal(reply,contactReply(input));
 const audio=await tts.synthesize(a.beforeSynthesize(reply));assert.equal(audio.byteLength,3);
}
assert.equal(calls,3);console.log('PASS both contact turns, no new TTS request, mock ms',performance.now()-t);
assert.equal(await tts.synthesize(contactLines[0],AbortSignal.abort()),null);
speaker='luna';await tts.synthesize(contactLines[0]);assert.equal(calls,4);

chat.wait=async()=>({text:'The actual task answer.'});
const count=spoken.length;
await drain(await a.onTurn('Please check the computer.',{connection,signal:new AbortController().signal}));
assert.deepEqual(spoken.slice(count),['The actual task answer.']);
const abort=new AbortController();
chat.wait=()=>new Promise(resolve=>{finish=resolve});
const delayed=await a.onTurn('Long running query.',{connection,signal:abort.signal});
const pending=drain(delayed);await Bun.sleep(20);abort.abort();finish({text:'Stale response.'});await pending;
assert.equal(spoken.at(-1),'The actual task answer.');
console.log('PASS one task stream without steering filler; stale response muted');

let layerId,admit;
chat.submitVoice=async(text,id,layers)=>{layerId=id;assert.deepEqual(layers,['clef-flash']);await new Promise(resolve=>{admit=resolve});return {operationId:id,accepted:true}};
chat.voiceOpeners=async id=>id===layerId?['Checking the schedule now.']:['Wrong turn.'];
chat.voicePartial=async()=>'';
const starting=spoken.length;
const work=drain(await a.onTurn('Check my schedule',{connection,signal:new AbortController().signal}));
await Bun.sleep(330);assert.deepEqual(spoken.slice(starting),['Checking the schedule now.']);
admit();await Bun.sleep(40);finish({text:'The meeting is at noon.'});await work;
assert.deepEqual(spoken.slice(starting),['Checking the schedule now.','The meeting is at noon.']);
console.log('PASS S1 once before unresolved answer, same operation and speaker path');
