import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDraftWriter } from './draft-sync';
import { renderScoutExtraObserversSnippet } from '../scout-extra-invariants';

test('fast edits persist the latest draft without a Scout storm or cross-chat writes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => { if (old) Object.defineProperty(globalThis,'localStorage',old); else Reflect.deleteProperty(globalThis,'localStorage'); });
  const data = new Map<string,string>();
  let writes = 0;
  class FakeStorage {
    setItem(k:string,v:string) { writes++; data.set(k,v); }
    getItem(k:string) { return data.get(k) ?? null; }
    removeItem(k:string) { data.delete(k); }
  }
  let now = 0;
  const observe = new Function('Storage','performance', 'const storageWriteTimes=[];let maxStorageBurst=0,lastStorageBurstKey="";' + renderScoutExtraObserversSnippet().split('if (typeof requestAnimationFrame')[0] + ';return ()=>maxStorageBurst');
  const peak = observe(FakeStorage,{now:()=>now});
  const store = new FakeStorage();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:store});
  store.setItem('myax:scout-sent:build','[]');
  assert.equal(peak(),0);
  const local = localDraftWriter();
  writes = 0;
  for (let i=1;i<=22;i++) {
    local.queue('a',String(i),false);
    t.mock.timers.tick(85); now+=85;
  }
  local.flush();
  assert.equal(data.get('a'),'22');
  assert.equal(writes,5);
  assert.equal(peak(),5);
  local.queue('a','22',false); local.flush();
  assert.equal(writes,5);
  local.queue('a','last',false); local.queue('b','draft',false);
  assert.equal(data.get('a'),'last');
  local.queue('b','cleared',true); t.mock.timers.tick(500);
  assert.equal(data.get('b'),'cleared');
  for (let i=0;i<22;i++) store.setItem('raw',String(i));
  assert.ok(peak() >= 22);
});
