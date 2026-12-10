<script lang="ts">
  import { confirmDialog, promptDialog } from "./alert-store.svelte";
  // Settings command modal: model/theme/PWA, capabilities, jobs, push,
  // health, and connector configuration.
  //
  // The modal:
  //   - opens/closes via window events 'my-ax:settings-toggle' / -open / -close
  //   - reads model/reasoning from the shared store; writes back via setters
  //   - owns its own /api/jobs CRUD, /api/push/* subscribe/test, install-PWA
  //     prompt capture, theme cycle, model-catalog search

  import { onMount, tick } from "svelte";
  import TokenUsage from "./TokenUsage.svelte";
  import WebPlatform from "./WebPlatform.svelte";
  import IosWidgetsPanel from "./IosWidgetsPanel.svelte";
  import SkillsPanel from "./SkillsPanel.svelte";
  import MachinesPanel from "./MachinesPanel.svelte";
  import {
    modelState,
    setModel,
    setReasoning,
    type Reasoning,
    themeState,
    applyTheme,
    SESSION_KEY,
    readTabSession,
    writeTabSession,
  } from "@my-ax/store";
  import { MODELS } from "../../src/models";
  import { classifyJobHealth, jobResultAttr } from "./job-health";

  interface Props {
    identityEmail?: string | null;
    initialTheme?: "system" | "light" | "dark";
  }
  const { identityEmail = null, initialTheme = "system" }: Props = $props();

  // Apply server-resolved theme on mount; the inline <head> script in
  // Layout.tsx already stamped the right class, this just lines up our
  // store value with what's on <html>.
  onMount(() => {
    const html = document.documentElement;
    const pref = (html.dataset.themePref as "system" | "light" | "dark") || initialTheme;
    themeState.pref = pref;
  });

  // ── open/close ──────────────────────────────────────────────────────
  let open = $state(false);
  let dialogEl = $state<HTMLDialogElement | null>(null);
  let searchInput = $state<HTMLInputElement | null>(null);
  type LibraryArtifact = { id: string; sessionId: string; kind: string; title: string; sourceHash: string; createdAt: string; updatedAt: string };
  let artifacts = $state<LibraryArtifact[]>([]);
  let artifactsLoading = $state(false);
  let artifactStatus = $state("");
  let settingsQuery = $state("");
  let ownerInstructions = $state("");
  let ownerInstructionsStatus = $state("");
  let ownerInstructionsRevision = 0;
  let activeSection = $state<"general" | "capabilities" | "artifacts" | "computers" | "recipes" | "skills" | "jobs" | "starters" | "connections">("general");
  let skillsMode = $state<{ mode: "new" | "save" | "list"; sessionId: string | null; nonce: number }>({ mode: "list", sessionId: null, nonce: 0 });
  type ComputerSummary = { computer_id: string; title: string; backup_id: string | null; updated_at: string };
  let computers = $state<ComputerSummary[]>([]);
  let computersLoading = $state(false);
  let computerStatus = $state("");
  let lastActiveElement: HTMLElement | null = null;
  const sections = [
    { id: "general" as const, label: "General", hint: "Model, alerts" },
    { id: "capabilities" as const, label: "Capabilities", hint: "Agent tools" },
    { id: "artifacts" as const, label: "Widgets", hint: "Saved widgets" },
    { id: "computers" as const, label: "Computers", hint: "Desktops" },
    { id: "recipes" as const, label: "Reusable tools", hint: "Saved code" },
    { id: "skills" as const, label: "Skills & commands", hint: "Your / menu" },
    { id: "jobs" as const, label: "Recurring jobs", hint: "Schedules" },
    { id: "starters" as const, label: "Starters", hint: "New chat ideas" },
    { id: "connections" as const, label: "Connections", hint: "Machines, services" },
  ];

  const capabilityGroups = [
    {
      title: "Can work here",
      summary: "Always on.",
      items: [
        { name: "Workspace", tools: "work_search · work_code", description: "Read, edit, and run code in your workspace." },
        { name: "Reusable tools", tools: "codemode.search · codemode.run", description: "Run code you approved." },
        { name: "Recurring work", tools: "manage_jobs", description: "Schedule prompts." },
      ],
    },
    {
      title: "Can look around",
      summary: "No secrets.",
      items: [
        { name: "Public browser", tools: "browser_open", description: "Open public pages. No cookies." },
        { name: "Conversation recall", tools: "search_conversations", description: "Search past chats." },
        { name: "Interactive output", tools: "create_widget", description: "Add a widget to the chat." },
      ],
    },
    {
      title: "Can ask or delegate",
      summary: "You decide.",
      items: [
        { name: "Human decisions", tools: "ask_user", description: "Ask you to pick." },
        { name: "Owner attention", tools: "notify_owner", description: "Flag something for you." },
      ],
    },
    {
      title: "When connected",
      summary: "After setup.",
      items: [
        { name: "MCP servers", tools: "server tools · mcp_code_mode", description: "Tools from servers you add." },
        { name: "Workspace container", tools: "machine.* through work_code", description: "Your connected machine." },
        { name: "Push notifications", tools: "browser subscription", description: "Alerts on your devices." },
      ],
    },
  ];
  const visibleSections = $derived.by(() => {
    const query = settingsQuery.trim().toLowerCase();
    if (!query) return sections;
    const artifactMatch = artifacts.some((artifact) => (artifact.title + " " + artifact.kind).toLowerCase().includes(query));
    return sections.filter((section) => (section.label + " " + section.hint).toLowerCase().includes(query) || (section.id === "artifacts" && artifactMatch));
  });
  $effect(() => {
    if (settingsQuery && visibleSections.length && !visibleSections.some((section) => section.id === activeSection)) {
      activeSection = visibleSections[0].id;
    }
  });
  function openSkills(event: Event) {
    const detail = (event as CustomEvent<{ mode?: "new" | "save"; sessionId?: string | null }>).detail ?? {};
    skillsMode = { mode: detail.mode ?? "list", sessionId: detail.sessionId ?? null, nonce: skillsMode.nonce + 1 };
    openDrawer(new CustomEvent("my-ax:settings-open", { detail: { section: "skills" } }));
  }

  let lastSettingsSyncAt = 0;

  function openDrawer(event?: Event) {
    lastActiveElement = document.activeElement as HTMLElement | null;
    window.dispatchEvent(new CustomEvent("my-ax:overlays-close", { detail: { except: "settings" } }));
    const detail = event instanceof CustomEvent ? event.detail as { section?: string; recipeName?: string } : undefined;
    const query = new URL(window.location.href).searchParams;
    const requestedSection = detail?.section ?? query.get("section");
    const requestedRecipeName = detail?.recipeName ?? query.get("recipe");
    if (requestedSection === "recipes") activeSection = "recipes";
    if (requestedSection === "artifacts") activeSection = "artifacts";
    if (requestedSection === "computers") activeSection = "computers";
    if (requestedSection === "starters") activeSection = "starters";
    if (requestedSection === "connections") activeSection = "connections";
    if (requestedSection === "skills") activeSection = "skills";
    if (requestedSection === "model") activeSection = "general";
    open = true;
    const now = Date.now();
    if (requestedRecipeName || now - lastSettingsSyncAt >= 3000) {
      lastSettingsSyncAt = now;
      refreshJobs();
      void refreshArtifacts();
      void refreshComputers();
      void refreshDeskApp();
      void refreshStarters();
      void refreshRecipePreferences();
      void refreshOwnerInstructions();
      void refreshRecipes().then(async () => {
        if (!requestedRecipeName) return;
        const match = recipes.find((recipe) => recipe.name === requestedRecipeName);
        if (!match) {
          recipeStatusText = `Pending reusable tool ${requestedRecipeName} is not available yet. Try reopening review.`;
          return;
        }
        await editRecipe(match);
        await tick();
        document.getElementById(`reusable-tool-${match.id}`)?.scrollIntoView({ block: "nearest" });
      });
    }
    tick().then(() => {
      if (dialogEl && !dialogEl.open) dialogEl.showModal();
      if (requestedSection !== "recipes") searchInput?.focus();
    });
  }
  function closeDrawer(restoreFocus = true) {
    open = false;
    settingsQuery = "";
    if (dialogEl?.open) dialogEl.close();
    if (restoreFocus) (lastActiveElement ?? document.getElementById("settings-button"))?.focus?.();
    lastActiveElement = null;
  }
  function toggleDrawer() {
    if (open) closeDrawer();
    else openDrawer();
  }
  function handleKeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.key === ",") {
      e.preventDefault();
      toggleDrawer();
      return;
    }
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeDrawer();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const options = visibleSections;
      if (!options.length) return;
      e.preventDefault();
      const current = Math.max(0, options.findIndex((section) => section.id === activeSection));
      const delta = e.key === "ArrowDown" ? 1 : -1;
      activeSection = options[(current + delta + options.length) % options.length].id;
    }
  }

  const visibleArtifacts = $derived.by(() => {
    const query = settingsQuery.trim().toLowerCase();
    return query ? artifacts.filter((artifact) => (artifact.title + " " + artifact.kind).toLowerCase().includes(query)) : artifacts;
  });
  async function refreshArtifacts() {
    artifactsLoading = true; artifactStatus = "";
    try {
      const response = await fetch("/api/artifacts?limit=200", { credentials: "include" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Widget library request failed");
      artifacts = body?.result?.artifacts ?? [];
    } catch (error) { artifactStatus = "Could not load widgets: " + (error instanceof Error ? error.message : String(error)); }
    finally { artifactsLoading = false; }
  }
  async function refreshComputers() {
    computersLoading = true; computerStatus = "";
    try {
      const response = await fetch("/api/computers", { credentials: "include" });
      const body = await response.json();
      computers = body?.result?.computers ?? [];
    } catch (error) { computerStatus = "Could not load computers: " + (error instanceof Error ? error.message : String(error)); }
    finally { computersLoading = false; }
  }
  import { fetchJsonShared, invalidateSharedGet } from "./session-list-cache";
  import { installWidgetRuntimeHost } from "./widget-runtime-host";
  function artifactPreviewUrl(artifact: LibraryArtifact, shared = false): string {
    const base = "/api/artifacts/" + encodeURIComponent(artifact.id) + "/preview";
    const params: string[] = [];
    if (shared) {
      if (typeof window !== "undefined") installWidgetRuntimeHost(window);
      params.push("inline=1", "shared=1");
    }
    if (artifact.sourceHash) params.push("v=" + encodeURIComponent(artifact.sourceHash));
    return params.length ? base + "?" + params.join("&") : base;
  }
  function openArtifact(artifact: LibraryArtifact) { window.open(artifactPreviewUrl(artifact, false), "_blank", "noopener,noreferrer"); }
  let deskArtifactId = $state<string | null>(null);
  async function refreshDeskApp(force = false) {
    try {
      const body = await fetchJsonShared("/api/desk/app", { ttlMs: 3000, force });
      deskArtifactId = body?.result?.artifactId ?? null;
    } catch { deskArtifactId = null; }
  }
  async function promoteArtifact(artifact: LibraryArtifact) {
    artifactStatus = "";
    try {
      const preview = await fetch("/api/desk/app/promotion-preview?artifactId=" + encodeURIComponent(artifact.id), { credentials: "include" });
      const previewBody = await preview.json().catch(() => null);
      if (!preview.ok) { artifactStatus = previewBody?.error?.message || "Could not check the desk"; return; }
      const { summary, replaces, isNoop } = previewBody.result as { summary: string; replaces: { id: string; title: string } | null; isNoop: boolean };
      if (isNoop) { artifactStatus = summary; return; }
      if (replaces && !(await confirmDialog({ title: "Replace the desk app?", body: summary, confirmLabel: "Replace" }))) return;
      const response = await fetch("/api/desk/app/promote", {
        method: "POST", credentials: "include", headers: { "content-type": "application/json" },
        body: JSON.stringify({ artifactId: artifact.id, replacing: replaces?.id ?? null }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) { artifactStatus = body?.error?.message || "Promote failed"; return; }
      invalidateSharedGet("/api/desk/app");
      await refreshDeskApp(true);
      artifactStatus = replaces ? `“${artifact.title}” is on the desk. “${replaces.title}” came down.` : `“${artifact.title}” is on the desk.`;
    } catch (err) {
      artifactStatus = err instanceof Error ? err.message : "Promote failed";
    }
  }
  function openArtifactConversation(artifact: LibraryArtifact) { closeDrawer(); window.location.href = "/?session=" + encodeURIComponent(artifact.sessionId); }
  async function renameArtifact(artifact: LibraryArtifact) {
    const title = (await promptDialog({ title: "Rename widget", value: artifact.title }))?.trim();
    if (!title || title === artifact.title) return;
    try {
      const response = await fetch("/api/artifacts/" + encodeURIComponent(artifact.id), { method: "PATCH", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) { artifactStatus = body?.error?.message || "Rename failed"; return; }
      await refreshArtifacts(); artifactStatus = "Widget renamed.";
    } catch (err) {
      artifactStatus = err instanceof Error ? err.message : "Rename failed";
    }
  }
  async function editArtifactSource(artifact: LibraryArtifact) {
    try {
      const loaded = await fetch("/api/artifacts/" + encodeURIComponent(artifact.id) + "/source", { credentials: "include" }).then((response) => response.json()).catch(() => null);
      const current = loaded?.result?.source;
      if (typeof current !== "string") { artifactStatus = loaded?.error?.message || "Could not load the widget source."; return; }
      const source = await promptDialog({ title: `Edit “${artifact.title}”`, value: current, multiline: true, confirmLabel: "Save" });
      if (source === null || source === current) return;
      const response = await fetch("/api/artifacts/" + encodeURIComponent(artifact.id), { method: "PATCH", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ source }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) { artifactStatus = body?.error?.message || "Save failed"; return; }
      await refreshArtifacts(); artifactStatus = "Widget saved.";
    } catch (err) {
      artifactStatus = err instanceof Error ? err.message : "Save failed";
    }
  }
  async function createComputer() {
    const id = (await promptDialog({ title: "New computer", body: "Lowercase letters, digits and hyphens.", placeholder: "my-desktop", confirmLabel: "Create" }))?.trim().toLowerCase();
    if (!id) return;
    computerStatus = "Creating " + id + "…";
    try {
      const response = await fetch("/api/computers", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) { computerStatus = body?.error?.message || "Create failed"; return; }
      await refreshComputers(); computerStatus = "Computer created.";
    } catch (err) {
      computerStatus = err instanceof Error ? err.message : "Create failed";
    }
  }
  async function renameComputer(computer: ComputerSummary) {
    const title = (await promptDialog({ title: "Rename computer", value: computer.title || computer.computer_id }))?.trim();
    if (!title || title === computer.title) return;
    try {
      const response = await fetch("/api/computers/" + encodeURIComponent(computer.computer_id), { method: "PATCH", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) { computerStatus = body?.error?.message || "Rename failed"; return; }
      await refreshComputers(); computerStatus = "Computer renamed.";
    } catch (err) {
      computerStatus = err instanceof Error ? err.message : "Rename failed";
    }
  }
  async function snapshotComputer(computer: ComputerSummary) {
    computerStatus = "Saving " + (computer.title || computer.computer_id) + "…";
    try {
      const response = await fetch("/api/computers/" + encodeURIComponent(computer.computer_id) + "/snapshot", { method: "POST", credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok) { computerStatus = body?.error?.message || "Save failed"; return; }
      await refreshComputers(); computerStatus = "Files saved.";
    } catch (err) {
      computerStatus = err instanceof Error ? err.message : "Save failed";
    }
  }
  async function deleteComputer(computer: ComputerSummary) {
    const name = computer.title || computer.computer_id;
    if (!(await confirmDialog({ title: `Delete “${name}”?`, body: "This shuts the desktop down and deletes its saved files.", confirmLabel: "Delete", tone: "danger", typeToConfirm: computer.computer_id }))) return;
    try {
      const response = await fetch("/api/computers/" + encodeURIComponent(computer.computer_id), { method: "DELETE", credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok) { computerStatus = body?.error?.message || "Delete failed"; return; }
      computers = computers.filter((item) => item.computer_id !== computer.computer_id); computerStatus = "Computer deleted.";
    } catch (err) {
      computerStatus = err instanceof Error ? err.message : "Delete failed";
    }
  }
  async function deleteArtifact(artifact: LibraryArtifact) {
    if (!(await confirmDialog({ title: `Delete “${artifact.title}”?`, confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      const response = await fetch("/api/artifacts/" + encodeURIComponent(artifact.id), { method: "DELETE", credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok) { artifactStatus = body?.error?.message || "Delete failed"; return; }
      artifacts = artifacts.filter((item) => item.id !== artifact.id); artifactStatus = "Widget deleted.";
    } catch (err) {
      artifactStatus = err instanceof Error ? err.message : "Delete failed";
    }
  }

  async function refreshOwnerInstructions() {
    const revision = ownerInstructionsRevision;
    ownerInstructionsStatus = "Loading instructions…";
    try {
      const response = await fetch("/api/instructions", { credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error?.message || "Could not load instructions");
      if (revision === ownerInstructionsRevision) ownerInstructions = body.result.instructions;
      ownerInstructionsStatus = "";
    } catch (error) {
      ownerInstructionsStatus = error instanceof Error ? error.message : String(error);
    }
  }
  async function saveOwnerInstructions() {
    ownerInstructionsStatus = "Saving…";
    try {
      const response = await fetch("/api/instructions", {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instructions: ownerInstructions }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) { ownerInstructionsStatus = body?.error?.message || "Could not save instructions"; return; }
      ownerInstructions = body.result.instructions;
      ownerInstructionsStatus = "Saved. Existing and new conversations use these instructions on their next reply.";
    } catch (err) {
      ownerInstructionsStatus = err instanceof Error ? err.message : "Could not save instructions";
    }
  }
  async function resetOwnerInstructions() {
    ownerInstructionsStatus = "Resetting…";
    try {
      const response = await fetch("/api/instructions/reset", { method: "POST", credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok) { ownerInstructionsStatus = body?.error?.message || "Could not reset instructions"; return; }
      ownerInstructions = body.result.instructions;
      ownerInstructionsRevision += 1;
      ownerInstructionsStatus = "Reset to the shipped default.";
    } catch (err) {
      ownerInstructionsStatus = err instanceof Error ? err.message : "Could not reset instructions";
    }
  }

  // ── PWA install ─────────────────────────────────────────────────────
  let installPromptEvent = $state<any>(null);
  let showInstall = $state(false);
  let installHelp = $state<string | null>(null);

  function setupPwa() {
    window.addEventListener("beforeinstallprompt", (event: any) => {
      event.preventDefault();
      installPromptEvent = event;
      showInstall = true;
    });
    window.addEventListener("appinstalled", () => {
      showInstall = false;
    });
    const runningInstalled =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: window-controls-overlay)").matches ||
      (navigator as any).standalone === true;
    if (runningInstalled) return;
    const iOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    showInstall = true;
    if (iOS) {
      installHelp = "On iPhone or iPad, use Share → Add to Home Screen.";
    } else if (!installPromptEvent) {
      installHelp =
        "If install is available, your browser will show an app install prompt here.";
    }
  }
  async function installPwa() {
    if (!installPromptEvent) return;
    await installPromptEvent.prompt();
    installPromptEvent = null;
    showInstall = false;
  }

  // ── Push ────────────────────────────────────────────────────────────
  type PushState = "unsupported" | "denied" | "available" | "enabled";
  let pushState = $state<PushState>("available");
  let pushStatus = $state("Not configured.");
  let pushNeedsRelink = $state(false);

  function urlBase64ToBytes(value: string) {
    const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
    const raw = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  function bytesToUrlBase64(value: ArrayBuffer | null | undefined) {
    if (!value) return null;
    const bytes = new Uint8Array(value);
    let raw = "";
    for (const byte of bytes) raw += String.fromCharCode(byte);
    return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  async function currentVapidPublicKey() {
    const key = await fetch("/api/push/public-key", { credentials: "include" }).then((r) => r.json());
    const publicKey = key?.result?.publicKey as string | undefined;
    if (!publicKey) throw new Error("Push server key is not configured yet");
    return publicKey;
  }
  function subscriptionMatchesServerKey(sub: PushSubscription, publicKey: string) {
    const existingKey = bytesToUrlBase64(sub.options?.applicationServerKey);
    // Older browsers may not expose applicationServerKey; in that case keep
    // treating the subscription as usable and let server diagnostics decide.
    return !existingKey || existingKey === publicKey;
  }
  function setPushUi(state: PushState, message: string) {
    pushState = state;
    pushStatus = message;
  }
  async function savePushSubscription(sub: PushSubscription, oldEndpoint?: string) {
    const response = await fetch("/api/push/subscribe", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(oldEndpoint ? { subscription: sub, oldEndpoint } : sub),
    });
    if (!response.ok) throw new Error("Subscription save failed");
  }
  async function refreshPushUi() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushUi("unsupported", "Push is not supported in this browser.");
      return;
    }
    if (Notification.permission === "denied") {
      setPushUi("denied", "Notifications are blocked in browser/site settings.");
      return;
    }
    try {
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      if (sub) {
        try {
          const publicKey = await currentVapidPublicKey();
          if (!subscriptionMatchesServerKey(sub, publicKey)) {
            pushNeedsRelink = true;
            setPushUi("available", "Notifications were registered with an old server key. Tap Relink push to repair.");
            return;
          }
          await savePushSubscription(sub);
          pushNeedsRelink = false;
          setPushUi("enabled", "Push enabled and registered for this browser.");
        } catch {
          setPushUi("available", "Push is enabled locally but could not sync. Tap Enable push to retry.");
        }
        return;
      }
      setPushUi("available", Notification.permission === "granted" ? "Permission granted — finish push setup." : "Not configured.");
    } catch {
      pushNeedsRelink = false;
      setPushUi("available", "Push setup is temporarily unavailable. Tap Enable push to retry.");
    }
  }
  async function enablePush(forceRelink = false) {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        throw new Error("Push is not supported in this browser");
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Notification permission was not granted");
      const publicKey = await currentVapidPublicKey();
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      let oldEndpoint: string | undefined;
      if (existing && (forceRelink || !subscriptionMatchesServerKey(existing, publicKey))) {
        oldEndpoint = existing.endpoint;
        await existing.unsubscribe().catch(() => false);
      }
      const current = await reg.pushManager.getSubscription();
      const sub = current ?? await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToBytes(publicKey) as any,
      });
      await savePushSubscription(sub, oldEndpoint);
      pushNeedsRelink = false;
      setPushUi("enabled", "Push enabled and registered for this browser.");
    } catch (err: any) {
      pushStatus = err.message;
      refreshPushUi().catch(() => {});
    }
  }
  async function testPush() {
    try {
      const r = await fetch("/api/push/test", { method: "POST", credentials: "include" });
      const body = await r.json();
      if (!r.ok) throw new Error(body?.error?.message || `Test push failed${body?.result?.status ? ` (${body.result.status} ${body.result.statusText || ""})` : ""}`);
      const result = body?.result;
      pushStatus = result?.devices
        ? `Test push: ${result.delivered}/${result.devices} devices delivered${result.expired ? `, ${result.expired} needs relinking` : ""}${result.failed ? `, ${result.failed} failed` : ""}.`
        : "Test push sent.";
    } catch (err: any) {
      pushStatus = err.message;
    } finally {
      refreshPushUi().catch(() => {});
    }
  }

  // ── Recurring jobs ──────────────────────────────────────────────────
  interface Job {
    id: string;
    name: string;
    prompt: string;
    cadence_secs: number;
    status: "active" | "paused";
    last_run_at?: string | null;
    next_run_at?: string | null;
    thread_mode?: JobThreadMode;
    session_id?: string;
    last_error?: string | null;
  }
  type JobThreadMode = "same_session" | "new_session_per_run" | "specific_session";
  // Human labels for the three destinations (kept short for cards + select).
  const THREAD_MODE_LABELS: Record<JobThreadMode, string> = {
    new_session_per_run: "New thread",
    same_session: "This thread",
    specific_session: "Specific thread",
  };
  let jobs = $state<Job[]>([]);
  let jobsStatusText = $state("");
  let jobName = $state("");
  let jobPrompt = $state("");
  let jobCadence = $state("60");
  let jobThreadMode = $state<JobThreadMode>("same_session");
  let jobSpecificId = $state("");
  let jobActionBusy = $state<Record<string, boolean>>({});
  // Inline edit state: which job is open, plus its editable fields.
  let editingJobId = $state<string | null>(null);
  let editName = $state("");
  let editPrompt = $state("");
  let editCadence = $state("60");
  let editThreadMode = $state<JobThreadMode>("same_session");
  let editSpecificId = $state("");
  let editStatusText = $state("");

  // ── Conversation starters (new-conversation suggestion cards) ────────────
  interface Starter { title: string; hint?: string; prompt: string }
  let starters = $state<Starter[]>([]);
  let startersStatus = $state("");
  let startersSaving = $state(false);
  async function refreshStarters(force = false) {
    try {
      const body = await fetchJsonShared("/api/starters", { ttlMs: 3000, force });
      if (!body) return;
      starters = Array.isArray(body?.result?.starters) ? body.result.starters.map((s: Starter) => ({ title: s.title ?? "", hint: s.hint ?? "", prompt: s.prompt ?? "" })) : [];
    } catch {}
  }
  function addStarter() {
    if (starters.length >= 8) { startersStatus = "Up to 8 starters."; return; }
    starters = [...starters, { title: "", hint: "", prompt: "" }];
  }
  function removeStarter(idx: number) { starters = starters.filter((_, i) => i !== idx); }
  function moveStarter(idx: number, dir: -1 | 1) {
    const to = idx + dir;
    if (to < 0 || to >= starters.length) return;
    const next = [...starters];
    [next[idx], next[to]] = [next[to], next[idx]];
    starters = next;
  }
  async function saveStarters() {
    startersSaving = true;
    startersStatus = "";
    try {
      const payload = starters
        .map((s) => ({ title: (s.title || "").trim(), hint: (s.hint || "").trim(), prompt: (s.prompt || "").trim() }))
        .filter((s) => s.title && s.prompt);
      const r = await fetch("/api/starters", { method: "PUT", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ starters: payload }) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const body = await r.json();
      invalidateSharedGet("/api/starters");
      starters = (body?.result?.starters ?? []).map((s: Starter) => ({ title: s.title ?? "", hint: s.hint ?? "", prompt: s.prompt ?? "" }));
      startersStatus = "Saved.";
      window.dispatchEvent(new Event("my-ax:starters-refresh"));
    } catch (err: any) {
      startersStatus = "Couldn't save: " + (err?.message || err);
    } finally {
      startersSaving = false;
    }
  }

  function cadenceLabel(seconds: number) {
    return seconds === 60
      ? "every minute"
      : seconds === 300
        ? "every 5 min"
        : seconds === 900
          ? "every 15 min"
          : seconds === 3600
            ? "hourly"
            : seconds === 86400
              ? "daily"
              : `every ${seconds}s`;
  }
  function jobTimeLabel(value: string | null | undefined, empty: string) {
    if (!value) return empty;
    const v = value as string;
    const date = new Date(v.endsWith("Z") || v.includes("+") ? v : v.replace(" ", "T") + "Z");
    if (!Number.isFinite(date.getTime())) return empty;
    const delta = date.getTime() - Date.now();
    const abs = Math.abs(delta);
    if (abs < 55_000) return delta >= 0 ? "in <1m" : "<1m ago";
    if (abs < 3_600_000) return delta >= 0 ? `in ${Math.round(abs / 60_000)}m` : `${Math.round(abs / 60_000)}m ago`;
    if (abs < 86_400_000) return delta >= 0 ? `in ${Math.round(abs / 3_600_000)}h` : `${Math.round(abs / 3_600_000)}h ago`;
    return date.toLocaleString();
  }
  async function refreshJobs() {
    try {
      const response = await fetch("/api/jobs", { credentials: "include" });
      const body = await response.json();
      jobs = [...new Map((body?.result?.jobs ?? []).map((job: Job) => [job.id, job])).values()] as Job[];
    } catch (err: any) {
      jobsStatusText = err.message || "Jobs unavailable.";
    }
  }
  async function jobAction(id: string, operation: "run" | "pause" | "delete", request: () => Promise<Response>, success?: string) {
    const key = `${id}:${operation}`;
    if (jobActionBusy[key]) return;
    jobActionBusy[key] = true;
    try {
      const response = await request();
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(body?.error?.message || body?.error?.code || `Job ${operation} failed (${response.status}).`);
      }
      if (success) jobsStatusText = success;
      await refreshJobs();
    } catch (err: any) {
      jobsStatusText = err?.message || `Could not ${operation} job.`;
    } finally {
      jobActionBusy[key] = false;
    }
  }
  async function runJob(id: string) {
    await jobAction(id, "run", () => fetch(`/api/jobs/${encodeURIComponent(id)}/run`, { method: "POST" }), "Job queued.");
  }
  async function pauseJob(job: Job) {
    await jobAction(job.id, "pause", () => fetch(`/api/jobs/${encodeURIComponent(job.id)}/pause`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: job.status !== "paused" }),
    }));
  }
  async function deleteJob(id: string) {
    if (!(await confirmDialog({ title: "Delete this job?", body: "Delete this recurring job? Existing run receipts stay, but it will not run again.", confirmLabel: "Delete", tone: "danger" }))) return;
    await jobAction(id, "delete", () => fetch(`/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE" }));
  }
  let jobSubmitting = $state(false);
  async function submitJob(e: SubmitEvent) {
    e.preventDefault();
    if (jobSubmitting) return;
    const sessionId = readTabSession();
    if (!sessionId) {
      jobsStatusText = "Start a conversation before adding a job.";
      return;
    }
    const targetSessionId = jobThreadMode === "specific_session" ? jobSpecificId.trim() : sessionId;
    if (jobThreadMode === "specific_session" && !targetSessionId) {
      jobsStatusText = "Paste a thread id for a Specific thread.";
      return;
    }
    jobSubmitting = true;
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: targetSessionId,
          name: jobName.trim(),
          prompt: jobPrompt.trim(),
          cadenceSecs: Number(jobCadence),
          threadMode: jobThreadMode,
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        jobsStatusText = body?.error?.message || "Could not add job.";
        return;
      }
      jobName = "";
      jobPrompt = "";
      jobThreadMode = "same_session";
      jobSpecificId = "";
      jobsStatusText = "Job added.";
      await refreshJobs();
    } catch (err: any) {
      jobsStatusText = err?.message || "Could not add job.";
    } finally {
      jobSubmitting = false;
    }
  }

  // ── Inline job edit (destination + name/prompt/cadence) ───────────────
  function openJobEdit(job: Job) {
    editingJobId = job.id;
    editName = job.name;
    editPrompt = job.prompt;
    editCadence = String(job.cadence_secs);
    editThreadMode = job.thread_mode ?? "same_session";
    // Only prefill the id field for Specific; This/New don't expose one.
    editSpecificId = job.thread_mode === "specific_session" ? (job.session_id ?? "") : "";
    editStatusText = "";
  }
  function closeJobEdit() {
    editingJobId = null;
    editStatusText = "";
  }
  async function saveJobEdit(job: Job) {
    const key = `${job.id}:edit`;
    if (jobActionBusy[key]) return;
    const patch: Record<string, unknown> = {
      name: editName.trim(),
      prompt: editPrompt.trim(),
      cadenceSecs: Number(editCadence),
      threadMode: editThreadMode,
    };
    if (editThreadMode === "specific_session") {
      const id = editSpecificId.trim();
      if (!id) { editStatusText = "Paste a thread id for a Specific thread."; return; }
      patch.sessionId = id;
    }
    jobActionBusy[key] = true;
    editStatusText = "";
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(job.id)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || `Could not save (${response.status}).`);
      closeJobEdit();
      jobsStatusText = "Job updated.";
      await refreshJobs();
    } catch (err: any) {
      editStatusText = err?.message || "Could not save job.";
    } finally {
      jobActionBusy[key] = false;
    }
  }

  // ── Reusable tools (saved_recipes compatibility storage) ───────────
  interface Recipe {
    id: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    capabilities: string[];
    sourceRunId?: string | null;
    status: "pending" | "enabled" | "disabled";
    updatedAt?: string;
  }
  let recipes = $state<Recipe[]>([]);
  let recipeStatusText = $state("");
  let recipeBusy = $state<Record<string, boolean>>({});
  let recipeApprovalMode = $state<"review" | "auto">("review");
  let recipePreferenceBusy = $state(false);
  let editingRecipeId = $state<string | null>(null);
  let recipeName = $state("");
  let recipeDescription = $state("");
  let recipeInputSchema = $state('{"type":"object","properties":{}}');
  let recipeCode = $state("");
  let recipeCapabilities = $state("workspace.read");
  const recipeTemplates = [
    {
      name: "read_workspace_file",
      title: "Read a file",
      description: "One file, by path.",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      code: "return await workspace.read({ path: input.path });",
      capabilities: ["workspace.read"],
    },
    {
      name: "search_workspace",
      title: "Search files",
      description: "Find text in a folder.",
      inputSchema: { type: "object", properties: { query: { type: "string" }, path: { type: "string", default: "/home/user" } }, required: ["query"] },
      code: "return await workspace.search({ query: input.query, path: input.path || \"/home/user\" });",
      capabilities: ["workspace.search"],
    },
    {
      name: "write_workspace_note",
      title: "Write a file",
      description: "One file, by path.",
      inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
      code: "return await workspace.write({ path: input.path, content: input.content });",
      capabilities: ["workspace.write"],
    },
    {
      name: "run_workspace_check",
      title: "Run a check",
      description: "One command, short timeout.",
      inputSchema: { type: "object", properties: { command: { type: "string" }, timeoutMs: { type: "number", default: 30000 } }, required: ["command"] },
      code: "return await workspace.exec({ command: input.command, timeoutMs: Math.min(Number(input.timeoutMs || 30000), 60000) });",
      capabilities: ["workspace.exec"],
    },
  ];

  async function refreshRecipePreferences() {
    try {
      const response = await fetch("/api/recipes/preferences", { credentials: "include" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Could not load approval preference.");
      recipeApprovalMode = body?.result?.approvalMode === "auto" ? "auto" : "review";
    } catch (err: any) {
      recipeStatusText = err?.message || "Could not load approval preference.";
    }
  }
  async function setRecipeApprovalMode(approvalMode: "review" | "auto") {
    if (recipePreferenceBusy || approvalMode === recipeApprovalMode) return;
    const previous = recipeApprovalMode;
    recipeApprovalMode = approvalMode;
    recipePreferenceBusy = true;
    try {
      const response = await fetch("/api/recipes/preferences", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalMode }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Could not save approval preference.");
      recipeStatusText = approvalMode === "auto"
        ? "New qualifying reusable tools will be enabled automatically. You can review, disable, or delete them here anytime."
        : "New reusable tools will wait for your approval.";
    } catch (err: any) {
      recipeApprovalMode = previous;
      recipeStatusText = err?.message || "Could not save approval preference.";
    } finally {
      recipePreferenceBusy = false;
    }
  }
  async function refreshRecipes() {
    try {
      const response = await fetch("/api/recipes", { credentials: "include" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Reusable tools unavailable.");
      recipes = body?.result?.recipes ?? [];
    } catch (err: any) {
      recipeStatusText = err?.message || "Reusable tools unavailable.";
    }
  }
  function resetRecipeForm() {
    editingRecipeId = null;
    recipeName = "";
    recipeDescription = "";
    recipeInputSchema = '{"type":"object","properties":{}}';
    recipeCode = "";
    recipeCapabilities = "workspace.read";
  }
  function useRecipeTemplate(template: (typeof recipeTemplates)[number]) {
    editingRecipeId = null;
    recipeName = template.name;
    recipeDescription = template.description;
    recipeInputSchema = JSON.stringify(template.inputSchema, null, 2);
    recipeCode = template.code;
    recipeCapabilities = template.capabilities.join("\n");
    recipeStatusText = `Template loaded: ${template.title}. Review it, then save as a pending reusable tool.`;
  }
  async function editRecipe(recipe: Recipe) {
    editingRecipeId = recipe.id;
    recipeName = recipe.name;
    recipeDescription = recipe.description;
    recipeInputSchema = JSON.stringify(recipe.inputSchema ?? { type: "object", properties: {} }, null, 2);
    recipeCode = "Loading…";
    recipeCapabilities = recipe.capabilities.join("\n");
    try {
      const response = await fetch(`/api/recipes/${encodeURIComponent(recipe.id)}`, { credentials: "include" });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Could not load reusable tool.");
      recipeCode = body.result.recipe.code ?? "";
    } catch (err: any) {
      recipeStatusText = err?.message || "Could not load reusable tool.";
    }
  }
  function recipePayload() {
    let inputSchema: Record<string, unknown>;
    try { inputSchema = JSON.parse(recipeInputSchema); }
    catch { throw new Error("Input schema must be valid JSON."); }
    return {
      name: recipeName.trim(),
      description: recipeDescription.trim(),
      inputSchema,
      code: recipeCode.trim(),
      capabilities: recipeCapabilities.split(/[\n,]/).map((cap) => cap.trim()).filter(Boolean),
    };
  }
  async function submitRecipe(e: SubmitEvent) {
    e.preventDefault();
    try {
      const payload = recipePayload();
      const url = editingRecipeId ? `/api/recipes/${encodeURIComponent(editingRecipeId)}` : "/api/recipes";
      const response = await fetch(url, { method: editingRecipeId ? "PATCH" : "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || "Could not save reusable tool.");
      recipeStatusText = editingRecipeId ? "Reusable tool updated." : "Reusable tool saved as Pending. Review it before enabling.";
      resetRecipeForm();
      await refreshRecipes();
    } catch (err: any) {
      recipeStatusText = err?.message || "Could not save reusable tool.";
    }
  }
  async function recipeAction(id: string, operation: "status" | "approve" | "delete" | "run", request: () => Promise<Response>, success?: string) {
    const key = `${id}:${operation}`;
    if (recipeBusy[key]) return;
    recipeBusy[key] = true;
    try {
      const response = await request();
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error?.message || `Reusable tool ${operation} failed.`);
      recipeStatusText = success ?? "Reusable tool updated.";
      await refreshRecipes();
    } catch (err: any) {
      recipeStatusText = err?.message || `Could not ${operation} reusable tool.`;
    } finally {
      recipeBusy[key] = false;
    }
  }
  async function toggleRecipe(recipe: Recipe) {
    await recipeAction(recipe.id, "status", () => fetch(`/api/recipes/${encodeURIComponent(recipe.id)}`, { method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: recipe.status === "enabled" ? "disabled" : "enabled" }) }));
  }
  async function approveRecipe(recipe: Recipe) {
    await recipeAction(recipe.id, "approve", () => fetch(`/api/recipes/${encodeURIComponent(recipe.id)}/approval`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "approve" }),
    }), "Reusable tool approved and enabled.");
  }
  async function deleteRecipe(id: string) {
    if (!(await confirmDialog({ title: "Delete this tool?", body: "Receipts stay.", confirmLabel: "Delete", tone: "danger" }))) return;
    await recipeAction(id, "delete", () => fetch(`/api/recipes/${encodeURIComponent(id)}`, { method: "DELETE", credentials: "include" }), "Reusable tool deleted.");
    if (editingRecipeId === id) resetRecipeForm();
  }
  async function runRecipe(recipe: Recipe) {
    const sessionId = readTabSession();
    if (!sessionId) {
      recipeStatusText = "Start a conversation before running a reusable tool.";
      return;
    }
    await recipeAction(recipe.id, "run", () => fetch(`/api/recipes/${encodeURIComponent(recipe.id)}/run`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, input: {} }) }), "Reusable tool run queued; Check-in will show the receipt.");
  }

  // ── Model picker + catalog search ──────────────────────────────────
  function shortName(id: string) {
    return id.split("/").pop() ?? id;
  }
  function onModelChange(e: Event) {
    const sel = e.target as HTMLSelectElement;
    const opt = sel.selectedOptions?.[0];
    const reasoning = opt?.dataset.reasoning === "1";
    const declared = MODELS.find((m) => m.id === sel.value);
    setModel(sel.value, declared?.label ?? sel.value, declared?.reasoning ?? reasoning);
  }
  // Reasoning effort segmented control
  function pickReasoning(v: Reasoning) {
    setReasoning(v);
  }

  // Model catalog search (debounced)
  let modelSearch = $state("");
  let modelSearchResults = $state<{ id: string; label?: string }[]>([]);
  let modelSearchMsg = $state<string | null>(null);
  let modelSearchTimer: ReturnType<typeof setTimeout> | null = null;
  let modelSearchSeq = 0;
  function onModelSearchInput(e: Event) {
    const q = (e.target as HTMLInputElement).value.trim();
    modelSearch = q;
    const seq = ++modelSearchSeq;
    if (modelSearchTimer) clearTimeout(modelSearchTimer);
    if (!q) {
      modelSearchResults = [];
      modelSearchMsg = null;
      return;
    }
    modelSearchMsg = "Searching…";
    modelSearchTimer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/models/catalog?q=${encodeURIComponent(q)}`);
        const body = await response.json();
        if (seq !== modelSearchSeq) return;
        const models = body?.result?.data ?? [];
        modelSearchResults = [...new Map(models.map((model: { id: string }) => [model.id, model])).values()] as typeof modelSearchResults;
        modelSearchMsg = models.length ? null : "No matching models.";
      } catch {
        if (seq !== modelSearchSeq) return;
        modelSearchMsg = "Model search failed.";
      }
    }, 180);
  }
  function chooseFromCatalog(m: { id: string; label?: string; reasoning?: boolean }) {
    modelSearchSeq += 1;
    if (modelSearchTimer) clearTimeout(modelSearchTimer);
    setModel(m.id, m.label ?? m.id, !!m.reasoning);
    modelSearch = "";
    modelSearchResults = [];
    modelSearchMsg = null;
  }

  // ── Theme cycle ─────────────────────────────────────────────────────
  function nextTheme(curr: "system" | "light" | "dark") {
    if (curr === "system") return "light";
    if (curr === "light") return "dark";
    return "system";
  }
  async function cycleTheme() {
    const prev = themeState.pref;
    const next = nextTheme(prev);
    applyTheme(next);
    try {
      const r = await fetch("/api/preferences/theme", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: next }),
      });
      if (!r.ok && r.status !== 204) throw new Error("theme save failed: " + r.status);
    } catch (err) {
      applyTheme(prev);
      console.warn("[theme]", err);
    }
  }
  function onSystemThemeChange() {
    if (themeState.pref === "system") applyTheme("system");
  }

  // ── lifecycle ───────────────────────────────────────────────────────
  function relocateExtras() {
    const slot = document.getElementById("settings-extras-slot");
    const source = document.getElementById("settings-drawer-extra-mounts");
    if (!slot || !source) return;
    while (source.firstChild) slot.appendChild(source.firstChild);
    source.remove();
  }

  onMount(() => {
    setupPwa();
    void refreshPushUi();
    relocateExtras();
    const onOverlaysClose = (event: Event) => {
      const except = (event as CustomEvent<{ except?: string }>).detail?.except;
      if (except !== "settings" && open) closeDrawer(false);
    };
    window.addEventListener("my-ax:settings-open", openDrawer);
    window.addEventListener("my-ax:skills-open", openSkills);
    window.addEventListener("my-ax:settings-close", closeDrawer);
    window.addEventListener("my-ax:overlays-close", onOverlaysClose);
    window.addEventListener("my-ax:settings-toggle", toggleDrawer);
    window.addEventListener("keydown", handleKeydown);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", onSystemThemeChange);
    return () => {
      window.removeEventListener("my-ax:settings-open", openDrawer);
      window.removeEventListener("my-ax:skills-open", openSkills);
      window.removeEventListener("my-ax:settings-close", closeDrawer);
      window.removeEventListener("my-ax:overlays-close", onOverlaysClose);
      window.removeEventListener("my-ax:settings-toggle", toggleDrawer);
      window.removeEventListener("keydown", handleKeydown);
      mq.removeEventListener("change", onSystemThemeChange);
    };
  });

  // Derived: the active model's reasoning flag (drives effort visibility)
  const selectedSupportsReasoning = $derived(
    MODELS.find((m) => m.id === modelState.current)?.reasoning ??
      modelState.catalog.get(modelState.current)?.reasoning ??
      false,
  );

  // Model dropdown — declared list + any catalog-added.
  const allModels = $derived.by(() => {
    // Be defensive at the render boundary: catalog results and curated models
    // can converge on the same id after a deploy. A keyed Svelte each block
    // must never crash the entire Settings mount because of that overlap.
    const models = new Map<string, { id: string; label: string; reasoning: boolean }>();
    for (const m of MODELS) models.set(m.id, { id: m.id, label: m.label, reasoning: m.reasoning });
    for (const m of modelState.catalog.values()) if (!models.has(m.id)) models.set(m.id, m);
    return [...models.values()];
  });
