<script lang="ts">
  import { answerTones } from "../answer-tone";
  import { onMount } from "svelte";
  import { canDismiss, dismissDecisionOnServer, viewAfterAnswer, viewAfterDismiss, viewFromState, type DecisionView } from "./decision-widget";

  type DecisionAttachment = {
    key: string;
    name: string;
    contentType: string;
    size?: number;
    url?: string;
  };

  let { decisionId, options: initialOptions }: { decisionId: string; options: string[] } = $props();
  let view = $state<DecisionView>({ phase: "loading" });
  let note = $state("");
  let attachments = $state<DecisionAttachment[]>([]);
  let uploading = $state(0);
  let uploadError = $state<string | null>(null);
  let fileInputEl = $state<HTMLInputElement | null>(null);

  async function uploadDecisionFiles(files: File[]) {
    if (!files.length) return;
    uploadError = null;
    uploading += files.length;
    try {
      for (const file of files) {
        try {
          const formData = new FormData();
          formData.set("file", file);
          formData.set("sessionId", `decision-${decisionId}`);
          const res = await fetch("/api/uploads", {
            method: "POST",
            credentials: "include",
            body: formData,
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || !body?.result?.key) {
            uploadError = body?.error?.message || `Could not upload ${file.name || "file"}.`;
            continue;
          }
          const uploaded = body.result as { key: string; contentType?: string; size?: number; url?: string };
          attachments = [
            ...attachments,
            {
              key: uploaded.key,
              name: file.name || uploaded.key.split("/").pop() || "attachment",
              contentType: uploaded.contentType || file.type || "application/octet-stream",
              size: uploaded.size ?? file.size,
              url: uploaded.url,
            },
          ];
        } finally {
          uploading = Math.max(0, uploading - 1);
        }
      }
    } catch (err) {
      uploadError = err instanceof Error ? err.message : "Upload failed.";
    }
  }

  function onDecisionPaste(event: ClipboardEvent) {
    if (view.phase !== "open" && view.phase !== "error") return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    void uploadDecisionFiles(files);
  }

  function onDecisionFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) void uploadDecisionFiles(files);
  }

  function removeAttachment(key: string) {
    attachments = attachments.filter((item) => item.key !== key);
  }

  async function load() {
    try {
      const response = await fetch(`/api/decisions/${encodeURIComponent(decisionId)}/state`, { credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.result) throw new Error(body?.error?.message || "Could not load this decision.");
      view = viewFromState(body.result);
    } catch (error) {
      view = { phase: "error", message: error instanceof Error ? error.message : "Could not load this decision.", question: null, options: initialOptions };
    }
  }

  async function choose(choice: string) {
    if ((view.phase !== "open" && view.phase !== "error") || uploading > 0) return;
    const question = view.question ?? "";
    const options = view.options;
    const trimmedNote = note.trim();
    const attached = attachments.map(({ key, name, contentType, size }) => ({ key, name, contentType, ...(size !== undefined ? { size } : {}) }));
    // Optimistic frame-0 hide & feedback: banner clears the instant you tap
    // (matching the outgoing message speed instead of lagging behind the POST).
    view = { phase: "sending", question, options, choice };
    window.dispatchEvent(new CustomEvent("my-ax:decision-answered", { detail: { decisionId, optimistic: true } }));
    try {
      const response = await fetch(`/api/decisions/${encodeURIComponent(decisionId)}/respond`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          choice,
          ...(trimmedNote ? { note: trimmedNote } : {}),
          ...(attached.length > 0 ? { attachments: attached } : {}),
        }),
      });
      const body = await response.json().catch(() => null);
      view = viewAfterAnswer({ phase: "open", question, options }, choice, response.status, body?.error?.message ?? null);
      if (view.phase === "answered") {
        window.dispatchEvent(new CustomEvent("my-ax:decision-answered", { detail: { decisionId } }));
      } else if (response.status === 409) {
        await load();
      } else {
        window.dispatchEvent(new CustomEvent("my-ax:decision-reopen", { detail: { decisionId } }));
      }
    } catch {
      view = viewAfterAnswer({ phase: "open", question, options }, choice, 0, null);
      window.dispatchEvent(new CustomEvent("my-ax:decision-reopen", { detail: { decisionId } }));
    }
  }

  async function dismiss() {
    if (!canDismiss(view)) return;
    const before = view;
    view = { phase: "dismissed" };
    window.dispatchEvent(new CustomEvent("my-ax:decision-answered", { detail: { decisionId, optimistic: true } }));
    try {
      const next = viewAfterDismiss(before, await dismissDecisionOnServer(decisionId, fetch));
      view = next;
      if (next.phase === "dismissed") {
        window.dispatchEvent(new CustomEvent("my-ax:decision-answered", { detail: { decisionId } }));
      } else {
        window.dispatchEvent(new CustomEvent("my-ax:decision-reopen", { detail: { decisionId } }));
        await load();
      }
    } catch {
      view = before;
      window.dispatchEvent(new CustomEvent("my-ax:decision-reopen", { detail: { decisionId } }));
    }
  }

  function when(iso: string | null): string {
    if (!iso) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
  }

  onMount(() => {
    void load();
    const onFocus = (event: Event) => {
      if ((event as CustomEvent<{ decisionId?: string }>).detail?.decisionId === decisionId) void load();
    };
    const onAnswered = (event: Event) => {
      const detail = (event as CustomEvent<{ decisionId?: string; choice?: string; optimistic?: boolean }>).detail;
      if (detail?.decisionId !== decisionId) return;
      if (detail.choice && (view.phase === "open" || view.phase === "error" || view.phase === "sending")) {
        view = detail.optimistic
          ? { phase: "sending", question: view.question, options: view.options, choice: detail.choice }
          : { phase: "answered", question: view.question, choice: detail.choice, answeredAt: new Date().toISOString() };
      } else if (!detail.optimistic) {
        void load();
      }
    };
    window.addEventListener("my-ax:decision-focus", onFocus);
    window.addEventListener("my-ax:decision-answered", onAnswered);
    return () => {
      window.removeEventListener("my-ax:decision-focus", onFocus);
      window.removeEventListener("my-ax:decision-answered", onAnswered);
    };
  });
