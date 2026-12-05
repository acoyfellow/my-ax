<script lang="ts">
  // BetaApp.svelte — the proper my.ax frontend: ONE single-root Svelte app that
  // nests the core surfaces as child components, instead of the prod shell's
  // separate hydration mounts wired together with window events. Same
  // @my-ax/store, same API/WS, same child components (1:1 baseline) — assembled
  // as a cohesive tree so state flows by props/store within one mount.
  //
  // Served at /beta (additive, behind the same Access). Prod / is untouched.
  //
  import { onMount } from "svelte";
  import AppShell from "./AppShell.svelte";
  import ArtifactDrawer from "./ArtifactDrawer.svelte";
  import Chat from "./Chat.svelte";
  import Sessions from "./Sessions.svelte";
  import Settings from "./Settings.svelte";
  import Connectors from "./Connectors.svelte";

  interface Props {
    identityEmail?: string | null;
    initialTheme?: "system" | "light" | "dark";
  }
  const { identityEmail = null, initialTheme = "system" }: Props = $props();

  let vpDebug = $state<string>("");
  let vpDebugOn = $state(false);
  let syncViewportDebug: (on: boolean) => void = () => {};
  onMount(() => {
    if (typeof window === "undefined") return;
    if (/[?&]vpdebug=1/.test(location.search)) localStorage.setItem("my-ax-vpdebug", "1");
    if (/[?&]vpdebug=0/.test(location.search)) localStorage.removeItem("my-ax-vpdebug");
    const startOn = localStorage.getItem("my-ax-vpdebug") === "1";
    vpDebugOn = startOn;
    const onToggle = (e: Event) => {
      const on = (e as CustomEvent<{ on?: boolean }>).detail?.on !== false;
      vpDebugOn = on;
      syncViewportDebug(on);
    };
    window.addEventListener("my-ax:vpdebug", onToggle);
    let id: ReturnType<typeof setInterval> | null = null;
    const measure = () => {
      const b = document.body.getBoundingClientRect();
      const composer = document.querySelector(".safe-area-composer");
      const wrap = composer?.closest(".flex-none") as HTMLElement | null;
      const w = wrap?.getBoundingClientRect();
      const cs = composer ? getComputedStyle(composer) : null;
      const bs = getComputedStyle(document.body);
      const standalone = window.matchMedia("(display-mode: standalone)").matches;
      const probe = document.createElement("div");
      probe.style.cssText = "position:fixed;height:env(safe-area-inset-bottom);width:0;visibility:hidden";
      document.body.appendChild(probe);
      const sab = Math.round(parseFloat(getComputedStyle(probe).height) || 0);
      probe.remove();
      vpDebug = [
        `standalone ${standalone}`,
        `innerH ${window.innerHeight}`,
        `visualH ${Math.round(window.visualViewport?.height ?? 0)}`,
        `screenH ${window.screen?.height ?? "?"}`,
        `dvh ${document.documentElement.clientHeight}`,
        `safeAreaBottom ${sab}`,
        `bodyBottom ${Math.round(b.bottom)}`,
        `gapUnderBody ${Math.round(window.innerHeight - b.bottom)}`,
        `composerBottom ${w ? Math.round(w.bottom) : "n/a"}`,
        `gapUnderComposer ${w ? Math.round(window.innerHeight - w.bottom) : "n/a"}`,
        `bodyPos ${bs.position}`,
        `bodyH ${bs.height}`,
        `composerPadB ${cs?.paddingBottom ?? "n/a"}`,
      ].join("  ");
    };
    const sync = (on: boolean) => {
      if (id) { clearInterval(id); id = null; }
      window.removeEventListener("resize", measure);
      if (!on) return;
      measure();
      id = setInterval(measure, 500);
      window.addEventListener("resize", measure, { passive: true });
    };
    syncViewportDebug = sync;
    sync(startOn);
    return () => { if (id) clearInterval(id); window.removeEventListener("resize", measure); window.removeEventListener("my-ax:vpdebug", onToggle); };
  });
</script>

{#if vpDebugOn}
  <div style="position:fixed;top:0;left:0;right:0;bottom:0;pointer-events:none;z-index:2147483647">
    <div style="position:absolute;inset:0;border:3px solid magenta"></div>
    <div style="position:absolute;left:0;right:0;bottom:0;height:env(safe-area-inset-bottom);background:rgba(255,0,0,.45)"></div>
    <div style="position:absolute;left:0;right:0;bottom:0;height:2px;background:lime"></div>
    <div style="position:absolute;left:6px;right:6px;top:calc(env(safe-area-inset-top) + 60px);font:600 12px/1.35 ui-monospace,monospace;color:#0f0;background:rgba(0,0,0,.82);padding:8px;border-radius:8px;word-break:break-word">{vpDebug}</div>
  </div>
{/if}

<div class="h-full flex flex-col sessions-content-motion" style="padding-right: var(--artifacts-dock-width, 0px)">
  <AppShell {identityEmail} />
  <div class="flex-1 min-h-0 flex flex-col" class:sessions-content-motion={true} style="padding-left: var(--sessions-dock-width, 0px); padding-right: calc(var(--attention-dock-width, 0px) + var(--inspector-dock-width, 0px))">
    <Chat />
  </div>
</div>

<Sessions />
<ArtifactDrawer />
<Settings {identityEmail} {initialTheme} />

<!-- Panels Settings relocates into its Connections tab (same mechanism as prod). -->
<div id="settings-drawer-extra-mounts" class="hidden" aria-hidden="true">
  <Connectors />
</div>

<style>
  .sessions-content-motion { transition: padding-left 300ms cubic-bezier(0.32, 0.72, 0, 1), padding-right 300ms cubic-bezier(0.32, 0.72, 0, 1); }
  @media (prefers-reduced-motion: reduce) { .sessions-content-motion { transition: none; } }
</style>
