import {readFileSync} from 'node:fs';
import {compile} from 'svelte/compiler';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import assert from 'node:assert/strict';
const file=readFileSync('src/ui/Chat.svelte','utf8');
function cut(a,b){const i=file.indexOf(a),j=file.indexOf(b,i);assert(i>=0&&j>i);return file.slice(i,j)}
assert(!/data-live-voice-draft|data-voice-caption|data-voice-interim/.test(file));
assert(file.includes('{#each timelineRows as m, mIdx'));
const body=`<script lang="ts">
import {onDestroy} from 'svelte';
${cut('import { acceptVoiceSnapshot','let voiceInterim')}
let messages=$state([]);const queueScrollToBottom=()=>{};
export function commit(id,content){messages.push({id:'pi-'+messages.length,clientMsgId:id,role:'user',content})}
let inputEl=$state(),composerText=$state(''),lastSocketActivityAt=0;
const replyGuess=null,isMobileComposer=()=>false,voiceEnabled=false,currentSessionId=()=> 'blue',composerPromptPlaceholder='',composerShortcutId='hint';
const onInputInput=()=>{},onInputKeydown=()=>{},onInputPaste=()=>{};
export function typed(){return composerText}
export ${cut('function onMessage(raw: string)','if (onPiFrame(m))')}}
</script>
${cut('{#each timelineRows','{#if m.compaction}')}
<article class={'msg msg-'+m.role}>{m.content}</article>
{/each}
${cut('<textarea','</textarea>')}</textarea>`;
const js=compile(body,{generate:'client',filename:'VoiceDOM.svelte'}).js.code;
const result=await build({stdin:{contents:js+`\nimport {mount,flushSync,unmount} from 'svelte'; import {VoiceReplay,VoiceMirror} from '../voice-mirror'; export {mount,flushSync,unmount,VoiceReplay,VoiceMirror};`,resolveDir:process.cwd()+'/src/ui'},bundle:true,platform:'browser',format:'iife',globalName:'app',write:false});
const {window:w}=new JSDOM('<main></main><aside></aside>',{runScripts:'outside-only'});
try {
w.eval(result.outputFiles[0].text);
const {mount,flushSync,unmount,VoiceReplay,VoiceMirror,default:View}=w.app;
const [a,b]=w.document.body.children;
const client=target=>mount(View,{target});
const phone=client(a), cache=new VoiceReplay();
const frames=[];
const voice=new VoiceMirror('blue',frame=>{assert(cache.accept(frame,'blue'));frames.push(frame);phone.onMessage(JSON.stringify(frame));flushSync()});
const input=a.querySelector('textarea'); input.focus();input.value='unsent';input.dispatchEvent(new w.Event('input',{bubbles:true}));
voice.update({draft:'send to bob'});assert.match(a.textContent,/bob/);
voice.update({draft:'send to rob'});assert.doesNotMatch(a.textContent,/bob/);
const desk=client(b);desk.onMessage(JSON.stringify(cache.read('blue')));flushSync();
assert.equal(a.textContent,b.textContent);assert.match(b.textContent,/rob/);
assert.equal(cache.read('blue',Date.now()+31000),undefined);assert.equal(cache.read('other'),undefined);
voice.update({draft:''});assert.equal(cache.read('blue'),undefined);assert(!cache.accept(frames[1],'blue'));
for(const c of [phone,desk]) for(const f of [frames[2],frames[0],{...frames[0],sessionId:'other',revision:frames[2].revision+1}]) c.onMessage(JSON.stringify(f));
flushSync();assert.equal(w.document.querySelector('[data-live-voice-draft]'),null);
assert.equal(input.value,'unsent');assert.equal(phone.typed(),'unsent');assert.equal(w.document.activeElement,input);
voice.update({caption:'Actual reply.'});assert(!a.textContent.includes('Actual reply.'));
voice.update({draft:'yes'});const node=a.querySelector('.msg-user');const id=voice.seal('Yes.');flushSync();
assert.equal(a.querySelector('.msg-user'),node);assert.equal(node.textContent,'Yes.');
voice.update({draft:'yes'});const second=voice.seal('Yes.');flushSync();assert.notEqual(second,id);
assert.equal(a.querySelectorAll('article').length,2);
phone.commit(id,'Yes.');flushSync();assert.equal(a.querySelector('article'),node);
voice.settle(id);flushSync();assert.equal(a.querySelectorAll('article').length,2);
phone.commit(second,'Yes.');voice.settle(second);flushSync();assert.equal(a.querySelectorAll('article').length,2);
assert.equal(input.value,'unsent');assert.equal(w.document.activeElement,input);
await unmount(phone);await unmount(desk);
console.log('PASS timeline: revision, two devices, expiry, no captions, repeated finals, stable row on commit, independent typing');
}finally{w.close()}
