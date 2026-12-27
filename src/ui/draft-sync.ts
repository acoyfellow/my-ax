export function draftSync() {
  let active: string | null = null;
  let pending: {text:string; at:number} | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous = '';
  let revision = 0;
  let epoch = 0;
  const path = (id:string) => `/api/sessions/${encodeURIComponent(id)}/composer-draft`;
  const unsent = new Map<string, {text:string; at:number; tries:number; timer?:ReturnType<typeof setTimeout>}>();
  const retryDelay = (tries:number) => Math.min(60_000, 1000 * 2 ** (tries-1)) * (0.75 + Math.random()/2);
  const refused = (status:number) => status>=400 && status<500 && status!==408 && status!==429;
  function send(id:string, draft:{text:string; at:number}) {
    clearTimeout(unsent.get(id)?.timer);
    const entry = {...draft, tries:0, timer:undefined as ReturnType<typeof setTimeout>|undefined};
    unsent.set(id, entry);
    const attempt = () => {
      entry.tries++;
      const body = JSON.stringify({text:entry.text, at:entry.at});
      void fetch(path(id), {method:'PUT',headers:{'content-type':'application/json'},body,keepalive:true}).then(r=>r.ok||refused(r.status),()=>false).then(done=>{
        if (unsent.get(id)!==entry) return;
        if (done) unsent.delete(id);
        else entry.timer=setTimeout(attempt,retryDelay(entry.tries));
      });
    };
    attempt();
  }
  function flush() {
    clearTimeout(timer);
    if (!pending || !active) return;
    const draft = pending;
    pending = undefined;
    send(active, draft);
  }
  function open(id:string|null, initial:string, at:number, restore:(text:string)=>void) {
    flush();
    active=id;
    previous=initial;
    revision=at;
    const token=++epoch;
    if (!id) return;
    const load = (tries:number) => {
      void fetch(path(id),{cache:'no-store'}).then(async r=>{
        if (r.ok) return ((await r.json()) as {result?:{text:string;at:number}} | null)?.result ?? null;
        if (refused(r.status)) return null;
        throw new Error(`draft ${r.status}`);
      }).then(remote=>{
        if (!remote || token!==epoch || revision!==at || typeof remote.text!=='string') return;
        if (remote.at<at) { send(id,{text:initial,at}); return; }
        if (remote.at===at) return;
        revision=remote.at;
        previous=remote.text;
        restore(previous);
      }).catch(()=>{
        if (tries<4 && token===epoch && revision===at) setTimeout(()=>{ if (token===epoch && revision===at) load(tries+1); },retryDelay(tries));
      });
    };
    load(1);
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

export function localDraftWriter(debounceMs = 500) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<string, string | null>();
  const lastWritten = new Map<string, string | null>();
  function writeOne(key: string, value: string | null) {
    if (lastWritten.has(key) && lastWritten.get(key) === value) return;
    try {
      if (value === null) {
        if (localStorage.getItem(key) !== null) localStorage.removeItem(key);
      } else if (localStorage.getItem(key) !== value) {
        localStorage.setItem(key, value);
      }
      lastWritten.set(key, value);
    } catch {}
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.size) return;
    const entries = [...pending.entries()];
    pending.clear();
    for (const [key, value] of entries) writeOne(key, value);
  }
  function queue(key: string, value: string | null, immediate: boolean) {
    if (lastWritten.has(key) && lastWritten.get(key) === value && !pending.has(key)) return;
    pending.set(key, value);
    if (immediate) flush();
    else timer ??= setTimeout(flush, debounceMs);
  }
  return { queue, flush };
}
