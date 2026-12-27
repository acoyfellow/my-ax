<script lang="ts">
  // BetaApp.svelte — the proper my.ax frontend: ONE single-root Svelte app that
  // nests the core surfaces as child components, instead of the prod shell's
  // separate hydration mounts wired together with window events. Same
  // @my-ax/store, same API/WS, same child components (1:1 baseline) — assembled
  // as a cohesive tree so state flows by props/store within one mount.
  //
  // Served at /beta (additive, behind the same Access). Prod / is untouched.
  //
  import { onMount, tick, type Component } from "svelte";
  import { installAccentSync } from "./accent-client";
  import { installLinkOpenSync, OPEN_LINK_EVENT } from "./link-open-client";
  import { fetchJsonShared } from "./session-list-cache";
  import AppShell from "./AppShell.svelte";
  import Chat from "./Chat.svelte";
  import Sessions from "./Sessions.svelte";
  import { ARTIFACT_PANEL_LAYOUT_KEY, parseArtifactPanelLayout } from "./artifact-drawer-layout";
  import { installIosEdgeSwipeBack, runViewTransition, triggerIosHaptic } from "./ios-pwa";
  import { onOwnerEvent, SESSION_CANVAS_CHANGED } from "./owner-live";
  import { webFeatures } from "./web-platform.svelte";
  import { installWidgetRuntimeHost } from "./widget-runtime-host";

  interface Props {
    identityEmail?: string | null;
    initialTheme?: "system" | "light" | "dark";
  }
  const { identityEmail = null, initialTheme = "system" }: Props = $props();

  const settingsBundleSpecifier = "@my-ax/lazy-settings";
  const artifactDrawerSpecifier = "@my-ax/lazy-artifact-drawer";

  let SettingsComp = $state<Component<{ identityEmail?: string | null; initialTheme?: "system" | "light" | "dark" }> | null>(null);
  let ConnectorsComp = $state<Component | null>(null);
  let ArtifactDrawerComp = $state<Component | null>(null);
  let settingsLoading: Promise<void> | null = null;
  let artifactsLoading: Promise<void> | null = null;

  async function ensureSettingsLoaded(replayEvent?: Event) {
    if (!SettingsComp) {
      if (!settingsLoading) {
        settingsLoading = import(settingsBundleSpecifier).then((mod: { Settings: typeof SettingsComp; Connectors: typeof ConnectorsComp }) => {
          SettingsComp = mod.Settings;
          ConnectorsComp = mod.Connectors;
        });
      }
      await settingsLoading;
      await tick();
      if (replayEvent) {
        if (replayEvent instanceof CustomEvent) {
          window.dispatchEvent(new CustomEvent(replayEvent.type, { detail: replayEvent.detail }));
        } else {
          window.dispatchEvent(new Event(replayEvent.type));
        }
      }
    }
  }

  async function ensureArtifactDrawerLoaded(replayEvent?: Event) {
    if (!ArtifactDrawerComp) {
      if (!artifactsLoading) {
        artifactsLoading = import(artifactDrawerSpecifier).then((mod: { default: typeof ArtifactDrawerComp }) => {
          ArtifactDrawerComp = mod.default;
        });
      }
      await artifactsLoading;
      await tick();
      if (replayEvent) {
        if (replayEvent instanceof CustomEvent) {
          window.dispatchEvent(new CustomEvent(replayEvent.type, { detail: replayEvent.detail }));
        } else {
          window.dispatchEvent(new Event(replayEvent.type));
        }
      }
    }
  }

  let vpDebug = $state<string>("");
  let vpDebugOn = $state(false);
  let syncViewportDebug: (on: boolean) => void = () => {};
  onMount(() => {
    if (typeof window === "undefined") return;
    const stopAccentSync = installAccentSync();
    const stopLinkOpenSync = installLinkOpenSync();
    const stopWidgetHost = installWidgetRuntimeHost(window);
    const stopEdgeSwipe = installIosEdgeSwipeBack(window, () => {
      triggerIosHaptic(webFeatures.iosHaptics);
      runViewTransition(() => {
        window.dispatchEvent(new Event("my-ax:sessions-open"));
      }, webFeatures.viewTransitions);
    });
    const onHaptic = () => {
      triggerIosHaptic(webFeatures.iosHaptics);
    };
    window.addEventListener("my-ax:haptic", onHaptic);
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

    const onSettingsTrigger = (event: Event) => {
      if (SettingsComp) return;
      void ensureSettingsLoaded(event);
    };
    const onSettingsShortcut = (event: KeyboardEvent) => {
      if (SettingsComp) return;
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        void ensureSettingsLoaded(new Event("my-ax:settings-toggle"));
      }
    };
    const onArtifactTrigger = (event: Event) => {
      if (ArtifactDrawerComp) return;
      void ensureArtifactDrawerLoaded(event);
    };
    const onArtifactShortcut = (event: KeyboardEvent) => {
      if (ArtifactDrawerComp) return;
      if ((event.metaKey || event.ctrlKey) && event.key === ".") {
        event.preventDefault();
        void ensureArtifactDrawerLoaded(new Event("my-ax:artifacts-toggle"));
      }
    };
    window.addEventListener("my-ax:settings-open", onSettingsTrigger);
    window.addEventListener("my-ax:settings-toggle", onSettingsTrigger);
    if (new URLSearchParams(window.location.search).get("action") === "settings") {
      void fetchJsonShared("/api", { ttlMs: 3000 });
      void fetchJsonShared("/api/mcps", { ttlMs: 3000 });
      void fetchJsonShared("/api/cost-summary", { ttlMs: 3000 });
      void ensureSettingsLoaded(new Event("my-ax:settings-open"));
    }
    window.addEventListener("my-ax:skills-open", onSettingsTrigger);
    window.addEventListener("keydown", onSettingsShortcut);
    window.addEventListener("my-ax:artifacts-toggle", onArtifactTrigger);
    window.addEventListener("my-ax:artifacts-open", onArtifactTrigger);
    window.addEventListener(OPEN_LINK_EVENT, onArtifactTrigger);
    window.addEventListener("keydown", onArtifactShortcut);
    const stopCanvasWatch = onOwnerEvent(SESSION_CANVAS_CHANGED, (payload) => {
      if (ArtifactDrawerComp) return;
      if (payload?.open === true || (Array.isArray(payload?.cards) && payload.cards.length > 0)) {
        void ensureArtifactDrawerLoaded();
      }
    });
    try {
      const savedDrawer = parseArtifactPanelLayout(localStorage.getItem(ARTIFACT_PANEL_LAYOUT_KEY));
      if (savedDrawer.open) void ensureArtifactDrawerLoaded();
    } catch {}

    return () => {
      if (id) clearInterval(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("my-ax:vpdebug", onToggle);
      stopAccentSync();
      stopLinkOpenSync();
      stopWidgetHost();
      stopEdgeSwipe();
      window.removeEventListener("my-ax:haptic", onHaptic);
      window.removeEventListener("my-ax:settings-open", onSettingsTrigger);
      window.removeEventListener("my-ax:settings-toggle", onSettingsTrigger);
      window.removeEventListener("my-ax:skills-open", onSettingsTrigger);
      window.removeEventListener("keydown", onSettingsShortcut);
      window.removeEventListener("my-ax:artifacts-toggle", onArtifactTrigger);
      window.removeEventListener("my-ax:artifacts-open", onArtifactTrigger);
      window.removeEventListener(OPEN_LINK_EVENT, onArtifactTrigger);
      window.removeEventListener("keydown", onArtifactShortcut);
      stopCanvasWatch();
    };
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

<div class="h-full min-w-0 flex flex-col sessions-content-motion" style="padding-right: var(--artifacts-dock-width, 0px)">
  <AppShell {identityEmail} />
  <div class="flex-1 min-w-0 min-h-0 flex flex-col" class:sessions-content-motion={true} style="padding-left: min(100%, var(--sessions-dock-width, 0px)); padding-right: clamp(0px, calc(var(--attention-dock-width, 0px) + var(--inspector-dock-width, 0px)), 100% - var(--sessions-dock-width, 0px))">
    <Chat />
  </div>
</div>

<Sessions />
{#if ArtifactDrawerComp}
  <ArtifactDrawerComp />
{/if}
{#if SettingsComp}
  <div id="settings-drawer-extra-mounts" class="hidden" aria-hidden="true">
    {#if ConnectorsComp}
      <ConnectorsComp />
    {/if}
  </div>
  <SettingsComp {identityEmail} {initialTheme} />
{/if}

<style>
  .sessions-content-motion { transition: none; }
  @media (prefers-reduced-motion: reduce) { .sessions-content-motion { transition: none; } }
</style>
