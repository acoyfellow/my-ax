import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanPrediction,predictionInput} from './predictive-reply';

test('only single question drafts, no confirmations, commands or credentials',()=>{
  for(const value of ['yes','go ahead','can you deploy it?', 'what is your password?', 'what changed?\nsend it', 'what is https://example.org?', 'can you delete it?', null]) assert.equal(cleanPrediction(value),'');
  assert.equal(cleanPrediction('what changed in the parser?'),'what changed in the parser?');
});
test('never include tools or hidden reasoning and stop at reset',()=>{
  const user={kind:'pi.user',model:[{role:'user',content:'what changed'}]};
  const answer={kind:'pi.assistant',id:3,model:[{role:'assistant',stopReason:'stop',content:[{type:'thinking',text:'hidden'},{type:'text',text:'new parser'}]}]};
  const input=predictionInput([user,{kind:'pi.tool',model:[{content:'hidden'}]},answer],false);
  assert.equal(input?.id,3);
  assert.ok(!JSON.stringify(input).includes('hidden'));
  assert.equal(predictionInput([user,{kind:'pi.reset'},answer],false),null);
  assert.equal(predictionInput([user,{kind:'pi.stopped'},answer],false),null);
});
test('dev chats with URLs, package names, and hashes sanitize instead of dropping predictions',()=>{
  const user={kind:'pi.user',model:[{role:'user',content:'check https://example.com and @cf/zai-org/glm-5.3'}]};
  const answer={kind:'pi.assistant',id:9,model:[{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Deployed commit b9542967fa61d925e9a9e2fd21907b3bba4dd893 to https://example.com with 0 errors.'}]}]};
  const input=predictionInput([user,answer],false);
  assert.equal(input?.id,9);
  const serialized=JSON.stringify(input);
  assert.ok(!serialized.includes('https://example.com'));
  assert.ok(!serialized.includes('b9542967fa61d925e9a9e2fd21907b3bba4dd893'));
  assert.equal(cleanPrediction('How does chat_policies run checks?'),'How does chat_policies run checks?');
  assert.equal(cleanPrediction('What does /api/sessions return?'),'What does /api/sessions return?');
});
