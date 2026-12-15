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
const a=new VoiceThinkAgent(),connection={id:'c'};
await a.onCallStart(connection);
const opener=await a.onTurn('Can you see me?',{connection,signal:new AbortController().signal});
assert.notEqual(opener,'Do not speak me');
assert.equal(opener,'');
for(const t of tasks) await t;
assert.deepEqual(submitted,['Can you see me?']);
assert.equal(spoken.at(-1),'One actual answer.');
assert.equal(frames.at(-1).caption,spoken.at(-1));
assert.equal(frames.at(-1).sessionId,'blue');
console.log('PASS quick reply → 1 submit → same answer and caption');
let finish,op;
chat.wait=id=>{op=id;return new Promise(resolve=>{finish=resolve})};
chat.voicePartial=async id=>id===op?'First sentence. Next':'Foreign reply. Wrong';
await a.onTurn('Two sentences please.',{connection,signal:new AbortController().signal});
await Bun.sleep(650);
assert.equal(spoken.at(-1),'First sentence.');
finish({text:'First sentence. Next sentence.'});
for(const task of tasks) await task;
assert.deepEqual(spoken.slice(-2),['First sentence.','Next sentence.']);
console.log('PASS first sentence before final resolution, suffix only on completion');
