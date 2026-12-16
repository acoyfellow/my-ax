import { DurableScript, external, storageMethods, write, type Outcome } from '@acoyfellow/amber';
import { applyAmberWrite } from './amber-effect';
import { Schema, Option } from 'effect';
import type { ToolContext } from './types';
import { createDecision } from './routes/decisions';

const queues = new WeakMap<DurableObjectStorage, Map<string, Promise<void>>>();

function serialize(storage: DurableObjectStorage, id: string) {
  const queue = queues.get(storage) ?? new Map<string, Promise<void>>();
  queues.set(storage, queue);
  return async function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const pending = (queue.get(id) ?? Promise.resolve()).then(task);
    const tail = pending.then(() => {}, () => {});
    queue.set(id, tail);
    try { return await pending; }
    finally { if (queue.get(id) === tail) queue.delete(id); }
  };
}

export type ScriptAlarm = {setAlarm(at:number):Promise<void>;clearAlarm():Promise<void>};
export async function openScript(id:string, storage:DurableObjectStorage, alarms: ScriptAlarm, ctx: ToolContext, module?: WebAssembly.Module) {
  if (!/^as_[a-f0-9]{32}$/.test(id)) throw Error('Invalid script id');
  const owner=ctx.identity.email.toLowerCase();
  const enabled=async()=>{
    const row=await ctx.env.DB.prepare('SELECT amber FROM sessions WHERE owner_email=? AND id=?').bind(owner,ctx.sessionId).first<{amber:number}>();
    if(ctx.env.AMBER_ENABLED!=='1'||(ctx.env.AMBER_PROBE_SESSION && ctx.env.AMBER_PROBE_SESSION!==ctx.sessionId)||row?.amber!==1) throw Error('Amber disabled');
  };
  await enabled();
  const wasm=module ?? (await import('@acoyfellow/amber/dq.wasm')).default;
  const prefix='script:'+id+':';
  const engine=new DurableScript({programId:id,wasm,storage:{...storageMethods(storage,prefix),...alarms},
    gate:async plan=>{
      await enabled();
      const {path,content}=plan.args as {path:string;content:string};
      if(plan.tool!=='write'||!/^[a-zA-Z0-9_-]{1,60}\.txt$/.test(path)||content.length>4096)return {deny:'Only small text files are supported'};
      return {hold:'Write '+path+' ('+content.length+' characters)'};
    },
    tools:{
      ask_user:external(Schema.Struct({question:Schema.String,options:Schema.Array(Schema.String)}),{timeoutMs:86400000}),
      write:write(Schema.Struct({path:Schema.String,content:Schema.String}),async({path,content},{key})=>{
        await enabled();
        const receipt=prefix+'effect:'+key;
        const target='amber-'+id+'-'+path;
        await applyAmberWrite(storage.kv,receipt,target,content,ctx);
        return {path:target,key};
      }),
    },
  });
  async function settle(result:Outcome){
    if(result._tag!=='Waiting') return {id,...result};
    const args=result.args as {question:string;options:string[];path:string;content:string};
    const hold=result.kind==='hold';
    const question=hold?'Write amber-'+id+'-'+args.path+'? Contents: '+args.content:args.question;
    const options=hold?['Approve write','Reject']:args.options;
    if(!question.trim()||options.length<2||options.length>6||options.some(v=>!v.trim()||v.length>100)) throw Error('Invalid decision');
    const decision=await createDecision(ctx.env,owner,ctx.sessionId,question,options,{script:{id,token:result.token}});
    return {id,state:'waiting',decisionId:decision.id};
  }
  const exclusive = serialize(storage,id);
  return {
    run:(source:string)=>exclusive(async()=>settle(await engine.run(source))),
    inspect:()=>exclusive(async()=>Option.getOrNull(await engine.inspect())),
    recover:()=>exclusive(async()=>settle(await engine.recover())),
    answer:(token:string,choice:string)=>exclusive(async()=>{
      const pending=Option.getOrNull(await engine.inspect())?.pending;
      return settle(await engine.answer(token,pending?.kind==='hold'?choice==='Approve write':choice));
    }),
  };
}