</script>

<dialog
  bind:this={dialogEl}
  id="settings-drawer"
  data-open={open ? "1" : "0"}
  aria-labelledby="settings-title"
  class="settings-command z-50 w-[min(760px,calc(100vw-1rem))] max-h-[min(760px,calc(100dvh-1rem))] overflow-hidden border border-line bg-bg-alt p-0 text-fg"
  onclick={(event) => event.target === event.currentTarget && closeDrawer()}
  oncancel={(event) => { event.preventDefault(); closeDrawer(); }}
  onclose={() => { if (open) closeDrawer(); }}
>
  <header class="settings-header safe-area-appbar">
    <h2 id="settings-title" class="sr-only">Settings</h2>
    <div class="settings-search">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>
      </svg>
      <input
        bind:this={searchInput}
        bind:value={settingsQuery}
        type="search"
        placeholder="Search settings…"
        aria-label="Search settings"
      />
      <kbd class="hidden sm:inline">⌘,</kbd>
    </div>
    <button type="button" onclick={closeDrawer} class="settings-close" aria-label="Close settings">Esc</button>
  </header>

  <div class="settings-layout grid flex-1 min-h-0 overflow-hidden">
    <nav aria-label="Settings sections" class="settings-nav flex gap-1 overflow-x-auto border-b border-line p-2 sm:flex-col sm:border-b-0 sm:border-r">
      {#each visibleSections as section}
        <button
          type="button"
          onclick={() => (activeSection = section.id)}
          aria-current={activeSection === section.id ? "page" : undefined}
          class="settings-nav-item min-w-max px-3 py-2 text-left sm:min-w-0"
          class:is-active={activeSection === section.id}
        >
          <span class="block text-sm font-medium">{section.label}</span>
          <span class="hidden text-xs text-fg-mut sm:block">{section.hint}</span>
        </button>
      {/each}
      {#if visibleSections.length === 0}<p class="px-2 py-3 text-xs text-fg-mut">No settings match.</p>{/if}
    </nav>

    <div class="settings-content min-h-0 max-h-full overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:thin] p-4 sm:p-5" data-settings-scroll>
      <div class="space-y-4" hidden={activeSection !== "general"}>
    <TokenUsage {open} />
    <WebPlatform />
    <IosWidgetsPanel {open} />
    {#if identityEmail}
      <div>
        <span class="block text-xs font-medium text-fg-mut mb-1.5">Signed in</span>
        <div class="w-full rounded-md bg-bg border border-line text-fg text-sm font-mono px-3 py-2.5 min-h-[44px] flex items-center truncate" title={identityEmail}>
          {identityEmail}
        </div>
      </div>
    {/if}

    <div>
      <label for="drawer-model" class="block text-xs font-medium text-fg-mut mb-1.5">Model</label>
      <select
        id="drawer-model"
        bind:value={modelState.current}
        onchange={onModelChange}
        class="w-full rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2.5 min-h-[44px] focus:outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/40"
      >
        {#each allModels as m (m.id)}
          <option value={m.id} data-reasoning={m.reasoning ? "1" : ""}>
            {shortName(m.label || m.id)}
          </option>
        {/each}
      </select>

      <div class="mt-2">
        <input
          type="search"
          placeholder="Search models"
          aria-label="Search models"
          autocomplete="off"
          value={modelSearch}
          oninput={onModelSearchInput}
          class="w-full rounded-md bg-bg border border-line text-fg text-sm px-3 py-2 min-h-[40px] focus:outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/40"
        />
        <div class="mt-1.5 grid gap-1" aria-live="polite">
          {#if modelSearchMsg}
            <div class="text-xs text-fg-mut px-1">{modelSearchMsg}</div>
          {/if}
          {#each modelSearchResults as m (m.id)}
            <button
              type="button"
              onclick={() => chooseFromCatalog(m)}
              class="w-full text-left rounded-md border border-line bg-bg px-3 py-2 text-sm text-fg hover:border-brand/60"
            >
              {m.label && m.label !== m.id ? `${m.label} · ${m.id}` : m.id}
            </button>
          {/each}
        </div>
      </div>
    </div>

    {#if selectedSupportsReasoning}
      <div>
        <label class="block text-xs font-medium text-fg-mut mb-1.5">
          Reasoning effort
        </label>
        <div class="grid grid-cols-3 gap-1 rounded-md bg-bg border border-line p-1">
          {#each ["low", "medium", "high"] as v}
            <button
              type="button"
              onclick={() => pickReasoning(v as Reasoning)}
              data-active={modelState.reasoning === v ? "1" : "0"}
              class="py-1.5 rounded-[6px] border border-transparent text-xs font-medium text-fg-mut hover:text-fg data-[active='1']:bg-bg data-[active='1']:border-line data-[active='1']:text-fg transition-colors"
            >
              {v}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <section class="rounded-md border border-line bg-bg px-3 py-3">
      <label for="owner-instructions" class="block text-xs font-medium text-fg-mut mb-1.5">Default instructions</label>
      <textarea
        id="owner-instructions"
        maxlength="4000"
        rows="6"
        bind:value={ownerInstructions}
        oninput={() => { ownerInstructionsRevision += 1; ownerInstructionsStatus = "Not saved"; }}
        class="w-full resize-y rounded-md bg-bg border border-line text-fg text-sm px-3 py-2.5 focus:outline-none focus:border-brand/60 focus:ring-1 focus:ring-brand/40"
      ></textarea>
      <p class="mt-2 text-xs text-fg-mut">Applies to every chat from its next reply. Safety rules stay fixed.</p>
      <div class="mt-3 flex gap-2">
        <button type="button" onclick={saveOwnerInstructions} class="rounded-[7px] bg-fg text-bg text-xs font-medium px-3 h-8 hover:opacity-90 transition-opacity">Save instructions</button>
        <button type="button" onclick={resetOwnerInstructions} class="rounded-md border border-line text-sm px-3 py-2 hover:border-brand/60">Reset to default</button>
      </div>
      {#if ownerInstructionsStatus}<p class="mt-2 text-xs text-fg-mut" aria-live="polite">{ownerInstructionsStatus}</p>{/if}
    </section>

    {#if showInstall}
      <section class="rounded-md border border-line bg-bg px-3 py-3">
        <span class="block text-xs font-medium text-fg-mut mb-1.5">App</span>
        {#if installPromptEvent}
          <button
            type="button"
            onclick={installPwa}
            class="w-full rounded-[7px] bg-fg text-bg text-xs font-medium px-3 py-2 hover:opacity-90 transition-opacity"
          >
            Install my · ax
          </button>
        {/if}
        {#if installHelp}
          <p class="mt-2 text-xs text-fg-mut">{installHelp}</p>
        {/if}
      </section>
    {/if}

    <section class="rounded-md border border-line bg-bg px-3 py-3">
      <span class="block text-xs font-medium text-fg-mut mb-1.5">Notifications</span>
      <div class="grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          onclick={() => enablePush(pushNeedsRelink)}
          disabled={pushState === "enabled" || pushState === "unsupported"}
          class="rounded-md border border-line px-3 py-2 text-sm hover:border-brand/60 disabled:opacity-50"
        >
          {pushState === "enabled"
            ? "Push enabled"
            : pushState === "denied"
              ? "Notifications blocked"
              : pushNeedsRelink
                ? "Relink push"
                : "Enable push"}
        </button>
        {#if pushState === "enabled"}
          <button
            type="button"
            onclick={testPush}
            class="rounded-md border border-line px-3 py-2 text-sm hover:border-brand/60"
          >
            Send test push
          </button>
          <button
            type="button"
            onclick={() => enablePush(true)}
            class="rounded-md border border-line px-3 py-2 text-sm text-fg-mut hover:border-brand/60 hover:text-fg"
          >
            Relink push
          </button>
        {/if}
      </div>
      <p class="mt-2 text-xs text-fg-mut">{pushStatus}</p>
    </section>

      </div>

      <div hidden={activeSection !== "capabilities"} class="space-y-4">
        <header>
          <h3 class="text-sm font-semibold text-fg">Agent tools</h3>
          <p class="mt-1 text-xs leading-relaxed text-fg-mut">Tools, not keys.</p>
        </header>
        <div class="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(15rem,1fr))]">
          {#each capabilityGroups as group}
            <section class="flex flex-col rounded-lg border border-line bg-bg p-3">
              <div>
                <h4 class="text-xs font-semibold text-fg">{group.title}</h4>
                <p class="mt-0.5 text-xs text-fg-mut">{group.summary}</p>
              </div>
              <ul class="mt-3 grid gap-2">
                {#each group.items as item}
                  <li class="rounded-md border border-line/60 bg-bg-alt/40 px-2.5 py-2">
                    <strong class="block text-xs font-medium text-fg">{item.name}</strong>
                    <code class="mt-0.5 block break-words font-mono text-[10px] leading-snug text-brand">{item.tools}</code>
                    <p class="mt-1 text-[11px] leading-snug text-fg-mut">{item.description}</p>
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        </div>
        <section class="rounded-lg border border-line bg-bg px-3 py-3">
          <h4 class="text-xs font-semibold text-fg">Boundaries</h4>
          <ul class="mt-2 grid gap-1.5 text-[11px] leading-relaxed text-fg-mut sm:grid-cols-2">
            <li>Files are shared across chats.</li>
            <li>The browser has no cookies.</li>
            <li>Machines use their own accounts.</li>
            <li>Child agents only read.</li>
            <li>Code calls named tools only.</li>
          </ul>
        </section>
      </div>

      <div hidden={activeSection !== "computers"} class="space-y-4">
        <header class="flex items-start justify-between gap-3">
          <div><h3 class="text-sm font-semibold text-fg">Computers</h3><p class="mt-1 text-xs leading-relaxed text-fg-mut">Private desktops. Ask the agent for one.</p></div>
          <button type="button" onclick={createComputer} class="job-action-button shrink-0 hover:border-brand/60">New</button>
          <button type="button" onclick={refreshComputers} class="job-action-button shrink-0 hover:border-brand/60" disabled={computersLoading}>Refresh</button>
        </header>
        {#if computersLoading && computers.length === 0}
          <p class="text-xs text-fg-mut">Loading computers…</p>
        {:else if computers.length === 0}
          <section class="rounded-lg border border-dashed border-line bg-bg p-5 text-center"><strong class="block text-sm text-fg">No computers yet</strong><p class="mt-1 text-xs text-fg-mut">Ask: “make me a computer”.</p></section>
        {:else}
          <div class="grid gap-3">
            {#each computers as computer (computer.computer_id)}
              <section class="overflow-hidden rounded-lg border border-line bg-elev">
                {#if open && activeSection === "computers"}
                  <iframe title={computer.computer_id} src={"/api/computers/" + computer.computer_id + "/screen/"} class="h-56 w-full border-0 bg-black"></iframe>
                {/if}
                <div class="flex items-center gap-2 p-3"><div class="min-w-0 flex-1"><strong class="block truncate text-sm text-fg">{computer.title || computer.computer_id}</strong><span class="mt-1 block truncate text-[11px] text-fg-mut">{computer.computer_id} · {computer.backup_id ? "files saved" : "not saved yet"}</span></div>
                  <button type="button" class="job-action-button hover:border-brand/60" onclick={() => snapshotComputer(computer)}>Save files</button>
                  <button type="button" class="job-action-button hover:border-brand/60" onclick={() => renameComputer(computer)}>Rename</button>
                  <button type="button" class="job-action-button text-fg-mut hover:border-red-500/60 hover:text-red-500" onclick={() => deleteComputer(computer)}>Delete</button></div>
              </section>
            {/each}
          </div>
        {/if}
        {#if computerStatus}<p class="text-xs text-fg-mut" role="status" aria-live="polite">{computerStatus}</p>{/if}
      </div>

      <div hidden={activeSection !== "artifacts"} class="space-y-4">
        <header class="flex items-start justify-between gap-3">
          <div><h3 class="text-sm font-semibold text-fg">Widget Library</h3><p class="mt-1 text-xs leading-relaxed text-fg-mut">Widgets from your chats. They stay if the chat is gone.</p></div>
          <button type="button" onclick={refreshArtifacts} class="job-action-button shrink-0 hover:border-brand/60" disabled={artifactsLoading}>Refresh</button>
        </header>
        {#if artifactsLoading && artifacts.length === 0}
          <p class="text-xs text-fg-mut">Loading widgets…</p>
        {:else if visibleArtifacts.length === 0}
          <section class="rounded-lg border border-dashed border-line bg-bg p-5 text-center"><strong class="block text-sm text-fg">No widgets yet</strong><p class="mt-1 text-xs text-fg-mut">Ask for a dashboard or a form.</p></section>
        {:else}
          <div class="grid gap-3 sm:grid-cols-2">
            {#each visibleArtifacts as artifact (artifact.id)}
              <article class="overflow-hidden rounded-lg border border-line bg-bg">
                <button type="button" class="block w-full text-left" onclick={() => openArtifact(artifact)} aria-label={"Open " + artifact.title}>
                  {#if open && activeSection === "artifacts"}
                    <iframe title={artifact.title + " preview"} src={artifactPreviewUrl(artifact, true)} loading="lazy" tabindex="-1" class="pointer-events-none h-36 w-full border-0 bg-black"></iframe>
                  {:else}
                    <div class="h-36 w-full bg-surface-1"></div>
                  {/if}
                  <div class="p-3"><strong class="block truncate text-sm text-fg">{artifact.title}</strong><span class="mt-1 block text-[11px] text-fg-mut">{artifact.kind} · {new Date(artifact.updatedAt || artifact.createdAt).toLocaleDateString()}</span></div>
                </button>
                <div class="flex flex-wrap justify-end gap-1.5 border-t border-line p-2">
                  {#if deskArtifactId === artifact.id}
                    <span class="job-action-button border-brand/60 text-brand">On the desk</span>
                  {:else}
                    <button type="button" class="job-action-button hover:border-brand/60" onclick={() => promoteArtifact(artifact)} title={deskArtifactId ? "Put this on the desk and take down the app that is there" : "Put this on the desk"}>Put on desk</button>
                  {/if}
                  <button type="button" class="job-action-button text-brand hover:border-brand/60" onclick={() => openArtifact(artifact)}>Open</button>
                  <a class="job-action-button hover:border-brand/60" href={"/apps/" + encodeURIComponent(artifact.id)} target="_blank" rel="noopener" data-install-artifact-app>Install app</a>
                  <button type="button" class="job-action-button hover:border-brand/60" onclick={() => openArtifactConversation(artifact)}>Conversation</button>
                  <button type="button" class="job-action-button hover:border-brand/60" onclick={() => renameArtifact(artifact)}>Rename</button>
                  <button type="button" class="job-action-button hover:border-brand/60" onclick={() => editArtifactSource(artifact)}>Edit</button>
                  <button type="button" class="job-action-button text-fg-mut hover:border-red-500/60 hover:text-red-500" onclick={() => deleteArtifact(artifact)}>Delete</button>
                </div>
              </article>
            {/each}
          </div>
        {/if}
        {#if artifactStatus}<p class="text-xs text-fg-mut" role="status" aria-live="polite">{artifactStatus}</p>{/if}
      </div>

      <div hidden={activeSection !== "skills"} class="space-y-4">
        <SkillsPanel request={skillsMode} />
      </div>

      <div hidden={activeSection !== "recipes"} class="space-y-4">
        <section class="rounded-lg border border-line bg-bg px-3 py-3 sm:px-4">
          <span class="block text-xs font-medium text-fg-mut mb-1.5">Reusable tools</span>
          <p class="mb-3 text-xs text-fg-mut">
            Saved <code>work_code</code> the agent can rerun. Each run leaves a receipt.
          </p>
          <fieldset class="mb-3 rounded-lg border border-line bg-bg-alt/40 p-3" disabled={recipePreferenceBusy}>
            <legend class="px-1 text-xs font-semibold text-fg">New tools</legend>
            <label class="mt-2 flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-surface-2/60">
              <input type="radio" name="reusable-tool-approval-mode" value="review" checked={recipeApprovalMode === "review"} onchange={() => setRecipeApprovalMode("review")} class="mt-1" />
              <span><strong class="block text-xs text-fg">Review first</strong><span class="mt-0.5 block text-[11px] leading-relaxed text-fg-mut">Pending until you approve.</span></span>
            </label>
            <label class="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-surface-2/60">
              <input type="radio" name="reusable-tool-approval-mode" value="auto" checked={recipeApprovalMode === "auto"} onchange={() => setRecipeApprovalMode("auto")} class="mt-1" />
              <span><strong class="block text-xs text-fg">Auto-enable</strong><span class="mt-0.5 block text-[11px] leading-relaxed text-fg-mut">Usable at once. Machine code still waits.</span></span>
            </label>
          </fieldset>
          <div class="grid gap-2">
            {#if recipes.length === 0}
              <p class="text-xs text-fg-mut">None yet.</p>
            {:else}
              {#each recipes as recipe (recipe.id)}
                <article id={`reusable-tool-${recipe.id}`} class="rounded-lg border border-line bg-bg-alt/40 p-3 text-xs">
                  <div class="flex min-w-0 items-start justify-between gap-3">
                    <div class="min-w-0">
                      <strong class="break-words text-sm text-fg">{recipe.name}</strong>
                      <p class="mt-1 text-fg-mut line-clamp-2">{recipe.description}</p>
                    </div>
                    <span class="shrink-0 rounded-full bg-surface-2 px-2 py-1 text-xs font-medium text-fg-mut">{recipe.status === "pending" ? "Pending" : recipe.status === "enabled" ? "Enabled" : "Disabled"}</span>
                  </div>
                  <div class="mt-2 flex flex-wrap gap-1" aria-label={`Capabilities for ${recipe.name}`}>
                    {#each recipe.capabilities as capability}
                      <code class="rounded-full bg-bg px-2 py-1 text-[10px] text-brand">{capability}</code>
                    {/each}
                  </div>
                  {#if recipe.status === "pending"}
                    <p class="mt-2 text-fg-mut">Review, then approve.</p>
                  {/if}
                  <div class="mt-3 flex flex-wrap justify-end gap-1.5" aria-label={`Actions for ${recipe.name}`}>
                    <button type="button" onclick={() => runRecipe(recipe)} disabled={recipeBusy[`${recipe.id}:run`] || recipe.status !== "enabled"} aria-busy={recipeBusy[`${recipe.id}:run`]} class="job-action-button min-h-[44px] text-brand hover:border-brand/60 disabled:opacity-40">Run</button>
                    <button type="button" onclick={() => editRecipe(recipe)} class="job-action-button min-h-[44px] hover:border-brand/60">Review</button>
                    {#if recipe.status === "pending"}
                      <button type="button" onclick={() => approveRecipe(recipe)} disabled={recipeBusy[`${recipe.id}:approve`]} aria-busy={recipeBusy[`${recipe.id}:approve`]} class="job-action-button reusable-tool-approve min-h-[44px] hover:border-brand/60 disabled:opacity-40">Approve &amp; enable</button>
                    {:else}
                      <button type="button" onclick={() => toggleRecipe(recipe)} disabled={recipeBusy[`${recipe.id}:status`]} aria-busy={recipeBusy[`${recipe.id}:status`]} class="job-action-button min-h-[44px] hover:border-brand/60 disabled:opacity-40">{recipe.status === "enabled" ? "Disable" : "Enable"}</button>
                    {/if}
                    <button type="button" onclick={() => deleteRecipe(recipe.id)} disabled={recipeBusy[`${recipe.id}:delete`]} aria-busy={recipeBusy[`${recipe.id}:delete`]} class="job-action-button min-h-[44px] text-fg-mut hover:border-red-500/60 hover:text-red-500 disabled:opacity-40">Delete</button>
                  </div>
                </article>
              {/each}
            {/if}
          </div>
          <p class="mt-2 text-xs text-fg-mut" role="status" aria-live="polite">{recipeStatusText}</p>
        </section>

        <section class="rounded-lg border border-line bg-bg px-3 py-3 sm:px-4">
          <span class="block text-xs font-medium text-fg-mut mb-1.5">Starter reusable tools</span>
          <p class="mb-3 text-xs text-fg-mut">Copy one to start. Copies start pending.</p>
          <div class="grid gap-2 sm:grid-cols-2">
            {#each recipeTemplates as template}
              <button type="button" onclick={() => useRecipeTemplate(template)} class="rounded-lg border border-line bg-bg-alt/40 p-3 text-left hover:border-brand/60">
                <strong class="text-sm text-fg">{template.title}</strong>
                <p class="mt-1 text-xs leading-relaxed text-fg-mut">{template.description}</p>
                <div class="mt-2 flex flex-wrap gap-1">
                  {#each template.capabilities as capability}<code class="rounded-full bg-bg px-2 py-1 text-[10px] text-brand">{capability}</code>{/each}
                </div>
              </button>
            {/each}
          </div>
        </section>

        <form onsubmit={submitRecipe} class="rounded-lg border border-line bg-bg px-3 py-3 sm:px-4 grid gap-2">
          <div class="flex items-center justify-between gap-3">
            <span class="block text-xs font-medium text-fg-mut">{editingRecipeId ? "Review reusable tool" : "Create reusable tool manually"}</span>
            {#if editingRecipeId}<button type="button" onclick={resetRecipeForm} class="text-xs text-fg-mut hover:text-fg">Cancel edit</button>{/if}
          </div>
          <input type="text" maxlength={64} placeholder="name_like_this" bind:value={recipeName} class="w-full min-h-[44px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2 focus:outline-none focus:border-brand/60" />
          <textarea rows={2} maxlength={500} placeholder="Description" bind:value={recipeDescription} class="w-full min-h-[64px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2 focus:outline-none focus:border-brand/60"></textarea>
          <textarea rows={4} placeholder="return input;" bind:value={recipeCode} class="font-mono w-full min-h-[112px] rounded-md bg-bg border border-line text-fg text-sm px-3 py-2 focus:outline-none focus:border-brand/60"></textarea>
          <textarea rows={3} placeholder="Input schema JSON" bind:value={recipeInputSchema} class="font-mono w-full min-h-[88px] rounded-md bg-bg border border-line text-fg text-xs px-3 py-2 focus:outline-none focus:border-brand/60"></textarea>
          <textarea rows={2} placeholder="workspace.read" bind:value={recipeCapabilities} class="font-mono w-full min-h-[64px] rounded-md bg-bg border border-line text-fg text-xs px-3 py-2 focus:outline-none focus:border-brand/60"></textarea>
          <button type="submit" class="min-h-[36px] rounded-[7px] bg-fg px-3 py-2 text-xs font-medium text-bg hover:opacity-90 transition-opacity">{editingRecipeId ? "Update reusable tool" : "Save pending reusable tool"}</button>
        </form>
      </div>

      <div hidden={activeSection !== "jobs"}>
    <section id="jobs" class="rounded-lg border border-line bg-bg px-3 py-3 sm:px-4">
      <span class="block text-xs font-medium text-fg-mut mb-1.5">Recurring jobs</span>
      <p class="mb-3 text-xs text-fg-mut">
        Each run goes to a new thread, this thread, or one you pick.
      </p>
      <div class="grid gap-2">
        {#if jobs.length === 0}
          <p class="text-xs text-fg-mut">No recurring jobs yet.</p>
        {:else}
          {#each jobs as job (job.id)}
            {@const lastRun = jobTimeLabel(job.last_run_at, "never run")}
            {@const nextRun = job.status === "paused" ? "paused" : jobTimeLabel(job.next_run_at, "not scheduled")}
            {@const health = classifyJobHealth(job)}
            {@const result = health.label}
            {@const state = job.status === "paused" ? "paused" : "active"}
            {@const threadMode = job.thread_mode ?? "same_session"}
            {@const isEditing = editingJobId === job.id}
            <article class="rounded-lg border border-line bg-bg-alt/40 p-3 text-xs" data-job-item={job.id}>
              <div class="flex min-w-0 items-start justify-between gap-3">
                <strong class="min-w-0 break-words text-sm text-fg">{job.name}</strong>
                <span class="shrink-0 rounded-full bg-surface-2 px-2 py-1 text-[10px] text-fg-mut">{cadenceLabel(job.cadence_secs)}</span>
              </div>
              <div class="mt-1 text-fg-mut line-clamp-2">{job.prompt}</div>
              <div class="mt-2 grid gap-0.5 font-mono text-xs text-fg-mut">
                <div>{state} · next {nextRun}</div>
                <div data-job-destination={threadMode}>{THREAD_MODE_LABELS[threadMode]}</div>
                <div data-job-result={jobResultAttr(health)} data-job-health={health.state} data-job-tone={health.tone}>last {lastRun} · {result}</div>
              </div>
              {#if !isEditing}
                <div class="mt-3 flex flex-wrap justify-end gap-1.5" aria-label={`Actions for ${job.name}`}>
                  <button type="button" onclick={() => openJobEdit(job)} aria-label={`Edit ${job.name}`} title="Edit" class="job-action-button hover:border-brand/60">Edit</button>
                  <button type="button" onclick={() => runJob(job.id)} disabled={jobActionBusy[`${job.id}:run`]} aria-busy={jobActionBusy[`${job.id}:run`]} aria-label={`Run ${job.name} now`} title="Run now" class="job-action-button text-brand hover:border-brand/60 disabled:opacity-40">Run now</button>
                  <button type="button" onclick={() => pauseJob(job)} disabled={jobActionBusy[`${job.id}:pause`]} aria-busy={jobActionBusy[`${job.id}:pause`]} aria-label={job.status === "paused" ? `Resume ${job.name}` : `Pause ${job.name}`} title={job.status === "paused" ? "Resume" : "Pause"} class="job-action-button hover:border-brand/60 disabled:opacity-40">{job.status === "paused" ? "Resume" : "Pause"}</button>
                  <button type="button" onclick={() => deleteJob(job.id)} disabled={jobActionBusy[`${job.id}:delete`]} aria-busy={jobActionBusy[`${job.id}:delete`]} aria-label={`Delete ${job.name}`} title="Delete" class="job-action-button text-fg-mut hover:border-red-500/60 hover:text-red-500 disabled:opacity-40">Delete</button>
                </div>
              {:else}
                <div class="mt-3 grid gap-2 border-t border-line pt-3" data-job-edit={job.id}>
                  <label class="grid gap-1">
                    <span class="text-xs font-medium text-fg-mut">Name</span>
                    <input type="text" maxlength={200} bind:value={editName} class="w-full min-h-[40px] rounded-md bg-bg border border-line text-fg text-sm px-3 py-2 focus:outline-none focus:border-brand/60" />
                  </label>
                  <label class="grid gap-1">
                    <span class="text-xs font-medium text-fg-mut">Prompt</span>
                    <textarea rows={2} maxlength={4000} bind:value={editPrompt} class="w-full min-h-[64px] rounded-md bg-bg border border-line text-fg text-sm px-3 py-2 focus:outline-none focus:border-brand/60"></textarea>
                  </label>
                  <label class="grid gap-1">
                    <span class="text-xs font-medium text-fg-mut">Cadence</span>
                    <select bind:value={editCadence} class="w-full min-h-[40px] rounded-md bg-bg border border-line text-fg text-sm px-3 py-2">
                      <option value="60">Every minute</option>
                      <option value="300">Every 5 minutes</option>
                      <option value="900">Every 15 minutes</option>
                      <option value="3600">Every hour</option>
                      <option value="86400">Every day</option>
                    </select>
                  </label>
                  <label class="grid gap-1">
                    <span class="text-xs font-medium text-fg-mut">Destination</span>
                    <select bind:value={editThreadMode} class="w-full min-h-[40px] rounded-md bg-bg border border-line text-fg text-sm px-3 py-2" aria-label="Run destination">
                      <option value="new_session_per_run">New thread</option>
                      <option value="same_session">This thread</option>
                      <option value="specific_session">Specific thread</option>
                    </select>
                  </label>
                  {#if editThreadMode === "specific_session"}
                    <label class="grid gap-1">
                      <span class="text-xs font-medium text-fg-mut">Thread id</span>
                      <input type="text" bind:value={editSpecificId} placeholder="Paste a thread id" aria-describedby={`edit-thread-help-${job.id}`} class="w-full min-h-[40px] rounded-md bg-bg border border-line text-fg text-sm px-3 py-2 font-mono focus:outline-none focus:border-brand/60" />
                      <span id={`edit-thread-help-${job.id}`} class="text-xs text-fg-mut">Runs in this thread.</span>
                    </label>
                  {/if}
                  <div class="flex flex-wrap justify-end gap-1.5">
                    <button type="button" onclick={closeJobEdit} class="job-action-button text-fg-mut hover:border-line">Cancel</button>
                    <button type="button" onclick={() => saveJobEdit(job)} disabled={jobActionBusy[`${job.id}:edit`]} aria-busy={jobActionBusy[`${job.id}:edit`]} class="job-action-button text-brand hover:border-brand/60 disabled:opacity-40">Save</button>
                  </div>
                  {#if editStatusText}<p class="text-[11px] text-red-500" role="alert">{editStatusText}</p>{/if}
                </div>
              {/if}
            </article>
          {/each}
        {/if}
      </div>
      <form onsubmit={submitJob} class="mt-3 grid gap-2">
        <input
          type="text"
          maxlength={200}
          placeholder="Job name"
          bind:value={jobName}
          class="w-full min-h-[44px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2 focus:outline-none focus:border-brand/60"
        />
        <textarea
          rows={2}
          maxlength={4000}
          placeholder="Prompt to run"
          bind:value={jobPrompt}
          class="w-full min-h-[72px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2 focus:outline-none focus:border-brand/60"
        ></textarea>
        <select bind:value={jobCadence} class="w-full min-h-[44px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2">
          <option value="60">Every minute</option>
          <option value="300">Every 5 minutes</option>
          <option value="900">Every 15 minutes</option>
          <option value="3600">Every hour</option>
          <option value="86400">Every day</option>
        </select>
        <div class="grid gap-1">
          <label for="job-destination" class="text-xs font-medium text-fg-mut">Destination</label>
          <select id="job-destination" bind:value={jobThreadMode} class="w-full min-h-[44px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2">
            <option value="new_session_per_run">New thread each run</option>
            <option value="same_session">This thread</option>
            <option value="specific_session">Specific thread…</option>
          </select>
          {#if jobThreadMode === "specific_session"}
            <label for="job-specific-id" class="mt-1 text-xs font-medium text-fg-mut">Thread id</label>
            <input id="job-specific-id" type="text" bind:value={jobSpecificId} placeholder="Paste a thread id" aria-describedby="job-specific-help" class="w-full min-h-[44px] rounded-md bg-bg border border-line text-fg text-base sm:text-sm px-3 py-2 font-mono focus:outline-none focus:border-brand/60" />
            <span id="job-specific-help" class="text-xs text-fg-mut">Runs in this thread.</span>
          {/if}
        </div>
        <button type="submit" class="min-h-[36px] rounded-[7px] bg-fg px-3 py-2 text-xs font-medium text-bg hover:opacity-90 transition-opacity" disabled={jobSubmitting}>{jobSubmitting ? "Adding…" : "Add recurring job"}</button>
      </form>
      <p class="mt-2 text-xs text-fg-mut" role="status" aria-live="polite">{jobsStatusText}</p>
    </section>

      </div>

      <!-- Conversation starters: the suggestion cards on a new conversation. -->
      <div hidden={activeSection !== "starters"} class="space-y-4">
        <section>
          <h3 class="text-sm font-semibold text-fg">Conversation starters</h3>
          <p class="mt-1 text-xs text-fg-mut">Cards on a new chat. Synced. Save empty to reset.</p>
          <ul class="mt-3 grid gap-3">
            {#each starters as starter, i (i)}
              <li class="rounded-lg border border-line bg-bg-alt/40 p-3">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-medium text-fg-mut">Starter {i + 1}</span>
                  <div class="flex gap-1">
                    <button type="button" class="job-action-button" aria-label={`Move starter ${i + 1} up`} title="Move up" disabled={i === 0} onclick={() => moveStarter(i, -1)}>↑</button>
                    <button type="button" class="job-action-button" aria-label={`Move starter ${i + 1} down`} title="Move down" disabled={i === starters.length - 1} onclick={() => moveStarter(i, 1)}>↓</button>
                    <button type="button" class="job-action-button text-fg-mut hover:border-red-500/60 hover:text-red-500" aria-label={`Remove starter ${i + 1}`} title="Remove" onclick={() => removeStarter(i)}>Remove</button>
                  </div>
                </div>
                <input class="mt-2 block w-full min-w-0 box-border rounded-md border border-line bg-bg px-3 py-2 text-sm text-fg" placeholder="Title (shown on the card)" bind:value={starter.title} maxlength="60" aria-label={`Starter ${i + 1} title`} />
                <input class="mt-2 block w-full min-w-0 box-border rounded-md border border-line bg-bg px-3 py-2 text-xs text-fg-mut" placeholder="Hint (optional subtitle)" bind:value={starter.hint} maxlength="120" aria-label={`Starter ${i + 1} hint`} />
                <textarea class="mt-2 block w-full min-w-0 box-border rounded-md border border-line bg-bg px-3 py-2 text-sm text-fg min-h-[60px]" placeholder="Prompt inserted into the composer when tapped" bind:value={starter.prompt} maxlength="2000" aria-label={`Starter ${i + 1} prompt`}></textarea>
              </li>
            {/each}
          </ul>
          <div class="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" class="job-action-button text-brand hover:border-brand/60" onclick={addStarter} disabled={starters.length >= 8}>Add starter</button>
            <button type="button" class="job-action-button hover:border-brand/60" onclick={saveStarters} disabled={startersSaving} aria-busy={startersSaving}>{startersSaving ? "Saving…" : "Save"}</button>
            <button type="button" class="job-action-button text-fg-mut hover:border-brand/60" onclick={() => { starters = []; }} title="Clear all, then Save to restore defaults">Clear</button>
          </div>
          <p class="mt-2 text-xs text-fg-mut" role="status" aria-live="polite">{startersStatus}</p>
        </section>
      </div>

      <!-- Health + Connectors panels live in other Svelte mounts and are
           relocated into this stable slot by the mount effect. -->
      <div hidden={activeSection !== "connections"} class="space-y-6">
        <MachinesPanel active={open && activeSection === "connections"} />
        <div id="settings-extras-slot" class="space-y-4"></div>
      </div>

    <!-- Footer: theme cycle + gitlab link -->
    <footer class="pt-3 mt-1 flex flex-col items-center gap-2">
      <button
        type="button"
        onclick={cycleTheme}
        aria-label="Cycle theme"
        title="Cycle theme (system → light → dark)"
        data-theme={themeState.pref}
        class="inline-flex items-center justify-center w-7 h-7 rounded-md text-fg-mut/70 hover:text-fg hover:bg-surface-2 active:bg-surface-3 transition-colors"
      >
        {#if themeState.pref === "system"}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 8a2.83 2.83 0 0 0 4 4 4 4 0 1 1-4-4Z" />
            <path d="M12 2v2" />
            <path d="M12 20v2" />
            <path d="m4.93 4.93 1.41 1.41" />
            <path d="m17.66 17.66 1.41 1.41" />
            <path d="M2 12h2" />
            <path d="M20 12h2" />
            <path d="m6.34 17.66-1.41 1.41" />
            <path d="m19.07 4.93-1.41 1.41" />
          </svg>
        {:else if themeState.pref === "light"}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2" />
            <path d="M12 20v2" />
            <path d="m4.93 4.93 1.41 1.41" />
            <path d="m17.66 17.66 1.41 1.41" />
            <path d="M2 12h2" />
            <path d="M20 12h2" />
            <path d="m6.34 17.66-1.41 1.41" />
            <path d="m19.07 4.93-1.41 1.41" />
          </svg>
        {:else}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        {/if}
      </button>
      <a
        href="https://github.com/acoyfellow/my-ax"
        target="_blank"
        rel="noopener"
        class="inline-flex min-h-6 items-center gap-1.5 text-xs text-fg-mut/70 hover:text-fg-mut transition-colors"
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.9 1.3 3.6 1 .1-.8.4-1.4.8-1.7-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.3 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.7 1.7.2 2.9.1 3.2.8.9 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"/>
        </svg>
        <span>github.com/acoyfellow/my-ax</span>
      </a>
    </footer>
    </div>
  </div>
</dialog>

<style>
  .settings-command {
    position: fixed;
    inset: max(0.5rem, env(safe-area-inset-top)) auto auto 50%;
    height: min(760px, calc(100dvh - 1rem));
    margin: 0;
    transform: translateX(-50%);
    border-radius: 18px;
    box-shadow: 0 28px 80px rgb(0 0 0 / 0.32), 0 2px 10px rgb(0 0 0 / 0.12);
  }

  .settings-command[open] {
    display: flex;
    flex-direction: column;
    animation: settings-modal-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .settings-command::backdrop {
    background: rgb(0 0 0 / 0.38);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
  }

  @keyframes settings-modal-in {
    from { opacity: 0; transform: translateX(-50%) translateY(6px) scale(0.985); }
    to { opacity: 1; transform: translateX(-50%) translateY(0) scale(1); }
  }

  @media (prefers-reduced-motion: reduce) {
    .settings-command[open] { animation: none; }
  }

  .settings-header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    min-height: 68px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
  }

  .settings-search {
    display: flex;
    min-width: 0;
    flex: 1;
    align-items: center;
    gap: 10px;
    height: 42px;
    padding: 0 10px 0 12px;
    color: var(--fg-mut);
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--bg);
    transition: border-color 120ms, box-shadow 120ms, background 120ms;
  }

  .settings-search:focus-within {
    color: var(--fg);
    border-color: color-mix(in srgb, var(--brand) 70%, var(--line));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent);
  }

  .settings-search input {
    min-width: 0;
    flex: 1;
    height: 100%;
    padding: 0;
    border: 0;
    border-radius: 0;
    outline: 0;
    color: var(--fg);
    background: transparent;
    font: inherit;
    font-size: 15px;
    box-shadow: none;
    appearance: none;
  }

  .settings-search input::-webkit-search-cancel-button { display: none; }
  .settings-search input::placeholder { color: color-mix(in srgb, var(--fg-mut) 78%, transparent); }

  .settings-search kbd,
  .settings-close {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    min-height: 28px;
    padding: 0 8px;
    color: var(--fg-mut);
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--bg-alt);
    font-family: 'JetBrains Mono Variable', 'JetBrains Mono', monospace;
    font-size: 10px;
    line-height: 1;
    box-shadow: none;
  }

  .settings-close {
    min-height: 32px;
    padding-inline: 11px;
    background: var(--bg);
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    transition: color 120ms, border-color 120ms, background 120ms;
  }

  .settings-close:hover {
    color: var(--fg);
    border-color: color-mix(in srgb, var(--fg-mut) 55%, var(--line));
    background: var(--surface-2);
  }

  .settings-layout {
    grid-template-rows: auto minmax(0, 1fr);
    background: var(--bg-alt);
  }

  .settings-nav {
    background: color-mix(in srgb, var(--bg) 68%, var(--bg-alt));
    scrollbar-width: none;
  }

  .settings-nav::-webkit-scrollbar { display: none; }

  .settings-nav-item {
    position: relative;
    color: var(--fg-mut);
    border: 1px solid transparent;
    border-radius: 7px;
    transition: color 120ms, border-color 120ms, background 120ms;
  }

  .settings-nav-item:hover {
    color: var(--fg);
    background: color-mix(in srgb, var(--surface-2) 70%, transparent);
  }

  .settings-nav-item.is-active {
    color: var(--fg);
    border-color: var(--line);
    background: var(--bg);
    box-shadow: none;
  }

  .settings-nav-item.is-active::before {
    content: "";
    position: absolute;
    top: 9px;
    bottom: 9px;
    left: -1px;
    width: 2px;
    border-radius: 2px;
    background: var(--brand);
  }

  .job-action-button {
    display: inline-flex;
    min-height: 32px;
    align-items: center;
    justify-content: center;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--bg);
    padding: 0 12px;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1;
    transition: border-color 120ms, color 120ms, background 120ms;
  }

  .job-action-button:hover { background: var(--surface-2); }

  .job-action-button.reusable-tool-approve {
    border-color: var(--brand);
    background: var(--brand);
    color: white;
  }

  .job-action-button.reusable-tool-approve:hover { background: #d96d16; }

  .job-action-button:focus-visible {
    outline: 2px solid rgba(246, 130, 31, 0.7);
    outline-offset: 2px;
  }

  .settings-icon-action {
    display: inline-flex;
    width: 32px;
    height: 32px;
    align-items: center;
    justify-content: center;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--bg);
    font-size: 14px;
    font-weight: 500;
    transition: border-color 120ms, color 120ms, background 120ms;
  }

  .settings-icon-action:hover {
    background: var(--surface-2);
  }

  .settings-icon-action:focus-visible {
    outline: 2px solid rgba(246, 130, 31, 0.7);
    outline-offset: 2px;
  }

  .settings-content {
    background: var(--bg-alt);
    scrollbar-gutter: stable;
  }

  @media (min-width: 640px) {
    .settings-command { top: 6vh; }
    .settings-layout {
      grid-template-columns: 190px minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr);
    }
  }

  @media (max-width: 639px) {
    .settings-command {
      width: calc(100vw - 1rem);
      height: calc(100dvh - max(1rem, env(safe-area-inset-top) + env(safe-area-inset-bottom)));
      max-height: calc(100dvh - max(1rem, env(safe-area-inset-top) + env(safe-area-inset-bottom)));
      border-radius: 14px;
    }
    .settings-header { min-height: 60px; padding: 9px; gap: 8px; }
    .settings-search { height: 40px; }
    .settings-close { min-height: 40px; }
    .settings-nav-item.is-active::before { display: none; }
  }
</style>
