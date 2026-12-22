import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDraftWriter } from './draft-sync';
import { renderScoutExtraObserversSnippet } from '../scout-extra-invariants';

test('fast edits, clears, and session switches never trigger a Scout storage write storm', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => { if (old) Object.defineProperty(globalThis,'localStorage',old); else Reflect.deleteProperty(globalThis,'localStorage'); });
  const data = new Map<string,string>();
  let writes = 0;
  let removes = 0;
  class FakeStorage {
    setItem(k:string,v:string) { writes++; data.set(k,v); }
    getItem(k:string) { return data.get(k) ?? null; }
    removeItem(k:string) { removes++; data.delete(k); }
  }
  let now = 0;
  const observe = new Function('Storage','performance', 'const storageWriteTimes=[];const storageWriteKeys=[];let maxStorageBurst=0,lastStorageBurstKey="",storageWriteTopKeys="";' + renderScoutExtraObserversSnippet().split('if (typeof requestAnimationFrame')[0] + ';return ()=>({peak:maxStorageBurst,top:storageWriteTopKeys})');
  const stats = observe(FakeStorage,{now:()=>now});
  const store = new FakeStorage();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:store});
  store.setItem('myax:scout-sent:build','[]');
  assert.equal(stats().peak,0);
  const local = localDraftWriter();
  writes = 0;
  removes = 0;
  for (let i=1;i<=30;i++) {
    local.queue('my-ax-draft:s1', JSON.stringify({ at: i, text: 'x'.repeat(i), attachments: [] }), false);
    t.mock.timers.tick(50); now+=50;
  }
  local.flush();
  assert.ok(writes <= 4, 'expected <= 4 writes for 1.5s of fast typing, got ' + writes);
  assert.ok(stats().peak <= 4, 'expected peak burst <= 4, got ' + stats().peak);
  // Repeated empty/null clears on non-existent keys produce zero removeItem calls.
  for (let i=0;i<25;i++) {
    local.queue('my-ax-draft:empty', null, false);
  }
  local.flush();
  assert.equal(removes, 0);
  // Rapid multi-key switching coalesces inside the 500ms window and flushes both cleanly.
  local.queue('a','last',false); local.queue('b','draft',false);
  assert.equal(data.get('a'), undefined);
  local.flush();
  assert.equal(data.get('a'),'last');
  assert.equal(data.get('b'),'draft');
  // Explicit immediate still works when called directly.
  local.queue('b','cleared',true);
  assert.equal(data.get('b'),'cleared');
  // Unchanged duplicate write is a no-op.
  const writesBeforeDup = writes;
  local.queue('b','cleared',true);
  assert.equal(writes, writesBeforeDup);
  // Sanity: raw unguarded writes still trip the Scout detector (>15 in 2s) and report top culprit key counts.
  for (let i=0;i<22;i++) store.setItem('raw',String(i));
  assert.ok(stats().peak >= 22);
  assert.match(stats().top, /rawx22/);
});
