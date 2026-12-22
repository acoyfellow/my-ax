<script lang="ts">
  import { onMount } from "svelte";
  import { portal } from "./portal";
  import { modelState, sessionState } from "@my-ax/store";
  import { PI_ENGINE_MODEL_CHOICES } from "../pi-engine/pi-model-choices";
  import { VERIFIED_LAYER_OPTIONS, MODEL_LAYER_GATEWAY_OPTIONS, MAX_MODEL_LAYERS, DEFAULT_LAYER_IDS } from "../model-layers";
  import { defaultVoiceTtsConfig, findVoiceTtsModel, sanitizeVoiceTtsConfig, VOICE_TTS_MODELS, VOICE_TTS_STORAGE_KEY, type VoiceTtsConfig } from "../voice-tts";
  import { MAX_AGENT_INSTRUCTIONS_LENGTH } from "../agent-settings-limits";
  import { DEFAULT_PREDICTIVE_REPLY_MODEL, PREDICTIVE_REPLY_MODELS, type ReplyStyle, type ReplyTiming } from "../predictive-reply";
  import {
    CLASSIFIER_PRESETS,
    MAX_CLASSIFIER_TEXT_LENGTH,
    defaultCustomClassifierConfig,
    type ClassifierAction,
    type ClassifierEngine,
    type ClassifierHook,
    type ClassifierStatus,
    type ClassifierVerdict,
    type CustomClassifierConfig,
  } from "../custom-classifier";
  import { readTraceSafetyConfig, writeTraceSafetyConfig, type TraceSafetyConfig, type TraceSafetyEngine } from "../trace-safety";

  type Tab = "general" | "context" | "experiments" | "hooks";
  const TABS: readonly { id: Tab; label: string }[] = [
    { id: "general", label: "General" },
    { id: "context", label: "Context" },
    { id: "experiments", label: "Experiments" },
    { id: "hooks", label: "API" },
  ];
  type TriState = "default" | "on" | "off";
  const TRI_STATES: readonly { id: TriState; label: string }[] = [
    { id: "default", label: "Default (On)" },
    { id: "on", label: "On" },
    { id: "off", label: "Off" },
  ];
  const COMPACT_AT_PRESETS: readonly (number | null)[] = [null, 64_000, 128_000, 250_000, 500_000];
  const KEEP_RECENT_PRESETS: readonly (number | null)[] = [null, 15_000, 30_000, 60_000];
  const MAX_NOTES = 1500;
  type ContextSnapshot = {
    activeTokens: number;
    compactAtTokens: number;
    contextWindow: number;
    percentOfCompact: number;
    buckets: { summary: number; user: number; assistant: number; tools: number };
    topEntries: { id: number; kind: string; label: string; preview: string; tokens: number }[];
    headSummary: { entryId: number; text: string; tokens: number } | null;
    compactionCount: number;
    compacting: boolean;
  };
  type ContextPolicy = { autoCompact: boolean | null; compactAtTokens: number | null; keepRecentTokens: number | null; preserveFirstMessage: boolean | null; compactionNotes: string | null };

  type LayerMode = "default" | "0" | "1" | "2" | "3";
  const REASONING_CHOICES = ["low", "medium", "high"] as const;
  const LAYER_MODES: readonly LayerMode[] = ["default", "0", "1", "2", "3"];
  const CLASSIFIER_ENGINES: readonly { id: ClassifierEngine; label: string }[] = [
    { id: "clef-2", label: "Clef-2" },
    { id: "clef-omni", label: "Clef Omni" },
    { id: "clef", label: "Clef Flash" },
    { id: "warden", label: "INT8 pack" },
  ];
  const CLASSIFIER_HOOKS: readonly { id: ClassifierHook; label: string }[] = [
    { id: "turn", label: "Turn" },
    { id: "tool", label: "Tool" },
    { id: "both", label: "Both" },
  ];
  const CLASSIFIER_ACTIONS: readonly { id: ClassifierAction; label: string }[] = [
    { id: "shadow", label: "Shadow" },
    { id: "ask", label: "Ask" },
    { id: "block", label: "Block" },
    { id: "route_fast", label: "Fast" },
  ];

  import type { replayReplies } from "../reply-replay";
  type Comparison = ReturnType<typeof replayReplies>;
  let { compareReplies }: { compareReplies?: (id: string) => Comparison | null } = $props();
  let comparison = $state<Comparison | null | undefined>(undefined);
  let open = $state(false);
  let voiceTts = $state<VoiceTtsConfig>(defaultVoiceTtsConfig());
  let classifier = $state<CustomClassifierConfig>(defaultCustomClassifierConfig());
  let traceSafety = $state<TraceSafetyConfig>(readTraceSafetyConfig());
  function updateTraceSafety(patch: Partial<TraceSafetyConfig>) {
    traceSafety = { ...traceSafety, ...patch, shadowOnly: true };
    writeTraceSafetyConfig(traceSafety);
  }
  let classifierStatus = $state<ClassifierStatus | null>(null);
  let classifierTestInput = $state("");
  let classifierTestBusy = $state(false);
  let classifierTestVerdict = $state<ClassifierVerdict | null>(null);
  let classifierNotice = $state("");
  let classifierUploadBusy = $state(false);
  let docked = $state(true);
  let savedFlash = $state(false);
  let sessionId = $state("");
  let title = $state("");
  let model = $state("");
  let reasoning = $state<string>("");
  let persistentReasoning = $state(false);
  type PersistentReasoningStatusView = {
    enabled: boolean;
    active: boolean;
    modelSupported: boolean;
    deadline: string | null;
    reason: string | null;
    expired: boolean;
    lastIncompleteReason: string | null;
  };
  let persistentStatus = $state<PersistentReasoningStatusView | null>(null);
  let activeModel = $state<string | null>(null);
  const effectiveModelId = $derived(model || activeModel || modelState.current || "");
  const astraPersistentAvailable = $derived(effectiveModelId === "gpt-6.3-astra");
  let layerMode = $state<LayerMode>("default");
  let layerIds = $state<string[]>([...DEFAULT_LAYER_IDS]);
  let instructions = $state("");
  let showMetrics = $state(false);
  let replyStyle = $state<"default" | ReplyStyle>("default");
  let replyModel = $state(DEFAULT_PREDICTIVE_REPLY_MODEL);
  let replyTiming = $state<ReplyTiming>("streaming");
  type Hook = { id: string; label: string; baseUrl: string };
  let hooks = $state<Hook[]>([]);
  let hookLabel = $state("");
  let createdHook = $state<{ baseUrl: string; token: string } | null>(null);
  let tab = $state<Tab>("general");
  let autoCompact = $state<TriState>("default");
  let compactAt = $state<number | null>(null);
  let keepRecent = $state<number | null>(null);
  let preserveFirst = $state<TriState>("default");
  let compactionNotes = $state("");
  let snapshot = $state<ContextSnapshot | null>(null);
  let measuring = $state(false);
  type MemoryPreset = "lean" | "balanced" | "long" | "custom";
  const MEMORY_PRESETS: readonly { id: Exclude<MemoryPreset, "custom">; label: string; hint: string; compactAt: number | null; keepRecent: number | null }[] = [
    { id: "lean", label: "Lean", hint: "64K", compactAt: 64_000, keepRecent: 15_000 },
    { id: "balanced", label: "Balanced", hint: "250K", compactAt: null, keepRecent: null },
    { id: "long", label: "Long", hint: "500K", compactAt: 500_000, keepRecent: 60_000 },
  ];
  let showActionNotes = $state(false);
  let showNoteMode = $state<"compact" | "fresh">("compact");
  let compactFocus = $state("");
  let handoff = $state("");
  let confirmingReset = $state(false);
  let contextNotice = $state("");
  let contextBusy = $state(false);
  let saving = $state(false);
  let error = $state("");

  function loadStoredVoiceTts(): VoiceTtsConfig {
    if (typeof localStorage === "undefined") return defaultVoiceTtsConfig();
    try {
      const raw = localStorage.getItem(VOICE_TTS_STORAGE_KEY);
      return raw ? sanitizeVoiceTtsConfig(JSON.parse(raw)) : defaultVoiceTtsConfig();
    } catch {
      return defaultVoiceTtsConfig();
    }
  }

  function updateVoiceTts(next: VoiceTtsConfig) {
    const clean = sanitizeVoiceTtsConfig(next);
    voiceTts = clean;
    try { localStorage.setItem(VOICE_TTS_STORAGE_KEY, JSON.stringify(clean)); } catch {}
    window.dispatchEvent(new CustomEvent("my-ax:voice-tts-changed", { detail: clean }));
  }

  const activeTtsOption = $derived(findVoiceTtsModel(voiceTts.model) ?? VOICE_TTS_MODELS[0]);

  const memoryPreset = $derived<MemoryPreset>(
    autoCompact === "default" && preserveFirst === "default" && compactionNotes.trim() === ""
      ? compactAt === 64_000 && keepRecent === 15_000
        ? "lean"
        : compactAt === null && keepRecent === null
          ? "balanced"
          : compactAt === 500_000 && keepRecent === 60_000
            ? "long"
            : "custom"
      : "custom",
  );

  function selectMemoryPreset(preset: (typeof MEMORY_PRESETS)[number]) {
    autoCompact = "default";
    preserveFirst = "default";
    compactionNotes = "";
    compactAt = preset.compactAt;
    keepRecent = preset.keepRecent;
  }

  const globalModelLabel = $derived(
    PI_ENGINE_MODEL_CHOICES.find((choice) => choice.id === modelState.current)?.label ?? modelState.current ?? "none",
  );
  const activeModelLabel = $derived(
    activeModel
      ? PI_ENGINE_MODEL_CHOICES.find((choice) => choice.id === activeModel)?.label ?? activeModel
      : null,
  );
  const sessionUrl = $derived(`/api/sessions/${encodeURIComponent(sessionId)}`);

  const triToBool = (value: TriState) => (value === "default" ? null : value === "on");
  const boolToTri = (value: boolean | null): TriState => (value === null ? "default" : value ? "on" : "off");
  const compactTokens = (tokens: number) => (tokens >= 1_000_000 ? `${tokens / 1_000_000}M` : tokens >= 1000 ? `${+(tokens / 1000).toFixed(1)}K` : String(tokens));
  const presetLabel = (value: number | null) => (value === null ? "Default" : compactTokens(value));
  const bucketRows = $derived(
    snapshot
      ? [
          { key: "summary", label: "Summary", tokens: snapshot.buckets.summary },
          { key: "user", label: "User", tokens: snapshot.buckets.user },
          { key: "assistant", label: "Assistant", tokens: snapshot.buckets.assistant },
          { key: "tools", label: "Tools", tokens: snapshot.buckets.tools },
        ].filter((row) => row.tokens > 0)
      : [],
  );
  const insideSummary = $derived.by(() => {
    if (!snapshot) return "";
    const count = snapshot.topEntries.length;
    if (count === 0) return "Empty window";
    const countWord = count === 1 ? "1 item" : `${count} items`;
    const dominant = [...bucketRows].sort((a, b) => b.tokens - a.tokens)[0];
    if (!dominant || snapshot.activeTokens <= 0) return countWord;
    const pct = Math.round((dominant.tokens / snapshot.activeTokens) * 100);
    return `${countWord} · ${pct}% ${dominant.label.toLowerCase()}`;
  });
  const barScale = $derived(snapshot ? Math.max(snapshot.compactAtTokens, snapshot.activeTokens, 1) : 1);

  function applySettings(settings: { model: string | null; reasoning: string | null; persistentReasoning?: boolean; layers: string[] | null; instructions: string | null; showMetrics: boolean; replyStyle?: ReplyStyle; replyModel?: string | null; replyTiming?: ReplyTiming; context?: ContextPolicy; classifier?: CustomClassifierConfig }) {
    const context = settings.context;
    autoCompact = boolToTri(context?.autoCompact ?? null);
    compactAt = context?.compactAtTokens ?? null;
    keepRecent = context?.keepRecentTokens ?? null;
    preserveFirst = boolToTri(context?.preserveFirstMessage ?? null);
    compactionNotes = context?.compactionNotes ?? "";
    classifier = settings.classifier ? { ...defaultCustomClassifierConfig(), ...settings.classifier } : defaultCustomClassifierConfig();
    showMetrics = settings.showMetrics;
    replyStyle = settings.replyStyle ?? "default";
    replyModel = settings.replyModel || DEFAULT_PREDICTIVE_REPLY_MODEL;
    replyTiming = settings.replyTiming ?? "streaming";
    model = settings.model ?? "";
    reasoning = settings.reasoning ?? "";
    persistentReasoning = settings.persistentReasoning === true;
    instructions = settings.instructions ?? "";
    if (settings.layers === null) {
      layerMode = "default";
    } else {
      layerMode = String(Math.min(settings.layers.length, MAX_MODEL_LAYERS)) as LayerMode;
      layerIds = [...settings.layers, ...DEFAULT_LAYER_IDS].slice(0, MAX_MODEL_LAYERS);
    }
  }

  function payload() {
    const count = layerMode === "default" ? null : Number(layerMode);
    return {
      model: model || null,
      reasoning: reasoning || null,
      persistentReasoning,
      layers: count === null ? null : layerIds.slice(0, count),
      instructions: instructions.trim() || null,
      showMetrics,
      replyStyle: replyStyle === "default" ? null : replyStyle,
      replyModel: replyModel === DEFAULT_PREDICTIVE_REPLY_MODEL ? null : replyModel,
      replyTiming: replyTiming === "streaming" ? null : replyTiming,
      context: contextPayload(),
      classifier: { ...classifier },
    };
  }

  import { fetchSessionContextShared, invalidateContextCache } from "./session-list-cache";
  let modalLoadEpoch = 0;

  async function refreshClassifierStatus(targetId = sessionId, epoch = modalLoadEpoch) {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/classifier`, { credentials: "include" });
      const body = await response.json();
      if (epoch !== modalLoadEpoch || sessionId !== targetId) return;
      if (response.ok && body?.ok) classifierStatus = body.result;
    } catch {}
  }

  function applyClassifierPreset(presetConfig: Partial<CustomClassifierConfig>) {
    classifier = { ...classifier, ...presetConfig, enabled: true };
    classifierTestVerdict = null;
    classifierNotice = "";
  }

  async function runClassifierTest() {
    const sample = classifierTestInput.trim();
    if (!sample) return;
    classifierTestBusy = true;
    classifierNotice = "";
    try {
      const phase = classifier.hook === "turn" ? "turn" : "tool";
      const response = await fetch(`${sessionUrl}/classifier/test`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phase, text: sample, config: { ...classifier, enabled: true } }),
      });
      const body = await response.json();
      if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      classifierTestVerdict = body.result.verdict;
    } catch (err) {
      classifierNotice = err instanceof Error ? err.message : String(err);
    } finally {
      classifierTestBusy = false;
    }
  }

  async function uploadWeightsFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    classifierUploadBusy = true;
    classifierNotice = "";
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
      const response = await fetch(`${sessionUrl}/classifier/weights`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ base64: btoa(binary) }),
      });
      const body = await response.json();
      if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      classifierNotice = `Loaded gen ${body.result.generation} (${(body.result.bytes / 1024).toFixed(1)} KB)`;
      await refreshClassifierStatus();
    } catch (err) {
      classifierNotice = err instanceof Error ? err.message : String(err);
    } finally {
      classifierUploadBusy = false;
    }
  }

  async function resetClassifier(clearCustomWeights = false) {
    classifierNotice = "";
    try {
      const response = await fetch(`${sessionUrl}/classifier/reset`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clearCustomWeights }),
      });
      const body = await response.json();
      if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      classifierStatus = body.result;
      classifierNotice = clearCustomWeights ? "Restored built-in gen 1 pack." : "Cleared state and verdict log.";
    } catch (err) {
      classifierNotice = err instanceof Error ? err.message : String(err);
    }
  }

  function contextPayload(): ContextPolicy {
    return {
      autoCompact: triToBool(autoCompact),
      compactAtTokens: compactAt,
      keepRecentTokens: keepRecent,
      preserveFirstMessage: triToBool(preserveFirst),
      compactionNotes: compactionNotes.trim() || null,
    };
  }

  async function postContext(path: string, body: Record<string, string>) {
    const response = await fetch(`${sessionUrl}/context/${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const json = await response.json();
    if (!response.ok || !json?.ok) throw new Error(json?.error?.message ?? `HTTP ${response.status}`);
  }

  async function refreshSnapshot(targetId = sessionId, epoch = modalLoadEpoch, force = false) {
    measuring = true;
    try {
      if (force) invalidateContextCache(targetId);
      const body = await fetchSessionContextShared(targetId, { force });
      if (epoch !== modalLoadEpoch || sessionId !== targetId) return;
      if (!body || body.ok === false || !body.result) throw new Error(body?.error?.message ?? "Failed to load context");
      snapshot = body.result;
      window.dispatchEvent(new CustomEvent("my-ax:context-summary", { detail: { sessionId: targetId, summary: body.result } }));
    } catch (err) {
      if (epoch === modalLoadEpoch && sessionId === targetId) {
        contextNotice = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (epoch === modalLoadEpoch && sessionId === targetId) measuring = false;
    }
  }

  async function runContextAction(action: () => Promise<void>, done: string) {
    contextBusy = true;
    contextNotice = "";
    try {
      await action();
      contextNotice = done;
      await refreshSnapshot(sessionId, modalLoadEpoch, true);
    } catch (err) {
      contextNotice = err instanceof Error ? err.message : String(err);
    } finally {
      contextBusy = false;
    }
  }

  function compactNow() {
    return runContextAction(async () => {
      window.dispatchEvent(new CustomEvent("my-ax:context-compacting", { detail: { sessionId, compacting: true } }));
      await postContext("compact", { instructions: compactFocus.trim() });
      compactFocus = "";
    }, "Compaction started.");
  }

  function startFresh() {
    if (!confirmingReset) {
      confirmingReset = true;
      return;
    }
    confirmingReset = false;
    return runContextAction(async () => {
      await postContext("reset", { handoff: handoff.trim() });
      handoff = "";
    }, "Fresh context started.");
  }

  async function loadFor(id: string, nextTitle?: string) {
    const epoch = ++modalLoadEpoch;
    comparison = undefined;
    sessionId = id;
    title = nextTitle || sessionState.title || "Untitled";
    error = "";
    savedFlash = false;
    activeModel = null;
    snapshot = null;
    contextNotice = "";
    confirmingReset = false;
    createdHook = null;
    hookLabel = "";
    hooks = [];
    classifierStatus = null;
    classifierTestVerdict = null;
    classifierNotice = "";
    voiceTts = loadStoredVoiceTts();
    void loadHooks(id, epoch);
    void refreshSnapshot(id, epoch);
    void refreshClassifierStatus(id, epoch);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/agent-settings`, { credentials: "include" });
      const body = await response.json();
      if (epoch !== modalLoadEpoch || sessionId !== id) return;
      if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      applySettings(body.result.settings);
      activeModel = typeof body.result.activeModel === "string" && body.result.activeModel ? body.result.activeModel : null;
      persistentStatus = body.result.persistentReasoningStatus ?? null;
    } catch (err) {
      if (epoch === modalLoadEpoch && sessionId === id) error = err instanceof Error ? err.message : String(err);
    }
  }

  let lastActiveElement: HTMLElement | null = null;

  async function openFor(detail: { sessionId: string; title?: string; section?: Tab }) {
    const nextTab: Tab = detail.section ?? "general";
    if (open && sessionId === detail.sessionId && tab === nextTab) {
      close();
      return;
    }
    lastActiveElement = document.activeElement as HTMLElement | null;
    window.dispatchEvent(new CustomEvent("my-ax:overlays-close", { detail: { except: "agent-settings" } }));
    window.dispatchEvent(new Event("my-ax:attention-close"));
    tab = nextTab;
    const sameSession = open && sessionId === detail.sessionId;
    open = true;
    if (!sameSession) await loadFor(detail.sessionId, detail.title);
  }

  function close(restoreFocus = true) {
    modalLoadEpoch += 1;
    if (!open) return;
    open = false;
    confirmingReset = false;
    if (restoreFocus) lastActiveElement?.focus?.();
    lastActiveElement = null;
  }

  onMount(() => {
    if (typeof document === "undefined") return;
    document.documentElement.style.setProperty("--inspector-dock-width", "0px");
  });

  $effect(() => {
    const active = sessionState.id;
    if (open && active && active !== sessionId) {
      void loadFor(active, sessionState.title);
    }
  });

  async function persist(body: unknown) {
    const targetId = sessionId;
    const epoch = modalLoadEpoch;
    saving = true;
    error = "";
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/agent-settings`, {
        method: "PUT",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok || !json?.ok) throw new Error(json?.error?.message ?? `HTTP ${response.status}`);
      if (epoch === modalLoadEpoch && sessionId === targetId) {
        applySettings(json.result.settings);
        persistentStatus = json.result.persistentReasoningStatus ?? null;
      }
      window.dispatchEvent(new CustomEvent("my-ax:agent-settings-saved", { detail: { sessionId: targetId, settings: json.result.settings } }));
      return true;
    } catch (err) {
      if (epoch === modalLoadEpoch && sessionId === targetId) error = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      if (epoch === modalLoadEpoch && sessionId === targetId) saving = false;
    }
  }

  async function save() {
    if (await persist(payload())) {
      savedFlash = true;
      setTimeout(() => (savedFlash = false), 1600);
    }
  }

  async function resetAll() {
    if (
      await persist({
        model: null,
        reasoning: null,
        persistentReasoning: false,
        layers: null,
        instructions: null,
        showMetrics: false,
        replyStyle: null,
        replyModel: null,
        replyTiming: null,
        context: { autoCompact: null, compactAtTokens: null, keepRecentTokens: null, preserveFirstMessage: null, compactionNotes: null },
        classifier: defaultCustomClassifierConfig(),
      })
    ) {
      savedFlash = true;
      setTimeout(() => (savedFlash = false), 1600);
    }
  }

  async function loadHooks(targetId = sessionId, epoch = modalLoadEpoch) {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/hooks`, { credentials: "include" });
      const body = await response.json();
      if (epoch !== modalLoadEpoch || sessionId !== targetId) return;
      if (response.ok && body?.ok) hooks = body.hooks;
    } catch {}
  }

  async function createHook() {
    error = "";
    try {
      const response = await fetch(`${sessionUrl}/hooks`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: hookLabel.trim() }),
      });
      const body = await response.json();
      if (!response.ok || !body?.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
      createdHook = { baseUrl: body.baseUrl, token: body.token };
      hookLabel = "";
      await loadHooks();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function revokeHook(hookId: string) {
    const targetId = sessionId;
    const epoch = modalLoadEpoch;
    error = "";
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/hooks/${encodeURIComponent(hookId)}`, { method: "DELETE", credentials: "include" });
      if (!response.ok) {
        if (epoch === modalLoadEpoch && sessionId === targetId) error = `Revoke failed (HTTP ${response.status})`;
      }
      await loadHooks(targetId, epoch);
    } catch (err) {
      if (epoch === modalLoadEpoch && sessionId === targetId) error = err instanceof Error ? err.message : String(err);
    }
  }

  function copy(text: string) {
    void navigator.clipboard?.writeText(text);
  }

  async function editTileSource() {
    close();
    window.dispatchEvent(new CustomEvent("my-ax:tile-edit", { detail: { sessionId } }));
  }

  async function resetTile() {
    const targetId = sessionId;
    const epoch = modalLoadEpoch;
    error = "";
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(targetId)}/tile`, { method: "DELETE", credentials: "include" });
      if (!response.ok) throw new Error(`Reset tile failed (HTTP ${response.status})`);
      window.dispatchEvent(new CustomEvent("my-ax:tile-reset", { detail: { sessionId: targetId } }));
    } catch (err) {
      if (epoch === modalLoadEpoch && sessionId === targetId) error = err instanceof Error ? err.message : String(err);
    }
  }

  onMount(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const syncDock = () => { docked = mq.matches; };
    syncDock();
    mq.addEventListener("change", syncDock);
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; title?: string; section?: Tab }>).detail;
      if (detail?.sessionId) void openFor(detail);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open) close();
    };
    const onCompacting = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; compacting?: boolean }>).detail;
      if (detail?.sessionId === sessionId && snapshot) {
        snapshot = { ...snapshot, compacting: Boolean(detail.compacting) };
      }
    };
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; settings?: unknown }>).detail;
      if (detail?.sessionId === sessionId && detail.settings && typeof detail.settings === "object") {
        applySettings(detail.settings as Parameters<typeof applySettings>[0]);
      }
    };
    const onVoiceTtsChanged = (event: Event) => {
      const detail = (event as CustomEvent<VoiceTtsConfig>).detail;
      if (detail) voiceTts = sanitizeVoiceTtsConfig(detail);
    };
    const onClose = () => { if (open) close(false); };
    const onOverlaysClose = (event: Event) => {
      const except = (event as CustomEvent<{ except?: string }>).detail?.except;
      if (except !== "agent-settings" && open) close(false);
    };
    window.addEventListener("my-ax:agent-settings-open", onOpen);
    window.addEventListener("my-ax:agent-settings-saved", onSaved);
    window.addEventListener("my-ax:voice-tts-changed", onVoiceTtsChanged);
    window.addEventListener("my-ax:agent-settings-close", onClose);
    window.addEventListener("my-ax:overlays-close", onOverlaysClose);
    window.addEventListener("my-ax:context-compacting", onCompacting);
    window.addEventListener("keydown", onKey);
    return () => {
      mq.removeEventListener("change", syncDock);
      window.removeEventListener("my-ax:agent-settings-open", onOpen);
      window.removeEventListener("my-ax:agent-settings-saved", onSaved);
      window.removeEventListener("my-ax:voice-tts-changed", onVoiceTtsChanged);
      window.removeEventListener("my-ax:agent-settings-close", onClose);
      window.removeEventListener("my-ax:overlays-close", onOverlaysClose);
      window.removeEventListener("my-ax:context-compacting", onCompacting);
      window.removeEventListener("keydown", onKey);
    };
  });
</script>

<button use:portal type="button" class="agent-inspector__scrim" data-open={open ? "1" : "0"} tabindex="-1" aria-label="Close agent settings" aria-hidden={!open} onclick={close}></button>
<aside use:portal class="agent-inspector" role="dialog" aria-modal="true" data-open={open ? "1" : "0"} aria-label="Agent settings" aria-hidden={!open} inert={!open}>
  <header class="agent-settings__head">
    <div class="agent-settings__id">
      <h2>{title}</h2>
      <span class="agent-settings__sub">This chat · <code>{sessionId.slice(0, 8)}</code></span>
    </div>
    <button type="button" class="ax-icon-btn" aria-label="Close agent settings" title="Close (Esc)" onclick={close}>×</button>
  </header>
  <div class="agent-settings__body">
    <div class="agent-settings__tabs-wrap">
      <div class="agent-settings__tabs" role="tablist" aria-label="Agent settings sections">
        {#each TABS as item (item.id)}
          <button type="button" role="tab" aria-selected={tab === item.id} onclick={() => (tab = item.id)}>{item.label}</button>
        {/each}
      </div>
    </div>

    <div class="agent-settings__content">
    <div class="agent-settings__panel" hidden={tab !== "general"}>
    <label class="agent-settings__field">
      <span>Model{#if !model && activeModelLabel && activeModel !== modelState.current} · Live: {activeModelLabel}{/if}</span>
      <select bind:value={model}>
        <option value="">Use global default ({globalModelLabel})</option>
        {#each PI_ENGINE_MODEL_CHOICES as choice (choice.id)}
          <option value={choice.id}>{choice.label}</option>
        {/each}
      </select>
      {#if !model && activeModelLabel && activeModel !== modelState.current}
        <small>Running live on {activeModelLabel} (unpinned). Pick it above and save to lock.</small>
      {/if}
    </label>

    <div class="agent-settings__field">
      <span>Reasoning effort</span>
      <div class="agent-settings__seg" role="radiogroup" aria-label="Reasoning effort">
        <button type="button" role="radio" aria-checked={reasoning === ""} disabled={persistentReasoning && astraPersistentAvailable} onclick={() => (reasoning = "")}>Default</button>
        {#each REASONING_CHOICES as level (level)}
          <button type="button" role="radio" aria-checked={reasoning === level} disabled={persistentReasoning && astraPersistentAvailable} onclick={() => (reasoning = level)}>{level}</button>
        {/each}
      </div>
    </div>

    <label class="agent-settings__field">
      <span>Tab replies in this chat</span>
      <small>Choose how suggested follow-ups are generated. Accept with Tab to edit before sending.</small>
      <select bind:value={replyStyle} data-reply-style-select>
        <option value="default">Follow-up question · Standard</option>
        <option value="short">Follow-up question · Short</option>
        <option value="next-step">Next practical step</option>
        <option value="semantic">Limited suggestions · Clef</option>
        <option value="off">Off</option>
      </select>
    </label>

    {#if replyStyle !== "off" && replyStyle !== "semantic"}
      <label class="agent-settings__field">
        <span>Tab reply model</span>
        <small>Workers AI models run at the edge for lowest latency. AI Gateway models can give richer suggestions.</small>
        <select bind:value={replyModel} data-reply-model-select>
          {#each PREDICTIVE_REPLY_MODELS as option (option.id)}
            <option value={option.id}>{option.label}</option>
          {/each}
        </select>
      </label>

      <label class="agent-settings__field">
        <span>When to generate Tab replies</span>
        <small>While streaming pre-generates a draft before the reply finishes so it appears with minimal lag.</small>
        <select bind:value={replyTiming} data-reply-timing-select>
          <option value="streaming">While streaming (fastest)</option>
          <option value="after-turn">After reply finishes</option>
        </select>
      </label>
    {/if}

    {#if compareReplies}
      <div class="agent-settings__field">
        <button type="button" onclick={() => comparison = compareReplies?.(sessionId)}>Compare drafts on this chat</button>
        {#if comparison}
          <small role="status">{comparison.suggested} suggestions across {comparison.opportunities} short replies. Estimated characters saved: Standard {comparison.standard}, Short {comparison.short}. Based on up to 100 loaded messages, assuming you accept only helpful drafts. No messages sent.</small>
        {:else if comparison === null}
          <small role="status">Open this chat and wait for the turn to finish.</small>
        {/if}
      </div>
    {/if}

    <div class="agent-settings__field" data-astra-persistent-toggle>
      <label class="agent-settings__check">
        <input
          type="checkbox"
          bind:checked={persistentReasoning}
          disabled={!astraPersistentAvailable && !persistentReasoning}
        />
        <span>Persistent reasoning (24h · GPT-6.3 Astra)</span>
      </label>
      {#if !astraPersistentAvailable}
        <small>Opt-in per chat. Select GPT-6.3 Astra to activate 24h persistent reasoning with the hosted clock tool.</small>
      {:else if persistentReasoning}
        <small>
          Applies on the next request. Switch off to return to your saved reasoning effort.
          {#if persistentStatus?.deadline}
            {#if persistentStatus.expired}
              Deadline expired ({persistentStatus.deadline}); renews automatically on the next turn.
            {:else}
              Last reported deadline: {persistentStatus.deadline}{#if persistentStatus.reason} ({persistentStatus.reason}){/if}.
            {/if}
          {/if}
        </small>
      {:else}
        <small>Switch on for up to 24 hours of persistent reasoning per turn in this chat. Your usual effort setting is preserved.</small>
      {/if}
    </div>

    <label class="agent-settings__field">
      <span>Agent instructions</span>
      <textarea rows="5" maxlength={MAX_AGENT_INSTRUCTIONS_LENGTH} placeholder="Extra role, persona, or rules just for this agent..." bind:value={instructions}></textarea>
      <small>{instructions.length}/{MAX_AGENT_INSTRUCTIONS_LENGTH}</small>
    </label>

    <div class="agent-settings__field">
      <span>Tile panel</span>
      <div class="agent-settings__row">
        <button type="button" onclick={editTileSource}>Edit tile source…</button>
        <button type="button" onclick={resetTile}>Reset to bars</button>
      </div>
    </div>

    </div>

    <div hidden={tab !== "context"}>
    <div class="agent-settings__panel ctx-panel" data-agent-context>
      <section class="ctx-hero" aria-label="Context meter">
        {#if snapshot}
          <div class="ctx-hero__top">
            <div class="ctx-hero__nums">
              <strong class="ctx-hero__big">{compactTokens(snapshot.activeTokens)}</strong>
              <span class="ctx-hero__of">of {compactTokens(snapshot.compactAtTokens)}</span>
              <span class="ctx-hero__pct">{snapshot.percentOfCompact}%</span>
            </div>
            <div class="ctx-hero__meta">
              {#if snapshot.compactionCount > 0}<span class="ctx-badge">Compacted {snapshot.compactionCount}×</span>{/if}
              <button type="button" class="ctx-icon" aria-label="Refresh context measurement" title="Refresh" onclick={refreshSnapshot} disabled={measuring}>↻</button>
            </div>
          </div>
          <div class="ctx-bar" class:ctx-bar--compacting={snapshot.compacting} role="img" aria-label="Context composition">
            {#each bucketRows as row (row.key)}
              <span class={`ctx-seg ctx-seg--${row.key}`} style:width={`${(row.tokens / barScale) * 100}%`}></span>
            {/each}
          </div>
          {#if snapshot.compacting}
            <div class="ctx-live-row" role="status">
              <span class="ctx-live-dot" aria-hidden="true"></span>
              <span>Summarizing older turns while keeping recent context…</span>
            </div>
          {/if}
          {#if bucketRows.length > 0}
            <ul class="ctx-legend">
              {#each bucketRows as row (row.key)}
                <li><i class={`ctx-seg ctx-seg--${row.key}`}></i>{row.label} <b>{compactTokens(row.tokens)}</b></li>
              {/each}
            </ul>
          {/if}
        {:else}
          <p class="ctx-muted">{measuring ? "Measuring context…" : "Context is not available yet."}</p>
        {/if}

        <div class="ctx-actions">
          <button type="button" class="ctx-btn ctx-btn--primary" onclick={compactNow} disabled={contextBusy || Boolean(snapshot?.compacting)}>{snapshot?.compacting ? "Compacting…" : "Compact now"}</button>
          <button type="button" class="ctx-btn" onclick={startFresh} onblur={() => (confirmingReset = false)} disabled={contextBusy}>{confirmingReset ? "Confirm fresh start" : "Start fresh"}</button>
          <button type="button" class="ctx-link" onclick={() => { showActionNotes = !showActionNotes; showNoteMode = confirmingReset ? "fresh" : "compact"; }}>
            {showActionNotes ? "Hide note" : "+ Add note"}
          </button>
        </div>

        {#if showActionNotes}
          <div class="ctx-note-box">
            <div class="ctx-note-tabs">
              <button type="button" aria-pressed={showNoteMode === "compact"} onclick={() => (showNoteMode = "compact")}>Compact focus</button>
              <button type="button" aria-pressed={showNoteMode === "fresh"} onclick={() => (showNoteMode = "fresh")}>Fresh handoff</button>
            </div>
            {#if showNoteMode === "compact"}
              <input type="text" aria-label="Compaction focus" placeholder="Optional focus, e.g. keep schema and drop build logs" bind:value={compactFocus} />
            {:else}
              <input type="text" aria-label="Handoff note" placeholder="Optional handoff note for the fresh window" bind:value={handoff} />
            {/if}
          </div>
        {/if}

        {#if confirmingReset}
          <small class="ctx-muted">Keeps your chat history visible; resets only what the model sees.</small>
        {/if}
        {#if contextNotice}<small class="ctx-notice" role="status">{contextNotice}</small>{/if}
      </section>

      <div class="agent-settings__field">
        <span class="ctx-field-head">Memory style {#if memoryPreset === "custom"}<em class="ctx-custom-tag">Custom</em>{/if}</span>
        <div class="agent-settings__seg" role="radiogroup" aria-label="Memory style">
          {#each MEMORY_PRESETS as preset (preset.id)}
            <button type="button" role="radio" aria-checked={memoryPreset === preset.id} onclick={() => selectMemoryPreset(preset)}>
              {preset.label} <small class="ctx-preset-hint">{preset.hint}</small>
            </button>
          {/each}
        </div>
      </div>

      {#if snapshot}
        <details class="ctx-disclosure">
          <summary>
            <span>What's inside</span>
            <small>{insideSummary}</small>
          </summary>
          <div class="ctx-disclosure__body">
            {#each snapshot.topEntries as entry (entry.id)}
              <div class="ctx-item">
                <span class="ctx-kind">{entry.label}</span>
                <span class="ctx-preview">{entry.preview}</span>
                <span class="ctx-tokens">{compactTokens(entry.tokens)}</span>
              </div>
            {:else}
              <p class="ctx-muted">Nothing in the window yet.</p>
            {/each}
            {#if snapshot.headSummary}
              <details class="ctx-summary">
                <summary>Active compaction summary ({compactTokens(snapshot.headSummary.tokens)} tok)</summary>
                <pre>{snapshot.headSummary.text}</pre>
              </details>
            {/if}
          </div>
        </details>
      {/if}

      <details class="ctx-disclosure">
        <summary>
          <span>Fine-tune policy</span>
          <small>{memoryPreset === "custom" ? "Customized" : "Defaults"}</small>
        </summary>
        <div class="ctx-disclosure__body">
          <div class="agent-settings__field">
            <span>Auto-compact</span>
            <div class="agent-settings__seg" role="radiogroup" aria-label="Auto-compact">
              {#each TRI_STATES as state (state.id)}
                <button type="button" role="radio" aria-checked={autoCompact === state.id} onclick={() => (autoCompact = state.id)}>{state.label}</button>
              {/each}
            </div>
          </div>
          <div class="agent-settings__field">
            <span>Compact at</span>
            <div class="agent-settings__seg" role="radiogroup" aria-label="Compact at">
              {#each COMPACT_AT_PRESETS as preset (preset ?? "default")}
                <button type="button" role="radio" aria-checked={compactAt === preset} onclick={() => (compactAt = preset)}>{presetLabel(preset)}</button>
              {/each}
            </div>
          </div>
          <div class="agent-settings__field">
            <span>Keep recent verbatim</span>
            <div class="agent-settings__seg" role="radiogroup" aria-label="Keep recent verbatim">
              {#each KEEP_RECENT_PRESETS as preset (preset ?? "default")}
                <button type="button" role="radio" aria-checked={keepRecent === preset} onclick={() => (keepRecent = preset)}>{presetLabel(preset)}</button>
              {/each}
            </div>
          </div>
          <div class="agent-settings__field">
            <span>Preserve first message verbatim</span>
            <div class="agent-settings__seg" role="radiogroup" aria-label="Preserve original user prompt">
              {#each TRI_STATES as state (state.id)}
                <button type="button" role="radio" aria-checked={preserveFirst === state.id} onclick={() => (preserveFirst = state.id)}>{state.label}</button>
              {/each}
            </div>
          </div>
          <label class="agent-settings__field">
            <span>Standing compaction notes</span>
            <textarea rows="3" maxlength={MAX_NOTES} placeholder="Always keep file paths, decisions, and open blockers..." bind:value={compactionNotes}></textarea>
            <small>{compactionNotes.length}/{MAX_NOTES}</small>
          </label>
        </div>
      </details>
    </div>
    </div>

    <div hidden={tab !== "experiments"}>
    <div class="agent-settings__panel" data-agent-experiments>
    <div class="agent-settings__field" data-voice-tts-settings>
      <span>Voice TTS model</span>
      <select
        aria-label="Voice TTS model"
        value={voiceTts.model}
        onchange={(e) => {
          const nextModel = (e.currentTarget as HTMLSelectElement).value;
          const opt = findVoiceTtsModel(nextModel);
          updateVoiceTts({ model: nextModel, speaker: opt?.defaultSpeaker ?? voiceTts.speaker });
        }}
      >
        {#each VOICE_TTS_MODELS as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
      <select
        aria-label="Voice TTS speaker"
        value={voiceTts.speaker}
        onchange={(e) => updateVoiceTts({ model: voiceTts.model, speaker: (e.currentTarget as HTMLSelectElement).value })}
      >
        {#each activeTtsOption.speakers as speaker (speaker)}
          <option value={speaker}>{speaker}</option>
        {/each}
      </select>
    </div>

    <div class="agent-settings__field">
      <span>Model layers</span>
      <div class="agent-settings__seg" role="radiogroup" aria-label="Model layers">
        {#each LAYER_MODES as mode (mode)}
          <button type="button" role="radio" aria-checked={layerMode === mode} onclick={() => (layerMode = mode)}>
            {mode === "default" ? "Default" : mode === "0" ? "0 (off)" : mode}
          </button>
        {/each}
      </div>
      {#if layerMode !== "default" && layerMode !== "0"}
        <p class="text-[11px] text-fg-mut m-0">Layer 1 speaks in the main thread; sublayer work folds into a closed drawer.</p>
        {#each layerIds.slice(0, Number(layerMode)) as _, index (index)}
          <select aria-label={`Layer ${index + 1}`} bind:value={layerIds[index]}>
            <optgroup label="Fast layers">
              {#each VERIFIED_LAYER_OPTIONS as option (option.id)}
                <option value={option.id}>{option.label}</option>
              {/each}
            </optgroup>
            <optgroup label="Any model">
              {#each MODEL_LAYER_GATEWAY_OPTIONS as option (option.id)}
                <option value={option.id}>{option.label}</option>
              {/each}
            </optgroup>
          </select>
        {/each}
      {/if}
    </div>

      <label class="agent-settings__check">
        <input type="checkbox" bind:checked={showMetrics} />
        <span>Show 4 turn metrics (first response, reasoning, approval, finish)</span>
      </label>

      <div class="clf-box" data-trace-safety-settings>
        <div class="clf-head">
          <span>Thinking-trace health (shadow)</span>
          <label class="clf-toggle">
            <input type="checkbox" checked={traceSafety.enabled} onchange={(e) => updateTraceSafety({ enabled: e.currentTarget.checked })} />
            <span>{traceSafety.enabled ? "On" : "Off"}</span>
          </label>
        </div>
        <div class="clf-presets">
          {#each (["local-tiny", "clef", "warden"] as TraceSafetyEngine[]) as eng (eng)}
            <button type="button" class="clf-chip" aria-pressed={traceSafety.engine === eng} onclick={() => updateTraceSafety({ engine: eng })}>{eng}</button>
          {/each}
        </div>
        <p style="margin:4px 0 0;font-size:11px;color:var(--fg-mut)">Shadow-only local signal (green/amber/red). No raw trace egress. Heuristic only — not proof of safety.</p>
      </div>

      <div class="clf-box" data-agent-classifier>
        <div class="clf-head">
          <span>Custom classifier</span>
          <label class="clf-toggle">
            <input type="checkbox" bind:checked={classifier.enabled} />
            <span>{classifier.enabled ? "On" : "Off"}</span>
          </label>
        </div>

        <div class="clf-presets">
          {#each CLASSIFIER_PRESETS as preset (preset.id)}
            <button type="button" class="clf-chip" onclick={() => applyClassifierPreset(preset.config)}>{preset.label}</button>
          {/each}
        </div>

        <div class="agent-settings__field">
          <span>Engine</span>
          <div class="agent-settings__seg" role="radiogroup" aria-label="Classifier engine">
            {#each CLASSIFIER_ENGINES as item (item.id)}
              <button type="button" role="radio" aria-checked={classifier.engine === item.id} onclick={() => (classifier.engine = item.id)}>{item.label}</button>
            {/each}
          </div>
        </div>

        <div class="agent-settings__field">
          <span>Run on</span>
          <div class="agent-settings__seg" role="radiogroup" aria-label="Classifier hook">
            {#each CLASSIFIER_HOOKS as item (item.id)}
              <button type="button" role="radio" aria-checked={classifier.hook === item.id} onclick={() => (classifier.hook = item.id)}>{item.label}</button>
            {/each}
          </div>
        </div>

        <div class="agent-settings__field">
          <span>On match</span>
          <div class="agent-settings__seg" role="radiogroup" aria-label="Classifier action">
            {#each CLASSIFIER_ACTIONS as item (item.id)}
              <button type="button" role="radio" aria-checked={classifier.action === item.id} onclick={() => (classifier.action = item.id)}>{item.label}</button>
            {/each}
          </div>
        </div>

        {#if classifier.engine !== "warden"}
          <label class="agent-settings__field">
            <span>Question</span>
            <input type="text" maxlength={MAX_CLASSIFIER_TEXT_LENGTH} bind:value={classifier.question} placeholder="Does this touch prod or secrets?" />
          </label>
          <label class="agent-settings__field">
            <span>Trigger when</span>
            <textarea rows="2" maxlength={MAX_CLASSIFIER_TEXT_LENGTH} bind:value={classifier.triggerCriteria}></textarea>
          </label>
          <details class="ctx-disclosure">
            <summary><span>Safe criteria &amp; fallback</span></summary>
            <div class="ctx-disclosure__body">
              <label class="agent-settings__field">
                <span>Safe when</span>
                <textarea rows="2" maxlength={MAX_CLASSIFIER_TEXT_LENGTH} bind:value={classifier.safeCriteria}></textarea>
              </label>
              <label class="agent-settings__check">
                <input type="checkbox" bind:checked={classifier.failClosed} />
                <span>Fail closed if Clef times out</span>
              </label>
            </div>
          </details>
        {:else}
          <div class="clf-warden-meta">
            <span class="ctx-muted">
              {#if classifierStatus}
                gen {classifierStatus.packGeneration} · {(classifierStatus.packBytes / 1024).toFixed(1)} KB{classifierStatus.isCustomPack ? " (custom)" : ""} · {classifierStatus.stepCount} steps · {classifierStatus.blockedCount} flagged
              {:else}
                16.6 KB INT8 pack · 0 floats · h[32]
              {/if}
            </span>
            <div class="clf-warden-actions">
              <label class="clf-upload-btn">
                <input type="file" accept=".bin,application/octet-stream" onchange={uploadWeightsFile} disabled={classifierUploadBusy} hidden />
                <span>{classifierUploadBusy ? "Loading…" : "Upload .bin"}</span>
              </label>
              <button type="button" onclick={() => resetClassifier(false)}>Reset h[32]</button>
              {#if classifierStatus?.isCustomPack}
                <button type="button" onclick={() => resetClassifier(true)}>Restore gen 1</button>
              {/if}
            </div>
          </div>
        {/if}

        <div class="clf-test">
          <div class="agent-settings__row">
            <input type="text" aria-label="Test classifier input" placeholder="Test prompt or shell cmd…" bind:value={classifierTestInput} onkeydown={(e) => { if (e.key === "Enter") { e.preventDefault(); void runClassifierTest(); } }} />
            <button type="button" onclick={runClassifierTest} disabled={classifierTestBusy || !classifierTestInput.trim()}>{classifierTestBusy ? "…" : "Test"}</button>
          </div>
          {#if classifierTestVerdict}
            <div class="clf-verdict" class:clf-verdict--hit={classifierTestVerdict.triggered}>
              <strong>{classifierTestVerdict.triggered ? "TRIGGERED" : "ALLOW"}</strong>
              <span>{classifierTestVerdict.label}</span>
              <span>{classifierTestVerdict.ms}ms</span>
            </div>
          {/if}
          {#if classifierNotice}<p class="ctx-muted">{classifierNotice}</p>{/if}
        </div>

        <details class="ctx-disclosure" ontoggle={(e) => { if ((e.currentTarget as HTMLDetailsElement).open) void refreshClassifierStatus(); }}>
          <summary>
            <span>Recent verdicts</span>
            <small>{classifierStatus?.recentVerdicts.length ?? 0}</small>
          </summary>
          <div class="ctx-disclosure__body">
            {#if classifierStatus?.recentVerdicts.length}
              {#each classifierStatus.recentVerdicts.slice(0, 10) as row (row.at + row.input)}
                <div class="clf-log-row">
                  <span class="clf-dot" class:clf-dot--hit={row.triggered}></span>
                  <span class="clf-log-meta">{row.phase}·{row.label}</span>
                  <span class="ctx-preview" title={row.input}>{row.input}</span>
                  <span class="clf-log-ms">{row.ms}ms</span>
                </div>
              {/each}
            {:else}
              <p class="ctx-muted">No verdicts recorded yet.</p>
            {/if}
          </div>
        </details>
      </div>
    </div>

    </div>

    <div hidden={tab !== "hooks"}>
    <div class="agent-settings__panel" data-agent-hooks>
      <p class="ctx-muted">1-way HTTP API into this chat. External apps can POST messages and stream replies behind Cloudflare Access.</p>
      {#each hooks as hook (hook.id)}
        <div class="agent-settings__hook">
          <div>
            <strong>{hook.label}</strong>
            <code>{hook.baseUrl}</code>
          </div>
          <button type="button" onclick={() => revokeHook(hook.id)}>Revoke</button>
        </div>
      {/each}
      <div class="agent-settings__row">
        <input type="text" placeholder="Cloudflare OS" aria-label="Hook label" bind:value={hookLabel} />
        <button type="button" onclick={createHook}>Create hook</button>
      </div>
      {#if createdHook}
        <div class="agent-settings__hook agent-settings__hook--new">
          <code>{createdHook.baseUrl}</code>
          <code>{createdHook.token}</code>
          <div class="agent-settings__row">
            <button type="button" onclick={() => copy(createdHook!.baseUrl)}>Copy URL</button>
            <button type="button" onclick={() => copy(createdHook!.token)}>Copy token</button>
          </div>
          <small>Token is shown once. Send it in the <code>Authorization</code> Bearer header.</small>
        </div>
      {/if}
    </div>

    </div>
    </div>

    {#if error}<p class="agent-settings__error" role="alert">{error}</p>{/if}

    <footer class="agent-settings__foot">
      <button type="button" onclick={resetAll} disabled={saving}>Reset all to defaults</button>
      <button type="button" class="agent-settings__save" onclick={save} disabled={saving}>{saving ? "Saving…" : savedFlash ? "Saved ✓" : "Save"}</button>
    </footer>
  </div>
</aside>

<style>
  .agent-inspector { position: fixed; z-index: 50; top: 0; padding-top: env(safe-area-inset-top, 0px); right: 0; bottom: 0; width: min(360px, 100vw); display: flex; flex-direction: column; background: var(--bg-alt); color: var(--fg); border-left: 1px solid var(--line); transform: translateX(100%); transition: transform 300ms cubic-bezier(0.32, 0.72, 0, 1); }
  .agent-inspector[data-open="1"] { transform: translateX(0); }
  .agent-inspector__scrim { position: fixed; inset: 0; z-index: 49; border: 0; padding: 0; background: rgb(0 0 0 / 0.32); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); opacity: 0; pointer-events: none; transition: opacity 220ms ease; }
  .agent-inspector__scrim[data-open="1"] { opacity: 1; pointer-events: auto; }
  @media (prefers-reduced-motion: reduce) { .agent-inspector, .agent-inspector__scrim { transition: none; } }
  .agent-settings__head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 48px; padding: 0 10px 0 14px; border-bottom: 1px solid var(--line); }
  .agent-settings__body { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .agent-settings__tabs-wrap { flex: none; padding: 12px 14px 0; }
  .agent-settings__content { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 14px 14px; }
  .agent-settings__id { min-width: 0; }
  .agent-settings__head h2 { font-size: 14px; font-weight: 600; line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .agent-settings__sub { display: flex; align-items: center; gap: 4px; font-size: 11px; line-height: 1.2; color: var(--fg-mut); }
  .agent-settings__sub code { font-family: var(--font-mono); font-size: 11px; }
  .agent-settings__field { display: flex; flex-direction: column; gap: 6px; }
  .agent-settings__field > span { font-size: 12px; font-weight: 600; color: var(--fg-mut); }
  .agent-settings__field small { align-self: flex-end; font-size: 11px; color: var(--fg-mut); }
  .agent-inspector select, .agent-inspector textarea, .agent-inspector input[type="text"] { width: 100%; padding: 6px 8px; font-size: 14px; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 9px; }
  .agent-inspector select:focus-visible, .agent-inspector textarea:focus-visible, .agent-inspector input[type="text"]:focus-visible { outline: none; border-color: var(--brand); box-shadow: 0 0 0 2px color-mix(in srgb, var(--brand) 22%, transparent); }
  .agent-inspector input[type="text"] { flex: 1; min-width: 0; }
  .agent-settings__seg { display: flex; gap: 3px; padding: 3px; border: 1px solid var(--line); border-radius: 9px; background: var(--s-track); }
  .agent-settings__seg > button { flex: 1; height: 28px; font-size: 12px; font-weight: 500; border: 1px solid transparent; border-radius: 6px; color: var(--fg-mut); text-transform: capitalize; }
  .agent-settings__seg > button:hover { color: var(--fg); }
  .agent-settings__seg > button[aria-checked="true"] { background: var(--bg); color: var(--fg); border-color: var(--line); box-shadow: none; }
  .agent-settings__row { display: flex; gap: 8px; }
  .agent-settings__row > button, .agent-settings__foot > button { display: inline-flex; align-items: center; justify-content: center; height: 34px; padding: 0 12px; font-size: 13px; font-weight: 500; border: 1px solid var(--line); border-radius: 8px; background: var(--bg-alt); color: var(--fg); }
  .agent-settings__row > button:hover:not(:disabled), .agent-settings__foot > button:hover:not(:disabled) { border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); background: var(--surface-2); }
  .agent-settings__foot { flex: none; display: flex; justify-content: space-between; gap: 8px; padding: 10px 14px 14px; border-top: 1px solid var(--line); }
  .agent-settings__save { background: var(--fg) !important; color: var(--bg) !important; border-color: var(--fg) !important; }
  .agent-settings__save:hover:not(:disabled) { background: color-mix(in srgb, var(--fg) 88%, var(--bg)) !important; border-color: color-mix(in srgb, var(--fg) 88%, var(--bg)) !important; }
  .agent-settings__section { display: flex; flex-direction: column; gap: 10px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; }
  .agent-settings__section > summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--fg-mut); }
  .agent-settings__section[open] > summary { margin-bottom: 8px; }
  .agent-settings__check { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--fg-mut); }
  .agent-settings__hook { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
  .agent-settings__hook code { font-size: 11px; word-break: break-all; color: var(--fg-mut); }
  .agent-settings__hook > button { align-self: flex-start; height: 28px; padding: 0 10px; font-size: 12px; font-weight: 500; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg); }
  .agent-settings__hook > button:hover:not(:disabled) { background: var(--surface-2); }
  .agent-settings__tabs { display: flex; gap: 3px; padding: 3px; border: 1px solid var(--line); border-radius: 9px; background: var(--s-track); }
  .agent-settings__tabs > button { flex: 1; height: 28px; font-size: 12px; font-weight: 500; border: 1px solid transparent; border-radius: 6px; color: var(--fg-mut); }
  .agent-settings__tabs > button:hover { color: var(--fg); }
  .agent-settings__tabs > button[aria-selected="true"] { background: var(--bg); color: var(--fg); border-color: var(--line); box-shadow: none; }
  .agent-settings__panel { display: flex; flex-direction: column; gap: 14px; }
  .agent-settings__panel[hidden], .agent-settings__content > div[hidden] { display: none; }
  .ctx-panel { gap: 16px; }
  .ctx-hero { display: flex; flex-direction: column; gap: 10px; }
  .ctx-hero__top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .ctx-hero__nums { display: flex; align-items: baseline; gap: 5px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ctx-hero__big { font-size: 20px; font-weight: 600; letter-spacing: -0.02em; }
  .ctx-hero__of { font-size: 13px; color: var(--fg-mut); white-space: nowrap; }
  .ctx-hero__pct { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--color-surface-1); color: var(--fg-mut); }
  .ctx-hero__meta { display: flex; align-items: center; gap: 6px; flex: none; }
  .ctx-muted { font-size: 12px; color: var(--fg-mut); }
  .ctx-notice { font-size: 12px; color: var(--fg); }
  .ctx-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--color-surface-1); color: var(--fg-mut); white-space: nowrap; }
  .ctx-badge--live { color: #d9a441; }
  .ctx-icon { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border: 1px solid var(--line); border-radius: 7px; background: var(--bg); color: var(--fg-mut); }
  .ctx-icon:hover:not(:disabled) { color: var(--fg); background: var(--surface-2); }
  .ctx-bar { position: relative; display: flex; height: 6px; border-radius: 999px; overflow: hidden; background: var(--color-surface-1); }
  .ctx-bar--compacting::after { content: ""; position: absolute; inset: 0; background: linear-gradient(90deg, transparent 0%, rgba(217, 164, 65, 0.55) 50%, transparent 100%); animation: ctx-sweep 1.2s ease-in-out infinite; }
  @keyframes ctx-sweep { from { transform: translateX(-100%); } to { transform: translateX(100%); } }
  .ctx-live-row { display: flex; align-items: center; gap: 7px; font-size: 12px; color: #b58325; }
  .ctx-live-dot { width: 7px; height: 7px; border-radius: 999px; background: #d9a441; flex: none; animation: ctx-dot-pulse 1.1s ease-in-out infinite; }
  @keyframes ctx-dot-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.8); } }
  .ctx-seg--summary { background: #8b7fd6; }
  .ctx-seg--user { background: #5b9bd5; }
  .ctx-seg--assistant { background: #5fae7e; }
  .ctx-seg--tools { background: #d9a441; }
  .ctx-legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; color: var(--fg-mut); font-variant-numeric: tabular-nums; }
  .ctx-legend li { display: flex; align-items: center; gap: 5px; }
  .ctx-legend i { width: 7px; height: 7px; border-radius: 999px; display: inline-block; }
  .ctx-legend b { color: var(--fg); font-weight: 500; }
  .ctx-actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
  .ctx-btn { display: inline-flex; align-items: center; justify-content: center; height: 34px; padding: 0 12px; font-size: 13px; font-weight: 500; border: 1px solid var(--line); border-radius: 8px; background: var(--bg-alt); color: var(--fg); }
  .ctx-btn:hover:not(:disabled) { background: var(--surface-2); border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); }
  .ctx-btn--primary { background: var(--fg); color: var(--bg); border-color: var(--fg); }
  .ctx-btn--primary:hover:not(:disabled) { background: color-mix(in srgb, var(--fg) 88%, var(--bg)); }
  .ctx-link { margin-left: auto; font-size: 12px; color: var(--fg-mut); }
  .ctx-link:hover { color: var(--fg); }
  .ctx-note-box { display: flex; flex-direction: column; gap: 6px; }
  .ctx-note-tabs { display: flex; gap: 10px; font-size: 11px; }
  .ctx-note-tabs button { color: var(--fg-mut); }
  .ctx-note-tabs button[aria-pressed="true"] { color: var(--fg); font-weight: 600; }
  .ctx-field-head { display: flex; align-items: center; gap: 6px; }
  .ctx-custom-tag { font-style: normal; font-size: 10.5px; font-weight: 500; padding: 1px 6px; border-radius: 999px; background: var(--color-surface-1); color: var(--fg-mut); }
  .ctx-preset-hint { font-size: 11px; color: var(--fg-mut); margin-left: 2px; }
  .ctx-disclosure { border-top: 1px solid var(--line); padding-top: 10px; }
  .ctx-disclosure > summary { display: flex; align-items: center; justify-content: space-between; cursor: pointer; font-size: 12.5px; font-weight: 500; color: var(--fg); list-style: none; }
  .ctx-disclosure > summary::before { content: "▸"; display: inline-block; margin-right: 6px; color: var(--fg-mut); transition: transform 120ms ease; }
  .ctx-disclosure[open] > summary::before { transform: rotate(90deg); }
  .ctx-disclosure > summary > span { margin-right: auto; }
  .ctx-disclosure > summary > small { font-size: 11.5px; color: var(--fg-mut); font-variant-numeric: tabular-nums; }
  .ctx-disclosure__body { display: flex; flex-direction: column; gap: 10px; padding-top: 10px; }
  .ctx-item { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .ctx-kind { flex: none; font-size: 11px; color: var(--fg-mut); min-width: 66px; }
  .ctx-preview { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-mut); }
  .ctx-tokens { flex: none; font-variant-numeric: tabular-nums; font-weight: 500; }
  .ctx-summary summary { cursor: pointer; font-size: 12px; color: var(--fg-mut); }
  .ctx-summary pre { margin-top: 6px; max-height: 180px; overflow: auto; white-space: pre-wrap; font-size: 11px; }
  .agent-settings__error { font-size: 12px; color: var(--color-danger, #d33); }
  .clf-box { display: flex; flex-direction: column; gap: 10px; padding-top: 12px; border-top: 1px solid var(--line); }
  .clf-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; font-weight: 600; }
  .clf-toggle { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; color: var(--fg-mut); cursor: pointer; }
  .clf-presets { display: flex; flex-wrap: wrap; gap: 5px; }
  .clf-chip { font-size: 11px; padding: 3px 8px; border: 1px solid var(--line); border-radius: 999px; background: var(--color-surface-1); color: var(--fg-mut); }
  .clf-chip:hover { color: var(--fg); border-color: var(--fg-mut); }
  .clf-warden-meta { display: flex; flex-direction: column; gap: 8px; }
  .clf-warden-actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .clf-warden-actions > button, .clf-upload-btn { height: 30px; padding: 0 10px; font-size: 12px; font-weight: 500; border: 1px solid var(--line); border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; background: var(--bg-alt); color: var(--fg); }
  .clf-warden-actions > button:hover, .clf-upload-btn:hover { background: var(--surface-2); }
  .clf-test { display: flex; flex-direction: column; gap: 6px; }
  .clf-verdict { display: flex; align-items: center; gap: 8px; font-size: 11.5px; padding: 5px 8px; border-radius: 7px; background: var(--color-surface-1); color: var(--fg-mut); font-variant-numeric: tabular-nums; }
  .clf-verdict strong { color: #22c55e; }
  .clf-verdict--hit strong { color: var(--color-danger, #e11d48); }
  .clf-log-row { display: flex; align-items: center; gap: 6px; font-size: 11.5px; }
  .clf-dot { width: 6px; height: 6px; border-radius: 999px; background: #22c55e; flex: none; }
  .clf-dot--hit { background: var(--color-danger, #e11d48); }
  .clf-log-meta { flex: none; font-size: 11px; color: var(--fg-mut); }
  .clf-log-ms { flex: none; font-size: 11px; color: var(--fg-mut); font-variant-numeric: tabular-nums; }
  @media (max-width: 320px), (max-height: 260px) {
    .agent-settings__body { gap: 8px; padding: 8px 10px; }
    .agent-settings__tabs { overflow-x: auto; scrollbar-width: none; }
    .agent-settings__tabs::-webkit-scrollbar { display: none; }
    .agent-settings__tabs > button { flex: none; height: 24px; font-size: 11px; padding: 0 8px; white-space: nowrap; }
    .ctx-hero__big { font-size: 16px; }
    .ctx-hero__of { font-size: 11.5px; }
    .ctx-actions { flex-wrap: wrap; gap: 6px; }
    .ctx-btn { height: 26px; padding: 0 8px; font-size: 11.5px; }
    .ctx-preset-hint { display: none; }
    .agent-settings__seg > button { height: 24px; font-size: 11px; padding: 0 2px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .agent-settings__foot { flex-wrap: wrap; gap: 6px; padding-top: 8px; }
    .agent-settings__foot > button { height: 26px; padding: 0 8px; font-size: 11.5px; }
  }
</style>
