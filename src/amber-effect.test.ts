import assert from 'node:assert/strict';
import {test} from 'node:test';
import {applyAmberWrite} from './amber-effect';

for(const outcome of ['saved','changed','unknown']) test('restart after interrupted write: '+outcome,async()=>{
  const records=new Map<string,unknown>();
  const store={get:(k:string)=>records.get(k),put:(k:string,v:unknown)=>records.set(k,v)} as unknown as DurableObjectStorage['kv'];
  let writes=0;
  const run=()=>applyAmberWrite(store,'program:1','file','blue',{
    async writeFile(){writes++;throw Error('lost acknowledgement')},
    async readFile(){if(outcome==='unknown')throw Error('offline');return outcome==='saved'?'blue':'red'}
  });
  await assert.rejects(run(),/lost acknowledgement/);
  if(outcome==='saved'){await run();await run()}
  else await assert.rejects(run());
  assert.equal(writes,1);
});
