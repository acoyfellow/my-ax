<script lang="ts">
  import { onMount } from 'svelte';
  type Row = {id:string; name:string; status:string; files:number; checkpoints:number; receipts:number; outcome:string|null};
  const views = ['For you','Germinating','Proven','Archived'] as const;
  let view = $state<typeof views[number]>('For you');
  let rows = $state<Row[]>([]);
  let notice = $state('Loading Spores…');
  let marks = $state<Record<string,string>>({});
  let verified = $state<Record<string,string>>({});
  function mark(id:string, value:string) {
    marks[id]=value;
    try {localStorage.setItem('spore-view:'+id,value)} catch {notice='Changes will last only in this view.'}
  }
  onMount(() => { void load(); });
  async function load() {
    try {
      const response=await fetch('/api/spores',{cache:'no-store'});
      if(!response.ok) throw Error();
      const data=await response.json();
      if(!Array.isArray(data.result)) throw Error();
      rows=data.result;
      for(const row of rows) {
        try {marks[row.id]=localStorage.getItem('spore-view:'+row.id) || ''} catch {}
      }
      notice='';
    } catch {notice='Could not load Spore activity.'}
  }
  function archived(row:Row) {return row.status==='archived' || marks[row.id]==='dismissed'}
  const visible=$derived(rows.filter(row=>{
    if(view==='Archived') return archived(row);
    if(archived(row)) return false;
    if(view==='Germinating') return marks[row.id]==='saved';
    if(view==='Proven') return verified[row.id]==='Chain verified';
    return true;
  }));
  async function verify(row:Row) {
    verified[row.id]='Checking…';
    try {
      const response=await fetch('/api/sessions/'+encodeURIComponent(row.id)+'/spore/receipts',{cache:'no-store'});
      if(!response.ok) throw Error();
      const {verification}= (await response.json()).result;
      verified[row.id]=verification.valid && verification.count===row.receipts && row.receipts>0 ? 'Chain verified' : 'Incomplete or invalid chain';
    } catch {verified[row.id]='Verification unavailable'}
  }
</script>
<section class="px-3 py-2 text-xs text-fg" aria-label="Spore discovery">
  <div class="flex flex-wrap gap-1">
    {#each views as label}
      <button type="button" aria-pressed={view===label} onclick={()=>view=label}>{label}</button>
    {/each}
  </div>
  <p class="my-2 text-fg-mut" role="status">{notice || (view==='Proven' ? 'Receipt integrity checked this visit, not proof of success.' : view==='Germinating' ? 'Saved on this device. No jobs started.' : 'Recent Spore sessions · up to 100')}</p>
  {#each visible as row (row.id)}
    <article class="mb-2 rounded-xl border border-line p-3">
      <strong>{row.name || row.id}</strong>
      <p>Spore · {row.outcome==='error'||row.outcome==='blocked' ? 'Needs review: '+row.outcome : row.checkpoints ? 'Checkpoint to revisit' : 'Workspace activity'}</p>
      <p class="text-fg-mut">Files: {row.files} · Checkpoints: {row.checkpoints} · Receipts: {row.receipts}</p>
      <div class="flex flex-wrap gap-1">
        <a href={'/?session='+encodeURIComponent(row.id)}>Explore chat</a>
        {#if row.status!=='archived'}
          {#if archived(row)}
            <button onclick={()=>mark(row.id,'')}>Restore</button>
          {:else}
            <button onclick={()=>mark(row.id,marks[row.id]==='saved'?'':'saved')}>{marks[row.id]==='saved'?'Unsave':'Save'}</button>
            <button onclick={()=>mark(row.id,'dismissed')}>Dismiss</button>
          {/if}
        {/if}
        {#if row.receipts>0 && row.receipts<=200}
          <button disabled={verified[row.id]==='Checking…'} onclick={()=>verify(row)}>Verify chain</button>
        {/if}
      </div>
      <span role="status">{verified[row.id] || ''}</span>
    </article>
  {:else}
    {#if !notice}<p>No matching Spores.</p>{/if}
  {/each}
</section>
<style>
  article {overflow-wrap:anywhere}
  button,a {display:inline-flex;align-items:center;min-height:36px;padding:0 6px;border-radius:8px;text-decoration:underline}
  button[aria-pressed=true] {background:var(--fg);color:var(--bg);text-decoration:none}
  @media(pointer:coarse){button,a{min-height:44px}}
</style>
