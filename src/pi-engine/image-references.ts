import {defineExtension, GenerationTask, hook} from '@earendil-works/pi-durable';
import {assertOwnedUploadKey, getUploadObject} from '../uploads';
import type {AccessIdentity} from '../auth';
import type {Env, Attachment} from '../types';
import {loadToolImages, pruneStaleToolResults} from './tool-images';

export function imageReferences(attachments: Attachment[], owner: AccessIdentity) {
  if (attachments.length > 32) throw Error('Send up to 32 images per message.');
  const useOriginals = attachments.every(a=>Number.isSafeInteger(a.bytes)&&a.bytes>0) && attachments.reduce((total,a)=>total+a.bytes,0)<=12*1024*1024;
  return attachments.map(a=>{
    assertOwnedUploadKey(owner,a.key);
    if (a.visionKey) assertOwnedUploadKey(owner,a.visionKey);
    return {type:'image' as const,data:'',mimeType:a.mime,uploadKey:a.key,visionKey:useOriginals ? a.key : a.visionKey ?? a.key};
  });
}

export function imageExtension(env: Env, owner:()=>AccessIdentity, encode:(bytes:Uint8Array)=>string) {
  return defineExtension({name:'myax.images',hooks:[hook(GenerationTask,{
    async beforeRequest({messages},_api,context) {
      const output = [...messages];
      let remaining = 12 * 1024 * 1024;
      let slots = 32;
      let newest = true;
      for(let i=messages.length-1;i>=0;i--){
        const message=messages[i];
        if(message.role!=='user'||!Array.isArray(message.content))continue;
        const content=[...message.content];
        let hasImages=false;
        for(const [index,part] of content.entries()){
          if(part.type!=='image'||part.data)continue;
          const ref=part as typeof part & {uploadKey?:string;visionKey?:string};
          if(!ref.uploadKey)continue;
          hasImages=true;
          if(context.abortSignal?.aborted) throw Error('Image load cancelled');
          assertOwnedUploadKey(owner(),ref.uploadKey);
          const object=slots>0 && remaining>0 ? await getUploadObject(env,owner(),ref.visionKey??ref.uploadKey) : null;
          if(!object || object.size>remaining){
            await object?.body.cancel();
            if(newest) throw Error(object?'Image batch exceeds 12 MiB after optimization. Send fewer images.':'An attached image is unavailable. Please reattach it.');
            content[index]={type:'text',text:'[Earlier image unavailable in this request]'};
            continue;
          }
          remaining-=object.size;
          slots--;
          content[index]={type:'image',mimeType:object.httpMetadata?.contentType??part.mimeType,data:encode(new Uint8Array(await object.arrayBuffer()))};
        }
        if(hasImages){output[i]={...message,content};newest=false;}
      }
      const withImages = await loadToolImages(output,{env,owner:owner(),encode,bytesLeft:remaining,imagesUsed:32-slots,signal:context.abortSignal});
      return {messages:pruneStaleToolResults(withImages)};
    }
  })]});
}
