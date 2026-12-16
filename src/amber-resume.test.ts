import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {Schema} from 'effect';
import {DatabaseSync} from 'node:sqlite';
import {createDecision} from './routes/decisions';
function sqliteEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE runs (id TEXT PRIMARY KEY, owner_email TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL DEFAULT 'open', title TEXT, task_summary TEXT NOT NULL, bounds_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')), dismissed_at TEXT);
    CREATE TABLE run_events (run_id TEXT NOT NULL, event_id TEXT NOT NULL, owner_email TEXT NOT NULL, ts TEXT NOT NULL, actor_json TEXT NOT NULL, type TEXT NOT NULL, data_json TEXT NOT NULL, evidence_json TEXT, PRIMARY KEY (run_id, event_id));
  `);
  const prepare = (sql: string) => ({
    bind: (...params: unknown[]) => ({
      first: async () => db.prepare(sql).get(...(params as never[])) ?? null,
      all: async () => ({ results: db.prepare(sql).all(...(params as never[])) }),
      run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(params as never[])).changes) } }),
    }),
  });
  return {env:{DB:{prepare}} as never,db};
}

import {DurableScript,external,write,memoryStorage} from '@acoyfellow/amber';

test('Amber resumes a fresh host at the paused call without repeating a write',async()=>{
  const storage=memoryStorage();
  const wasm=new WebAssembly.Module(readFileSync(new URL(import.meta.resolve('@acoyfellow/amber/dq.wasm'))));
  const effects=new Map<string,string>();
  let calls=0;
  const open=()=>new DurableScript({storage,wasm,programId:'resume-proof',gate:()=>({allow:true}),tools:{
    ask_user:external(Schema.Struct({question:Schema.String}),{timeoutMs:60000}),
    write:write(Schema.Struct({value:Schema.String}),({value},{key})=>{calls++;effects.set(key,value);return value}),
  }});
  const first=await open().run('const prefix="saved:"; const choice=tool("ask_user",{question:"Which?"}); tool("write",{value:prefix+choice})');
  assert.equal(first._tag,'Waiting');
  assert.equal(effects.size,0);
  const {env,db}=sqliteEnv();
  const owner='owner@example.com';
  const issue=(id:string)=>createDecision(env,owner,'chat','Which?',['blue','red'],{script:{id,token:first.token}});
  const original=await issue('resume-proof');
  const other=await issue('second');
  assert.notEqual(original.id,other.id);
  assert.equal((await issue('resume-proof')).id,original.id);
  const row=db.prepare("SELECT bounds_json FROM runs WHERE owner_email=? AND id=? AND status='open'").get(owner,original.id);
  assert.ok(row);
  const decision={bounds:JSON.parse(String(row.bounds_json))};
  assert.equal(decision.bounds.script.id,'resume-proof');
  db.close();
  const second=await open().answer(decision.bounds.script.token,'blue');
  assert.equal(second._tag,'Finished');
  await assert.rejects(open().answer(first.token,'red'));
  assert.equal(calls,1);
  assert.deepEqual([...effects.values()],['saved:blue']);
  assert.match([...effects.keys()][0],/^resume-proof:/);
});
