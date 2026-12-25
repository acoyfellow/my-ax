<script lang="ts">
  // Phones only: the app bar keeps four big buttons, and everything else lives in this sheet.
  import { onMount, tick } from "svelte";
  import NavIconButton from "./NavIconButton.svelte";
  import { portal } from "./portal";
  import { documentPip } from "./root-pip";
  import { sheetCloses, sheetOffset } from "./nav-sheet";

  interface Props {
    hasSession: boolean;
    hasAgentOverrides: boolean;
    onAgentSettings: () => void;
    onSettings: () => void;
  }
  const { hasSession, hasAgentOverrides, onAgentSettings, onSettings }: Props = $props();

  let open = $state(false);
  let canPopOut = $state(false);
  let root = $state<HTMLSpanElement | null>(null);
  let sheet = $state<HTMLElement | null>(null);
  let drag = $state<{ id: number; y: number; at: number; offset: number } | null>(null);
  const trigger = () => root?.querySelector("button") ?? null;

  function show() {
    window.dispatchEvent(new CustomEvent("my-ax:overlays-close", { detail: { except: "nav-sheet" } }));
    open = true;
    void tick().then(() => sheet?.querySelector<HTMLElement>("[data-nav-row]")?.focus({ preventScroll: true }));
  }
  function close(restoreFocus = true) {
    if (!open) return;
    open = false;
    drag = null;
    if (restoreFocus) trigger()?.focus({ preventScroll: true });
  }
  /** Focus goes back to the button first, so whatever opens next returns there when it closes. */
  function choose(run: () => void) {
    close();
    run();
  }

  function grab(event: PointerEvent) {
    if (event.button !== 0) return;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    drag = { id: event.pointerId, y: event.clientY, at: event.timeStamp, offset: 0 };
  }
  function pull(event: PointerEvent) {
    if (drag?.id === event.pointerId) drag.offset = sheetOffset(event.clientY - drag.y);
  }
  function release(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    const closes = event.type === "pointerup" && sheetCloses(drag.offset, event.timeStamp - drag.at, sheet?.offsetHeight || 240);
    drag = null;
    if (closes) close();
  }
  function onKey(event: KeyboardEvent) {
    if (!open) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Tab" || !sheet) return;
    const rows = [...sheet.querySelectorAll<HTMLElement>("[data-nav-row]")];
    const at = rows.indexOf(sheet.ownerDocument.activeElement as HTMLElement);
    event.preventDefault();
    rows[(at + (event.shiftKey ? -1 : 1) + rows.length) % rows.length]?.focus();
  }

  onMount(() => {
    canPopOut = documentPip(window) !== null;
    const onOverlaysClose = (event: Event) => {
      if ((event as CustomEvent<{ except?: string }>).detail?.except !== "nav-sheet") close(false);
    };
    // Turning the phone or widening the window brings the full bar back, so the sheet has nothing left to do.
    const wide = window.matchMedia("(min-width: 560px)");
    const onWide = () => { if (wide.matches) close(false); };
    window.addEventListener("my-ax:overlays-close", onOverlaysClose);
    wide.addEventListener("change", onWide);
    return () => {
      window.removeEventListener("my-ax:overlays-close", onOverlaysClose);
      wide.removeEventListener("change", onWide);
    };
  });
</script>

<svelte:window onkeydown={onKey} />

