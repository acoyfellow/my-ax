export function draftSync() {
  let active: string | null = null;
  let pending: {text:string; at:number} | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous = '';
  let revision = 0;
  let epoch = 0;
  const path = (id:string) => `/api/sessions/${encodeURIComponent(id)}/composer-draft`;
  function flush() {
    clearTimeout(timer);
    if (!pending || !active) return;
    const body = JSON.stringify(pending);
    pending = undefined;
    void fetch(path(active), {method:'PUT',headers:{'content-type':'application/json'},body,keepalive:true}).catch(()=>undefined);
  }
  function open(id:string|null, initial:string, at:number, restore:(text:string)=>void) {
    flush();
    active=id;
    previous=initial;
    revision=at;
    const token=++epoch;
    if (!id) return;
    void fetch(path(id),{cache:'no-store'}).then(r=>r.ok?r.json():null).then(body=>{
      const remote=(body as {result?:{text:string;at:number}} | null)?.result;
      if (!remote || token!==epoch || revision!==at || remote.at<=revision || typeof remote.text!=='string') return;
      revision=remote.at;
      previous=remote.text;
      restore(previous);
    }).catch(()=>undefined);
  }
  function update(id:string|null,text:string) {
    if (active!==id || text===previous) return revision;
    previous=text;
    revision=Math.max(Date.now(),revision+1);
    pending={text,at:revision};
    clearTimeout(timer);
    if (text) timer=setTimeout(flush,400);
    else flush();
    return revision;
  }
  return {open,update,flush};
}

export function localDraftWriter() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: { key: string; value: string | null } | undefined;
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    const { key, value } = pending;
    pending = undefined;
    try {
      if (value === null) localStorage.removeItem(key);
      else if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
    } catch {}
  }
  function queue(key: string, value: string | null, immediate: boolean) {
    if (pending && pending.key !== key) flush();
    pending = { key, value };
    if (immediate) flush();
    else timer ??= setTimeout(flush, 350);
  }
  return { queue, flush };
}
