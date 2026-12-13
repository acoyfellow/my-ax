import {test} from 'node:test';
import assert from 'node:assert/strict';
import {exchangeInput,intentDraft,intentInput} from './reply-intent';
const user = {id:1,kind:'pi.user',model:[{role:'user',content:'test it'}]};
const assistant = {id:2,kind:'pi.assistant',model:[{role:'assistant',stopReason:'stop',content:[{type:'thinking',text:'hidden'},{type:'text',text:'Validation pending.'}]}]};
test('only public text from a completed exchange reaches classification',()=>{
  assert.equal(exchangeInput([user,assistant])?.input.state,'User: test it Agent: Validation pending.');
  assert.equal(exchangeInput([user,{kind:'pi.reset'},assistant]),null);
  assert.equal(exchangeInput([user]),null);
});
test('skip sensitive, restricted and already solved prompts',()=>{
  for(const request of ['approve deploy','show token','no tests','https://example.org']) assert.equal(intentInput(request,'ok'),null);
  assert.equal(intentInput('fix layout','Tests not run.'),null);
});
test('only confident allowlisted labels turn into drafts',()=>{
  assert.equal(intentDraft('visual',0.9),'show me the screenshot');
  assert.equal(intentDraft('verify',0.7),'');
  assert.equal(intentDraft('unknown',1),'');
  assert.equal(intentDraft('verify',NaN),'');
});
