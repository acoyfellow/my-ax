import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collide} from './idea-collider';
const row = {id:'a',name:'Cost tracking',status:'active',triage:'inbox',files:1,receipts:0,checkpoints:0,outcome:null};
const partner = {...row,id:'b',name:'Model routing'};
test('prefers saved evidence and yields one reversible experiment proposal',()=>{
  const saved = {...row,id:'c',triage:'saved'};
  const ideas = collide([row,partner,saved]);
  assert.equal(ideas.length,1);
  assert.equal(ideas[0].left.id,'c');
  assert.match(ideas[0].disproof,/Reject/);
  assert.deepEqual(ideas,collide([saved,partner,row]));
});
test('requires independent eligible sources with matching capabilities',()=>{
  for(const patch of [{status:'archived'},{outcome:'blocked'},{outcome:'error'},{triage:'dismissed'},{files:0},{id:'a'},{name:'directory'},{name:'UI rendering'}]) {
    assert.deepEqual(collide([row,{...partner,...patch}]),[]);
  }
});