</script>

<section class="decision" data-decision-id={decisionId} data-decision-phase={view.phase} aria-live="polite" onpaste={onDecisionPaste}>
  {#if view.phase === "loading"}
    <p class="decision__note">Loading decision…</p>
  {:else}
    {#if "question" in view && view.question}
      <div class="decision__head">
        <p class="decision__question">{view.question}</p>
        {#if canDismiss(view)}
          <button type="button" class="decision__dismiss" aria-label="Dismiss question" title="Dismiss" data-decision-dismiss onclick={dismiss}>×</button>
        {/if}
      </div>
    {/if}
    {#if view.phase === "open" || view.phase === "sending" || view.phase === "error"}
      <div class="decision__options" role="group" aria-label="Choose an answer">
        {#each view.options as option, index (option)}
          <button
            type="button"
            class="decision__option"
            data-answer={answerTones(view.options)[index]}
            data-selected={view.phase === "sending" && view.choice === option ? "1" : undefined}
            disabled={view.phase === "sending" || uploading > 0}
            onclick={() => choose(option)}
          >{view.phase === "sending" && view.choice === option ? `✓ ${option}` : option}</button>
        {/each}
      </div>
      <div class="decision__extras" data-decision-extras="1">
        <input
          type="text"
          class="decision__note-input"
          placeholder="Optional note or paste screenshot…"
          aria-label="Optional note or paste screenshot"
          bind:value={note}
          disabled={view.phase === "sending"}
        />
        <input
          bind:this={fileInputEl}
          type="file"
          multiple
          hidden
          onchange={onDecisionFileChange}
        />
        <button
          type="button"
          class="decision__attach-btn"
          data-decision-attach="1"
          disabled={view.phase === "sending"}
          onclick={() => fileInputEl?.click()}
        >{uploading > 0 ? `Uploading (${uploading})…` : "Attach"}</button>
      </div>
      {#if attachments.length > 0}
        <div class="decision__chips" data-decision-attachments="1">
          {#each attachments as item (item.key)}
            <span class="decision__chip">
              <span class="decision__chip-name">{item.name}</span>
              <button
                type="button"
                class="decision__chip-remove"
                aria-label={`Remove ${item.name}`}
                onclick={() => removeAttachment(item.key)}
              >×</button>
            </span>
          {/each}
        </div>
      {/if}
      {#if uploadError}<p class="decision__note decision__note--bad">{uploadError}</p>{/if}
      {#if view.phase === "sending"}<p class="decision__note">Sending…</p>{/if}
      {#if view.phase === "error"}<p class="decision__note decision__note--bad">{view.message}</p>{/if}
    {:else if view.phase === "answered"}
      <div class="decision__options" aria-label="Answered">
        {#each view.options as option (option)}
          <span class="decision__option decision__option--frozen" data-chosen={option === view.choice ? "1" : undefined}>{option === view.choice ? "✓ " : ""}{option}</span>
        {/each}
      </div>
      <p class="decision__note">{view.choice ? `You chose ${view.choice}` : "Already answered"}{view.answeredAt ? ` · ${when(view.answeredAt)}` : ""}</p>
    {:else if view.phase === "dismissed"}
      <p class="decision__note">Dismissed.</p>
    {:else if view.phase === "replaced"}
      <p class="decision__note">Replaced by a newer question further down.</p>
    {/if}
  {/if}
</section>

<style>
  .decision { display: grid; gap: 10px; margin: 8px 0 4px; padding: 14px; border: 1px solid color-mix(in srgb, var(--brand) 40%, var(--line)); border-radius: 12px; background: color-mix(in srgb, var(--brand) 6%, var(--bg-alt)); box-shadow: var(--edge-light); outline: 1px solid color-mix(in srgb, var(--brand) 22%, transparent); outline-offset: -5px; min-width: 0; max-width: 100%; }
  .decision__head { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
  .decision__head .decision__question { flex: 1; min-width: 0; }
  .decision__dismiss { flex: none; width: 28px; height: 28px; margin: -4px -4px 0 0; display: grid; place-items: center; border: 0; border-radius: 7px; background: transparent; color: var(--fg-mut); font-size: 18px; line-height: 1; cursor: pointer; }
  .decision__dismiss:hover { color: var(--fg); background: color-mix(in srgb, var(--fg) 8%, transparent); }
  .decision[data-decision-phase="answered"], .decision[data-decision-phase="replaced"], .decision[data-decision-phase="dismissed"] { border-color: var(--line); background: var(--bg-alt); outline: none; }
  .decision__question { margin: 0; font-weight: 600; color: var(--fg); line-height: 1.4; overflow-wrap: anywhere; }
  .decision__options { display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; }
  .decision__option { min-height: 44px; max-width: 100%; padding: 10px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); color: var(--fg); font-size: 14px; font-weight: 600; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
  .decision__option:hover:not(:disabled) { border-color: var(--brand); }
  .decision__option:disabled { opacity: 0.6; cursor: default; }
  .decision__option[data-selected="1"] { opacity: 1; border-color: var(--brand); background: color-mix(in srgb, var(--brand) 16%, var(--bg)); color: var(--fg); }
  .decision__option[data-answer="yes"] { border-color: var(--good); background: var(--good); color: var(--bg); }
  .decision__option[data-answer="yes"]:hover:not(:disabled) { border-color: var(--good); background: color-mix(in srgb, var(--good) 86%, #000); }
  .decision__option[data-answer="no"] { border-color: color-mix(in srgb, var(--bad) 45%, transparent); color: var(--bad); }
  .decision__option[data-answer="no"]:hover:not(:disabled), .decision__option[data-answer="no"][data-selected="1"] { border-color: var(--bad); background: color-mix(in srgb, var(--bad) 12%, var(--bg)); }
  .decision__option--frozen { cursor: default; opacity: 0.55; display: inline-flex; align-items: center; }
  .decision__option--frozen[data-chosen="1"] { opacity: 1; border-color: var(--brand); background: color-mix(in srgb, var(--brand) 12%, var(--bg)); }
  .decision__note { margin: 0; font-size: 13px; color: var(--fg-mut); }
  .decision__note--bad { color: var(--bad, #d33); }
  .decision__extras { display: flex; gap: 6px; align-items: center; min-width: 0; }
  .decision__note-input { flex: 1; min-width: 0; height: 34px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--fg); font-size: 12.5px; }
  .decision__note-input:focus { outline: none; border-color: var(--brand); }
  .decision__attach-btn { flex: none; height: 34px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--fg-mut); font-size: 12px; font-weight: 600; cursor: pointer; }
  .decision__attach-btn:hover:not(:disabled) { color: var(--fg); border-color: var(--brand); }
  .decision__chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .decision__chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 8px; border: 1px solid var(--line); border-radius: 999px; background: var(--bg); font-size: 11.5px; color: var(--fg); max-width: 100%; }
  .decision__chip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
  .decision__chip-remove { border: 0; background: transparent; color: var(--fg-mut); cursor: pointer; font-size: 13px; line-height: 1; padding: 0 2px; }
  .decision__chip-remove:hover { color: var(--fg); }
  :global(.decision-focus) { animation: decision-focus 1.6s ease-out 1; }
  @keyframes decision-focus { 0% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 60%, transparent); } 100% { box-shadow: 0 0 0 0 transparent; } }
  @media (prefers-reduced-motion: reduce) { :global(.decision-focus) { animation: none; } }
</style>
