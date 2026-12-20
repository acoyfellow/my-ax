<script lang="ts">
  import { confirmDialog, promptDialog } from "./alert-store.svelte";
  import { untrack } from "svelte";
  type Skill = { id: string; name: string; description: string; instructions: string; allowedTools: string[]; updatedAt: string };

  type Draft = { id: string | null; name: string; description: string; instructions: string; allowedTools: string };

  type Props = { request: { mode: "new" | "save" | "list"; sessionId: string | null; nonce: number }; active?: boolean };

  let { request, active = true }: Props = $props();
  let loadedOnce = false;

  let skills = $state<Skill[]>([]);
  let enabled = $state(true);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let draft = $state<Draft | null>(null);
  let saving = $state(false);
  let handledNonce = 0;

  const emptyDraft = (): Draft => ({ id: null, name: "", description: "", instructions: "", allowedTools: "" });

  async function call(path: string, init?: RequestInit) {
    const response = await fetch(path, { credentials: "include", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
    return body.result;
  }

  async function load() {
    loading = true;
    error = null;
    try {
      const [list, commands] = await Promise.all([call("/api/skills"), call("/api/commands?limit=1&connectors=0")]);
      skills = list.skills;
      enabled = commands.enabled !== false;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      loading = false;
    }
  }

  async function startSave(sessionId: string | null) {
    if (!sessionId) { error = "Open a conversation first, then use /skill-save"; draft = emptyDraft(); return; }
    try {
      const result = await call(`/api/skills/from-session/${encodeURIComponent(sessionId)}`, { method: "POST", body: "{}" });
      draft = { id: null, name: result.draft.name, description: result.draft.description, instructions: result.draft.instructions, allowedTools: "" };
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      draft = emptyDraft();
    }
  }

  $effect(() => {
    if (request.nonce === handledNonce) return;
    handledNonce = request.nonce;
    const { mode, sessionId } = request;
    untrack(() => {
      if (mode === "new") draft = emptyDraft();
      if (mode === "save") void startSave(sessionId);
    });
  });

  $effect(() => {
    if (!active || loadedOnce) return;
    loadedOnce = true;
    untrack(() => { void load(); });
  });

  async function save() {
    if (!draft) return;
    saving = true;
    error = null;
    const payload = { name: draft.name, description: draft.description, instructions: draft.instructions, allowedTools: draft.allowedTools.split(",").map((tool) => tool.trim()).filter(Boolean) };
    try {
      await call(draft.id ? `/api/skills/${encodeURIComponent(draft.id)}` : "/api/skills", { method: draft.id ? "PATCH" : "POST", body: JSON.stringify(payload) });
      draft = null;
      await load();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      saving = false;
    }
  }

  async function remove(skill: Skill) {
    if (!(await confirmDialog({ title: `Delete /${skill.name}?`, confirmLabel: "Delete", tone: "danger" }))) return;
    try { await call(`/api/skills/${encodeURIComponent(skill.id)}`, { method: "DELETE" }); await load(); } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }

  async function importMarkdown(event: Event) {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    try { await call("/api/skills", { method: "POST", body: JSON.stringify({ markdown: await file.text() }) }); await load(); } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }

  async function toggleEnabled() {
    try { enabled = (await call("/api/commands/settings", { method: "POST", body: JSON.stringify({ enabled: !enabled }) })).enabled; } catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
  }
</script>

<section class="rounded-xl border border-line bg-bg px-4 py-3.5" data-testid="skills-panel">
  <div class="flex items-center justify-between gap-3">
    <div class="min-w-0">
      <span class="block text-[13.5px] font-medium text-fg">Slash commands</span>
      <p class="mt-0.5 text-xs text-fg-mut"><code>/</code> for commands and tools. <code>@</code> to tag.</p>
    </div>
    <label class="inline-flex min-h-[36px] cursor-pointer items-center gap-2.5 text-xs text-fg-mut">
      <span class="hidden sm:inline">Show / and @ menu</span>
      <input type="checkbox" role="switch" class="skills-switch" checked={enabled} onchange={toggleEnabled} data-testid="commands-enabled" aria-label="Show the / and @ menu in the composer" />
    </label>
  </div>
</section>

<section class="rounded-xl border border-line bg-bg px-4 py-3.5">
  <div class="flex items-center justify-between gap-2 mb-2">
    <span class="block text-[13.5px] font-medium text-fg">Skills</span>
    <div class="flex items-center gap-2">
      <label class="inline-flex min-h-[32px] items-center rounded-lg border border-line bg-bg-alt px-2.5 text-xs font-medium text-fg-mut hover:text-fg hover:bg-surface-2 cursor-pointer">Import .md<input type="file" accept=".md,text/markdown" class="hidden" onchange={importMarkdown} /></label>
      <button type="button" class="inline-flex min-h-[32px] items-center rounded-lg border border-line bg-bg-alt px-3 text-xs font-medium text-fg hover:border-brand/60 hover:bg-surface-2" onclick={() => (draft = emptyDraft())} data-testid="skill-new">New skill</button>
    </div>
  </div>
  <p class="mb-3 text-xs text-fg-mut">Saved instructions. Call with <code>/name</code>.</p>
  {#if error}<p class="mb-2 text-xs text-bad" role="alert">{error}</p>{/if}
  {#if draft}
    <form class="mb-3 space-y-2 rounded-md border border-line p-3" onsubmit={(event) => { event.preventDefault(); void save(); }} data-testid="skill-form">
      <input class="w-full rounded border border-line bg-bg px-2 py-1 text-sm" placeholder="name (becomes /name)" bind:value={draft.name} aria-label="Skill name" />
      <input class="w-full rounded border border-line bg-bg px-2 py-1 text-sm" placeholder="one-line description" bind:value={draft.description} aria-label="Skill description" />
      <textarea class="w-full min-h-40 rounded border border-line bg-bg px-2 py-1 font-mono text-xs" placeholder="Instructions, in markdown" bind:value={draft.instructions} aria-label="Skill instructions"></textarea>
      <input class="w-full rounded border border-line bg-bg px-2 py-1 text-xs" placeholder="tools this skill expects, comma separated (optional)" bind:value={draft.allowedTools} aria-label="Skill tools" />
      <div class="flex gap-2 justify-end">
        <button type="button" class="text-xs px-2 py-1" onclick={() => (draft = null)}>Cancel</button>
        <button type="submit" class="text-xs font-medium rounded-[7px] bg-fg text-bg px-3 h-8 hover:opacity-90 disabled:opacity-50" disabled={saving}>{saving ? "Saving…" : "Save skill"}</button>
      </div>
    </form>
  {/if}
  {#if loading}
    <p class="text-xs text-fg-mut">Loading…</p>
  {:else if skills.length === 0}
    <p class="text-xs text-fg-mut italic">None yet. Try <code>/skill-save</code>.</p>
  {:else}
    <ul class="divide-y divide-line/60">
      {#each skills as skill (skill.id)}
        <li class="flex items-center gap-3 py-2 text-xs" data-testid="skill-row">
          <code class="font-semibold">/{skill.name}</code>
          <span class="flex-1 truncate text-fg-mut">{skill.description}</span>
          <a class="text-fg-mut hover:text-fg" href={`/api/skills/${encodeURIComponent(skill.id)}?format=md`}>Export</a>
          <button type="button" class="text-fg-mut hover:text-fg" onclick={() => (draft = { id: skill.id, name: skill.name, description: skill.description, instructions: skill.instructions, allowedTools: skill.allowedTools.join(", ") })}>Edit</button>
          <button type="button" class="text-fg-mut hover:text-bad" onclick={() => remove(skill)} aria-label={`Delete /${skill.name}`}>Delete</button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .skills-switch {
    position: relative;
    flex: none;
    width: 38px;
    height: 24px;
    margin: 0;
    border: 1px solid color-mix(in srgb, var(--line) 90%, transparent);
    border-radius: 999px;
    background: var(--surface-2);
    appearance: none;
    -webkit-appearance: none;
    cursor: pointer;
    transition: background 150ms ease, border-color 150ms ease;
  }

  .skills-switch::after {
    content: "";
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 999px;
    background: #ffffff;
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.25);
    transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .skills-switch:checked {
    background: var(--brand);
    border-color: var(--brand);
  }

  .skills-switch:checked::after { transform: translateX(14px); }

  .skills-switch:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--brand) 75%, transparent);
    outline-offset: 2px;
  }
</style>