<span class="appbar-more" bind:this={root}>
  <NavIconButton label="More" class="relative" onclick={() => (open ? close() : show())} aria-haspopup="dialog" aria-expanded={open} aria-controls="nav-sheet">
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
    {#if hasAgentOverrides}<span class="absolute top-2 right-2 w-1.5 h-1.5 rounded-full bg-brand" aria-hidden="true"></span>{/if}
  </NavIconButton>
</span>

<button use:portal type="button" class="nav-sheet-scrim" data-open={open ? "1" : "0"} aria-label="Close menu" aria-hidden={!open} tabindex="-1" onclick={() => close()}></button>
<section
  use:portal
  bind:this={sheet}
  id="nav-sheet"
  class="nav-sheet"
  role="dialog"
  aria-modal="true"
  aria-label="More"
  data-open={open ? "1" : "0"}
  data-dragging={drag ? "1" : "0"}
  inert={!open}
  style:transform={drag ? `translateY(${drag.offset}px)` : undefined}
>
  <div class="nav-sheet__grab" role="presentation" onpointerdown={grab} onpointermove={pull} onpointerup={release} onpointercancel={release}><span></span></div>
  <button type="button" class="nav-sheet__row" data-nav-row onclick={() => choose(() => window.dispatchEvent(new Event("my-ax:desk-open")))}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18" /></svg>
    Desk
  </button>
  {#if hasSession}
    <button type="button" class="nav-sheet__row" data-nav-row onclick={() => choose(onAgentSettings)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></svg>
      Agent settings
      {#if hasAgentOverrides}<span class="nav-sheet__dot" aria-label="Changed for this chat"></span>{/if}
    </button>
  {/if}
  {#if canPopOut}
    <button type="button" class="nav-sheet__row" data-nav-row onclick={() => choose(() => document.querySelector<HTMLElement>("[data-app-popout]")?.click())}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><rect x="12" y="11" width="7" height="7" rx="1" fill="currentColor" /></svg>
      Pop out
    </button>
  {/if}
  <button type="button" class="nav-sheet__row" data-nav-row onclick={() => choose(onSettings)}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3.5" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" /></svg>
    Settings
  </button>
</section>

<style>
  .appbar-more { display: none; }
  @media (max-width: 559px) { .appbar-more { display: contents; } }
  .nav-sheet-scrim { position: fixed; inset: 0; z-index: 2147483000; border: 0; padding: 0; background: rgb(0 0 0 / 0.4); opacity: 0; visibility: hidden; transition: opacity 200ms ease, visibility 0s 200ms; }
  .nav-sheet-scrim[data-open="1"] { opacity: 1; visibility: visible; transition: opacity 200ms ease; }
  .nav-sheet { position: fixed; inset: auto 0 0; z-index: 2147483001; padding: 0 10px calc(10px + env(safe-area-inset-bottom)); background: var(--bg); color: var(--fg); border-top: 1px solid var(--line); border-radius: 18px 18px 0 0; box-shadow: 0 80px 0 var(--bg); transform: translateY(calc(100% + 90px)); visibility: hidden; transition: transform 200ms ease-in, visibility 0s 200ms; }
  .nav-sheet[data-open="1"] { transform: translateY(0); visibility: visible; transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1); }
  .nav-sheet[data-dragging="1"] { transition: none; }
  .nav-sheet__grab { height: 28px; display: grid; place-items: center; cursor: grab; touch-action: none; }
  .nav-sheet__grab span { width: 44px; height: 5px; border-radius: 999px; background: color-mix(in srgb, var(--fg) 22%, transparent); }
  .nav-sheet__row { width: 100%; min-height: 52px; display: flex; align-items: center; gap: 14px; padding: 0 14px; border: 0; border-radius: 12px; background: none; color: inherit; font-size: 16px; text-align: left; cursor: pointer; }
  .nav-sheet__row:hover { background: var(--color-surface-2); }
  .nav-sheet__row:active { background: var(--color-surface-3); }
  .nav-sheet__row:focus-visible { outline: 2px solid var(--brand); outline-offset: -2px; }
  .nav-sheet__row svg { width: 20px; height: 20px; flex: none; color: var(--fg-mut); }
  .nav-sheet__dot { width: 7px; height: 7px; margin-left: auto; border-radius: 999px; background: var(--brand); }
  @media (prefers-reduced-motion: reduce) { .nav-sheet, .nav-sheet[data-open="1"], .nav-sheet-scrim, .nav-sheet-scrim[data-open="1"] { transition: none; } }
</style>
