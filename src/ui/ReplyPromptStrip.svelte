<script lang="ts">
  import type { ReplyPromptSpec } from "../reply-prompt";

  let {
    spec,
    tone = "default",
    onSend,
    onModify,
    onDismiss,
  }: {
    spec: ReplyPromptSpec;
    tone?: "default" | "danger";
    onSend: (value: string) => void;
    onModify: () => void;
    onDismiss: () => void;
  } = $props();

  let selected = $state<string[]>([]);
  let sliderValue = $state(0);

  $effect(() => {
    void spec.prompt;
    void spec.kind;
    selected = [];
    sliderValue = spec.slider?.value ?? spec.slider?.min ?? 0;
  });

  const hasAllOption = $derived(
    (spec.options ?? []).some((opt) => /\b(do all|yes to all|all of them|both)\b/i.test(opt.label)),
  );
  const showAllOption = $derived(
    (spec.kind === "choice" || spec.kind === "checklist") &&
      (spec.options?.length ?? 0) >= 2 &&
      !hasAllOption,
  );
  const allLabel = $derived(spec.kind === "checklist" ? "Yes to all" : "Do all");

  function toggleItem(value: string) {
    selected = selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value];
  }

  function submitChecklist() {
    if (!selected.length) return;
    onSend(`Please do: ${selected.join(", ")}`);
  }

  function submitAll() {
    const items = (spec.options ?? []).map((opt) => opt.label).filter(Boolean);
    if (!items.length) return;
    const prefix = spec.kind === "checklist" ? "Yes to all" : "Do all of them";
    onSend(`${prefix}: ${items.join(", ")}`);
  }

  function submitSlider() {
    const unit = spec.slider?.unit ?? "";
    onSend(`Set to ${sliderValue}${unit}`);
  }
</script>

<section
  class="reply-prompt-strip"
  data-reply-prompt={spec.kind}
  data-strip-tone={tone}
  aria-label={tone === "danger" ? "Loop alert actions" : "Suggested reply actions"}
