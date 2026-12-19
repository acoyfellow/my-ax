import {test} from "node:test"; import assert from "node:assert/strict";
import {admitVoice} from './voice-admission';
test('lost post-commit receipt replays same final; repeated words are new turns',async()=>{
 const store=new Map<string,string>(), requests:string[]=[];
 const stub={submit:async(text:string,id:string)=>{
   requests.push(id);
   if(store.has(id)) {
     assert.equal(store.get(id),text);
     return {operationId:id,accepted:false};
   }
   store.set(id,text);
   throw Error('lost reply');
 }};
 const [a,b]=await Promise.all([1,2].map(()=>admitVoice(stub,async()=>stub,'yes')));
 assert.equal(store.size,2); assert.equal(requests.length,4);
 assert.notEqual(a!.operationId,b!.operationId);
});
test('reject mismatched receipts and first-attempt collisions',async()=>{
 for(const accepted of [true,false]) {
  const stub={submit:async(_:string,id:string)=>({operationId:accepted?'wrong':id,accepted})};
  await assert.rejects(admitVoice(stub,async()=>stub,'yes'),/not confirmed/);
 }
});
