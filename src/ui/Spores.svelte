<script lang="ts">
  import { onMount } from 'svelte';
  import { collide } from '../idea-collider';
  import { comparisonApp } from '../comparison-app';
  let calculators = $state<Record<string,string>>({});
  async function createCalculator(idea: ReturnType<typeof collide>[number]) {
    if (busy || calculators[idea.metric]) return;
    busy = true;
    try {
      if (!await confirmDialog({title:'Create private calculator?',body:idea.metric + '. Save a static Personal App. No experiment, model call or job. No chat text copied.',confirmLabel:'Create calculator'})) return;
      const app = comparisonApp(idea);
      const response = await fetch('/api/personal-apps',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(app)});
      if (!response.ok || (await response.json()).result?.app?.slug !== app.slug) throw Error();
      calculators[idea.metric] = app.slug;
    } catch {notice='Creation not confirmed. Check Personal Apps before retrying.'}
    finally {busy=false}
  }
  import { confirmDialog } from './alert-store.svelte';
  type State = 'saved'|'dismissed'|'inbox';
  type Row = {triage:State; id:string; name:string; status:string; files:number; checkpoints:number; receipts:number; outcome:string|null};
  const views = ['For you','Germinating','Proven','Archived'] as const;
  let view = $state<typeof views[number]>('For you');
  let rows = $state<Row[]>([]);
  let notice = $state('Loading Spores…');
  let busy = $state(false);
  let verified = $state<Record<string,string>>({});
  let missions = $state<Record<string,string>>({});
  async function mark(row:Row, state:State) {
    if (busy) return;
    busy=true;
    notice='';
    try {
      const response=await fetch('/api/spores/'+encodeURIComponent(row.id),{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({state})});
      if(!response.ok || (await response.json()).result?.state!==state) throw Error();
      row.triage=state;
    } catch {notice='Could not update this Spore. Try again.'}
    finally {busy=false}
  }
  async function promote(row:Row) {
    if(busy || missions[row.id]) return;
    busy=true;
    const scope='Spore session '+row.id;
    try {
      if(!await confirmDialog({title:'Promote to Mission?',body:scope+' — '+(row.name||row.id)+'. Create a draft only. No execution now ($0). Proposed budget: $1, one tick. Review and start separately.',confirmLabel:'Create draft'})) return;
      const response=await fetch('/api/missions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Explore '+(row.name||row.id),scope:[scope],parentSessionId:row.id,budgetUsd:1,maxTicks:1})});
      const mission=(await response.json()).result?.mission;
      if(!response.ok || mission?.status!=='draft' || !mission.id) throw Error();
      missions[row.id]=mission.id;
    } catch {notice='Could not confirm creation. Check Missions before retrying.'}
    finally {busy=false}
  }
  onMount(() => { void load(); });
  async function load() {
    try {
      const response=await fetch('/api/spores',{cache:'no-store'});
      if(!response.ok) throw Error();
      const data=await response.json();
      if(!Array.isArray(data.result)) throw Error();
      rows=data.result;
      notice='';
    } catch {notice='Could not load Spore activity.'}
  }
  function archived(row:Row) {return row.status==='archived' || row.triage==='dismissed'}
  const visible=$derived(rows.filter(row=>{
    if(view==='Archived') return archived(row);
    if(archived(row)) return false;
    if(view==='Germinating') return row.triage==='saved';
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
  <p class="my-2 text-fg-mut" role="status">{notice || (view==='Proven' ? 'Receipt integrity checked this visit, not proof of success.' : view==='Germinating' ? 'Saved to your account. No jobs started.' : 'Recent Spore sessions · up to 100')}</p>
  {#if view === 'For you' && rows.length}
    <details class="mb-2 rounded-xl border border-line p-3">
      <summary class="cursor-pointer py-3">Idea Collider</summary>
      <p class="text-fg-mut">Suggestions based on session titles and activity. No experiments run.</p>
      {#each collide(rows) as idea}
        <article class="mt-3">
          <strong>{idea.hypothesis}</strong>
          <p>{idea.disproof}</p>
          {#if calculators[idea.metric]}
            <a href={'/p/'+calculators[idea.metric]+'/live/'} target="_blank" rel="noopener noreferrer">Open calculator</a>
          {:else}
            <button disabled={busy} onclick={()=>createCalculator(idea)}>Create calculator</button>
          {/if}
          {#each [idea.left,idea.right] as source}
            <a href={'/?session='+encodeURIComponent(source.id)}>{source.name}</a>
          {/each}
        </article>
      {:else}
        <p>No complementary sessions found.</p>
      {/each}
    </details>
  {/if}
  {#each visible as row (row.id)}
    <article class="mb-2 rounded-xl border border-line p-3">
      <strong>{row.name || row.id}</strong>
      <p>Spore · {row.outcome==='error'||row.outcome==='blocked' ? 'Needs review: '+row.outcome : row.checkpoints ? 'Checkpoint to revisit' : 'Workspace activity'}</p>
      <p class="text-fg-mut">Files: {row.files} · Checkpoints: {row.checkpoints} · Receipts: {row.receipts}</p>
      <div class="flex flex-wrap gap-1">
        <a href={'/?session='+encodeURIComponent(row.id)}>Explore chat</a>
        {#if row.status!=='archived'}
          {#if archived(row)}
            <button disabled={busy} onclick={()=>mark(row,'inbox')}>Restore</button>
          {:else}
            <button disabled={busy} onclick={()=>mark(row,row.triage==='saved'?'inbox':'saved')}>{row.triage==='saved'?'Unsave':'Save'}</button>
            <button disabled={busy} onclick={()=>mark(row,'dismissed')}>Dismiss</button>
          {/if}
        {/if}
        {#if row.receipts>0 && row.receipts<=200}
          <button disabled={verified[row.id]==='Checking…'} onclick={()=>verify(row)}>Verify chain</button>
        {/if}
        {#if !archived(row)}
          <button disabled={busy || !!missions[row.id]} onclick={()=>promote(row)}>Promote to Mission</button>
          <button disabled>Run experiment</button>
        {/if}
      </div>
      {#if missions[row.id]}<p role="status">Draft {missions[row.id]} created. Not started.</p>{/if}
      {#if !archived(row)}<p class="text-fg-mut">Experiments unavailable: no isolated, budget-enforced Spore runner connected.</p>{/if}
      <span role="status">{verified[row.id] || ''}</span>
    </article>
  {:else}
    {#if !notice}<p>No matching Spores.</p>{/if}
  {/each}
</section>
<style>
  article {overflow-wrap:anywhere; min-width:0}
  button:disabled {opacity:.65;text-decoration:none;cursor:not-allowed}
  button:focus-visible,a:focus-visible {outline:2px solid currentColor}
  button,a {display:inline-flex;align-items:center;min-height:36px;padding:0 6px;border-radius:8px;text-decoration:underline}
  button[aria-pressed=true] {background:var(--fg);color:var(--bg);text-decoration:none}
  @media(pointer:coarse){button,a{min-height:44px}}
</style>