>
  <div class="reply-prompt-strip__head">
    <span class="reply-prompt-strip__dot" data-kind={spec.kind} aria-hidden="true"></span>
    <span class="reply-prompt-strip__prompt">{spec.prompt}</span>
    <button
      type="button"
      class="reply-prompt-strip__close"
      aria-label="Dismiss suggested actions"
      onclick={onDismiss}
    >×</button>
  </div>

  {#if spec.kind === "slider" && spec.slider}
    <div class="reply-prompt-strip__slider-row">
      <input
        type="range"
        class="reply-prompt-strip__range"
        min={spec.slider.min}
        max={spec.slider.max}
        step={spec.slider.step}
        bind:value={sliderValue}
        aria-label={spec.prompt}
      />
      <span class="reply-prompt-strip__slider-val">{sliderValue}{spec.slider.unit ?? ""}</span>
      <button type="button" class="reply-prompt-strip__btn" data-tone="primary" onclick={submitSlider}>
        Set
      </button>
    </div>
  {:else if spec.kind === "checklist"}
    <div class="reply-prompt-strip__actions">
      {#each spec.options ?? [] as opt (opt.value)}
        <button
          type="button"
          class="reply-prompt-strip__btn"
          data-tone={selected.includes(opt.value) ? "selected" : "ghost"}
          aria-pressed={selected.includes(opt.value)}
          onclick={() => toggleItem(opt.value)}
        >
          {selected.includes(opt.value) ? `✓ ${opt.label}` : opt.label}
        </button>
      {/each}
      {#if showAllOption}
        <button
          type="button"
          class="reply-prompt-strip__btn"
          data-tone="all"
          data-reply-all
          onclick={submitAll}
        >
          {allLabel}
        </button>
      {/if}
      <button
        type="button"
        class="reply-prompt-strip__btn"
        data-tone="primary"
        disabled={selected.length === 0}
        onclick={submitChecklist}
      >
        Send{selected.length > 0 ? ` (${selected.length})` : ""}
      </button>
      <button type="button" class="reply-prompt-strip__btn" data-tone="ghost" onclick={onModify}>
        Other…
      </button>
    </div>
  {:else}
    <div class="reply-prompt-strip__actions">
      {#each spec.options ?? [] as opt (opt.value)}
        <button
          type="button"
          class="reply-prompt-strip__btn"
          data-tone={opt.tone ?? "ghost"}
          onclick={() => onSend(opt.value)}
        >
          {opt.label}
        </button>
      {/each}
      {#if showAllOption}
        <button
          type="button"
          class="reply-prompt-strip__btn"
          data-tone="all"
          data-reply-all
          onclick={submitAll}
        >
          {allLabel}
        </button>
      {/if}
      <button type="button" class="reply-prompt-strip__btn" data-tone="ghost" onclick={onModify}>
        Modify…
      </button>
    </div>
  {/if}
</section>

<style>
  .reply-prompt-strip {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 12px;
    border-radius: 14px;
    background: var(--s-card, var(--bg-alt));
    border: 1px solid var(--line);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.05);
  }
  .reply-prompt-strip[data-strip-tone="danger"] {
    border-color: color-mix(in srgb, var(--bad) 55%, var(--line));
  }
  .reply-prompt-strip[data-strip-tone="danger"] .reply-prompt-strip__dot {
    background: var(--bad);
  }
  .reply-prompt-strip__head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .reply-prompt-strip__dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    flex: none;
    background: var(--brand);
  }
  .reply-prompt-strip__dot[data-kind="review"] {
    background: var(--warn, var(--brand));
  }
  .reply-prompt-strip__prompt {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    line-height: 1.3;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .reply-prompt-strip__close {
    flex: none;
    width: 24px;
    height: 24px;
    border-radius: 999px;
    border: 0;
    background: transparent;
    color: var(--fg-mut);
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .reply-prompt-strip__close:hover {
    color: var(--fg);
    background: color-mix(in srgb, var(--fg) 8%, transparent);
  }
  .reply-prompt-strip__actions,
  .reply-prompt-strip__slider-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .reply-prompt-strip__btn {
    min-height: 34px;
    padding: 0 12px;
    border-radius: 999px;
    font-size: 13px;
    font-weight: 500;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--fg);
    cursor: pointer;
    transition: opacity 120ms ease;
    white-space: nowrap;
  }
  .reply-prompt-strip__btn[data-tone="ghost"]:hover:not(:disabled) {
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }
  .reply-prompt-strip__btn[data-tone="primary"] {
    background: var(--brand);
    border-color: var(--brand);
    color: #fff;
    font-weight: 600;
  }
  .reply-prompt-strip__btn[data-tone="primary"]:hover:not(:disabled) {
    background: color-mix(in srgb, var(--brand) 86%, #000);
    border-color: color-mix(in srgb, var(--brand) 86%, #000);
    color: #fff;
  }
  .reply-prompt-strip__btn[data-tone="all"] {
    border-color: color-mix(in srgb, var(--brand) 48%, var(--line));
    background: color-mix(in srgb, var(--brand) 10%, transparent);
    color: var(--fg);
    font-weight: 600;
  }
  .reply-prompt-strip__btn[data-tone="all"]:hover:not(:disabled) {
    background: color-mix(in srgb, var(--brand) 18%, transparent);
    border-color: var(--brand);
    color: var(--fg);
  }
  .reply-prompt-strip__btn[data-tone="danger"] {
    border-color: color-mix(in srgb, var(--bad) 45%, transparent);
    color: var(--bad);
  }
  .reply-prompt-strip__btn[data-tone="danger"]:hover:not(:disabled) {
    background: color-mix(in srgb, var(--bad) 10%, transparent);
  }
  .reply-prompt-strip__btn[data-tone="selected"] {
    border-color: var(--brand);
    background: color-mix(in srgb, var(--brand) 14%, transparent);
    color: var(--fg);
  }
  .reply-prompt-strip__btn[data-tone="selected"]:hover:not(:disabled) {
    background: color-mix(in srgb, var(--brand) 22%, transparent);
    border-color: var(--brand);
    color: var(--fg);
  }
  .reply-prompt-strip__btn:focus-visible {
    outline: 2px solid var(--brand);
    outline-offset: 2px;
  }
  .reply-prompt-strip__btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .reply-prompt-strip__range {
    flex: 1;
    min-width: 120px;
    accent-color: var(--brand);
  }
  .reply-prompt-strip__slider-val {
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    color: var(--fg);
    min-width: 34px;
    text-align: right;
  }
</style>
