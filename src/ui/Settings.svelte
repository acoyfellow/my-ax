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
  import OidcIdentityPanel from "./OidcIdentityPanel.svelte";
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
  import { ACCENT_PRESETS, accentShades, DEFAULT_ACCENT, looksLikeAwait, normalizeAccent } from "../accent";
  import { ACCENT_EVENT, applyAccent, currentAccent, saveAccent } from "./accent-client";
  import { DEFAULT_LINK_OPEN_MODE, LINK_OPEN_MODES, type LinkOpenMode } from "../link-open";
  import { currentLinkOpenMode, LINK_OPEN_EVENT, saveLinkOpenMode } from "./link-open-client";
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
    const syncAccent = () => { accent = currentAccent(); accentHex = accent.startsWith("#") ? accent : accentShades(accent).dark; };
    syncAccent();
    window.addEventListener(ACCENT_EVENT, syncAccent);
    const syncLinkOpen = () => { linkOpen = currentLinkOpenMode(); };
    syncLinkOpen();
    window.addEventListener(LINK_OPEN_EVENT, syncLinkOpen);
    return () => {
      window.removeEventListener(ACCENT_EVENT, syncAccent);
      window.removeEventListener(LINK_OPEN_EVENT, syncLinkOpen);
    };
  });

  // ── links ───────────────────────────────────────────────────────────
  let linkOpen = $state<LinkOpenMode>(DEFAULT_LINK_OPEN_MODE);
  let linkOpenError = $state("");
  async function chooseLinkOpen(mode: LinkOpenMode) {
    linkOpenError = "";
    try { await saveLinkOpenMode(mode); }
    catch { linkOpenError = "Could not save where links open."; }
  }

  // ── accent ──────────────────────────────────────────────────────────
  let accent = $state(DEFAULT_ACCENT);
  let accentHex = $state(accentShades(DEFAULT_ACCENT).dark);
  let accentError = $state("");
  let accentBeforeDrag: string | null = null;
  function previewAccent(value: string) {
    accentBeforeDrag ??= currentAccent();
    applyAccent(value);
  }
  async function chooseAccent(value: string) {
    const previous = accentBeforeDrag ?? currentAccent();
    accentBeforeDrag = null;
    accentError = "";
    if (!normalizeAccent(value)) {
      accentError = "Use a hex color such as #d9382e.";
      return;
    }
    try { await saveAccent(value, previous); }
    catch { accentError = "Could not save the accent color."; }
  }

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
  let expandedComputerId = $state<string | null>(null);
  let lastActiveElement: HTMLElement | null = null;
  let mobileIndexOpen = $state(false);
  let modelSearchExpanded = $state(false);
  const sections = [
    { id: "general" as const, group: "preferences" as const, label: "General", hint: "Model, alerts", keywords: "links urls open browser kitesurf container theme dark light system model reasoning instructions prompt notifications push alerts token usage web platform wake lock haptics location ios iphone widgets shortcuts install pwa account" },
    { id: "capabilities" as const, group: "preferences" as const, label: "Capabilities", hint: "Agent tools", keywords: "tools workspace browser recall decisions boundaries permissions" },
    { id: "artifacts" as const, group: "preferences" as const, label: "Widgets", hint: "Saved widgets", keywords: "artifacts library desk dashboard html preview install app" },
    { id: "recipes" as const, group: "automation" as const, label: "Reusable tools", hint: "Saved code", keywords: "recipes work_code approval auto-enable review pending starter templates" },
    { id: "skills" as const, group: "automation" as const, label: "Skills & commands", hint: "Your / menu", keywords: "slash commands markdown import prompt skill" },
    { id: "jobs" as const, group: "automation" as const, label: "Recurring jobs", hint: "Schedules", keywords: "cron schedule cadence thread pause resume run" },
    { id: "starters" as const, group: "automation" as const, label: "Starters", hint: "New chat ideas", keywords: "conversation prompts cards suggestions" },
    { id: "computers" as const, group: "infrastructure" as const, label: "Computers", hint: "Desktops", keywords: "sandbox desktop vnc screen snapshot backup" },
    { id: "connections" as const, group: "infrastructure" as const, label: "Connections", hint: "Machines, services", keywords: "machinectl mcp servers connectors oauth laptop bridge" },
  ];
  const sectionGroups = [
    { id: "preferences" as const, label: "Preferences" },
    { id: "automation" as const, label: "Automation" },
    { id: "infrastructure" as const, label: "Infrastructure" },
  ];
  const activeSectionMeta = $derived(sections.find((section) => section.id === activeSection) ?? sections[0]);
  const queryMatchesWebPlatform = $derived.by(() => {
    const q = settingsQuery.trim().toLowerCase();
    return Boolean(q) && /(web|platform|wake|screen|voice|storage|data|persist|tab|keyboard|scroll|location|desk|haptic|transition)/.test(q);
  });
  const queryMatchesIos = $derived.by(() => {
    const q = settingsQuery.trim().toLowerCase();
    return Boolean(q) && /(ios|iphone|shortcut|nfc|scriptable|home screen)/.test(q);
  });
  const queryMatchesInstructions = $derived.by(() => {
    const q = settingsQuery.trim().toLowerCase();
    return Boolean(q) && /(instruction|system|prompt|persona|default)/.test(q);
  });
  function sectionBadge(id: (typeof sections)[number]["id"]): string {
    if (id === "artifacts" && artifacts.length > 0) return String(artifacts.length);
    if (id === "computers" && computers.length > 0) return String(computers.length);
    if (id === "recipes") {
      const pending = recipes.filter((r) => r.status === "pending").length;
      if (pending > 0) return `${pending} new`;
      if (recipes.length > 0) return String(recipes.length);
    }
    if (id === "jobs" && jobs.length > 0) return String(jobs.length);
    return "";
  }
  function selectSection(id: (typeof sections)[number]["id"]) {
    activeSection = id;
    mobileIndexOpen = false;
  }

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
    const recipeMatch = recipes.some((recipe) => (recipe.name + " " + recipe.description).toLowerCase().includes(query));
    const jobMatch = jobs.some((job) => (job.name + " " + job.prompt).toLowerCase().includes(query));
    return sections.filter((section) =>
      (section.label + " " + section.hint + " " + section.keywords).toLowerCase().includes(query) ||
      (section.id === "artifacts" && artifactMatch) ||
      (section.id === "recipes" && recipeMatch) ||
      (section.id === "jobs" && jobMatch),
    );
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

  const sectionSyncedAt: Record<string, number> = {};

  function syncSectionData(section: SettingsSection, requestedRecipeName?: string | null) {
    const now = Date.now();
    const fresh = (key: string) => !requestedRecipeName && sectionSyncedAt[key] && now - sectionSyncedAt[key] < 3000;
    if (section === "jobs" && !fresh("jobs")) {
      sectionSyncedAt.jobs = now;
      refreshJobs();
    } else if (section === "artifacts" && !fresh("artifacts")) {
      sectionSyncedAt.artifacts = now;
      void refreshArtifacts();
      void refreshDeskApp();
    } else if (section === "computers" && !fresh("computers")) {
      sectionSyncedAt.computers = now;
      void refreshComputers();
    } else if (section === "starters" && !fresh("starters")) {
      sectionSyncedAt.starters = now;
      void refreshStarters();
    } else if (section === "recipes" && !fresh("recipes")) {
      sectionSyncedAt.recipes = now;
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
  }

  $effect(() => {
    if (!open) return;
    syncSectionData(activeSection);
  });

  function openDrawer(event?: Event) {
    lastActiveElement = document.activeElement as HTMLElement | null;
    window.dispatchEvent(new CustomEvent("my-ax:overlays-close", { detail: { except: "settings" } }));
    const detail = event instanceof CustomEvent ? event.detail as { section?: string; recipeName?: string } : undefined;
    const query = new URL(window.location.href).searchParams;
    const requestedSection = detail?.section ?? query.get("section");
    const requestedRecipeName = detail?.recipeName ?? query.get("recipe");
    if (requestedSection === "general" || requestedSection === "model") activeSection = "general";
    if (requestedSection === "capabilities") activeSection = "capabilities";
    if (requestedSection === "recipes") activeSection = "recipes";
    if (requestedSection === "artifacts") activeSection = "artifacts";
    if (requestedSection === "computers") activeSection = "computers";
    if (requestedSection === "jobs") activeSection = "jobs";
    if (requestedSection === "starters") activeSection = "starters";
    if (requestedSection === "connections") activeSection = "connections";
    if (requestedSection === "skills") activeSection = "skills";
    mobileIndexOpen = false;
    open = true;
    syncSectionData(activeSection, requestedRecipeName);
    tick().then(() => {
      if (dialogEl && !dialogEl.open) dialogEl.showModal();
      dialogEl?.focus({ preventScroll: true });
    });
  }
  function closeDrawer(restoreFocus = true) {
    open = false;
    settingsQuery = "";
    mobileIndexOpen = false;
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
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      searchInput?.focus();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const target = e.target as HTMLElement | null;
      const inNavOrSearch = Boolean(target?.closest(".settings-nav, .settings-search"));
      if (!inNavOrSearch) return;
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
    if (!(await confirmDialog({ title: "Save files?", body: "This runs a backup and may wake this desktop. Compute charges may apply.", confirmLabel: "Run backup" }))) return;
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
  async function setThemePref(next: "system" | "light" | "dark") {
    if (themeState.pref === next) return;
    const prev = themeState.pref;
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
  async function cycleTheme() {
    await setThemePref(nextTheme(themeState.pref));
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
  tabindex="-1"
  data-open={open ? "1" : "0"}
  aria-labelledby="settings-title"
  class="settings-command z-50 overflow-hidden p-0 text-fg"
  onclick={(event) => event.target === event.currentTarget && closeDrawer()}
  oncancel={(event) => { event.preventDefault(); closeDrawer(); }}
  onclose={() => { if (open) closeDrawer(); }}
>
  <header class="settings-header safe-area-appbar">
    <div class="settings-header__left">
      <button
        type="button"
        class="settings-mobile-nav-btn sm:hidden"
        onclick={() => { mobileIndexOpen = !mobileIndexOpen; }}
        aria-label={mobileIndexOpen ? `Back to ${activeSectionMeta.label}` : "All settings sections"}
      >
        {#if mobileIndexOpen}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
          <span>{activeSectionMeta.label}</span>
        {:else}
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
          <span>Settings</span>
        {/if}
      </button>
      <h2 id="settings-title" class="settings-title hidden sm:block">Settings</h2>
    </div>

    <div class="settings-search">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>
      </svg>
      <input
        bind:this={searchInput}
        bind:value={settingsQuery}
        type="search"
        placeholder="Search settings…"
        aria-label="Search settings"
      />
      {#if settingsQuery}
        <button
          type="button"
          class="settings-search__clear"
          onclick={() => { settingsQuery = ""; searchInput?.focus(); }}
          aria-label="Clear search"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      {:else}
        <kbd class="hidden sm:inline-flex">⌘K</kbd>
      {/if}
    </div>

    <button type="button" onclick={() => closeDrawer()} class="settings-close" aria-label="Close settings" title="Close (Esc)">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M18 6 6 18M6 6l12 12"/>
      </svg>
    </button>
  </header>

  <div class="settings-layout" class:is-mobile-index={mobileIndexOpen}>
    <aside class="settings-sidebar">
      <nav aria-label="Settings sections" class="settings-nav">
        {#each sectionGroups as group}
          {@const groupItems = visibleSections.filter((s) => s.group === group.id)}
          {#if groupItems.length > 0}
            <div class="settings-nav-group">
              <div class="settings-nav-group__label">{group.label}</div>
              <div class="settings-nav-group__list">
                {#each groupItems as section (section.id)}
                  {@const badge = sectionBadge(section.id)}
                  <button
                    type="button"
                    onclick={() => selectSection(section.id)}
                    aria-current={activeSection === section.id ? "page" : undefined}
                    class="settings-nav-item"
                    class:is-active={activeSection === section.id}
                  >
                    <span class="settings-nav-icon" aria-hidden="true">
                      {#if section.id === "general"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>
                      {:else if section.id === "capabilities"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>
                      {:else if section.id === "artifacts"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
                      {:else if section.id === "recipes"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>
                      {:else if section.id === "skills"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2Z"/></svg>
                      {:else if section.id === "jobs"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
                      {:else if section.id === "starters"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                      {:else if section.id === "computers"}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
                      {:else}
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                      {/if}
                    </span>
                    <span class="settings-nav-label">{section.label}</span>
                    {#if badge}
                      <span class="settings-nav-badge">{badge}</span>
                    {/if}
                    <svg class="settings-nav-chevron sm:hidden" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        {/each}
        {#if visibleSections.length === 0}
          <p class="px-3 py-4 text-xs text-fg-mut">No settings match "{settingsQuery}".</p>
        {/if}
      </nav>

      <footer class="settings-sidebar-footer">
        {#if identityEmail}
          <div class="settings-identity-pill" title={identityEmail}>
            <span class="settings-identity-avatar" aria-hidden="true">{identityEmail.slice(0, 1).toUpperCase()}</span>
            <span class="truncate text-xs text-fg-mut">{identityEmail}</span>
          </div>
        {/if}
        <div class="flex items-center justify-between gap-2">
          <a
            href="https://github.com/acoyfellow/my-ax"
            target="_blank"
            rel="noopener"
            class="inline-flex min-h-6 items-center gap-1.5 text-xs text-fg-mut hover:text-fg"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.9 1.3 3.6 1 .1-.8.4-1.4.8-1.7-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.3 1.2-3.2-.1-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.7 1.7.2 2.9.1 3.2.8.9 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"/>
            </svg>
            <span>github.com/acoyfellow/my-ax</span>
          </a>
        </div>
      </footer>
    </aside>

    <div class="settings-content" data-settings-scroll>
      <div class="settings-pane" hidden={activeSection !== "general"}>
        <header class="settings-pane-header">
          <h3 class="settings-pane-title">General</h3>
          <p class="settings-pane-subtitle">Appearance, default model, notifications, and device behavior.</p>
        </header>

        <section class="settings-group">
          <h4 class="settings-group-label">Appearance</h4>
          <div class="settings-card">
            <div class="settings-row settings-row--mobile-stack">
              <div class="min-w-0 flex-1">
                <span class="block text-[13.5px] font-medium text-fg">Theme</span>
                <span class="settings-desc">Match your OS or lock light or dark mode.</span>
              </div>
              <div class="settings-segmented" role="group" aria-label="Theme preference" data-theme={themeState.pref}>
                {#each ([
                  { id: "system", label: "System" },
                  { id: "light", label: "Light" },
                  { id: "dark", label: "Dark" },
                ] as const) as opt}
                  <button
                    type="button"
                    onclick={() => setThemePref(opt.id)}
                    aria-pressed={themeState.pref === opt.id}
                    class="settings-segmented__btn"
                    class:is-active={themeState.pref === opt.id}
                  >
                    {opt.label}
                  </button>
                {/each}
              </div>
            </div>
            <div class="settings-row settings-row--mobile-stack">
              <div class="min-w-0 flex-1">
                <span class="block text-[13.5px] font-medium text-fg">Accent color</span>
                <span class="settings-desc">Send button, notification badge, links and highlights. The waiting-for-you dot stays yellow.</span>
                {#if accentError}<span class="settings-desc" role="alert">{accentError}</span>
                {:else if looksLikeAwait(accent)}<span class="settings-desc">This is close to the yellow waiting-for-you dot, so the two will be hard to tell apart.</span>{/if}
              </div>
              <div class="accent-picker" role="group" aria-label="Accent color">
                {#each Object.entries(ACCENT_PRESETS) as [id, preset] (id)}
                  <button
                    type="button"
                    class="accent-swatch"
                    style={`--swatch-dark:${preset.dark};--swatch-light:${preset.light}`}
                    aria-label={preset.label}
                    title={preset.label}
                    aria-pressed={accent === id}
                    onclick={() => chooseAccent(id)}
                  ></button>
                {/each}
                <input
                  type="color"
                  class="accent-color"
                  aria-label="Pick a custom accent color"
                  value={accentHex}
                  oninput={(event) => previewAccent(event.currentTarget.value)}
                  onchange={(event) => chooseAccent(event.currentTarget.value)}
                />
                <input
                  type="text"
                  class="accent-hex"
                  aria-label="Accent hex color"
                  spellcheck="false"
                  autocapitalize="off"
                  maxlength="7"
                  value={accentHex}
                  onchange={(event) => chooseAccent(event.currentTarget.value)}
                />
              </div>
            </div>
          </div>
        </section>

        <section class="settings-group">
          <h4 class="settings-group-label">Links</h4>
          <div class="settings-card">
            <div class="settings-row settings-row--mobile-stack">
              <div class="min-w-0 flex-1">
                <span class="block text-[13.5px] font-medium text-fg">Open chat links in</span>
                <span class="settings-desc">{LINK_OPEN_MODES[linkOpen].hint}</span>
                {#if linkOpenError}<span class="settings-desc" role="alert">{linkOpenError}</span>{/if}
              </div>
              <div class="settings-segmented" role="group" aria-label="Open chat links in">
                {#each Object.entries(LINK_OPEN_MODES) as [id, mode] (id)}
                  <button
                    type="button"
                    onclick={() => chooseLinkOpen(id as LinkOpenMode)}
                    aria-pressed={linkOpen === id}
                    class="settings-segmented__btn"
                    class:is-active={linkOpen === id}
                  >
                    {mode.label}
                  </button>
                {/each}
              </div>
            </div>
          </div>
        </section>

        <section class="settings-group">
          <h4 class="settings-group-label">Agent &amp; model</h4>
          <div class="settings-card">
            <div class="settings-row settings-row--stack">
              <div class="flex items-center justify-between gap-2 w-full">
                <label for="drawer-model" class="text-[13.5px] font-medium text-fg">Default model</label>
                <button
                  type="button"
                  class="settings-link-btn"
                  onclick={() => { modelSearchExpanded = !modelSearchExpanded; }}
                >
                  {modelSearchExpanded ? "Hide catalog search" : "Search full catalog"}
                </button>
              </div>
              <select
                id="drawer-model"
                bind:value={modelState.current}
                onchange={onModelChange}
                class="settings-field"
              >
                {#each allModels as m (m.id)}
                  <option value={m.id} data-reasoning={m.reasoning ? "1" : ""}>
                    {shortName(m.label || m.id)}
                  </option>
                {/each}
              </select>

              <div class="w-full" hidden={!modelSearchExpanded && !modelSearch && modelSearchResults.length === 0}>
                <input
                  type="search"
                  placeholder="Search models"
                  aria-label="Search models"
                  autocomplete="off"
                  value={modelSearch}
                  oninput={onModelSearchInput}
                  class="settings-field mt-2"
                />
                <div class="mt-1.5 grid gap-1" aria-live="polite">
                  {#if modelSearchMsg}
                    <div class="text-xs text-fg-mut px-1">{modelSearchMsg}</div>
                  {/if}
                  {#each modelSearchResults as m (m.id)}
                    <button
                      type="button"
                      onclick={() => chooseFromCatalog(m)}
                      class="w-full text-left rounded-lg border border-line bg-bg-alt px-3 py-2 text-xs text-fg hover:border-brand/60"
                    >
                      {m.label && m.label !== m.id ? `${m.label} · ${m.id}` : m.id}
                    </button>
                  {/each}
                </div>
              </div>
            </div>

            {#if selectedSupportsReasoning}
              <div class="settings-row settings-row--mobile-stack">
                <div class="min-w-0 flex-1">
                  <span class="block text-[13.5px] font-medium text-fg">Reasoning effort</span>
                  <span class="settings-desc">Higher effort thinks longer before replying.</span>
                </div>
                <div class="settings-segmented" role="group" aria-label="Reasoning effort">
                  {#each (["low", "medium", "high"] as const) as v}
                    <button
                      type="button"
                      onclick={() => pickReasoning(v as Reasoning)}
                      data-active={modelState.reasoning === v ? "1" : "0"}
                      aria-pressed={modelState.reasoning === v}
                      class="settings-segmented__btn capitalize"
                      class:is-active={modelState.reasoning === v}
                    >
                      {v}
                    </button>
                  {/each}
                </div>
              </div>
            {/if}

            <details class="settings-inner-disclosure" open={queryMatchesInstructions || Boolean(ownerInstructionsStatus)}>
              <summary class="settings-inner-summary">
                <div class="min-w-0 flex-1">
                  <span class="block text-[13.5px] font-medium text-fg">Default instructions</span>
                  <span class="block text-xs text-fg-mut mt-0.5">Applied to every new reply across chats.</span>
                </div>
                <span class="settings-status-pill">{ownerInstructions.trim() ? "Custom" : "Default"}</span>
                <svg class="settings-disclosure-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
              </summary>
              <div class="px-4 pb-4 pt-1 space-y-2.5">
                <label for="owner-instructions" class="sr-only">Default instructions</label>
                <textarea
                  id="owner-instructions"
                  maxlength="4000"
                  rows="5"
                  bind:value={ownerInstructions}
                  oninput={() => { ownerInstructionsRevision += 1; ownerInstructionsStatus = "Not saved"; }}
                  class="settings-textarea"
                  placeholder="How should My AX respond by default?"
                ></textarea>
                <p class="text-xs text-fg-mut">Applies to every chat from its next reply. Safety rules stay fixed.</p>
                <div class="flex flex-wrap items-center gap-2">
                  <button type="button" onclick={saveOwnerInstructions} class="settings-btn-primary">Save instructions</button>
                  <button type="button" onclick={resetOwnerInstructions} class="job-action-button hover:border-brand/60">Reset to default</button>
                  {#if ownerInstructionsStatus}<span class="text-xs text-fg-mut" aria-live="polite">{ownerInstructionsStatus}</span>{/if}
                </div>
              </div>
            </details>
          </div>
        </section>

        <section class="settings-group">
          <h4 class="settings-group-label">Notifications &amp; app</h4>
          <div class="settings-card">
            <div class="settings-row settings-row--mobile-stack">
              <div class="min-w-0 flex-1">
                <span class="block text-[13.5px] font-medium text-fg">Push notifications</span>
                <span class="settings-desc">{pushStatus || "Get alerted when runs finish or need a decision."}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                {#if pushState === "denied" || pushState === "unsupported"}
                  <span class="settings-blocked-pill" class:is-warn={pushState === "denied"} role="status">
                    {#if pushState === "denied"}
                      <span class="settings-status-dot" aria-hidden="true"></span>
                      <span>Blocked</span>
                    {:else}
                      <span>Not supported</span>
                    {/if}
                  </span>
                {:else}
                  <button
                    type="button"
                    onclick={() => enablePush(pushNeedsRelink)}
                    disabled={pushState === "enabled"}
                    class="job-action-button hover:border-brand/60 disabled:opacity-50"
                  >
                    {pushState === "enabled"
                      ? "Push enabled"
                      : pushNeedsRelink
                        ? "Relink push"
                        : "Enable push"}
                  </button>
                {/if}
                {#if pushState === "enabled"}
                  <button type="button" onclick={testPush} class="job-action-button hover:border-brand/60">Send test push</button>
                  <button type="button" onclick={() => enablePush(true)} class="job-action-button text-fg-mut hover:border-brand/60 hover:text-fg">Relink push</button>
                {/if}
              </div>
            </div>

            {#if showInstall}
              <div class="settings-row settings-row--mobile-stack">
                <div class="min-w-0 flex-1">
                  <span class="block text-[13.5px] font-medium text-fg">Install app</span>
                  {#if installHelp}
                    <span class="settings-desc">{installHelp}</span>
                  {/if}
                </div>
                {#if installPromptEvent}
                  <button type="button" onclick={installPwa} class="settings-btn-primary">Install my · ax</button>
                {:else}
                  <span class="settings-blocked-pill">Web app</span>
                {/if}
              </div>
            {/if}
          </div>
        </section>

        <section class="settings-group">
          <h4 class="settings-group-label">Device &amp; usage</h4>
          <div class="space-y-2.5">
            <WebPlatform expanded={queryMatchesWebPlatform} />
            <IosWidgetsPanel {open} expanded={queryMatchesIos} />
            <TokenUsage {open} />
          </div>
        </section>
      </div>

      <div class="settings-pane" hidden={activeSection !== "capabilities"}>
        <header class="settings-pane-header">
          <h3 class="settings-pane-title">Agent tools</h3>
          <p class="settings-pane-subtitle">Tools, not keys. Every capability has a clear boundary.</p>
        </header>
        <div class="grid gap-3 sm:grid-cols-2">
          {#each capabilityGroups as group}
            <section class="flex flex-col rounded-xl border border-line bg-bg p-3.5">
              <div class="flex items-baseline justify-between gap-2">
                <h4 class="text-[13px] font-semibold text-fg">{group.title}</h4>
                <span class="text-[11px] text-fg-mut">{group.summary}</span>
              </div>
              <ul class="mt-3 grid gap-2">
                {#each group.items as item}
                  <li class="rounded-lg border border-line/60 bg-bg-alt/50 px-3 py-2">
                    <strong class="block text-xs font-medium text-fg">{item.name}</strong>
                    <code class="mt-0.5 block break-words font-mono text-[10.5px] leading-snug text-brand">{item.tools}</code>
                    <p class="mt-1 text-[11.5px] leading-snug text-fg-mut">{item.description}</p>
                  </li>
                {/each}
              </ul>
            </section>
          {/each}
        </div>
        <section class="rounded-xl border border-line bg-bg p-3.5">
          <h4 class="text-[13px] font-semibold text-fg">Boundaries</h4>
          <ul class="mt-2 grid gap-1.5 text-xs leading-relaxed text-fg-mut sm:grid-cols-2">
            <li>Files are shared across chats.</li>
            <li>The browser has no cookies.</li>
            <li>Machines use their own accounts.</li>
            <li>Child agents only read.</li>
            <li>Code calls named tools only.</li>
          </ul>
        </section>
      </div>

      <div class="settings-pane" hidden={activeSection !== "computers"}>
        <header class="settings-pane-header flex items-start justify-between gap-3">
          <div>
            <h3 class="settings-pane-title">Computers</h3>
            <p class="settings-pane-subtitle">Browsing does not wake desktops. Open starts a live view in a new tab.</p>
          </div>
          <div class="flex shrink-0 gap-1.5">
            <button type="button" onclick={createComputer} class="settings-btn-primary">New</button>
            <button type="button" onclick={refreshComputers} class="job-action-button hover:border-brand/60" disabled={computersLoading}>Refresh</button>
          </div>
        </header>
        {#if computersLoading && computers.length === 0}
          <p class="text-xs text-fg-mut">Loading computers…</p>
        {:else if computers.length === 0}
          <section class="settings-empty">
            <strong class="block text-sm font-medium text-fg">No computers yet</strong>
            <p class="mt-1 text-xs text-fg-mut">Ask the agent: “make me a computer”, or click New above.</p>
          </section>
        {:else}
          <div class="computer-list grid gap-3">
            {#each computers as computer (computer.computer_id)}
              {@const menuOpen = expandedComputerId === computer.computer_id}
              <section class="overflow-hidden rounded-xl border border-line bg-bg" data-computer-card={computer.computer_id}>
                <div class="flex items-center justify-between gap-3 p-3.5">
                  <div class="min-w-0 flex-1">
                    <strong class="block truncate text-sm text-fg" title={computer.title || computer.computer_id}>{computer.title || computer.computer_id}</strong>
                    <span class="block truncate text-xs text-fg-mut">{computer.backup_id ? "Saved snapshot" : "No snapshot"} · Status unknown</span>
                    <span class="block truncate text-xs text-fg-mut">Updated {computer.updated_at}</span>
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    <button type="button" aria-label={"Open " + (computer.title || computer.computer_id)} class="job-action-button" onclick={() => window.open("/api/computers/" + encodeURIComponent(computer.computer_id) + "/screen/", "_blank", "noopener,noreferrer")}>Open</button>
                    <button
                      type="button"
                      class="job-action-button"
                      aria-label={"More actions for " + (computer.title || computer.computer_id)}
                      aria-expanded={menuOpen}
                      onclick={() => (expandedComputerId = menuOpen ? null : computer.computer_id)}
                    >•••</button>
                  </div>
                </div>
                {#if menuOpen}
                  <div class="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-bg-sub/40 px-3.5 py-2.5" data-computer-actions={computer.computer_id}>
                    <button type="button" class="job-action-button" onclick={() => snapshotComputer(computer)}>Save files</button>
                    <button type="button" class="job-action-button" onclick={() => renameComputer(computer)}>Rename</button>
                    <button type="button" class="job-action-button text-red-500" onclick={() => deleteComputer(computer)}>Delete</button>
                  </div>
                {/if}
              </section>
            {/each}
          </div>
        {/if}
        {#if computerStatus}<p class="text-xs text-fg-mut" role="status" aria-live="polite">{computerStatus}</p>{/if}
      </div>

      <div class="settings-pane" hidden={activeSection !== "artifacts"}>
        <header class="settings-pane-header flex items-start justify-between gap-3">
          <div>
            <h3 class="settings-pane-title">Widget Library</h3>
            <p class="settings-pane-subtitle">Widgets from your chats. They stay even if the chat is gone.</p>
          </div>
          <button type="button" onclick={refreshArtifacts} class="job-action-button shrink-0 hover:border-brand/60" disabled={artifactsLoading}>Refresh</button>
        </header>
        {#if artifactsLoading && artifacts.length === 0}
          <p class="text-xs text-fg-mut">Loading widgets…</p>
        {:else if visibleArtifacts.length === 0}
          <section class="settings-empty">
            <strong class="block text-sm font-medium text-fg">No widgets yet</strong>
            <p class="mt-1 text-xs text-fg-mut">Ask the agent for a dashboard, tracker, or interactive form.</p>
          </section>
        {:else}
          <div class="grid gap-3 sm:grid-cols-2">
            {#each visibleArtifacts as artifact (artifact.id)}
              <article class="overflow-hidden rounded-xl border border-line bg-bg">
                <button type="button" class="block w-full text-left" onclick={() => openArtifact(artifact)} aria-label={"Open " + artifact.title}>
                  {#if open && activeSection === "artifacts"}
                    <iframe title={artifact.title + " preview"} src={artifactPreviewUrl(artifact, true)} loading="lazy" tabindex="-1" class="pointer-events-none h-36 w-full border-0 bg-black"></iframe>
                  {:else}
                    <div class="h-36 w-full bg-surface-1"></div>
                  {/if}
                  <div class="p-3"><strong class="block truncate text-sm text-fg">{artifact.title}</strong><span class="mt-1 block text-[11px] text-fg-mut">{artifact.kind} · {new Date(artifact.updatedAt || artifact.createdAt).toLocaleDateString()}</span></div>
                </button>
                <div class="flex flex-wrap justify-end gap-1.5 border-t border-line p-2.5">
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

      <div class="settings-pane" hidden={activeSection !== "skills"}>
        <header class="settings-pane-header">
          <h3 class="settings-pane-title">Skills &amp; commands</h3>
          <p class="settings-pane-subtitle">Configure your <code>/</code> menu and reusable prompt skills.</p>
        </header>
        <SkillsPanel request={skillsMode} active={open && activeSection === "skills"} />
      </div>

      <div class="settings-pane" hidden={activeSection !== "recipes"}>
        <header class="settings-pane-header">
          <h3 class="settings-pane-title">Reusable tools</h3>
          <p class="settings-pane-subtitle">Saved <code>work_code</code> the agent can rerun. Each run leaves a receipt.</p>
        </header>

        <section class="rounded-xl border border-line bg-bg p-4">
          <span class="sr-only">Reusable tools</span>
          <fieldset class="mb-3.5" disabled={recipePreferenceBusy}>
            <legend class="text-xs font-semibold text-fg mb-2">Approval for new tools</legend>
            <div class="grid gap-2 sm:grid-cols-2">
              <label class="settings-radio-card" class:is-selected={recipeApprovalMode === "review"}>
                <input type="radio" name="reusable-tool-approval-mode" value="review" checked={recipeApprovalMode === "review"} onchange={() => setRecipeApprovalMode("review")} class="settings-radio-dot" />
                <span><strong class="block text-xs font-medium text-fg">Review first</strong><span class="mt-0.5 block text-[11.5px] leading-relaxed text-fg-mut">Pending until you approve.</span></span>
              </label>
              <label class="settings-radio-card" class:is-selected={recipeApprovalMode === "auto"}>
                <input type="radio" name="reusable-tool-approval-mode" value="auto" checked={recipeApprovalMode === "auto"} onchange={() => setRecipeApprovalMode("auto")} class="settings-radio-dot" />
                <span><strong class="block text-xs font-medium text-fg">Auto-enable</strong><span class="mt-0.5 block text-[11.5px] leading-relaxed text-fg-mut">Usable at once. Machine code still waits.</span></span>
              </label>
            </div>
          </fieldset>

          <div class="grid gap-2.5">
            {#if recipes.length === 0}
              <p class="rounded-lg border border-dashed border-line bg-bg-alt/40 p-4 text-center text-xs text-fg-mut">None yet.</p>
            {:else}
              {#each recipes as recipe (recipe.id)}
                <article id={`reusable-tool-${recipe.id}`} class="rounded-xl border border-line bg-bg-alt/40 p-3.5 text-xs">
                  <div class="flex min-w-0 items-start justify-between gap-3">
                    <div class="min-w-0">
                      <strong class="break-words text-sm text-fg">{recipe.name}</strong>
                      <p class="mt-1 text-fg-mut line-clamp-2">{recipe.description}</p>
                    </div>
                    <span class="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-fg-mut">{recipe.status === "pending" ? "Pending" : recipe.status === "enabled" ? "Enabled" : "Disabled"}</span>
                  </div>
                  <div class="mt-2 flex flex-wrap gap-1" aria-label={`Capabilities for ${recipe.name}`}>
                    {#each recipe.capabilities as capability}
                      <code class="rounded-full bg-bg px-2 py-0.5 text-[10.5px] text-brand border border-line/60">{capability}</code>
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

        <details class="settings-disclosure-card">
          <summary class="settings-disclosure-summary">
            <div class="min-w-0 flex-1">
              <span class="block text-[13.5px] font-medium text-fg">Starter reusable tools</span>
              <span class="block text-xs text-fg-mut">Copy one to start. Copies start pending.</span>
            </div>
            <span class="settings-status-pill">{recipeTemplates.length}</span>
            <svg class="settings-disclosure-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </summary>
          <div class="border-t border-line p-3.5 grid gap-2 sm:grid-cols-2">
            {#each recipeTemplates as template}
              <button type="button" onclick={() => useRecipeTemplate(template)} class="rounded-lg border border-line bg-bg-alt/40 p-3 text-left hover:border-brand/60">
                <strong class="text-sm text-fg">{template.title}</strong>
                <p class="mt-1 text-xs leading-relaxed text-fg-mut">{template.description}</p>
                <div class="mt-2 flex flex-wrap gap-1">
                  {#each template.capabilities as capability}<code class="rounded-full bg-bg px-2 py-0.5 text-[10px] text-brand">{capability}</code>{/each}
                </div>
              </button>
            {/each}
          </div>
        </details>

        <details class="settings-disclosure-card" open={Boolean(editingRecipeId)}>
          <summary class="settings-disclosure-summary">
            <div class="min-w-0 flex-1">
              <span class="block text-[13.5px] font-medium text-fg">{editingRecipeId ? "Review reusable tool" : "Create reusable tool manually"}</span>
              <span class="block text-xs text-fg-mut">Write or edit custom JavaScript tools and schemas.</span>
            </div>
            <svg class="settings-disclosure-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          </summary>
          <form onsubmit={submitRecipe} class="border-t border-line p-4 grid gap-3">
            {#if editingRecipeId}
              <div class="flex justify-end">
                <button type="button" onclick={resetRecipeForm} class="job-action-button text-fg-mut hover:text-fg">Cancel edit</button>
              </div>
            {/if}
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">Tool name</span>
              <input type="text" maxlength={64} placeholder="name_like_this" bind:value={recipeName} class="settings-field" />
            </label>
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">Description</span>
              <textarea rows={2} maxlength={500} placeholder="Description" bind:value={recipeDescription} class="settings-textarea"></textarea>
            </label>
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">JavaScript code</span>
              <textarea rows={4} placeholder="return input;" bind:value={recipeCode} class="settings-textarea font-mono text-xs"></textarea>
            </label>
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">Input schema (JSON)</span>
              <textarea rows={3} placeholder="Input schema JSON" bind:value={recipeInputSchema} class="settings-textarea font-mono text-xs"></textarea>
            </label>
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">Capabilities (one per line)</span>
              <textarea rows={2} placeholder="workspace.read" bind:value={recipeCapabilities} class="settings-textarea font-mono text-xs"></textarea>
            </label>
            <button type="submit" class="settings-btn-primary w-fit">{editingRecipeId ? "Update reusable tool" : "Save pending reusable tool"}</button>
          </form>
        </details>
      </div>

      <div class="settings-pane" hidden={activeSection !== "jobs"}>
        <header class="settings-pane-header">
          <h3 class="settings-pane-title">Recurring jobs</h3>
          <p class="settings-pane-subtitle">Each run goes to a new thread, this thread, or one you pick.</p>
        </header>

        <section id="jobs" class="space-y-3">
          <div class="grid gap-2.5">
            {#if jobs.length === 0}
              <section class="settings-empty">
                <strong class="block text-sm font-medium text-fg">No recurring jobs yet</strong>
                <p class="mt-1 text-xs text-fg-mut">Schedule a recurring prompt below, or ask the agent to create one.</p>
              </section>
            {:else}
              {#each jobs as job (job.id)}
                {@const lastRun = jobTimeLabel(job.last_run_at, "never run")}
                {@const nextRun = job.status === "paused" ? "paused" : jobTimeLabel(job.next_run_at, "not scheduled")}
                {@const health = classifyJobHealth(job)}
                {@const result = health.label}
                {@const state = job.status === "paused" ? "paused" : "active"}
                {@const threadMode = job.thread_mode ?? "same_session"}
                {@const isEditing = editingJobId === job.id}
                <article class="rounded-xl border border-line bg-bg p-3.5 text-xs" data-job-item={job.id}>
                  <div class="flex min-w-0 items-start justify-between gap-3">
                    <strong class="min-w-0 break-words text-sm text-fg">{job.name}</strong>
                    <span class="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-[10.5px] font-medium text-fg-mut">{cadenceLabel(job.cadence_secs)}</span>
                  </div>
                  <div class="mt-1 text-fg-mut line-clamp-2">{job.prompt}</div>
                  <div class="mt-2.5 grid gap-0.5 font-mono text-[11.5px] text-fg-mut">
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
                    <div class="mt-3 grid gap-2.5 border-t border-line pt-3" data-job-edit={job.id}>
                      <label class="grid gap-1">
                        <span class="text-xs font-medium text-fg-mut">Name</span>
                        <input type="text" maxlength={200} bind:value={editName} class="settings-field" />
                      </label>
                      <label class="grid gap-1">
                        <span class="text-xs font-medium text-fg-mut">Prompt</span>
                        <textarea rows={2} maxlength={4000} bind:value={editPrompt} class="settings-textarea"></textarea>
                      </label>
                      <div class="grid gap-2.5 sm:grid-cols-2">
                        <label class="grid gap-1">
                          <span class="text-xs font-medium text-fg-mut">Cadence</span>
                          <select bind:value={editCadence} class="settings-field">
                            <option value="60">Every minute</option>
                            <option value="300">Every 5 minutes</option>
                            <option value="900">Every 15 minutes</option>
                            <option value="3600">Every hour</option>
                            <option value="86400">Every day</option>
                          </select>
                        </label>
                        <label class="grid gap-1">
                          <span class="text-xs font-medium text-fg-mut">Destination</span>
                          <select bind:value={editThreadMode} class="settings-field" aria-label="Run destination">
                            <option value="new_session_per_run">New thread</option>
                            <option value="same_session">This thread</option>
                            <option value="specific_session">Specific thread</option>
                          </select>
                        </label>
                      </div>
                      {#if editThreadMode === "specific_session"}
                        <label class="grid gap-1">
                          <span class="text-xs font-medium text-fg-mut">Thread id</span>
                          <input type="text" bind:value={editSpecificId} placeholder="Paste a thread id" aria-describedby={`edit-thread-help-${job.id}`} class="settings-field font-mono" />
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

          <form onsubmit={submitJob} class="rounded-xl border border-line bg-bg p-4 grid gap-3">
            <h4 class="text-[13px] font-semibold text-fg">New recurring job</h4>
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">Job name</span>
              <input type="text" maxlength={200} placeholder="Job name" bind:value={jobName} class="settings-field" />
            </label>
            <label class="grid gap-1">
              <span class="text-xs font-medium text-fg-mut">Prompt to run</span>
              <textarea rows={2} maxlength={4000} placeholder="Prompt to run" bind:value={jobPrompt} class="settings-textarea"></textarea>
            </label>
            <div class="grid gap-3 sm:grid-cols-2">
              <label class="grid gap-1">
                <span class="text-xs font-medium text-fg-mut">Cadence</span>
                <select bind:value={jobCadence} class="settings-field">
                  <option value="60">Every minute</option>
                  <option value="300">Every 5 minutes</option>
                  <option value="900">Every 15 minutes</option>
                  <option value="3600">Every hour</option>
                  <option value="86400">Every day</option>
                </select>
              </label>
              <div class="grid gap-1">
                <label for="job-destination" class="text-xs font-medium text-fg-mut">Destination</label>
                <select id="job-destination" bind:value={jobThreadMode} class="settings-field">
                  <option value="new_session_per_run">New thread each run</option>
                  <option value="same_session">This thread</option>
                  <option value="specific_session">Specific thread…</option>
                </select>
              </div>
            </div>
            {#if jobThreadMode === "specific_session"}
              <div class="grid gap-1">
                <label for="job-specific-id" class="text-xs font-medium text-fg-mut">Thread id</label>
                <input id="job-specific-id" type="text" bind:value={jobSpecificId} placeholder="Paste a thread id" aria-describedby="job-specific-help" class="settings-field font-mono" />
                <span id="job-specific-help" class="text-xs text-fg-mut">Runs in this thread.</span>
              </div>
            {/if}
            <div class="flex items-center gap-3">
              <button type="submit" class="settings-btn-primary" disabled={jobSubmitting}>{jobSubmitting ? "Adding…" : "Add recurring job"}</button>
              {#if jobsStatusText}<p class="text-xs text-fg-mut" role="status" aria-live="polite">{jobsStatusText}</p>{/if}
            </div>
          </form>
        </section>
      </div>

      <div class="settings-pane" hidden={activeSection !== "starters"}>
        <header class="settings-pane-header flex items-start justify-between gap-3">
          <div>
            <h3 class="settings-pane-title">Conversation starters</h3>
            <p class="settings-pane-subtitle">Cards on a new chat. Synced. Save empty to reset.</p>
          </div>
          <div class="flex shrink-0 gap-1.5">
            <button type="button" class="job-action-button text-brand hover:border-brand/60" onclick={addStarter} disabled={starters.length >= 8}>Add starter</button>
            <button type="button" class="settings-btn-primary" onclick={saveStarters} disabled={startersSaving} aria-busy={startersSaving}>{startersSaving ? "Saving…" : "Save"}</button>
          </div>
        </header>
        <section>
          <ul class="grid gap-3">
            {#each starters as starter, i (i)}
              <li class="rounded-xl border border-line bg-bg p-3.5 space-y-2">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-medium text-fg-mut">Starter {i + 1}</span>
                  <div class="flex gap-1">
                    <button type="button" class="job-action-button" aria-label={`Move starter ${i + 1} up`} title="Move up" disabled={i === 0} onclick={() => moveStarter(i, -1)}>↑</button>
                    <button type="button" class="job-action-button" aria-label={`Move starter ${i + 1} down`} title="Move down" disabled={i === starters.length - 1} onclick={() => moveStarter(i, 1)}>↓</button>
                    <button type="button" class="job-action-button text-fg-mut hover:border-red-500/60 hover:text-red-500" aria-label={`Remove starter ${i + 1}`} title="Remove" onclick={() => removeStarter(i)}>Remove</button>
                  </div>
                </div>
                <input class="settings-field" placeholder="Title (shown on the card)" bind:value={starter.title} maxlength="60" aria-label={`Starter ${i + 1} title`} />
                <input class="settings-field text-xs text-fg-mut" placeholder="Hint (optional subtitle)" bind:value={starter.hint} maxlength="120" aria-label={`Starter ${i + 1} hint`} />
                <textarea class="settings-textarea min-h-[60px]" placeholder="Prompt inserted into the composer when tapped" bind:value={starter.prompt} maxlength="2000" aria-label={`Starter ${i + 1} prompt`}></textarea>
              </li>
            {/each}
          </ul>
          <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
            <button type="button" class="job-action-button text-fg-mut hover:border-brand/60" onclick={() => { starters = []; }} title="Clear all, then Save to restore defaults">Clear all</button>
            <p class="text-xs text-fg-mut" role="status" aria-live="polite">{startersStatus}</p>
          </div>
        </section>
      </div>

      <div class="settings-pane" hidden={activeSection !== "connections"}>
        <MachinesPanel active={open && activeSection === "connections"} />
        <OidcIdentityPanel active={open && activeSection === "connections"} />
        <div id="settings-extras-slot" class="space-y-4"></div>
      </div>
    </div>
  </div>
</dialog>

<style>
  @media (pointer:coarse) {
    .computer-list .job-action-button {min-height:44px; min-width:44px}
  }
  .computer-list summary:focus-visible {outline:2px solid currentColor}
  .settings-command {
    --s-canvas: #151413;
    --s-sidebar: #0e0e0d;
    --s-card: #1d1c1a;
    --s-track: #111110;
    --s-selected: #2d2a26;
    --s-muted: #b7b1a9;
    --s-border: rgb(226 215 195 / 0.11);
    --s-border-strong: rgb(226 215 195 / 0.24);
    --s-shadow: 0 36px 110px rgb(0 0 0 / 0.56), 0 6px 20px rgb(0 0 0 / 0.26);
    box-sizing: border-box;
    position: fixed;
    inset: 0;
    margin: auto;
    width: min(940px, calc(100vw - 48px));
    height: min(760px, calc(100dvh - 48px));
    max-width: none;
    max-height: none;
    border: 0;
    border-radius: 20px;
    background: var(--s-canvas);
    box-shadow: 0 0 0 1px var(--s-border), var(--s-shadow);
  }

  .settings-command:focus { outline: none; }

  :global(html:not(.dark)) .settings-command {
    --s-canvas: #f3f1ed;
    --s-sidebar: #eae8e3;
    --s-card: #fefefd;
    --s-track: #e6e4df;
    --s-selected: #fefefd;
    --s-muted: #4d463f;
    --s-border: rgb(74 43 24 / 0.14);
    --s-border-strong: rgb(74 43 24 / 0.28);
    --s-shadow: 0 28px 80px rgb(74 43 24 / 0.16), 0 2px 10px rgb(74 43 24 / 0.08);
  }

  .settings-command[open] {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 62px minmax(0, 1fr);
    animation: settings-modal-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .settings-command::backdrop {
    background: rgb(0 0 0 / 0.56);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
  }

  @keyframes settings-modal-in {
    from { opacity: 0; transform: translateY(6px) scale(0.985); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }

  @media (prefers-reduced-motion: reduce) {
    .settings-command[open] { animation: none; }
  }

  .settings-header {
    display: flex;
    min-width: 0;
    max-width: 100%;
    align-items: center;
    gap: 12px;
    padding: 0 16px 0 20px;
    border-bottom: 1px solid var(--s-border);
    background: var(--s-canvas);
  }

  .settings-header__left {
    display: flex;
    align-items: center;
    flex: none;
    min-width: 0;
  }

  .settings-title {
    margin: 0;
    font-size: 15.5px;
    font-weight: 600;
    letter-spacing: -0.015em;
    color: var(--fg);
  }

  .settings-mobile-nav-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 36px;
    padding: 0 10px 0 6px;
    border: 1px solid transparent;
    border-radius: 9px;
    background: transparent;
    color: var(--fg);
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }

  .settings-mobile-nav-btn:hover { background: var(--surface-2); }
  .settings-mobile-nav-btn:focus:not(:focus-visible) { outline: none; }
  .settings-mobile-nav-btn:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--brand) 75%, transparent);
    outline-offset: 2px;
  }

  @media (min-width: 640px) {
    .settings-mobile-nav-btn { display: none; }
  }

  .settings-search {
    display: flex;
    min-width: 0;
    flex: 1;
    max-width: 340px;
    margin-left: auto;
    align-items: center;
    gap: 8px;
    height: 36px;
    padding: 0 8px 0 11px;
    color: var(--fg-mut);
    border: 1px solid var(--s-border);
    border-radius: 9px;
    background: var(--s-card);
  }

  .settings-search:focus-within {
    color: var(--fg);
    border-color: color-mix(in srgb, var(--brand) 65%, var(--s-border));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent);
  }

  .settings-search input {
    min-width: 0;
    flex: 1;
    height: 100%;
    padding: 0;
    border: 0;
    outline: 0;
    color: var(--fg);
    background: transparent;
    font: inherit;
    font-size: 13.5px;
    appearance: none;
  }

  .settings-search input::-webkit-search-cancel-button { display: none; }
  .settings-search input::placeholder { color: color-mix(in srgb, var(--fg-mut) 75%, transparent); }

  .settings-search kbd {
    align-items: center;
    justify-content: center;
    height: 22px;
    padding: 0 6px;
    color: var(--fg-mut);
    border: 1px solid var(--s-border);
    border-radius: 6px;
    background: var(--s-canvas);
    font-family: var(--font-mono);
    font-size: 10px;
    line-height: 1;
  }

  .settings-search__clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--fg-mut);
    cursor: pointer;
  }

  .settings-search__clear:hover { color: var(--fg); background: var(--surface-2); }

  .settings-close {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border: 1px solid transparent;
    border-radius: 10px;
    background: transparent;
    color: var(--fg-mut);
    cursor: pointer;
  }

  .settings-close:hover {
    color: var(--fg);
    background: var(--surface-2);
    border-color: var(--s-border);
  }

  .settings-close:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--brand) 75%, transparent);
    outline-offset: 2px;
  }

  .settings-layout {
    display: grid;
    min-width: 0;
    min-height: 0;
    grid-template-columns: 224px minmax(0, 1fr);
    overflow: hidden;
  }

  .settings-sidebar {
    display: flex;
    flex-direction: column;
    min-height: 0;
    border-right: 1px solid var(--s-border);
    background: var(--s-sidebar);
  }

  .settings-nav {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 14px 10px;
    scrollbar-width: none;
  }

  .settings-nav::-webkit-scrollbar { display: none; }

  .settings-nav-group + .settings-nav-group { margin-top: 16px; }

  .settings-nav-group__label {
    padding: 0 10px 6px;
    font-size: 12px;
    font-weight: 500;
    color: var(--s-muted);
  }

  .settings-nav-group__list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .settings-nav-item {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    min-height: 36px;
    padding: 0 10px;
    border: 0;
    border-radius: 9px;
    background: transparent;
    color: var(--fg-mut);
    font-size: 13.5px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
  }

  .settings-nav-item:hover {
    color: var(--fg);
    background: color-mix(in srgb, var(--surface-2) 65%, transparent);
  }

  .settings-nav-item.is-active {
    color: var(--fg);
    background: var(--s-card);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), inset 0 0 0 1px var(--s-border);
  }

  .settings-nav-icon {
    display: inline-flex;
    flex: none;
    color: color-mix(in srgb, var(--fg-mut) 85%, transparent);
  }

  .settings-nav-item.is-active .settings-nav-icon { color: var(--brand); }

  .settings-nav-label {
    min-width: 0;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .settings-nav-badge {
    flex: none;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--fg-mut);
    font-size: 10.5px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }

  .settings-nav-chevron { flex: none; color: var(--fg-mut); }

  .settings-sidebar-footer {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px 14px;
    border-top: 1px solid var(--s-border);
  }

  .settings-identity-pill {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .settings-identity-avatar {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--brand) 18%, var(--surface-2));
    color: var(--brand);
    font-size: 11px;
    font-weight: 600;
  }

  .settings-content {
    min-width: 0;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-gutter: stable;
    padding: 24px 28px 36px;
    background: var(--s-canvas);
  }

  .settings-pane {
    max-width: 640px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .settings-pane[hidden] { display: none; }

  .settings-pane-header {
    padding-bottom: 4px;
  }

  .settings-pane-title {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
    letter-spacing: -0.02em;
    color: var(--fg);
  }

  .settings-pane-subtitle {
    margin: 4px 0 0;
    font-size: 13px;
    line-height: 1.5;
    color: var(--s-muted);
  }

  .settings-desc {
    display: block;
    margin-top: 2px;
    font-size: 12.5px;
    line-height: 1.45;
    color: var(--s-muted);
  }

  .settings-blocked-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 30px;
    padding: 0 10px;
    border-radius: 999px;
    background: var(--s-track);
    border: 1px solid var(--s-border);
    color: var(--s-muted);
    font-size: 12px;
    font-weight: 500;
  }

  .settings-blocked-pill.is-warn {
    color: #d49a29;
    border-color: color-mix(in srgb, #d49a29 35%, transparent);
    background: color-mix(in srgb, #d49a29 10%, var(--s-track));
  }

  :global(html:not(.dark)) .settings-blocked-pill.is-warn {
    color: #7a5206;
    border-color: rgb(122 82 6 / 0.28);
    background: rgb(212 154 41 / 0.12);
  }

  .settings-status-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: currentColor;
  }

  .settings-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .settings-group-label {
    margin: 0;
    padding-left: 2px;
    font-size: 12px;
    font-weight: 500;
    color: var(--s-muted);
  }

  .settings-card {
    border: 1px solid var(--s-border);
    border-radius: 12px;
    background: var(--s-card);
    overflow: hidden;
    box-shadow: var(--edge-light);
  }

  .settings-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 16px;
    border-bottom: 1px solid color-mix(in srgb, var(--s-border) 80%, transparent);
  }

  .settings-row:last-child { border-bottom: 0; }
  .settings-row--stack { flex-direction: column; align-items: stretch; gap: 8px; }

  .accent-picker { display: flex; align-items: center; gap: 2px; flex: none; }
  .accent-swatch {
    position: relative;
    width: 40px;
    height: 44px;
    border: 0;
    background: transparent;
    cursor: pointer;
  }
  .accent-swatch::before {
    content: "";
    position: absolute;
    inset: 9px 7px;
    border-radius: 999px;
    background: var(--swatch-dark);
  }
  :global(.light) .accent-swatch::before { background: var(--swatch-light); }
  .accent-swatch[aria-pressed="true"]::before { box-shadow: 0 0 0 2px var(--bg-alt), 0 0 0 4px var(--fg); }
  .accent-color { width: 40px; height: 34px; margin-left: 6px; padding: 3px; border: 1px solid var(--s-border-strong); border-radius: 8px; background: var(--bg); cursor: pointer; }
  .accent-hex { width: 86px; height: 34px; margin-left: 6px; padding: 0 8px; border: 1px solid var(--s-border-strong); border-radius: 8px; background: var(--bg); color: var(--fg); font-family: var(--font-mono); font-size: 12.5px; }
  @media (max-width: 639px) { .accent-hex { flex: 1; min-width: 0; font-size: 16px; } }

  .settings-segmented {
    display: inline-grid;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    gap: 3px;
    padding: 3px;
    border: 1px solid var(--s-border);
    border-radius: 9px;
    background: var(--s-track);
  }

  .settings-segmented__btn {
    min-height: 32px;
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--s-muted);
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
  }

  .settings-segmented__btn:hover { color: var(--fg); }

  .settings-segmented__btn.is-active {
    color: var(--fg);
    font-weight: 600;
    background: var(--s-selected);
    border-color: var(--s-border-strong);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.22);
  }

  .settings-field {
    width: 100%;
    min-height: 40px;
    padding: 0 12px;
    border: 1px solid var(--s-border-strong);
    border-radius: 9px;
    background: var(--s-track);
    color: var(--fg);
    font-size: 14px;
  }

  select.settings-field {
    appearance: none;
    -webkit-appearance: none;
    padding-right: 34px;
    cursor: pointer;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%238c8982' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 11px center;
  }

  .settings-field:focus {
    outline: none;
    border-color: color-mix(in srgb, var(--brand) 70%, var(--s-border));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent);
  }

  .settings-textarea {
    width: 100%;
    padding: 9px 11px;
    border: 1px solid var(--s-border);
    border-radius: 9px;
    background: var(--s-canvas);
    color: var(--fg);
    font-size: 13.5px;
    resize: vertical;
  }

  .settings-textarea:focus {
    outline: none;
    border-color: color-mix(in srgb, var(--brand) 70%, var(--s-border));
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 14%, transparent);
  }

  .settings-link-btn {
    min-height: 28px;
    padding: 0 6px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--brand);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  .settings-link-btn:hover { background: color-mix(in srgb, var(--brand) 10%, transparent); }

  .settings-btn-primary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 34px;
    padding: 0 14px;
    border: 0;
    border-radius: 8px;
    background: var(--fg);
    color: var(--bg);
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    transition: opacity 120ms;
  }

  .settings-btn-primary:hover:not(:disabled) { opacity: 0.88; }
  .settings-btn-primary:disabled { opacity: 0.45; cursor: not-allowed; }

  .settings-inner-disclosure {
    border-top: 1px solid color-mix(in srgb, var(--s-border) 75%, transparent);
  }

  .settings-inner-summary,
  .settings-disclosure-summary {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 54px;
    padding: 12px 16px;
    cursor: pointer;
    list-style: none;
    user-select: none;
  }

  .settings-inner-summary::-webkit-details-marker,
  .settings-disclosure-summary::-webkit-details-marker { display: none; }
  .settings-inner-summary:hover,
  .settings-disclosure-summary:hover { background: color-mix(in srgb, var(--surface-2) 50%, transparent); }

  .settings-disclosure-card {
    border: 1px solid var(--s-border);
    border-radius: 12px;
    background: var(--s-card);
    overflow: hidden;
  }

  .settings-disclosure-chevron {
    flex: none;
    color: var(--fg-mut);
    transition: transform 160ms ease;
  }

  details[open] > summary > .settings-disclosure-chevron { transform: rotate(180deg); }

  .settings-status-pill {
    flex: none;
    padding: 3px 9px;
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--fg-mut);
    font-size: 11px;
    font-weight: 500;
  }

  .settings-empty {
    border: 1px dashed var(--s-border);
    border-radius: 12px;
    background: var(--s-card);
    padding: 28px 20px;
    text-align: center;
  }

  .settings-radio-card {
    display: flex;
    min-height: 48px;
    cursor: pointer;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--s-border);
    border-radius: 10px;
    background: var(--s-canvas);
  }

  .settings-radio-card.is-selected {
    border-color: color-mix(in srgb, var(--brand) 65%, var(--s-border));
    background: color-mix(in srgb, var(--brand) 6%, var(--s-card));
  }

  .settings-radio-dot {
    flex: none;
    width: 24px;
    height: 24px;
    margin: 0;
    padding: 3px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    appearance: none;
    -webkit-appearance: none;
    display: grid;
    place-items: center;
    cursor: pointer;
    position: relative;
  }

  .settings-radio-dot::before {
    content: "";
    width: 18px;
    height: 18px;
    border-radius: 999px;
    border: 1.5px solid var(--s-muted);
    box-sizing: border-box;
  }

  .settings-radio-dot:checked::before { border-color: var(--brand); }
  .settings-radio-dot:checked::after {
    content: "";
    position: absolute;
    width: 9px;
    height: 9px;
    border-radius: 999px;
    background: var(--brand);
  }

  :global(.settings-command .job-action-button) {
    display: inline-flex;
    min-height: 34px;
    align-items: center;
    justify-content: center;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--bg);
    padding: 0 12px;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1;
    cursor: pointer;
  }

  :global(.settings-command .job-action-button:hover) { background: var(--surface-2); }

  :global(.settings-command .job-action-button.reusable-tool-approve) {
    border-color: var(--brand);
    background: var(--brand);
    color: var(--on-brand, #ffffff);
  }

  :global(.settings-command .job-action-button.reusable-tool-approve:hover) { background: var(--brand-deep, var(--burnt-amber)); }

  :global(.settings-command .job-action-button:focus-visible) {
    outline: 2px solid color-mix(in srgb, var(--brand) 75%, transparent);
    outline-offset: 2px;
  }

  :global(.settings-command .machine-switch) {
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

  :global(.settings-command .machine-switch::after) {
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

  :global(.settings-command .machine-switch:checked) {
    background: var(--brand);
    border-color: var(--brand);
  }

  :global(.settings-command .machine-switch:checked::after) { transform: translateX(14px); }

  @media (max-width: 639px) {
    .settings-command {
      inset: 0;
      width: 100%;
      max-width: 100%;
      height: 100dvh;
      max-height: 100dvh;
      border: 0;
      border-radius: 0;
      box-shadow: none;
    }

    .settings-command[open] {
      grid-template-rows: 58px minmax(0, 1fr);
    }

    .settings-header {
      padding: 0 10px 0 12px;
      gap: 8px;
    }

    .settings-search {
      max-width: none;
      margin-left: 0;
      height: 36px;
    }

    .settings-layout {
      grid-template-columns: minmax(0, 1fr);
      width: 100%;
    }

    .settings-sidebar {
      display: none;
      border-right: 0;
    }

    .settings-layout.is-mobile-index .settings-sidebar {
      display: flex;
    }

    .settings-layout.is-mobile-index .settings-content {
      display: none;
    }

    .settings-nav-item {
      min-height: 44px;
      padding: 0 12px;
      font-size: 14.5px;
    }

    .settings-content {
      width: 100%;
      max-width: 100%;
      scrollbar-gutter: auto;
      padding: 18px 16px 32px;
    }

    .settings-row--mobile-stack {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }

    .settings-row--mobile-stack .settings-segmented {
      display: grid;
      width: 100%;
    }

    .settings-row--mobile-stack .settings-segmented__btn {
      min-height: 38px;
    }
  }
</style>
