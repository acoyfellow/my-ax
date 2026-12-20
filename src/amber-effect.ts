export async function applyAmberWrite(store: Pick<DurableObjectStorage['kv'],'get'|'put'>, key:string, target:string, content:string, io:{writeFile:(path:string,text:string)=>Promise<unknown>; readFile:(path:string)=>Promise<unknown>}) {
  const state=store.get(key);
  if(state===true)return;
  if(state==='pending') {
    if(await io.readFile(target)!==content)throw Error('Write outcome unknown. Check the workspace before retrying.');
  } else {
    store.put(key,'pending');
    await io.writeFile(target,content);
  }
  store.put(key,true);
}
