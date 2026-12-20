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

import {openScript} from './amber-script';
import type {ToolContext} from './types';

test('production host survives replacement before both user choice and write approval',async()=>{
  const {env,db}=sqliteEnv();
  db.exec("CREATE TABLE sessions(id TEXT,owner_email TEXT,amber INTEGER); INSERT INTO sessions VALUES ('chat','owner@example.com',1)");
  const kv=new Map<string,unknown>();
  const storage={transactionSync:(f:()=>void)=>f(),kv:{get:(k:string)=>structuredClone(kv.get(k)),put:(k:string,v:unknown)=>kv.set(k,structuredClone(v)),delete:(k:string)=>kv.delete(k),list:({prefix}:{prefix:string})=>[...kv].filter(([k])=>k.startsWith(prefix))}} as unknown as DurableObjectStorage;
  const writes:string[]=[];
  const ctx={env:Object.assign(env,{AMBER_ENABLED:'1'}),identity:{email:'owner@example.com'},sessionId:'chat',writeFile:async(path:string,value:string)=>writes.push(path+'='+value)} as unknown as ToolContext;
  const id='as_'+crypto.randomUUID().replaceAll('-','');
  const wasm=new WebAssembly.Module(readFileSync(new URL(import.meta.resolve('@acoyfellow/amber/dq.wasm'))));
  const open=()=>openScript(id,storage,{setAlarm:async()=>{},clearAlarm:async()=>{}},ctx,wasm);
  const link=()=>JSON.parse(String(db.prepare('SELECT bounds_json FROM runs ORDER BY rowid DESC LIMIT 1').get()?.bounds_json)).script;
  await (await open()).run('const a=tool("ask_user",{question:"Color?",options:["red","blue"]}); tool("write",{path:"color.txt",content:a})');
  const first=link();
  assert.equal(first.id,id);
  await (await open()).answer(first.token,'blue');
  const held=link();
  assert.notEqual(held.token,first.token);
  assert.deepEqual(writes,[]);
  const contenders=await Promise.all([open(),open()]);
  const results=await Promise.allSettled(contenders.map(host=>host.answer(held.token,'Approve write')));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(async()=> (await open()).answer(held.token,'Approve write'));
  assert.deepEqual(writes,['amber-'+id+'-color.txt=blue']);
  db.exec('UPDATE sessions SET amber=0');
  await assert.rejects(open(),/disabled/);
  db.close();
});
