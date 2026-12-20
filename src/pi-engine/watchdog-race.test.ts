import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PiChatAgent} from './pi-chat-agent';

for(const change of ['progress','finished','unchanged']) test('watchdog during indexing: '+change,async()=>{
  let aborted=0;
  const view={busy:true,entries:[],partial:null as string|null,tools:[],queued:0,retry:null};
  const agent={
    state:{chatId:'test'},env:{},readAgentSettings:()=>({}),
    progressSample:{signature:JSON.stringify([0,null,[],0,null]),at:1},
    live:async()=>({...view}),
    indexConversation:async()=>{
      if(change==='progress') view.partial='new output';
      if(change==='finished') view.busy=false;
    },
    disarmTurnWatchdog:async()=>{},abortAll:async()=>{aborted++},broadcast:()=>{},
  };
  await PiChatAgent.prototype.checkTurnProgress.call(agent as unknown as PiChatAgent);
  assert.equal(aborted,change==='unchanged'?1:0);
});
