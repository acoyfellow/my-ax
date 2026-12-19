import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BACKGROUND_CONTEXT as ctx} from '@earendil-works/chord/context';
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxText} from '@earendil-works/pi-ai';
import {createRegistry,Harness,MemoryStorage} from '@earendil-works/pi-durable';
import {imageExtension,imageReferences} from './image-references';
import type {AccessIdentity} from '../auth';
import type {Env} from '../types';
const owner={email:'test@localhost'} as AccessIdentity;
const images=Array.from({length:32},(_,i)=>({id:String(i),kind:'image' as const,key:'uploads/test@localhost/chat/'+crypto.randomUUID()+'.png',mime:'image/png',bytes:200000}));
test('reject foreign and oversized reference batches',()=>{
  assert.throws(()=>imageReferences([...images,images[0]],owner));
  assert.throws(()=>imageReferences([{...images[0],visionKey:'uploads/other/private.png'}],owner));
});
test('32 images reach inference in order without entering durable context',async()=>{
  const faux=fauxProvider();
  faux.setResponses([fauxAssistantMessage([fauxText('ok')])]);
  const models=createModels();
  const seen:string[]=[];
  models.setProvider({...faux.provider,streamSimple(model,context,options){
    for(const message of context.messages) if(message.role==='user' && Array.isArray(message.content)) for(const part of message.content) if(part.type==='image') seen.push(part.data);
    return faux.provider.streamSimple(model,context,options);
  }});
  const registry=createRegistry();
  const env={USER_UPLOADS:{get:async(key:string)=>({size:200000,arrayBuffer:async()=>new Uint8Array(200000).fill(images.findIndex(x=>x.key===key)).buffer})}} as unknown as Env;
  registry.install(imageExtension(env,()=>owner,bytes=>Buffer.from(bytes).toString('base64')));
  const harness=await Harness.open(new MemoryStorage(),{models,registry},ctx);
  const model=faux.getModel();
  try {
    const root=await harness.root(ctx,{agent:{model:{provider:model.provider,modelId:model.id}}});
    const turn=await root.submit({type:'input',content:[{type:'text',text:'describe'},...imageReferences(images,owner)]},ctx);
    await turn.wait(ctx);
    const stored=JSON.stringify((await root.context(ctx)).entries);
    assert.ok(stored.includes(images[0].key));
    assert.ok(stored.length<32000);
    assert.equal(seen.length,32);
    seen.forEach((data,index)=>assert.ok(Buffer.from(data,'base64').equals(Buffer.alloc(200000,index))));
    console.log('stored chars',stored.length,'provider chars',seen.reduce((sum,x)=>sum+x.length,0));
  } finally {await harness.close(ctx)}
});
