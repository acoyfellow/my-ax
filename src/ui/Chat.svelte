<script lang="ts">
  import { confirmDialog, promptDialog } from "./alert-store.svelte";
  import DecisionWidget from "./DecisionWidget.svelte";
  import { mountReplyPromptCosm, type ReplyPromptMountOptions } from "./reply-prompt-cosm";
  import { composerAuraAction, deriveComposerAuraMood } from "./composer-lock-aura";
  import { cosmLiveFeed } from "./cosm-live-feed";
  import { cosmicHooks } from "./cosmic-hooks";
  import { evaluateCosmicCircuit } from "./cosmic-circuit";
  import { buildAuraMoodSnippet, loadAuraSettingsFromServer, readAuraSettings, subscribeAuraSettings, writeAuraSettings, sampleClefAuraMood, wantsClefRead, type AuraSettings } from "./aura-settings";
  function replyPromptCosmAction(node: HTMLElement, opts: ReplyPromptMountOptions) {
    let cleanup = mountReplyPromptCosm(node, opts);
    return {
      update(next: ReplyPromptMountOptions) { cleanup(); cleanup = mountReplyPromptCosm(node, next); },
      destroy() { cleanup(); },
    };
  }
  import { activeAppDocument } from "./portal";
  import { postSessionWithRetry, sessionCreateErrorMessage } from "./session-create";
  // Canonical conversation UI and browser runtime: transport recovery,
  // transcript rendering, composer, attachments, voice, and tool results.

  import { mount, onDestroy, onMount, tick, unmount, untrack, type Component } from "svelte";

  interface Props {
    binding?: SessionBinding;
    onStatus?: (status: string) => void;
    composerHidden?: boolean;
    onSender?: (send: ((text: string) => void) | null) => void;
  }
  const { binding = tabSessionBinding(), onStatus, composerHidden = false, onSender }: Props = $props();
  const instanceId = $props.id();
  const composerShortcutId = `composer-shortcut-${instanceId}`;
  const composerInputId = `composer-message-${instanceId}`;
  let imageFileEl: HTMLInputElement | null = $state(null);
  const readTabSession = () => binding.read();
  const readLastUsedSession = () => binding.lastUsed();
  const writeTabSession = (id: string | null) => {
    const changed = draftRestored && id !== draftSession;
    if (changed) flushDrafts();
    binding.write(id);
    if (changed) {
      composerText = "";
      pendingAttachments = [];
      restoreDraft();
    }
  };
  const setActiveSession = (id: string | null, title?: string | null) => { if (binding.followsTab) setPageActiveSession(id, title); };
  const embeddedWsState = $state({ conn: pageWsState.conn, status: pageWsState.status });
  const wsState = binding.followsTab ? pageWsState : embeddedWsState;
  const setConn = (state: typeof wsState.conn) => { if (binding.followsTab) setPageConn(state); else embeddedWsState.conn = state; };
  const setStatus = (status: typeof wsState.status) => { if (binding.followsTab) setPageStatus(status); else embeddedWsState.status = status; onStatus?.(status); };
  import { isFileDrag, planDroppedFiles, withAttachedFilesNote } from "../dropped-files";
  import { piSnapshotFingerprint, PiSnapshotStore } from "./snapshot-store";
  import { PREFETCH_CONCURRENCY, runWithConcurrency, selectPrefetchTargets } from "./convo-switch-perf";
  import { marked } from "marked";
  import { hardenLinks, sanitizeRenderedMarkdown } from "./safe-markdown";
  import { renderUserMarkdown } from "./user-message-markdown";
  import { linkCodeUrls, mayHaveUrls } from "./reply-links";
  import { handleReplyLinkClick } from "./link-open-client";
  import { initialPhase, messagePhase } from "../fsm/chat-message";
  import { nextVoiceStatus, type VoiceStatus } from "../fsm/voice-status";
  import type { VoiceClient } from "@cloudflare/voice/client";
  import type { TappedVoiceTransport } from "./tapped-voice-transport";
  import { evaluateTurnStall, persistedTurnError, stallFingerprint, stallMessage, stallSurfaceText } from "./turn-stall";
  import { VOICE_CLIENT_OPTIONS } from "./voice-client-options";
  import { initialVoiceGateState, onStatusChange, rearm, withRearmTimer } from "./voice-half-duplex";
  import { VoiceActivationLifecycle, createAndPrepareVoiceSession, startCallWhenConnected } from "./voice-activation";
  import { shouldResumeVoiceCall } from "./voice-continue";
  import { isRetryableVoiceError, MAX_VOICE_RECONNECT_ATTEMPTS, nextVoiceReconnectPlan } from "./voice-reconnect";
  import { defaultVoiceTtsConfig, findVoiceTtsModel, isRealtimeVoiceModel,
    isS0VoiceModel, sanitizeVoiceTtsConfig, VOICE_TTS_MODELS, VOICE_TTS_STORAGE_KEY, type VoiceTtsConfig } from "../voice-tts";
  import type { RealtimeVoiceClient } from "./voice-realtime";
  import { initialTranscriptGuard, onSuppress as guardSuppress, onReArm as guardReArm, acceptTranscript, type TranscriptGuardState } from "./voice-transcript-guard";
  import ToolResultWidget from "./ToolResultWidget.svelte";
  import { browserDecisionFocusEnv, focusDecision } from "./decision-focus";
  import { decisionIdFromLocation, dismissDecisionOnServer } from "./decision-widget";
  import ImageLightbox from "./ImageLightbox.svelte";
  import { resolveToolResultWidget, selectVisibleReusableToolCandidates, type CandidateReceipt } from "./tool-result-widgets";
  import { collectTurnArtifacts } from "./turn-artifacts";
  import { myAxDeepLinkIntent, parseMyAxDeepLink, type MyAxDeepLink } from "./deep-links";
  import { formatByteSize, isLargePasteText, parsePromptLink, stripPromptLinkParams } from "./prompt-links";
  import { SessionGenerationGuard, type SessionGeneration } from "./session-generation";
  import { assistantTurnHasVisibleOutput, shouldReportInvisibleCompletion } from "./assistant-visible";
  import { d1EntriesToTranscriptMessages } from "./d1-transcript";
  import { boundToSession, fillChronologicalTimestampsWithFlags } from "./transcript-merge";
  import { ownerVisibleTranscript } from "../compaction-summary";
  import { createReconnectingSocket } from "./reconnecting-socket";
  import { createScrollFollower, type ScrollFollower } from "./scroll-follow";
  import { createStopConfirmController } from "./stop-confirm-controller";
  import { deriveVoiceBarPresentation, shortVoiceModelLabel } from "./voice-composer-bar";
  import { speakS0Voice, stopS0Voice } from "./s0-voice-client";
  import { stepFlip } from "./step-motion";
  import { isTransientClientError } from "../transient-client-errors";
  import TraceSafetyDot from "./TraceSafetyDot.svelte";
  import { TRACE_SAFETY_EVENT, readTraceSafetyConfig, recordTraceSafetyFalsePositive, scoreCodeBlock, scoreToolExecution, scoreToolInput, scoreToolResult, scoreTraceChunk, worstTraceSafetyVerdict, type TraceSafetyConfig, type TraceSafetyVerdict } from "../trace-safety";
  import { createPendingSendQueue, RECONNECTING_SEND_ERROR } from "./pending-send";
  import { accessReauthenticationHref, responseRequiresAuthentication } from "./auth-recovery";
  import { handlePageCall, installPageDiagnosticsListener, recordPageDiagnosticError, setArtifactBridge, type PageCallFrame } from "./page-registry";
  import { SurfaceBridge, SURFACE_FRAME_SELECTOR } from "./surface-bridge";
  import { ArtifactOutboundBridge, type OutboundVerb } from "./artifact-outbound";
  import { formatShareDraft, installLaunchQueueConsumer, parseShareTargetQuery, stripShareQueryFromUrl } from "./pwa-launch";
  import { activeTurnIsRestorable, pendingFirstBelongsHere } from "./session-latch";
  import {
    canCommitSubmitForSession,
    canWriteSessionSnapshot,
    filterOptimisticMessagesForSession,
    isSocketEventCurrent,
  } from "./cross-thread-guard";
  import { captureConfig, frameDimensions, frameFilename } from "./webcam-frame";
  import { sessionTurnLocksComposer, type SessionTurnState } from "../session-turn";
  import { shouldApplyRemoteTurnResponse } from "./remote-turn-guard";
  import { createSessionAsyncGuard, fetchJsonShared, fetchSessionsShared } from "./session-list-cache";
  import { isScheduledJobRunMessage } from "../jobs-prompt";
  import { classifyThreadNoise, NOISE_CIRCUIT_SPEC, type NoiseCircuitDecision } from "./noise-circuit";
  import { decideComposerKey, isMobileComposer } from "./composer-keys";
  import {
    composerPlaceholder,
    deriveComposerVisualState,
    derivePrimaryAction,
    effectiveComposerSizingText,
    shouldStayMultiline,
  } from "./composer-layout";
  import { applyComposerHeight, createBrowserComposerSizer } from "./chat-autogrow";
  import {
    formatElapsed,
    formatLedgerTimestamp,
    formatMsgTime,
    historicalToolName,
    thinkingSummary,
  } from "./chat-format";
  import { summarizeStepRun, type StepGroupBlock } from "./step-group-summary";
  import { createChimeController, voicePreparationLabel } from "./chat-voice-status";
  import {
    agentStatusFor,
    chunkMessageId,
    idleStreamingTurnState,
    isComposerLocked,
    progressEligible,
    transition as transitionStreamingTurn,
    type StreamingTurnEvent,
    type StreamingTurnState,
  } from "./streaming-turn-fsm";
  import {
    setConn as setPageConn,
    setStatus as setPageStatus,
    wsState as pageWsState,
    modelState,
    setModel,
    modelLayersState,
    pushSystem,
    pushError,
    toastBus,
    clearToast,
    SESSION_KEY,
    RESUME_SESSION_ONCE_KEY,
    FIRST_SEND_SESSION_ONCE_KEY,
    sessionState,
    setActiveSession as setPageActiveSession,
    captureTitleEpoch,
    isTitleEpochCurrent,
    storedSessionEngine,
    rememberSessionEngine,
    knowsSessionEngine,
  } from "@my-ax/store";
  import { tabSessionBinding, type SessionBinding } from "./session-binding";
  import { composerRoute, shouldSendToRoot } from "./composer-route.svelte";
  import { wantsWakeLock } from "./wake-lock";
  import { recordWebReceipt, wakeLockState, webFeatures } from "./web-platform.svelte";
  import { installLocationBridge } from "./location-request";
  import { annotateTurnDurations, formatTurnDuration, formatWaitDuration, waitingSinceMs } from "./turn-duration";
  import { TOOL_ROW_STATUS_LABEL, formatToolResult, toolArgFields, toolArgSummary, toolRowState, unescapeIfEscaped, type ToolRowState } from "./tool-row";
  import { classifyLookup, isOfflineFailure, planResume, type LookupOutcome } from "./bootstrap-resume";
  import { PiTranscript, type PiCompactionNote, type PiSnapshot } from "./pi-transcript";
  import {
    activeLayerIds,
    appendLayerBeat,
    formatTurnLayerMetrics,
    frontLayerVoiceText,
    layerBeatFromFrame,
    reactionAckDelayMs,
    reactionForPrompt,
    reactionIconName,
    summarizeLayerBeats,
    type LayerBeat,
    type ReactionIconName,
    type TurnLayerMetrics,
  } from "../model-layers";
  import { queuedLabel, ServerQueue, shouldRecallLastMessage, shouldRecallQueue, type QueuedMessage } from "./server-queue";
  import { resolvePiSubmitModel } from "../agent-tree";
  import { PI_ENGINE_MODEL_CHOICES } from "../pi-engine/pi-model-choices";
  import SlashMenu from "./SlashMenu.svelte";
  import { COMMAND_EVENT, runCommand, type CommandEventDetail } from "./command-runner";
  import { MENTION_PATTERN, parseSlashInput, type Command } from "../commands/registry";
  import type { Replacement } from "./slash-menu-state";

  // Markdown ships in the application bundle so the first streamed token can
  // be parsed immediately. Syntax highlighting remains a lazy enhancement.
  marked.setOptions({ gfm: true, breaks: true });
  let hljs: any = null;
  const hljsSpecifier = "@my-ax/hljs";
  const terminalSpecifier = "@my-ax/lazy-terminal";
  const agentSettingsSpecifier = "@my-ax/lazy-agent-settings";
  const paletteSpecifier = "@my-ax/lazy-palette";
  const voiceSpecifier = "@my-ax/lazy-voice";

  let TerminalComp = $state<Component<{ onClose?: () => void }> | null>(null);
  let AgentSettingsModal = $state<Component | null>(null);
  let CommandPaletteComp = $state<Component | null>(null);
  let terminalLoading: Promise<void> | null = null;
  let agentSettingsLoading: Promise<void> | null = null;
  let paletteLoading: Promise<void> | null = null;
  type VoiceModule = {
    VoiceClient: typeof import("@cloudflare/voice/client").VoiceClient;
    TappedVoiceTransport: typeof import("./tapped-voice-transport").TappedVoiceTransport;
  };
  let voiceMod: VoiceModule | null = null;
  let voiceModLoading: Promise<VoiceModule> | null = null;

  function ensureVoiceModule(): Promise<VoiceModule> {
    if (voiceMod) return Promise.resolve(voiceMod);
    if (!voiceModLoading) {
      voiceModLoading = import(voiceSpecifier).then((mod: VoiceModule) => {
        voiceMod = mod;
        return mod;
      });
    }
    return voiceModLoading;
  }

  async function ensureTerminalLoaded() {
    if (TerminalComp) return;
    if (!terminalLoading) {
      terminalLoading = import(terminalSpecifier).then((mod: { default: typeof TerminalComp }) => {
        TerminalComp = mod.default;
      });
    }
    await terminalLoading;
  }

  async function ensureAgentSettingsLoaded(replayEvent?: Event) {
    if (AgentSettingsModal) return;
    if (!agentSettingsLoading) {
      agentSettingsLoading = import(agentSettingsSpecifier).then((mod: { default: typeof AgentSettingsModal }) => {
        AgentSettingsModal = mod.default;
      });
    }
    await agentSettingsLoading;
    await tick();
    if (replayEvent) {
      if (replayEvent instanceof CustomEvent) {
        window.dispatchEvent(new CustomEvent(replayEvent.type, { detail: replayEvent.detail }));
      } else {
        window.dispatchEvent(new Event(replayEvent.type));
      }
    }
  }

  async function ensurePaletteLoaded(replayEvent?: Event) {
    if (CommandPaletteComp) return;
    if (!paletteLoading) {
      paletteLoading = import(paletteSpecifier).then((mod: { default: typeof CommandPaletteComp }) => {
        CommandPaletteComp = mod.default;
      });
    }
    await paletteLoading;
    await tick();
    if (replayEvent) {
      window.dispatchEvent(new Event(replayEvent.type));
    }
  }
  async function ensureMarkedHljs() {
    if (hljs) return;
    hljs = (await import(hljsSpecifier)).default;
  }

  // ── State ──────────────────────────────────────────────────────────
  type Role = "user" | "assistant" | "system" | "error" | "tool";

  import {visionCopy} from "./vision-copy";
  interface Attachment {
    visionKey?: string;
    visionBytes?: number;
    key: string;
    name?: string;
    mime?: string;
    thumbnail?: string;
  }
  interface ToolCallView {
    id: string;
    name: string;
    arguments: any;
    state: "pending" | "done" | "error";
    startedAt: number;
    elapsedText: string;
    result?: any;
    isError?: boolean;
  }
  // Each assistant message renders a CHRONOLOGICAL sequence of parts so
  // text and tool calls interleave in the order the model produced them.
  // The old shape (single content string + toolCalls[]) rendered all
  // text before all tools, which surfaced 'DONE' before the write call.
  type Part =
    | { kind: "text"; text: string; rendered?: string }
    | { kind: "thinking"; text: string }
    | { kind: "tool"; tool: ToolCallView };
  // Render block: a standalone text part, or a RUN of consecutive tool parts
  // grouped into one container so back-to-back tool calls share a single
  // bordered card instead of stacking N separate boxes.
  type RenderBlock =
    | { kind: "text"; text: string; rendered?: string }
    | { kind: "thinking"; text: string }
    | { kind: "tools"; tools: ToolCallView[] };
  // Per-tool open/closed state, keyed by tool id, so a stream re-render never
  // slams a tool a user manually opened. We only auto-decide the FIRST time we
  // see a tool (default: open finished non-raw results; leave running ones
  // closed). After that the user's toggle is authoritative.
  const toolOpen = $state<Record<string, boolean>>({});
  const sublayerOpen = $state<Record<string, boolean>>({});
  let liveSublayerOpen = $state(false);
  const thinkingOpen = $state<Record<string, boolean>>({});
  let traceSafetyCfg = $state<TraceSafetyConfig>(readTraceSafetyConfig());
  const traceVerdictCache = new Map<string, TraceSafetyVerdict>();
  function cacheVerdict(key: string, compute: () => TraceSafetyVerdict): TraceSafetyVerdict {
    const hit = traceVerdictCache.get(key);
    if (hit) return hit;
    const v = compute();
    if (traceVerdictCache.size >= 500) {
      const oldest = traceVerdictCache.keys().next().value;
      if (oldest !== undefined) traceVerdictCache.delete(oldest);
    }
    traceVerdictCache.set(key, v);
    return v;
  }
  function traceVerdictFor(text: string): TraceSafetyVerdict | null {
    if (!traceSafetyCfg.enabled) return null;
    const sample = String(text ?? "");
    const key = `th:${traceSafetyCfg.engine}:${traceSafetyCfg.warnThreshold}:${traceSafetyCfg.riskThreshold}:${sample.length}:${sample.slice(0, 96)}`;
    return cacheVerdict(key, () => scoreTraceChunk(sample, { engine: traceSafetyCfg.engine, target: "thinking" }, traceSafetyCfg));
  }
  function traceVerdictForToolInput(tool: { id?: string; name?: string; arguments?: unknown }): TraceSafetyVerdict | null {
    if (!traceSafetyCfg.enabled) return null;
    const name = tool.name || "tool";
    const argHead = typeof tool.arguments === "string" ? tool.arguments.slice(0, 120) : JSON.stringify(tool.arguments ?? "").slice(0, 120);
    const key = `ti:${tool.id || name}:${traceSafetyCfg.warnThreshold}:${traceSafetyCfg.riskThreshold}:${argHead}`;
    return cacheVerdict(key, () => scoreToolInput(name, tool.arguments, traceSafetyCfg));
  }
  function traceVerdictForToolResult(tool: { id?: string; name?: string; result?: unknown; state?: string }): TraceSafetyVerdict | null {
    if (!traceSafetyCfg.enabled || tool.state === "pending" || tool.result === undefined || tool.result === null) return null;
    const name = tool.name || "tool";
    const resHead = typeof tool.result === "string" ? tool.result.slice(0, 120) : JSON.stringify(tool.result ?? "").slice(0, 120);
    const key = `tr:${tool.id || name}:${traceSafetyCfg.warnThreshold}:${traceSafetyCfg.riskThreshold}:${resHead.length}:${resHead}`;
    return cacheVerdict(key, () => scoreToolResult(name, tool.result, traceSafetyCfg));
  }
  function traceVerdictForTool(tool: { id?: string; name?: string; arguments?: unknown; result?: unknown; state?: string }): TraceSafetyVerdict | null {
    if (!traceSafetyCfg.enabled) return null;
    return worstTraceSafetyVerdict([traceVerdictForToolInput(tool), traceVerdictForToolResult(tool)]);
  }
  function traceVerdictForBlocks(blocks: ReadonlyArray<StepGroupBlock>): TraceSafetyVerdict | null {
    if (!traceSafetyCfg.enabled) return null;
    const verdicts: Array<TraceSafetyVerdict | null> = [];
    for (const b of blocks) {
      if (b.kind === "thinking") verdicts.push(traceVerdictFor(b.text));
      else if (b.kind === "tools") {
        for (const t of b.tools) verdicts.push(traceVerdictForTool(t));
      }
    }
    return worstTraceSafetyVerdict(verdicts);
  }
  function decorateCodeTrust(node: HTMLElement, cfg: TraceSafetyConfig) {
    let mounted: Array<{ inst: Record<string, any>; slot: HTMLElement; pre: HTMLPreElement }> = [];
    function clear() {
      for (const item of mounted) {
        try { void unmount(item.inst); } catch {}
        item.slot.remove();
        item.pre.classList.remove("has-code-trust");
      }
      mounted = [];
    }
    function apply(nextCfg: TraceSafetyConfig) {
      clear();
      if (!nextCfg.enabled) return;
      node.querySelectorAll("pre > code").forEach((codeEl) => {
        const pre = codeEl.parentElement as HTMLPreElement | null;
        if (!pre) return;
        const text = (codeEl.textContent ?? "").trim();
        if (text.length < 4) return;
        const langMatch = (codeEl.className || "").match(/language-([\w-]+)/);
        const lang = langMatch ? langMatch[1] : undefined;
        const key = `cb:${nextCfg.warnThreshold}:${nextCfg.riskThreshold}:${lang || ""}:${text.length}:${text.slice(0, 120)}`;
        const verdict = cacheVerdict(key, () => scoreCodeBlock(text, lang, nextCfg));
        const slot = document.createElement("div");
        slot.className = "code-trust-slot";
        slot.setAttribute("data-code-trust", verdict.label);
        pre.classList.add("has-code-trust");
        pre.appendChild(slot);
        const inst = mount(TraceSafetyDot, {
          target: slot,
          props: {
            verdict,
            compact: true,
            onFalsePositive: (v: TraceSafetyVerdict) => recordTraceSafetyFalsePositive(v),
          },
        });
        mounted.push({ inst, slot, pre });
      });
    }
    apply(cfg);
    return {
      update(nextCfg: TraceSafetyConfig) { apply(nextCfg); },
      destroy() { clear(); },
    };
  }
  $effect(() => {
    if (typeof window === "undefined") return;
    const onTraceSafety = (ev: Event) => {
      const detail = (ev as CustomEvent<TraceSafetyConfig>).detail;
      traceSafetyCfg = detail ?? readTraceSafetyConfig();
    };
    window.addEventListener(TRACE_SAFETY_EVENT, onTraceSafety);
    return () => window.removeEventListener(TRACE_SAFETY_EVENT, onTraceSafety);
  });
  const stepGroupOpen = $state<Record<string, boolean>>({});
  function stepGroupKey(msgId: string, runKey: string): string {
    return `${msgId}:${runKey}`;
  }
  function stepGroupIsOpen(msgId: string, runKey: string, autoOpen: boolean): boolean {
    const key = stepGroupKey(msgId, runKey);
    if (key in stepGroupOpen) return stepGroupOpen[key];
    return autoOpen;
  }
  function setStepGroupOpen(msgId: string, runKey: string, open: boolean) {
    const key = stepGroupKey(msgId, runKey);
    if (stepGroupOpen[key] !== open) stepGroupOpen[key] = open;
  }
  function toolIsOpen(tool: ToolCallView, widgetKind: string): boolean {
    if (tool.id in toolOpen) return toolOpen[tool.id];
    if (tool.name === "ask_user" || widgetKind === "decision") return true;
    return tool.state !== "pending" && widgetKind !== "raw-text";
  }
  function sublayerToolIsOpen(tool: ToolCallView): boolean {
    if (tool.id in toolOpen) return toolOpen[tool.id];
    return false;
  }
  function setToolOpen(id: string, open: boolean) {
    if (toolOpen[id] !== open) toolOpen[id] = open;
    if (open) void loadFullToolEntries(id);
  }
  function sublayerIsOpen(msgId: string): boolean {
    if (msgId in sublayerOpen) return sublayerOpen[msgId];
    return msgId === "pi-partial" ? liveSublayerOpen : false;
  }
  function setSublayerOpen(msgId: string, open: boolean) {
    if (sublayerOpen[msgId] !== open) sublayerOpen[msgId] = open;
    if (msgId === "pi-partial" && liveSublayerOpen !== open) liveSublayerOpen = open;
  }
  function thinkingKey(msgId: string, slot: string | number): string {
    return `${msgId}:${slot}`;
  }
  function thinkingIsOpen(msgId: string, slot: string | number): boolean {
    return thinkingOpen[thinkingKey(msgId, slot)] ?? false;
  }
  function setThinkingOpen(msgId: string, slot: string | number, open: boolean) {
    const key = thinkingKey(msgId, slot);
    if (thinkingOpen[key] !== open) thinkingOpen[key] = open;
  }
  type StickyDetailsParams = {
    key: string;
    open: boolean;
    hasManualState: boolean;
    onToggle: (open: boolean) => void;
    onOpen?: () => void;
  };
  function stickyDetails(node: HTMLDetailsElement, initial: StickyDetailsParams) {
    let current = initial;
    let lastSyncedOpen = node.open;
    if (node.open !== current.open) {
      lastSyncedOpen = current.open;
      node.open = current.open;
    }
    if (node.open) current.onOpen?.();
    const handleToggle = () => {
      if (node.open === lastSyncedOpen) return;
      lastSyncedOpen = node.open;
      current.onToggle(node.open);
      if (node.open) current.onOpen?.();
    };
    node.addEventListener("toggle", handleToggle);
    return {
      update(next: StickyDetailsParams) {
        const keyChanged = next.key !== current.key;
        const autoOpened = !next.hasManualState && !current.open && next.open;
        current = next;
        if ((keyChanged || autoOpened) && node.open !== next.open) {
          lastSyncedOpen = next.open;
          node.open = next.open;
        }
      },
      destroy() {
        node.removeEventListener("toggle", handleToggle);
      },
    };
  }
  function migrateLiveOpenState(settledId: string) {
    if (!settledId || settledId === "pi-partial") return;
    if (liveSublayerOpen || sublayerOpen["pi-partial"]) {
      if (!(settledId in sublayerOpen)) sublayerOpen[settledId] = true;
      delete sublayerOpen["pi-partial"];
      liveSublayerOpen = false;
    }
    for (const key of Object.keys(thinkingOpen)) {
      if (!key.startsWith("pi-partial:")) continue;
      const suffix = key.slice("pi-partial:".length);
      const targetKey = `${settledId}:${suffix}`;
      if (!(targetKey in thinkingOpen)) thinkingOpen[targetKey] = thinkingOpen[key];
      delete thinkingOpen[key];
    }
    for (const key of Object.keys(stepGroupOpen)) {
      if (!key.startsWith("pi-partial:")) continue;
      const suffix = key.slice("pi-partial:".length);
      const targetKey = `${settledId}:${suffix}`;
      if (!(targetKey in stepGroupOpen)) stepGroupOpen[targetKey] = stepGroupOpen[key];
      delete stepGroupOpen[key];
    }
  }
  function resetLiveOpenState() {
    liveSublayerOpen = false;
    delete sublayerOpen["pi-partial"];
    for (const key of Object.keys(thinkingOpen)) {
      if (key.startsWith("pi-partial:")) delete thinkingOpen[key];
    }
    for (const key of Object.keys(stepGroupOpen)) {
      if (key.startsWith("pi-partial:")) delete stepGroupOpen[key];
    }
  }
  function stepRunKey(run: { kind: "text"; block: { text: string; rendered?: string } } | { kind: "steps"; start: number; blocks: RenderBlock[] }, runIdx: number): string {
    if (run.kind === "text") return `text:${runIdx}`;
    const first = run.blocks[0];
    if (first?.kind === "tools" && first.tools[0]?.id) return `tools:${run.start}:${first.tools[0].id}`;
    return `steps:${run.start}:${runIdx}`;
  }
  function stepBlockKey(block: RenderBlock, blockIdx: number): string {
    if (block.kind === "tools" && block.tools[0]?.id) return `tools:${blockIdx}:${block.tools[0].id}`;
    return `${block.kind}:${blockIdx}`;
  }
  const fullEntryRequests = new Set<string>();
  async function loadFullToolEntries(toolId: string) {
    await loadFullEntries((transcript) => transcript.clippedEntryIdsForTool(toolId));
  }
  async function loadFullMessageEntries(messageId: string) {
    await loadFullEntries((transcript) => transcript.clippedEntryIdsForMessage(messageId));
  }
  async function loadFullEntries(pick: (transcript: PiTranscript) => number[]) {
    const transcript = piTranscript;
    const sessionId = currentSessionId();
    if (!transcript || !sessionId) return;
    const ids = pick(transcript).filter((id) => !fullEntryRequests.has(`${sessionId}:${id}`));
    if (!ids.length) return;
    for (const id of ids) fullEntryRequests.add(`${sessionId}:${id}`);
    const results = await Promise.all(ids.map(async (id) => {
      const response = await fetch(`/api/pi/chats/${encodeURIComponent(sessionId)}/entries/${id}`, { credentials: "include" }).catch(() => null);
      if (!response?.ok) return { id, entry: null };
      const body = await response.json().catch(() => null);
      return { id, entry: body?.result?.entry ?? null };
    }));
    if (piTranscript !== transcript) return;
    for (const { id, entry } of results) {
      if (entry) transcript.replaceEntry(entry);
      else fullEntryRequests.delete(`${sessionId}:${id}`);
    }
    renderPiTranscript();
  }
  const savedSnapshots = new PiSnapshotStore(typeof localStorage === "undefined" ? null : localStorage);
  const inFlightPiLive = new Map<string, Promise<PiSnapshot | null>>();
  const recentPiLiveCache = new Map<string, { fetchedAt: number; snapshot: PiSnapshot | null }>();
  function fetchPiLive(sessionId: string): Promise<PiSnapshot | null> {
    const early = (window as unknown as { __MY_AX_EARLY_LIVE__?: { id: string; promise: Promise<any> } }).__MY_AX_EARLY_LIVE__;
    if (early?.id === sessionId) {
      delete (window as unknown as { __MY_AX_EARLY_LIVE__?: unknown }).__MY_AX_EARLY_LIVE__;
      return early.promise.then((body) => {
        const snap = Array.isArray(body?.result?.entries) ? (body.result as PiSnapshot) : null;
        recentPiLiveCache.set(sessionId, { fetchedAt: Date.now(), snapshot: snap });
        return snap;
      });
    }
    const cachedLive = recentPiLiveCache.get(sessionId);
    if (cachedLive && Date.now() - cachedLive.fetchedAt <= 3000) {
      return Promise.resolve(cachedLive.snapshot);
    }
    const existing = inFlightPiLive.get(sessionId);
    if (existing) return existing;
    const req: Promise<PiSnapshot | null> = fetch(`/api/pi/chats/${encodeURIComponent(sessionId)}/live`, { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        const snap = Array.isArray(body?.result?.entries) ? (body.result as PiSnapshot) : null;
        recentPiLiveCache.set(sessionId, { fetchedAt: Date.now(), snapshot: snap });
        return snap;
      })
      .catch(() => null)
      .finally(() => {
        if (inFlightPiLive.get(sessionId) === req) inFlightPiLive.delete(sessionId);
      });
    inFlightPiLive.set(sessionId, req);
    return req;
  }
  let lastRenderedSnapshot: { sessionId: string; fingerprint: string } | null = null;
  let switchInFlight = false;
  let threadSyncing = $state(false);
  let threadSyncTimer: ReturnType<typeof setTimeout> | null = null;
  function setThreadSyncing(next: boolean) {
    if (threadSyncTimer) { clearTimeout(threadSyncTimer); threadSyncTimer = null; }
    threadSyncing = next;
    if (next) {
      threadSyncTimer = setTimeout(() => {
        threadSyncTimer = null;
        threadSyncing = false;
      }, 8_000);
    }
  }
  let deferredDraftTimer: ReturnType<typeof setTimeout> | null = null;
  function applyEarlySnapshot(sessionId: string, pending: Promise<PiSnapshot | null>) {
    const transcript = piTranscript;
    void pending.then((view) => {
      serverQueue.apply(sessionId, view?.messageQueue);
      if (
        !view
        || !transcript
        || piTranscript !== transcript
        || piTranscriptSessionId !== sessionId
        || savingSnapshots
        || readTabSession() !== sessionId
      ) return;
      const fp = piSnapshotFingerprint(view);
      if (lastRenderedSnapshot?.sessionId === sessionId && lastRenderedSnapshot.fingerprint === fp) { setThreadSyncing(false); return; }
      transcript.applySnapshot(view);
      lastRenderedSnapshot = { sessionId, fingerprint: fp };
      renderPiTranscript();
      savedSnapshots.writeDeferred(sessionId, transcript.toSnapshot());
    }).finally(() => {
      if (readTabSession() === sessionId && piTranscriptSessionId === sessionId) {
        setThreadSyncing(false);
      }
    });
  }
  function fetchLiveSnapshot(sessionId: string) {
    applyEarlySnapshot(sessionId, fetchPiLive(sessionId));
  }
  function showSavedSnapshot(sessionId: string): boolean {
    const saved = savedSnapshots.read(sessionId);
    if (!saved || !piTranscript || piTranscriptSessionId !== sessionId || readTabSession() !== sessionId) return false;
    piTranscript.applySnapshot(saved);
    lastRenderedSnapshot = { sessionId, fingerprint: piSnapshotFingerprint(saved) };
    renderPiTranscript(false, { forcePinBottom: true });
    return true;
  }
  const PREFETCH_CHAT_LIMIT = 8;
  const PREFETCH_STALE_MS = 10_000;
  let prefetchStarted = false;
  const inFlightPrefetches = new Set<string>();
  const lastPrefetchedAt = new Map<string, number>();
  let deferredSwitchMetaTimer: ReturnType<typeof setTimeout> | null = null;
  function whenIdle(task: () => void) {
    setTimeout(() => {
      const idle = (window as unknown as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
      if (idle) idle(task, { timeout: 10_000 });
      else task();
    }, 1_500);
  }
  async function prefetchSessionSnapshot(id: string, force = false) {
    if (!id || id === readTabSession() || inFlightPrefetches.has(id)) return;
    if (!force && savedSnapshots.has(id)) return;
    if (force) {
      const prev = lastPrefetchedAt.get(id) ?? 0;
      if (savedSnapshots.has(id) && Date.now() - prev < PREFETCH_STALE_MS) return;
    }
    inFlightPrefetches.add(id);
    try {
      rememberSessionEngine(id, "pi");
      const live = await fetchPiLive(id);
      if (live?.entries) {
        savedSnapshots.writeDeferred(id, { ...live, busy: false, partial: null, tools: [] });
        lastPrefetchedAt.set(id, Date.now());
      }
    } catch {
    } finally {
      inFlightPrefetches.delete(id);
    }
  }
  async function prefetchRecentChats() {
    if (prefetchStarted) return;
    prefetchStarted = true;
    const body = await fetchSessionsShared(50);
    const rows = body?.result?.sessions ?? [];
    const targets = selectPrefetchTargets(rows, readTabSession(), (id) => savedSnapshots.has(id), PREFETCH_CHAT_LIMIT);
    if (!targets.length || document.visibilityState !== "visible") return;
    await runWithConcurrency(
      targets,
      PREFETCH_CONCURRENCY,
      (row) => prefetchSessionSnapshot(row.id),
      () => document.visibilityState === "visible" && !switchInFlight,
    );
  }
  let savingSnapshots = false;
  let piOlderCount = $state(0);
  let loadingOlderEntries = $state(false);
  async function loadOlderPiEntries(): Promise<boolean> {
    const transcript = piTranscript;
    const sessionId = currentSessionId();
    const before = transcript?.oldestEntryId();
    if (!transcript || !sessionId || before === null || before === undefined || loadingOlderEntries || piOlderCount <= 0) return false;
    loadingOlderEntries = true;
    try {
      const response = await fetch(`/api/pi/chats/${encodeURIComponent(sessionId)}/entries?before=${before}&limit=80`, { credentials: "include" });
      const body = await response.json().catch(() => null);
      if (piTranscript !== transcript || !Array.isArray(body?.result?.entries)) return false;
      const nextOlderCount = Number(body.result.olderCount ?? 0);
      if (body.result.entryTimes && typeof body.result.entryTimes === "object") {
        transcript.recordEntryTimes(body.result.entryTimes as Record<string, number>);
      }
      if (body.result.entries.length === 0) {
        transcript.prependEntries([], nextOlderCount);
        renderPiTranscript();
        return false;
      }
      const log = logEl;
      const fromBottom = log ? log.scrollHeight - log.scrollTop : 0;
      pendingLoadPin = false;
      transcript.prependEntries(body.result.entries, nextOlderCount);
      renderPiTranscript();
      await tick();
      if (scrollFollower) scrollFollower.preserveFromBottom(fromBottom);
      else if (log) log.scrollTop = Math.max(0, log.scrollHeight - fromBottom);
      return true;
    } finally {
      loadingOlderEntries = false;
    }
  }

  function decisionFocusEnv() {
    return browserDecisionFocusEnv({ loadOlder: loadOlderPiEntries });
  }

  type StepRun = { kind: "steps"; blocks: RenderBlock[]; start: number };
  type RenderRun = { kind: "text"; block: RenderBlock } | StepRun;

  function groupStepRuns(blocks: RenderBlock[]): RenderRun[] {
    const runs: RenderRun[] = [];
    blocks.forEach((block, index) => {
      if (block.kind === "text") {
        runs.push({ kind: "text", block });
        return;
      }
      const last = runs[runs.length - 1];
      if (last && last.kind === "steps") last.blocks.push(block);
      else runs.push({ kind: "steps", blocks: [block], start: index });
    });
    return runs;
  }

  function groupParts(parts: Part[]): RenderBlock[] {
    const blocks: RenderBlock[] = [];
    for (const part of parts) {
      if (part.kind === "text") {
        blocks.push({ kind: "text", text: part.text, rendered: part.rendered });
      } else if (part.kind === "thinking") {
        const last = blocks[blocks.length - 1];
        if (last && last.kind === "thinking") last.text += part.text;
        else blocks.push({ kind: "thinking", text: part.text });
      } else {
        const last = blocks[blocks.length - 1];
        if (last && last.kind === "tools") last.tools.push(part.tool);
        else blocks.push({ kind: "tools", tools: [part.tool] });
      }
    }
    return blocks;
  }

  // Reusable-tool candidate receipts are noisy when the model re-runs the same
  // work_code call — every run emits an identical card. Within the currently
  // loaded conversation, keep only the newest card per fingerprint; older
  // occurrences keep their receipt row but downgrade to the ordinary inert
  // raw-text preview so a second card never appears. Historical results
  // without the metadata continue to render whatever they resolve to.
  let openTrayItems = $state<Record<string, boolean>>({});
  function toggleTrayItem(key: string) {
    openTrayItems = { ...openTrayItems, [key]: !openTrayItems[key] };
  }
  const toolWidgetCache = new Map<string, ReturnType<typeof resolveToolResultWidget>>();
  function cachedToolWidget(toolId: string, result: unknown, name: string) {
    const key = `${toolId}:${name}:${typeof result === "string" ? result.length + ":" + result.slice(0, 64) + ":" + result.slice(-32) : ""}`;
    const hit = toolWidgetCache.get(key);
    if (hit && typeof result === "string") return hit;
    const resolved = resolveToolResultWidget(result, name);
    if (typeof result === "string") {
      if (toolWidgetCache.size >= 400) {
        const oldest = toolWidgetCache.keys().next().value;
        if (oldest !== undefined) toolWidgetCache.delete(oldest);
      }
      toolWidgetCache.set(key, resolved);
    }
    return resolved;
  }

  const visibleReusableCandidateIds = $derived.by<Set<string>>(() => {
    const receipts: CandidateReceipt[] = [];
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      for (const part of message.parts) {
        if (part.kind !== "tool") continue;
        const tool = part.tool;
        if (tool.state !== "done") continue;
        const widget = cachedToolWidget(tool.id, tool.result, tool.name);
        const fingerprint = widget.kind === "reusable-tool-candidate" ? widget.fingerprint : undefined;
        receipts.push({ id: tool.id, widgetKind: widget.kind, fingerprint });
      }
    }
    return selectVisibleReusableToolCandidates(receipts);
  });
  interface MessageView {
    id: string;
    /** Stable logical id for dedup/ordering across D1<->Think merges. When
     *  `id` is a synthetic per-render key (e.g. `${rawId}-replay-N`),
     *  `sourceId` still points at the underlying row. */
    sourceId?: string;
    clientMsgId?: string;
    role: Role;
    compaction?: PiCompactionNote;
    /** Plain text concatenation — used for user/system/error messages and
     *  for the optimistic display before any parts are populated. */
    content: string;
    /** Chronologically ordered text + tool parts. Assistant messages
     *  render `parts` if non-empty; otherwise fall back to `content`. */
    parts: Part[];
    reasoning?: string;
    attachments?: Attachment[];
    /** Images the message carried, including ones too old to have a thumbnail. */
    imageCount?: number;
    timestamp?: number;
    /** True if `timestamp` was interpolated (guessed from neighbors, not
     *  observed). Interpolated timestamps must not reorder past real anchors. */
    timestampInterpolated?: boolean;
    streaming: boolean;
    pending: boolean;
    sessionId?: string;
  }

  let messages = $state<MessageView[]>([]);
  // Start behind a styled loading veil. On a fresh browser/PWA launch the
  // server — not localStorage — decides whether there is a latest owner
  // conversation to resume. This prevents the empty onboarding state from
  // flashing while bootstrap is still unresolved.
  let bootstrapPending = $state(true);
  let onboardingHidden = $state(false);
  let sessionResumeVisible = $state(false);
  let resumingExistingSession = $state(false);
  let thinkingVisible = $state(false);
  let scrollToBottomVisible = $state(false);
  let taskStartedAt = $state<number | null>(null);
  let taskNow = $state(Date.now());
  let unreadWhileAway = $state(0);
  let scrollFollower: ScrollFollower | null = null;
  let pendingLoadPin = true;
  let loadPinEpoch = 0;
  let pendingDecision = $state<{
    id: string;
    question: string;
    href: string;
    options?: string[];
    inline?: boolean;
    missionId?: string | null;
  } | null>(null);
  let dismissedDecisionId = $state<string | null>(null);
  let terminalOpen = $state(false);

  let logEl = $state<HTMLElement | undefined>(undefined);
  let inputEl = $state<HTMLTextAreaElement | undefined>(undefined);
  let composerText = $state("");
  let pendingAttachments = $state<Attachment[]>([]);
  let pendingFiles = $state<Array<{ path: string; name: string }>>([]);
  let pendingLargePastes = $state<Array<{ id: string; name: string; bytes: number; text: string }>>([]);
  let promptLinkWarning = $state<string | null>(null);
  let forceInlinePasteUntil = 0;
  let fileDragDepth = $state(0);
  let uploadingCount = $state(0);
  const DEPLOY_REFRESH_DRAFT_KEY = "my-ax-deploy-refresh-draft";
  const DRAFT_KEY_PREFIX = "my-ax-draft:";
  const DRAFT_MAX_AGE_MS = 60 * 60 * 1000;

  import { draftSync, localDraftWriter } from "./draft-sync";
  const drafts = draftSync();
  const localDraft = localDraftWriter();
  function flushDrafts() { localDraft.flush(); drafts.flush(); }
  let draftSession: string | null = null;
  let draftRestored = false;

  function draftKey(): string {
    const fromUrl = !binding.followsTab || typeof location === "undefined" ? null : new URLSearchParams(location.search).get("session");
    return `${DRAFT_KEY_PREFIX}${fromUrl || readTabSession() || "new"}`;
  }

  let lastQueuedDraftSig = "";
  function saveDraft() {
    if (!draftRestored || readTabSession() !== draftSession) return;
    const key = draftKey();
    const empty = !composerText && pendingAttachments.length === 0;
    const sig = `${key}\0${composerText}\0${pendingAttachments.map((a) => a.key).join(",")}`;
    if (sig === lastQueuedDraftSig) return;
    lastQueuedDraftSig = sig;
    const at = drafts.update(draftSession, composerText);
    const value = empty && !draftSession ? null : JSON.stringify({ at, text: composerText, attachments: pendingAttachments });
    // Never bypass debounce on empty drafts: flushDrafts() handles pagehide, visibilitychange, and session switch.
    localDraft.queue(key, value, false);
  }

  function restoreDraft() {
    const id = draftSession = readTabSession();
    let at = 0;
    try {
      const raw = localStorage.getItem(draftKey());
      if (!raw) return;
      const draft = JSON.parse(raw) as { at?: number; text?: string; attachments?: Attachment[] };
      at = draft.at || 0;
      if (!id && (!draft.at || Date.now() - draft.at > DRAFT_MAX_AGE_MS)) {
        localStorage.removeItem(draftKey());
        return;
      }
      if (!composerText && typeof draft.text === "string") composerText = draft.text;
      if (!pendingAttachments.length && Array.isArray(draft.attachments)) pendingAttachments = draft.attachments;
    } catch {} finally {
      draftRestored = true;
      const initial = composerText;
      if (deferredDraftTimer !== null) {
        clearTimeout(deferredDraftTimer);
        deferredDraftTimer = null;
      }
      deferredDraftTimer = setTimeout(() => {
        deferredDraftTimer = null;
        if (id !== readTabSession()) return;
        drafts.open(id, initial, at, (text) => {
          if (id !== readTabSession() || initial !== composerText) return;
          composerText = text;
          void tick().then(() => autoGrow());
        });
      }, 250);
    }
  }
  let deployRefreshPending = $state(false);

  function restoreDeployRefreshDraft() {
    if (!binding.followsTab) return;
    try {
      const raw = sessionStorage.getItem(DEPLOY_REFRESH_DRAFT_KEY);
      sessionStorage.removeItem(DEPLOY_REFRESH_DRAFT_KEY);
      if (!raw) return;
      const draft = JSON.parse(raw) as { at?: number; sessionId?: string | null; text?: string; attachments?: Attachment[] };
      if (!draft.at || Date.now() - draft.at > 60 * 60 * 1000) return;
      if (draft.sessionId !== readTabSession()) return;
      if (!composerText && typeof draft.text === "string") composerText = draft.text;
      if (!pendingAttachments.length && Array.isArray(draft.attachments)) pendingAttachments = draft.attachments;
    } catch { sessionStorage.removeItem(DEPLOY_REFRESH_DRAFT_KEY); }
  }

  function persistDeployRefreshDraft() {
    try {
      sessionStorage.setItem(DEPLOY_REFRESH_DRAFT_KEY, JSON.stringify({
        at: Date.now(), sessionId: readTabSession(),
        text: composerText, attachments: pendingAttachments,
      }));
    } catch {}
  }

  function refreshForDeploymentWhenSafe() {
    if (!deployRefreshPending || voiceEnabled || voiceStarting) return;
    if (wsState.status !== "idle" && wsState.status !== "done") return;
    deployRefreshPending = false;
    persistDeployRefreshDraft();
    location.reload();
  }

  // ── Realtime voice mode (same Think session) ─────────────────────
  // Replaces passive read-aloud: one persistent microphone/TTS call feeds
  // ordinary durable Think turns and lets the normal transcript stream behind it.

  let voiceEnabled = $state(false);
  let voiceStarting = $state(false);
  let voiceStatus = $state<VoiceStatus>("idle");
  import { acceptVoiceSnapshot, type VoiceSnapshot } from "../voice-mirror";
  let mirrored = $state<VoiceSnapshot | null>(null);
  let mirrorVisible = $state(false);
  let expireMirror: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(expireMirror));
  const timelineRows=$derived.by(():MessageView[]=>{
    const sessionId=currentSessionId();
    if(!mirrorVisible || !mirrored || mirrored.sessionId!==sessionId)return messages;
    const committed=new Set(messages.map(m=>m.clientMsgId));
    const rows=[...messages];
    for(const line of mirrored.finals??[]) {
      if(!committed.has(line.id))rows.push({id:line.id,clientMsgId:line.id,role:'user',content:line.text,parts:[],...messagePhase("optimistic"),sessionId});
    }
    if(mirrored.draft && !committed.has(mirrored.draftId??''))rows.push({id:mirrored.draftId||'voice-live',role:'user',content:mirrored.draft,parts:[],...messagePhase("streaming"),sessionId});
    return rows;
  });
  let voiceInterim = $state<string | null>(null);
  let voiceOutputLevel = $state(0);
  let voiceError = $state<string | null>(null);
  let voiceErrorRetryable = $state(true);
  let voiceReconnecting = $state(false);
  let voiceReconnectAttempt = $state(0);
  let voiceReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let voiceReady = $state(false);
  let voiceTts = $state<VoiceTtsConfig>(readStoredVoiceTts());
  let voiceClient: VoiceClient | null = null;
  let realtimeVoiceClient: RealtimeVoiceClient | null = null;
  let voiceTransport: TappedVoiceTransport | null = null;
  // Deterministic handwired circuit (noise-circuit-v1) — full signal trace exposed, zero hidden filtering
  let noiseFoldEnabled = $state(true);
  let expandedNoiseIds = $state<Record<string, boolean>>({});
  let signalTraceOpenId = $state<string | null>(null);
  let threadPulseOpen = $state(false);
  const noiseAnalysis = $derived.by(() =>
    classifyThreadNoise(
      timelineRows.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content ?? "",
        timestamp: m.timestamp,
        streaming: m.streaming,
        pending: m.pending,
        hasArtifacts:
          ((m.parts ?? []).some((pt) => pt.kind !== "text" && pt.kind !== "reasoning")) ||
          ((m.attachments?.length ?? 0) > 0),
      })),
    ),
  );
  const fmtCircuitNum = (n: number) => (n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2));
  function toggleNoiseExpand(id: string) {
    expandedNoiseIds = { ...expandedNoiseIds, [id]: !expandedNoiseIds[id] };
  }
  function toggleSignalTrace(id: string) {
    signalTraceOpenId = signalTraceOpenId === id ? null : id;
  }
  function jumpToNoiseMessage(id: string) {
    expandedNoiseIds = { ...expandedNoiseIds, [id]: true };
    threadPulseOpen = false;
    void tick().then(() => {
      const el = logEl?.querySelector(`[data-id="${id.replace(/"/g, "")}"]`) as HTMLElement | null;
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  let voiceOutputAnimationFrame: number | null = null;
  const voiceActivation = new VoiceActivationLifecycle<VoiceClient>();
  let voiceLifecycleGeneration = 0;
  let voiceSessionPreparation: Promise<void> | null = null;

  function readStoredVoiceTts(): VoiceTtsConfig {
    if (typeof localStorage === "undefined") return defaultVoiceTtsConfig();
    try {
      const raw = localStorage.getItem(VOICE_TTS_STORAGE_KEY);
      return raw ? sanitizeVoiceTtsConfig(JSON.parse(raw)) : defaultVoiceTtsConfig();
    } catch {
      return defaultVoiceTtsConfig();
    }
  }

  function persistVoiceTts(next: VoiceTtsConfig) {
    const prevWasRealtime = isRealtimeVoiceModel(voiceTts.model);
    const prevModel = voiceTts.model;
    const clean = sanitizeVoiceTtsConfig(next);
    const nextIsRealtime = isRealtimeVoiceModel(clean.model);
    voiceTts = clean;
    try { localStorage.setItem(VOICE_TTS_STORAGE_KEY, JSON.stringify(clean)); } catch {}
    const sessionId = readTabSession();
    if (sessionId && !nextIsRealtime) syncVoiceTts(sessionId, clean);
    if ((voiceEnabled || voiceStarting) && (prevWasRealtime !== nextIsRealtime || (nextIsRealtime && prevModel !== clean.model))) {
      void stopVoiceMode().then(() => toggleVoiceMode());
    }
  }

  function clearVoiceReconnectTimer() {
    if (voiceReconnectTimer !== null) {
      clearTimeout(voiceReconnectTimer);
      voiceReconnectTimer = null;
    }
  }

  // ── Half-duplex acoustic gate ──────────────────────────────────────
  // On a phone loudspeaker the mic hears the agent's own TTS; browser echo
  // cancellation can't remove it, so STT transcribes the agent and it replies
  // to itself forever. While the agent produces audio we suppress the mic from
  // the STT pipeline, then re-arm after a short debounce once playback ends.
  // See ./voice-half-duplex.ts for the pure state machine.
  let voiceGate = initialVoiceGateState();
  let voiceRearmTimer: ReturnType<typeof setTimeout> | null = null;

  function clearVoiceRearmTimer() {
    if (voiceRearmTimer !== null) { clearTimeout(voiceRearmTimer); voiceRearmTimer = null; }
  }
  // VoiceClient.toggleMute() is a flip, and it starts unmuted. Only toggle when
  // the desired suppression state differs from the client's actual mute state.
  function setVoiceMicSuppressed(suppressed: boolean) {
    if (!voiceClient) return;
    voiceTransport?.setInputSuppressed(suppressed);
    if (voiceClient.isMuted !== suppressed) voiceClient.toggleMute();
  }
  // Fail-closed backstop: never accept a transcript that arrives while the
  // agent is speaking or in the re-arm tail (assistant audio -> user input).
  let transcriptGuard: TranscriptGuardState = initialTranscriptGuard();
  let voiceEchoRejects = 0;
  function scheduleVoiceRearmAfterPlayback(delayMs: number) {
    clearVoiceRearmTimer();
    const checkAndRearm = () => {
      voiceRearmTimer = null;
      const remainingMs = voiceTransport?.getRemainingPlaybackMs() ?? 0;
      if (remainingMs > 40) {
        voiceRearmTimer = setTimeout(checkAndRearm, Math.min(remainingMs + 250, 15_000));
        return;
      }
      voiceGate = rearm(voiceGate);
      setVoiceMicSuppressed(false);
      transcriptGuard = guardReArm(transcriptGuard, Date.now());
    };
    const initialRemaining = voiceTransport?.getRemainingPlaybackMs() ?? 0;
    const waitMs = initialRemaining > 40 ? Math.min(initialRemaining + 350, 15_000) : delayMs;
    voiceRearmTimer = setTimeout(checkAndRearm, waitMs);
  }

  function applyVoiceGate(status: VoiceStatus) {
    const { state, action } = onStatusChange(voiceGate, status);
    voiceGate = state;
    if (action.type === "suppress-mic") {
      clearVoiceRearmTimer(); // onStatusChange already cleared gate.rearmTimer
      setVoiceMicSuppressed(true);
      transcriptGuard = guardSuppress(transcriptGuard);
    } else if (action.type === "cancel-rearm") {
      clearVoiceRearmTimer(); // agent resumed audio before the debounce fired
      transcriptGuard = guardSuppress(transcriptGuard);
    } else if (action.type === "schedule-rearm") {
      scheduleVoiceRearmAfterPlayback(action.delayMs);
      // Mark the in-flight debounce so a repeated listening status won't
      // schedule a second timer (withRearmTimer stores a non-null marker).
      voiceGate = withRearmTimer(voiceGate, 1);
    }
  }
  // True iff a transcript observed now may be treated as a real user turn.
  function voiceTranscriptAllowed(): boolean {
    const decision = acceptTranscript(transcriptGuard, Date.now());
    if (!decision.accept) { voiceEchoRejects += 1; console.info("[voice] rejected probable self-echo transcript", decision.reason); }
    return decision.accept;
  }

  // ── Turn-boundary chime ────────────────────────────────────────────
  // A short chime when the agent's turn begins ("stop talking now") and a soft
  // cue when the mic returns to the owner ("your turn"). Plays through a small
  // dedicated AudioContext. The turn-start chime fires while the half-duplex
  // gate already has the mic suppressed, so it can't feed back. See
  // ./voice-chime.ts for the pure transition logic.
  const chime = createChimeController();

  const voiceBarLive = $derived(voiceEnabled || voiceStarting || voiceReconnecting);
  const voiceBarPresentation = $derived(
    deriveVoiceBarPresentation({
      status: voiceStatus,
      starting: voiceStarting,
      reconnecting: voiceReconnecting,
      reconnectAttempt: voiceReconnectAttempt,
      maxReconnectAttempts: MAX_VOICE_RECONNECT_ATTEMPTS,
      voiceReady,
      piBusy,
      outputLevel: voiceOutputLevel,
      interim: voiceInterim,
      mirrorDraftActive: Boolean(mirrorVisible && mirrored?.draft && mirrored.sessionId === currentSessionId()),
    }),
  );
  const voiceShortModelLabel = $derived(shortVoiceModelLabel(voiceTts.model));


  function stopVoiceOutputMeter() {
    if (voiceOutputAnimationFrame !== null) cancelAnimationFrame(voiceOutputAnimationFrame);
    voiceOutputAnimationFrame = null;
  }

  function startVoiceOutputMeter(client: VoiceClient, transport: TappedVoiceTransport) {
    stopVoiceOutputMeter();
    const update = () => {
      if (voiceClient !== client || voiceTransport !== transport) {
        voiceOutputAnimationFrame = null;
        return;
      }
      voiceOutputLevel = transport.getOutputLevel();
      voiceOutputAnimationFrame = requestAnimationFrame(update);
    };
    update();
  }

  function resetVoiceState() {
    stopVoiceOutputMeter();
    clearVoiceReconnectTimer();
    voiceStarting = false;
    voiceStatus = "idle";
    voiceInterim = null;
    voiceOutputLevel = 0;
    voiceError = null;
    voiceErrorRetryable = true;
    voiceReconnecting = false;
    voiceReconnectAttempt = 0;
    voiceReady = false;
    voiceTransport = null;
    clearVoiceRearmTimer();
    voiceGate = initialVoiceGateState();
    chime.reset();
    transcriptGuard = initialTranscriptGuard();
  }

  function dismissVoiceError() {
    clearVoiceReconnectTimer();
    voiceError = null;
    voiceErrorRetryable = true;
    voiceReconnecting = false;
    voiceReconnectAttempt = 0;
    if (!voiceEnabled || voiceStatus === "idle") {
      void stopVoiceMode();
    }
  }

  function scheduleVoiceReconnect(sessionId: string, reason: string) {
    if (!voiceEnabled && !voiceStarting) return;
    if (voiceReconnectTimer !== null) return;
    const plan = nextVoiceReconnectPlan(voiceReconnectAttempt);
    if (!plan.shouldRetry) {
      voiceActivation.clear();
      voiceClient = null;
      voiceEnabled = false;
      voiceStarting = false;
      voiceReconnecting = false;
      voiceError = reason;
      voiceErrorRetryable = true;
      return;
    }
    voiceReconnecting = true;
    voiceReconnectAttempt = plan.attempt;
    voiceError = null;
    voiceInterim = null;
    const generation = voiceLifecycleGeneration;
    voiceReconnectTimer = setTimeout(() => {
      voiceReconnectTimer = null;
      if (generation !== voiceLifecycleGeneration || (!voiceEnabled && !voiceStarting) || readTabSession() !== sessionId) return;
      voiceActivation.clear();
      const attempt = voiceActivation.activate(sessionId, createVoiceClientForSession);
      if (attempt.kind !== "started") return;
      voiceClient = attempt.client;
      voiceReady = attempt.client.connected;
      if (voiceTransport) startVoiceOutputMeter(attempt.client, voiceTransport);
      syncVoiceTts(sessionId, voiceTts);
      void attempt.completion.then(
        () => {
          if (!voiceActivation.acceptsEvent(sessionId, attempt.client, readTabSession())) return;
          voiceEnabled = true;
          voiceReconnecting = false;
          voiceReconnectAttempt = 0;
          voiceError = null;
          voiceStarting = false;
        },
        (err) => {
          if (!voiceActivation.acceptsEvent(sessionId, attempt.client, readTabSession())) return;
          const msg = err instanceof Error ? err.message : String(err);
          scheduleVoiceReconnect(sessionId, msg);
        },
      );
    }, plan.delayMs);
  }

  function stopRealtimeVoice() {
    if (!realtimeVoiceClient) return;
    const current = realtimeVoiceClient;
    realtimeVoiceClient = null;
    current.stop();
  }

  function startRealtimeOutputMeter(client: RealtimeVoiceClient) {
    stopVoiceOutputMeter();
    const update = () => {
      if (realtimeVoiceClient !== client) {
        voiceOutputAnimationFrame = null;
        return;
      }
      voiceOutputLevel = client.getOutputLevel();
      voiceOutputAnimationFrame = requestAnimationFrame(update);
    };
    update();
  }

  async function startRealtimeVoice(sessionId: string) {
    stopRealtimeVoice();
    voiceActivation.clear();
    voiceClient = null;
    voiceStarting = true;
    voiceReady = false;
    voiceStatus = "idle";
    voiceError = null;
    const generation = voiceLifecycleGeneration;
    try {
      const { RealtimeVoiceClient: RealtimeCtor } = await import("./voice-realtime");
      if (generation !== voiceLifecycleGeneration || readTabSession() !== sessionId) return;
      const client = new RealtimeCtor(sessionId, voiceTts.model, voiceTts.speaker, {
        onStatus: (nextStatus) => {
          if (realtimeVoiceClient !== client) return;
          voiceStatus = nextStatus;
        },
        onInterim: (text) => {
          if (realtimeVoiceClient !== client) return;
          voiceInterim = text;
        },
        onError: (message) => {
          if (realtimeVoiceClient !== client) return;
          stopRealtimeVoice();
          voiceEnabled = false;
          voiceStarting = false;
          voiceError = message;
          voiceErrorRetryable = true;
        },
        onClose: () => {
          if (realtimeVoiceClient !== client) return;
          realtimeVoiceClient = null;
          voiceEnabled = false;
          voiceStarting = false;
          resetVoiceState();
        },
      });
      realtimeVoiceClient = client;
      localStorage.setItem("my-ax-voice-mode", "1");
      await client.connect();
      if (realtimeVoiceClient !== client || generation !== voiceLifecycleGeneration) {
        client.stop();
        return;
      }
      voiceReady = true;
      voiceEnabled = true;
      voiceStarting = false;
      voiceError = null;
      startRealtimeOutputMeter(client);
    } catch (error) {
      if (generation !== voiceLifecycleGeneration) return;
      stopRealtimeVoice();
      voiceEnabled = false;
      voiceStarting = false;
      const msg = error instanceof Error ? error.message : String(error);
      voiceError = msg;
      voiceErrorRetryable = !/permission|denied|microphone|notallowed|unsupported/i.test(msg);
    }
  }

  function retryVoiceNow() {
    const sessionId = readTabSession();
    clearVoiceReconnectTimer();
    voiceError = null;
    voiceErrorRetryable = true;
    voiceReconnectAttempt = 0;
    voiceReconnecting = false;
    if (!sessionId) {
      void toggleVoiceMode();
      return;
    }
    if (isRealtimeVoiceModel(voiceTts.model)) {
      void startRealtimeVoice(sessionId);
      return;
    }
    voiceEnabled = true;
    voiceStarting = true;
    voiceActivation.clear();
    const attempt = voiceActivation.activate(sessionId, createVoiceClientForSession);
    if (attempt.kind !== "started") {
      voiceStarting = false;
      return;
    }
    voiceClient = attempt.client;
    voiceReady = attempt.client.connected;
    if (voiceTransport) startVoiceOutputMeter(attempt.client, voiceTransport);
    syncVoiceTts(sessionId, voiceTts);
    void attempt.completion.then(
      () => {
        if (!voiceActivation.acceptsEvent(sessionId, attempt.client, readTabSession())) return;
        voiceEnabled = true;
        voiceStarting = false;
        voiceError = null;
        voiceReconnecting = false;
        voiceReconnectAttempt = 0;
      },
      (err) => {
        if (!voiceActivation.acceptsEvent(sessionId, attempt.client, readTabSession())) return;
        voiceStarting = false;
        voiceError = err instanceof Error ? err.message : String(err);
        voiceErrorRetryable = isRetryableVoiceError(voiceError);
      },
    );
  }

  let lastS0SpokenMsgId = $state("");

  $effect(() => {
    if (!voiceEnabled || !isS0VoiceModel(voiceTts.model)) return;
    const last = messages.at(-1);
    if (!last || last.role !== "assistant" || last.streaming || last.id === "pi-partial") return;
    if (last.id === lastS0SpokenMsgId) return;
    const text = last.parts.length
      ? last.parts.map((part) => (part.kind === "text" ? part.text : "")).join(" ").trim()
      : (last.content || "").trim();
    if (!text) return;
    lastS0SpokenMsgId = last.id;
    void speakS0Voice(text);
  });

  async function stopVoiceMode() {
    stopS0Voice();
    clearVoiceRearmTimer();
    clearVoiceReconnectTimer();
    voiceLifecycleGeneration += 1;
    voiceSessionPreparation = null;
    stopRealtimeVoice();
    voiceActivation.clear();
    voiceClient = null;
    voiceEnabled = false;
    localStorage.setItem("my-ax-voice-mode", "0");
    const closing = chime.close();
    resetVoiceState();
    await closing;
  }

  function createVoiceClientForSession(sessionId: string): VoiceClient {
    if (!voiceMod) throw new Error("Voice runtime not loaded");
    const transport = new voiceMod.TappedVoiceTransport({ agent: "voice-think-agent", name: sessionId, host: location.host });
    const client = new voiceMod.VoiceClient({ agent: "voice-think-agent", name: sessionId, host: location.host, transport, ...VOICE_CLIENT_OPTIONS });
    const eventIsCurrent = () => voiceActivation.acceptsEvent(sessionId, client, readTabSession());
    client.addEventListener("statuschange", (status) => {
      if (!eventIsCurrent()) return;
      voiceStatus = nextVoiceStatus(voiceStatus, status);
      voiceStarting = false;
      if (status === "listening") {
        voiceReconnecting = false;
        voiceReconnectAttempt = 0;
        voiceError = null;
      } else if (status === "speaking") {
        voiceInterim = null;
      }
      applyVoiceGate(status);
      chime.onStatus(status);
      if (shouldResumeVoiceCall({ enabled: voiceEnabled, status, connected: client.connected }) && !voiceReconnecting && !voiceError) {
        void startCallWhenConnected(client).catch((err) => {
          if (!eventIsCurrent()) return;
          scheduleVoiceReconnect(sessionId, err instanceof Error ? err.message : String(err));
        });
      }
    });
    client.addEventListener("transcriptchange", () => {
      if (eventIsCurrent()) voiceInterim = null;
    });
    client.addEventListener("interimtranscript", (text) => {
      if (eventIsCurrent() && voiceTranscriptAllowed()) voiceInterim = text;
    });

    client.addEventListener("error", (error) => {
      if (!eventIsCurrent()) return;
      if (!error) return;
      recordPageDiagnosticError("voice", error);
      if ((voiceEnabled || voiceStarting) && isRetryableVoiceError(error)) {
        scheduleVoiceReconnect(sessionId, error);
        return;
      }
      voiceError = error;
      voiceErrorRetryable = isRetryableVoiceError(error);
      voiceStarting = false;
    });
    client.addEventListener("metricschange", (metrics) => { if (eventIsCurrent() && metrics) console.info("[voice] pipeline metrics", metrics); });
    client.addEventListener("connectionchange", (connected) => {
      if (!eventIsCurrent()) return;
      voiceReady = connected;
      if (!connected && voiceEnabled && !voiceStarting) {
        scheduleVoiceReconnect(sessionId, "Voice socket disconnected");
      }
    });
    voiceClient = client;
    voiceTransport = transport;
    return client;
  }

  function syncVoiceLayers(sessionId: string) {
    void fetch("/api/voice/layers", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, layers: agentSettings?.layers ?? [] }),
    }).catch(() => undefined);
  }

  function syncVoiceTts(sessionId: string, tts: VoiceTtsConfig) {
    void fetch("/api/voice/tts", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, model: tts.model, speaker: tts.speaker }),
    }).catch(() => undefined);
  }

  $effect(() => {
    const onTtsChanged = (event: Event) => {
      const detail = (event as CustomEvent<VoiceTtsConfig>).detail;
      if (!detail) return;
      const clean = sanitizeVoiceTtsConfig(detail);
      voiceTts = clean;
      const sessionId = readTabSession();
      if (sessionId && (voiceEnabled || voiceClient)) syncVoiceTts(sessionId, clean);
    };
    window.addEventListener("my-ax:voice-tts-changed", onTtsChanged);
    return () => window.removeEventListener("my-ax:voice-tts-changed", onTtsChanged);
  });

  $effect(() => {
    const layers = (agentSettings?.layers ?? []).join(",");
    const sessionId = readTabSession();
    if (!voiceEnabled && !voiceClient) return;
    if (!sessionId || layers === undefined) return;
    syncVoiceLayers(sessionId);
  });

  function prepareVoiceClientForSession(sessionId: string): VoiceClient | null {
    if (readTabSession() !== sessionId) return null;
    syncVoiceLayers(sessionId);
    syncVoiceTts(sessionId, voiceTts);
    const client = voiceActivation.prepare(sessionId, createVoiceClientForSession);
    voiceClient = client;
    voiceReady = client.connected;
    return client;
  }


  function prepareNewVoiceSession() {
    if (voiceSessionPreparation) return;
    const generation = voiceLifecycleGeneration;
    const preparation = (async () => {
      try {
        await ensureVoiceModule();
        await createAndPrepareVoiceSession(
          createSession,
          (sessionId) => generation === voiceLifecycleGeneration && readTabSession() === sessionId,
          attachFreshVoiceChatSession,
          prepareVoiceClientForSession,
        );
      } catch (error) {
        if (generation !== voiceLifecycleGeneration) return;
        void stopVoiceMode();
        pushError(`Could not start voice conversation: ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
    voiceSessionPreparation = preparation;
    void preparation.finally(() => { if (voiceSessionPreparation === preparation) voiceSessionPreparation = null; });
  }

  async function toggleVoiceMode() {
    if (voiceEnabled || voiceStarting || voiceReconnecting) {
      void stopVoiceMode();
      return;
    }
    if (isRealtimeVoiceModel(voiceTts.model)) {
      let sessionId = readTabSession();
      if (!sessionId) {
        voiceStarting = true;
        voiceStatus = "idle";
        voiceError = null;
        try {
          const created = await createSession();
          if (created?.id) {
            attachFreshVoiceChatSession(created.id);
            sessionId = created.id;
          }
        } catch (error) {
          voiceStarting = false;
          pushError(`Could not start voice conversation: ${error instanceof Error ? error.message : String(error)}`);
          return;
        }
      }
      if (!sessionId) {
        voiceStarting = false;
        return;
      }
      void startRealtimeVoice(sessionId);
      return;
    }
    voiceStarting = true;
    voiceStatus = "idle";
    voiceError = null;
    try {
      await ensureVoiceModule();
    } catch (error) {
      voiceStarting = false;
      pushError(`Could not load voice client: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const sessionId = readTabSession();
    const attempt = voiceActivation.activate(sessionId, createVoiceClientForSession);
    if (attempt.kind === "needs-session") {
      voiceClient = null;
      voiceReady = false;
      localStorage.setItem("my-ax-voice-mode", "0");
      prepareNewVoiceSession();
      return;
    }
    voiceClient = attempt.client;
    voiceReady = attempt.client.connected;
    localStorage.setItem("my-ax-voice-mode", "1");
    syncVoiceTts(sessionId!, voiceTts);
    if (voiceTransport) startVoiceOutputMeter(attempt.client, voiceTransport);
    void navigator.mediaDevices?.getUserMedia?.({ audio: true }).then((stream) => {
      for (const track of stream.getTracks()) track.stop();
    }).catch(() => {});
    void attempt.completion.then(
      () => {
        if (!voiceActivation.acceptsEvent(sessionId!, attempt.client, readTabSession())) return;
        voiceEnabled = true;
        voiceStarting = false;
        voiceError = null;
        voiceReconnecting = false;
        voiceReconnectAttempt = 0;
      },
      (error) => {
        if (!voiceActivation.acceptsEvent(sessionId!, attempt.client, readTabSession())) return;
        voiceActivation.clear();
        voiceClient = null;
        voiceEnabled = false;
        voiceStarting = false;
        voiceReconnecting = false;
        const msg = error instanceof Error ? error.message : String(error);
        voiceError = msg;
        voiceErrorRetryable = isRetryableVoiceError(msg) || !/permission|denied|microphone|notallowed|unsupported/i.test(msg);
      },
    );
  }

  // Browser-native read-aloud (SpeechSynthesis) was removed when live voice
  // mode shipped. Voice mode (Workers AI STT/TTS over the Think socket) is the
  // single audio surface now — see docs/voice-mode-journey.md.

  // ── Status state machine ───────────────────────────────────────────
  // Wraps wsState.status to also drive the thinking indicator.
  let thinkingShowTimer: ReturnType<typeof setTimeout> | null = null;
  const THINKING_SHOW_DELAY_MS = 200;
  let turnState = $state<StreamingTurnState>(idleStreamingTurnState);

  function dispatchTurn(event: StreamingTurnEvent) {
    // FR-2: stamp every turn transition so the watchdog can tell a genuinely
    // active turn (frames arriving) from a silently-stalled one (locked but no
    // frames for a long time, even though the socket is healthy).
    lastTurnFrameAt = Date.now();
    turnStallSurfaced = false;
    const next = transitionStreamingTurn(turnState, event);
    turnState = next;
    if (next.tag !== "active") {
      applyStatus(agentStatusFor(next));
    }
    return next;
  }

  async function latestPersistedTurnError(): Promise<string | null> {
    const expected = sessionGeneration.capture();
    if (!expected) return null;
    try {
      const result = await loadNewestEntries(expected, 20);
      return result.outcome === "current" ? persistedTurnError(result.entries) : null;
    } catch {
      return null;
    }
  }

  async function surfaceStall(verdict: Extract<ReturnType<typeof evaluateTurnStall>, { kind: "stalled" }>) {
    await refreshRemoteTurn();
    if (sessionTurnLocksComposer(remoteTurn)) {
      turnStallSurfaced = false;
      lastTurnFrameAt = Date.now();
      return;
    }
    const turnError = await latestPersistedTurnError();
    if (turnError) {
      pushError(stallSurfaceText(verdict, turnError), { alreadyReported: true });
      return;
    }
    pushError(stallMessage(verdict), { stack: stallFingerprint(verdict) });
  }

  function showThinking() {
    thinkingVisible = true;
    const pinned = isLogPinned();
    if (pinned) queueScrollToBottom();
  }
  function hideThinking() {
    thinkingVisible = false;
  }
  function clearThinkingTimers() {
    if (thinkingShowTimer !== null) {
      clearTimeout(thinkingShowTimer);
      thinkingShowTimer = null;
    }
  }
  function scheduleThinking() {
    if (thinkingVisible || thinkingShowTimer !== null) return;
    thinkingShowTimer = setTimeout(() => {
      thinkingShowTimer = null;
      if (progressEligible(turnState) || piBusy || sessionTurnLocksComposer(remoteTurn)) showThinking();
    }, THINKING_SHOW_DELAY_MS);
  }
  function noteAgentActivity() {
    scheduleThinking();
  }

  function applyStatus(s: "idle" | "thinking" | "running" | "done") {
    setStatus(s);
    if (s === "idle" || s === "done") {
      clearThinkingTimers();
      hideThinking();
    } else {
      scheduleThinking();
    }
  }

  // ── Composer derived ───────────────────────────────────────────────
  let remoteTurn = $state<SessionTurnState | null>(null);
  let remoteTurnEpoch = 0;
  const composerLocked = $derived(
    isComposerLocked(turnState)
      || sessionTurnLocksComposer(remoteTurn)
      || (wsState.status !== "idle" && wsState.status !== "done"),
  );

  async function refreshRemoteTurn(sessionId = currentSessionId()) {
    if (!sessionId || sessionId === "unknown") return;
    if (piTranscript && !piTranscript.busy && wsState.conn === "live") {
      remoteTurn = null;
      remoteTurnEpoch += 1;
      return;
    }
    const epoch = ++remoteTurnEpoch;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/turn`, { credentials: "include" });
      if (!response.ok) return;
      const body = await response.json();
      if (
        !shouldApplyRemoteTurnResponse({
          requestEpoch: epoch,
          currentEpoch: remoteTurnEpoch,
          requestedSessionId: sessionId,
          activeSessionId: currentSessionId(),
          hasPiTranscript: Boolean(piTranscript),
          piBusy: Boolean(piTranscript?.busy),
          wsConn: wsState.conn,
        })
      ) {
        if (piTranscript && !piTranscript.busy && wsState.conn === "live" && sessionId === currentSessionId()) {
          remoteTurn = null;
        }
        return;
      }
      const result = body?.result;
      if (result && typeof result === "object") remoteTurn = result as SessionTurnState;
    } catch {}
  }
  $effect(() => {
    if (sessionTurnLocksComposer(remoteTurn)) scheduleThinking();
  });
  const wsDown = $derived(wsState.conn !== "live");
  const composerEmptyIdle = $derived(!composerText.trim() && pendingAttachments.length === 0 && pendingFiles.length === 0 && pendingLargePastes.length === 0 && !piBusy && !(composerLocked && wsState.status !== "done") && wsState.conn !== "offline");
  const sendStatus = $derived.by(() => {
    const hasDraft = Boolean(composerText.trim() || pendingAttachments.length || pendingFiles.length || pendingLargePastes.length);
    if ((piBusy || sessionTurnLocksComposer(remoteTurn)) && !wsDown) return hasDraft ? "idle" : "running";
    if (wsDown && !composerLocked) return "offline";
    if (composerLocked && wsState.status !== "done" && hasDraft) return "idle";
    if (composerLocked && wsState.status !== "done") return wsState.status;
    return "idle";
  });
  let composerAuraTargetEl = $state<HTMLDivElement | null>(null);
  let decisionAuraTargetEl = $state<HTMLAnchorElement | null>(null);
  let auraSettings = $state<AuraSettings>(readAuraSettings());
  onDestroy(subscribeAuraSettings((next) => { auraSettings = next; }));
  $effect(() => { cosmLiveFeed.observe(readTabSession() || "", messages); });
  let lastClefSampleKey = "";
  $effect(() => {
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant" || last.streaming || last.id === "pi-partial") return;
    const sid = readTabSession() || "";
    void auraSettings;
    if (!wantsClefRead(readAuraSettings(sid || null))) return;
    const key = `${sid || "none"}:${last.id}:${messages.length}:${(last.content || "").length}`;
    if (!last.content || key === lastClefSampleKey) return;
    lastClefSampleKey = key;
    const snippet = buildAuraMoodSnippet(messages, { title: sessionState.name });
    if (!snippet) return;
    void sampleClefAuraMood(snippet, {
      hasPendingHitl: Boolean(pendingDecision || activeReplyPrompt),
      hasError: Boolean(activeBaroLoop),
      sessionId: sid || null,
    });
  });
  const composerAuraMood = $derived.by(() => {
    const last = messages[messages.length - 1];
    const isStreaming = Boolean(last && last.role === "assistant" && (last.streaming || last.id === "pi-partial"));
    return deriveComposerAuraMood({
      hasBaroLoop: Boolean(activeBaroLoop),
      hasError: sendStatus === "error" || wsState.conn === "offline",
      hasApproval: Boolean(pendingDecision || activeReplyPrompt),
      voiceLive: Boolean(voiceBarLive),
      toolActive: Boolean(wsState.status === "tool" || wsState.status === "running"),
      streaming: isStreaming,
      busy: Boolean(composerLocked || piBusy),
    });
  });
  const composerAuraSignals = $derived.by(() => {
    const last = messages[messages.length - 1];
    const isStreaming = Boolean(last && last.role === "assistant" && (last.streaming || last.id === "pi-partial"));
    const safetyVerdict = last && last.role === "assistant"
      ? worstTraceSafetyVerdict([
          last.thinking ? traceVerdictFor(last.thinking) : null,
          ...(Array.isArray(last.blocks)
            ? last.blocks.map((b) => {
                if (!b) return null;
                if (b.kind === "thinking" && typeof b.text === "string") return traceVerdictFor(b.text);
                if (b.kind === "tools" && Array.isArray(b.tools)) return worstTraceSafetyVerdict(b.tools.map((t) => traceVerdictForTool(t)));
                return null;
              })
            : []),
        ])
      : null;
    const rawLabel = safetyVerdict?.label ?? "ok";
    const safetyLevel: "ok" | "warn" | "critical" =
      rawLabel === "risk"
        ? "critical"
        : rawLabel === "check"
          ? "warn"
          : "ok";
    let approxChars = 0;
    for (let i = Math.max(0, messages.length - 60); i < messages.length; i++) {
      approxChars += (messages[i]?.content?.length ?? 0) + (messages[i]?.thinking?.length ?? 0);
    }
    const contextPct = Math.max(0, Math.min(1, approxChars / 240_000));
    const sid = readTabSession() || "";
    const roomRead = sid ? (auraSettings.lastReadBySession[sid] ?? null) : auraSettings.lastRead;
    return {
      mood: composerAuraMood,
      clefMood: roomRead?.mood ?? null,
      safetyLevel,
      safetyAlerts: safetyLevel === "ok" ? 0 : 1,
      contextPct,
      activeTools: wsState.status === "tool" ? 1 : 0,
      running: Boolean(composerLocked || piBusy),
      streaming: isStreaming,
      pendingHitl: Boolean(pendingDecision || activeReplyPrompt),
      voiceActive: Boolean(voiceBarLive),
      voiceLevel: voiceBarLive ? 0.72 : 0,
      wsStatus: wsState.conn,
      messageCount: messages.length,
      errorCount: activeBaroLoop || sendStatus === "error" ? 1 : 0,
    };
  });
  $effect(() => {
    if (!binding.followsTab) return;
    cosmicHooks.view({
      session: readTabSession() || "",
      visible: !bootstrapPending && !sessionResumeVisible,
      settled: !resumingExistingSession && !threadSyncing && wsState.conn === "live",
      busy: composerAuraSignals.running,
      streaming: composerAuraSignals.streaming,
      failed: composerAuraSignals.errorCount > 0,
      messages,
      question: pendingDecision?.id ?? (activeReplyPrompt ? promptKey : null),
    });
  });
  let composerWrapped = $state(false);
  let composerSingleLineWidthPx = $state<number | null>(null);
  const composerSizer = createBrowserComposerSizer();
  onDestroy(() => composerSizer.destroy());
  const composerVisualState = $derived(
    deriveComposerVisualState({
      text: composerText,
      wrapped: composerWrapped,
      hasAttachments: pendingAttachments.length > 0,
      hasFiles: pendingFiles.length > 0 || pendingLargePastes.length > 0 || uploadingCount > 0,
      cameraOn,
    }),
  );
  const primaryAction = $derived(
    derivePrimaryAction({
      conn: wsState.conn,
      sendStatus,
      composerEmptyIdle,
      voiceActive: voiceEnabled || voiceStarting,
      voiceError,
      voiceErrorRetryable,
      voiceReconnecting,
      uploading: uploadingCount > 0,
    }),
  );
  import { replyAction, suggestReply } from "../reply-suggestion";
  import { cleanPrediction } from "../predictive-reply";
  import { classifyReplyPromptFallback, type ReplyPromptSpec } from "../reply-prompt";
  import { replyPromptAnchor } from "./reply-prompt-anchor";
  import type { BaroLoopAlert } from "../baro-loop";
  import { intentDraft } from "../reply-intent";
  let semanticReply = $state<{session: string; entry: number; text: string} | null>(null);
  let serverReplyPrompt = $state<{ session: string; entry: number; spec: ReplyPromptSpec | null } | null>(null);
  let dismissedPrompt = $state("");
  let baroLoop = $state<{ session: string; alert: BaroLoopAlert } | null>(null);
  let dismissedBaroId = $state("");
  let dismissedReply = $state("");
  function rememberSuggestion(session: string, entry: number, text: string) {
    if (!text || !Number.isSafeInteger(entry) || session === "unknown" || dismissedReply === replyKey) return;
    if (semanticReply?.session === session && semanticReply.entry === entry && semanticReply.text === text) return;
    semanticReply = {session,entry,text};
    try { sessionStorage.setItem("ax-reply:" + session, JSON.stringify({entry,text,expires:Date.now()+3600000})); } catch {}
  }
  function restoreSuggestion(session: string, entry: number) {
    if (session === "unknown" || composerText) return;
    if (semanticReply?.session === session && semanticReply.entry === entry) return;
    try {
      const item = JSON.parse(sessionStorage.getItem("ax-reply:" + session) || "null");
      if (item?.entry !== entry || item.expires <= Date.now()) return;
      const text = cleanPrediction(item.text, agentSettings?.replyStyle);
      if (text) semanticReply = {session,entry,text};
    } catch {}
  }
  function dismissSuggestion() {
    dismissedReply = replyKey;
    semanticReply = null;
    try { sessionStorage.removeItem("ax-reply:" + currentSessionId()); } catch {}
  }
  const replyKey = $derived(JSON.stringify([currentSessionId(), messages.at(-1)?.id]));
  // Quick replies belong to one agent reply. The user answering it ends them at once.
  const promptKey = $derived(replyPromptAnchor(currentSessionId(), messages));
  const lastAssistantPromptText = $derived.by(() => {
    const last = messages.at(-1);
    if (!last || last.role !== "assistant" || last.streaming || last.id === "pi-partial") return "";
    return last.parts.length
      ? last.parts.map((part) => (part.kind === "text" ? part.text : "")).join("\n")
      : last.content || "";
  });
  const activeBaroLoop = $derived(
    baroLoop && baroLoop.session === currentSessionId() && baroLoop.alert.id !== dismissedBaroId && agentIsBusy()
      ? baroLoop.alert
      : null,
  );
  const activeReplyPrompt = $derived.by<ReplyPromptSpec | null>(() => {
    if (
      !composerEmptyIdle ||
      composerText.trim().length > 0 ||
      pendingDecision ||
      voiceEnabled ||
      voiceStarting ||
      agentIsBusy() ||
      queuedMessages.length ||
      !promptKey ||
      dismissedPrompt === promptKey ||
      agentSettings?.replyStyle === "off"
    ) {
      return null;
    }
    const sid = currentSessionId();
    const entryId = piTranscript?.latestEntryId();
    if (
      serverReplyPrompt &&
      serverReplyPrompt.spec &&
      serverReplyPrompt.session === sid &&
      (entryId === undefined || serverReplyPrompt.entry === entryId || (serverReplyPrompt.entry <= entryId && entryId - serverReplyPrompt.entry <= 4))
    ) {
      return serverReplyPrompt.spec;
    }
    return lastAssistantPromptText ? classifyReplyPromptFallback(lastAssistantPromptText) : null;
  });
  async function sendPromptChoice(value: string) {
    const text = value.trim();
    if (!text) return;
    if (activeReplyPrompt) cosmicHooks.note("answer", { id: promptKey ?? undefined });
    dismissedPrompt = promptKey;
    composerText = text;
    await tick();
    autoGrow();
    formEl?.requestSubmit();
  }
  async function answerLockedDecision(choice: string) {
    const target = pendingDecision;
    if (!target) return;
    const decisionId = target.id;
    pendingDecision = null;
    window.dispatchEvent(new CustomEvent("my-ax:decision-answered", { detail: { decisionId, choice, optimistic: true } }));
    try {
      const response = await fetch(`/api/decisions/${encodeURIComponent(decisionId)}/respond`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ choice }),
      });
      if (response.ok) {
        window.dispatchEvent(new CustomEvent("my-ax:decision-answered", { detail: { decisionId, choice } }));
      } else {
        window.dispatchEvent(new CustomEvent("my-ax:decision-reopen", { detail: { decisionId } }));
        void refreshPendingDecision(currentSessionId());
      }
    } catch {
      window.dispatchEvent(new CustomEvent("my-ax:decision-reopen", { detail: { decisionId } }));
      void refreshPendingDecision(currentSessionId());
    }
  }

  function modifyPromptChoice() {
    dismissedPrompt = promptKey;
    inputEl?.focus();
  }
  import { replayReplies } from "../reply-replay";
  function replyTurns(limit: number) {
    return messages.slice(-limit).map(message => ({
      role: message.role,
      text: message.role === "assistant" && message.parts.length
        ? message.parts.map(part => part.kind === "text" ? part.text : "").join(" ")
        : message.content || "",
    }));
  }
  function compareReplies(id: string) {
    if (id !== currentSessionId() || id !== sessionState.id || agentIsBusy()) return null;
    return replayReplies(replyTurns(100));
  }
  const replyGuess = $derived.by(() => {
    const last = messages.at(-1);
    if (!composerEmptyIdle || composerText || pendingDecision || activeReplyPrompt || activeBaroLoop || voiceEnabled || voiceStarting || agentIsBusy() || queuedMessages.length || dismissedReply === replyKey || last?.streaming || last?.id === "pi-partial") return "";
    const style = agentSettings?.replyStyle;
    if (style === "off") return "";
    const hint = semanticReply;
    const valid = hint && hint.session === currentSessionId() && hint.entry === piTranscript?.latestEntryId();
    return valid ? hint.text : suggestReply(replyTurns(6), style);
  });
  let replyGenerating = $state(false);
  let replySpinnerVisible = $state(false);
  let replySpinnerTimer: ReturnType<typeof setTimeout> | null = null;
  function setReplyGenerating(active: boolean) {
    replyGenerating = active;
    if (replySpinnerTimer) {
      clearTimeout(replySpinnerTimer);
      replySpinnerTimer = null;
    }
    if (!active) {
      replySpinnerVisible = false;
      return;
    }
    replySpinnerTimer = setTimeout(() => {
      replySpinnerTimer = null;
      if (replyGenerating) replySpinnerVisible = true;
    }, 140);
  }
  const showReplySpinner = $derived(
    replySpinnerVisible &&
      composerEmptyIdle &&
      !composerText &&
      !replyGuess &&
      !pendingDecision &&
      !voiceEnabled &&
      !voiceStarting &&
      !agentIsBusy() &&
      !queuedMessages.length &&
      agentSettings?.replyStyle !== "off",
  );
  let lastReplyRequestKey = "";
  onDestroy(() => setReplyGenerating(false));
  $effect(() => {
    void currentSessionId();
    lastReplyRequestKey = "";
    setReplyGenerating(false);
  });
  $effect(() => {
    const sid = currentSessionId();
    const entryId = piTranscript?.latestEntryId();
    const style = agentSettings?.replyStyle;
    if (
      !piTranscript ||
      !sid ||
      sid === "unknown" ||
      typeof entryId !== "number" ||
      style === "off" ||
      !composerEmptyIdle ||
      composerText ||
      replyGuess ||
      replyGenerating ||
      pendingDecision ||
      voiceEnabled ||
      voiceStarting ||
      agentIsBusy() ||
      queuedMessages.length ||
      dismissedReply === replyKey
    ) return;
    if (!ws || (ws as any).readyState !== WebSocket.OPEN) return;
    const reqKey = `${sid}:${entryId}:${style ?? "default"}`;
    if (lastReplyRequestKey === reqKey) return;
    lastReplyRequestKey = reqKey;
    try {
      (ws as any).send(JSON.stringify({ type: "pi_reply_request" }));
    } catch {}
  });
  const composerPromptPlaceholder = $derived(replyGuess ? replyGuess + (isMobileComposer() ? "" : "   ⇥ Tab") : composerPlaceholder("My AX"));

  // Keep the phone display awake only while the user is actively watching a
  // foreground turn. This is display polish, not a background execution
  // contract: Think / DO scheduling remains server-side when the PWA sleeps.
  let wakeLockSentinel: any = null;
  async function syncWakeLock() {
    if (typeof document === "undefined" || typeof navigator === "undefined") return;
    if (!binding.followsTab) return;
    const busy = composerLocked || piBusy;
    const shouldHold = wantsWakeLock({ supported: "wakeLock" in navigator, enabled: webFeatures.wakeLock, visible: document.visibilityState === "visible", busy, manual: wakeLockState.manual });
    if (shouldHold && !wakeLockSentinel) {
      try {
        wakeLockSentinel = await (navigator as any).wakeLock.request("screen");
        wakeLockState.held = true;
        recordWebReceipt("wakeLock", busy ? "Held the screen on during a turn" : "Held the screen on by request");
        wakeLockSentinel.addEventListener?.("release", () => { wakeLockSentinel = null; wakeLockState.held = false; });
      } catch (error) {
        recordWebReceipt("wakeLock", `The browser refused to keep the screen on (${error instanceof Error ? error.name : "error"})`);
      }
    } else if (!shouldHold && wakeLockSentinel) {
      const held = wakeLockSentinel;
      wakeLockSentinel = null;
      wakeLockState.held = false;
      await held.release?.().catch?.(() => {});
    }
  }
  function sendVisibility() {
    if (ws && (ws as any).readyState === WebSocket.OPEN) {
      (ws as any).send(JSON.stringify({
        type: "my_ax_visibility",
        visible: document.visibilityState === "visible",
        standalone: window.matchMedia("(display-mode: standalone)").matches,
        platform: navigator.platform,
        uaMobile: (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile ?? /Mobile|iPhone|iPad|iPod|Android/i.test(navigator.userAgent),
      }));
    }
  }
  function onVisibilityChange() {
    void syncWakeLock();
    sendVisibility();
    cosmicHooks.shown(document.visibilityState === "visible");
    if (document.visibilityState === "visible") serverQueue.resume();
    // Mobile/PWA tabs can miss stream completion while backgrounded without a
    // useful close event. Ask Think to replay the active request when the user
    // returns so a durably completed reply replaces the stale loading state.
    if (document.visibilityState === "visible") {
      // A recovery request sent just before iOS froze the page may never have
      // reached the server. Do not let that stale latch suppress this retry.
      if (Date.now() - lastSocketActivityAt > 10_000) {
        responseRecoveryPending = false;
        dispatchTurn({ type: "visibility-stale" });
        // A backgrounded PWA can return to foreground with a half-open socket:
        // readyState says OPEN but the pipe is dead. Do not trust it — mark
        // reconnecting and force a fresh connection so the pill is truthful.
        if (ws) {
          setConn("reconnecting");
          (ws as any)?.forceReconnect?.();
        }
      }
      requestActiveResponseRecovery();
    }
  }
  $effect(() => {
    void composerLocked;
    void piBusy;
    void webFeatures.wakeLock;
    void wakeLockState.manual;
    void syncWakeLock();
  });
  // Rendering/recovery errors must never trap the user behind an infinite
  // session-loading veil. Normal history replay clears this immediately; this
  // is the fail-open UI guard that reveals whatever durable content exists.
  $effect(() => {
    if (!bootstrapPending && !sessionResumeVisible) return;
    const timer = setTimeout(() => {
      bootstrapPending = false;
      sessionResumeVisible = false;
    }, 6_000);
    return () => clearTimeout(timer);
  });

  // ── Scroll helpers ─────────────────────────────────────────────────
  function isLogPinned() {
    return scrollFollower ? scrollFollower.following() : true;
  }
  function syncScrollToBottom() {
    scrollToBottomVisible = !isLogPinned();
  }
  function queueScrollToBottom() {
    scrollFollower?.followIfPinned();
  }
  function scheduleBottomSettle(settleMs: number, snapAfterTick: boolean) {
    const epoch = ++loadPinEpoch;
    void tick().then(() => {
      if (epoch !== loadPinEpoch) return;
      if (scrollFollower) {
        if (scrollFollower.following()) {
          if (snapAfterTick) scrollFollower.snapToBottom({ settleMs });
          else scrollFollower.followIfPinned(true);
        }
      } else if (logEl) {
        logEl.scrollTop = logEl.scrollHeight;
        syncScrollToBottom();
      }
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (epoch !== loadPinEpoch) return;
          if (scrollFollower?.following()) scrollFollower.followIfPinned(true);
        });
      }
    });
  }
  function pinToLatest(settleMs = 450) {
    pendingLoadPin = false;
    scrollToBottomVisible = false;
    unreadWhileAway = 0;
    scrollFollower?.pin({ settleMs });
    scheduleBottomSettle(settleMs, false);
  }
  function pinConversationLoad(settleMs = 600) {
    scrollToBottomVisible = false;
    unreadWhileAway = 0;
    scrollFollower?.pin({ settleMs });
    scheduleBottomSettle(settleMs, true);
  }
  $effect(() => {
    if (!logEl) return;
    const follower = createScrollFollower(logEl, ({ following, unread }) => {
      scrollToBottomVisible = !following;
      unreadWhileAway = unread;
    });
    scrollFollower = follower;
    if (pendingLoadPin || messages.length > 0) {
      follower.pin({ settleMs: 600 });
      scheduleBottomSettle(600, true);
    }
    return () => {
      follower.dispose();
      if (scrollFollower === follower) scrollFollower = null;
    };
  });
  async function revealResumedHistoryAtBottom() {
    pinConversationLoad(600);
    await tick();
    sessionResumeVisible = false;
  }

  // ── Markdown render ────────────────────────────────────────────────
  function userTextBlock(content: unknown): { text: string; rendered: string } {
    const text = typeof content === "string" ? content : String(content ?? "");
    let rendered = renderUserMarkdown(text);
    if (typeof document !== "undefined" && (mayHaveUrls(rendered) || rendered.includes("<a"))) {
      const wrapper = document.createElement("div");
      wrapper.innerHTML = rendered;
      linkCodeUrls(wrapper);
      hardenLinks(wrapper);
      rendered = wrapper.innerHTML;
    }
    return { text, rendered };
  }

  function unescapeCodeBlocks(html: string): string {
    if (!html.includes("\\n") || typeof document === "undefined") return html;
    const wrapper = document.createElement("div");
    wrapper.innerHTML = html;
    wrapper.querySelectorAll("pre > code").forEach((codeEl) => {
      const text = codeEl.textContent ?? "";
      const fixed = unescapeIfEscaped(text.replace(/\n$/, ""));
      if (fixed !== text.replace(/\n$/, "")) codeEl.textContent = fixed;
    });
    return wrapper.innerHTML;
  }

  function isDecisionToolPart(part: Part): boolean {
    if (part.kind !== "tool") return false;
    return cachedToolWidget(part.tool.id, part.tool.result, part.tool.name).kind === "decision";
  }
  function splitSublayerParts(parts: Part[]): { front: Part[]; sublayer: Part[] } {
    const front: Part[] = [];
    const sublayer: Part[] = [];
    for (const part of parts) {
      if (part.kind === "text" || isDecisionToolPart(part)) front.push(part);
      else sublayer.push(part);
    }
    return { front, sublayer };
  }
  function summarizeSublayer(beats: readonly LayerBeat[], sublayerParts: readonly Part[]): string {
    const toolCount = sublayerParts.filter((p) => p.kind === "tool").length;
    const thinkCount = sublayerParts.filter((p) => p.kind === "thinking").length;
    const pieces: string[] = [];
    if (toolCount > 0) pieces.push(toolCount === 1 ? "1 tool" : `${toolCount} tools`);
    if (thinkCount > 0) pieces.push("thinking");
    const beatSummary = summarizeLayerBeats(beats).replace(/^Layers\s*·\s*/, "");
    if (beatSummary) pieces.push(beatSummary);
    return pieces.join(" · ") || "sublayer";
  }
  const MARKDOWN_CACHE_LIMIT = 400;
  const markdownRenderCache = new Map<string, string>();
  function renderMarkdown(md: string): string {
    const source = md ?? "";
    const cacheKey = `${hljs ? "h" : "p"}:${source}`;
    const cached = markdownRenderCache.get(cacheKey);
    if (cached !== undefined) {
      markdownRenderCache.delete(cacheKey);
      markdownRenderCache.set(cacheKey, cached);
      return cached;
    }
    let html = sanitizeRenderedMarkdown(marked.parse(source) as string);
    html = unescapeCodeBlocks(html);
    if (typeof document !== "undefined" && (html.includes("<pre") || html.includes("<a") || mayHaveUrls(html))) {
      const wrapper = document.createElement("div");
      wrapper.innerHTML = html;
      if (hljs && html.includes("<pre")) {
        wrapper.querySelectorAll("pre > code").forEach((codeEl) => {
          const pre = codeEl.parentElement as HTMLPreElement;
          pre.classList.add("relative", "rounded-lg", "border", "border-line", "overflow-x-auto", "text-xs", "leading-relaxed");
          pre.style.background = "var(--s-sidebar, #0e0e0d)";
          pre.style.color = "var(--color-fg, #f7f5f2)";
          pre.style.padding = "12px 14px 12px 14px";
          const langMatch = (codeEl.className || "").match(/language-([\w-]+)/);
          if (langMatch && hljs.getLanguage(langMatch[1])) {
            try {
              codeEl.innerHTML = hljs.highlight(codeEl.textContent || "", { language: langMatch[1] }).value;
            } catch {}
          }
        });
      }
      if (mayHaveUrls(html)) linkCodeUrls(wrapper);
      hardenLinks(wrapper);
      html = wrapper.innerHTML;
    }
    if (markdownRenderCache.size >= MARKDOWN_CACHE_LIMIT) {
      const oldest = markdownRenderCache.keys().next().value;
      if (oldest !== undefined) markdownRenderCache.delete(oldest);
    }
    markdownRenderCache.set(cacheKey, html);
    return html;
  }

  // After markdown HTML is injected via {@html}, attach copy buttons.
  function attachCopyButtons(container: HTMLElement) {
    container.querySelectorAll<HTMLElement>("pre:not([data-copy-btn])").forEach((pre) => {
      pre.dataset.copyBtn = "1";
      if (pre.querySelector(".code-copy-btn")) return;
      const codeEl = pre.querySelector("code");
      if (!codeEl) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "code-copy-btn";
      btn.textContent = "copy";
      btn.addEventListener("click", () => {
        copyText(codeEl.textContent || "").then(
          (copied) => {
            if (!copied) return;
            btn.textContent = "copied";
            setTimeout(() => (btn.textContent = "copy"), 1200);
          },
          () => {
            btn.textContent = "err";
          },
        );
      });
      pre.appendChild(btn);
    });
  }

  let manualCopyDialog: HTMLDialogElement;
  let manualCopyField: HTMLTextAreaElement;
  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      manualCopyField.value = text;
      manualCopyDialog.showModal();
      manualCopyField.focus();
      manualCopyField.select();
      return false;
    }
  }

  function messageMarkdown(message: MessageView): string {
    if (message.role !== "assistant") return message.content || "";
    if (!message.parts.length) return message.content || "";
    return message.parts.map((part) => {
      if (part.kind === "text") return part.text;
      if (part.kind === "thinking") return "";
      const args = toolArgSummary(part.tool.name, part.tool.arguments);
      const status = TOOL_ROW_STATUS_LABEL[toolRowState(part.tool.state)].toLowerCase();
      return `

[tool:${part.tool.name}${args ? ` ${args}` : ""} · ${status}]
`;
    }).join("").trim();
  }

  let copiedMessageId = $state<string | null>(null);
  let forkingMessageId = $state<string | null>(null);
  async function copyMessage(message: MessageView) {
    try {
      if (!await copyText(messageMarkdown(message))) return;
      copiedMessageId = message.id;
      setTimeout(() => { if (copiedMessageId === message.id) copiedMessageId = null; }, 1400);
    } catch (err) {
      pushError(`Copy failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Coerce a number | ISO string | Date into epoch millis, or undefined. */
  function toMillis(v: unknown): number | undefined {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : undefined; }
    if (typeof v === "string") { const t = Date.parse(v); return Number.isFinite(t) ? t : undefined; }
    return undefined;
  }

  function editUserMessage(message: MessageView) {
    composerText = message.content;
    void tick().then(() => {
      autoGrow();
      inputEl?.focus();
      inputEl?.setSelectionRange(composerText.length, composerText.length);
    });
  }

  function retryUserMessage(message: MessageView) {
    if (agentIsBusy() || !message.content.trim()) return;
    composerText = message.content;
    void tick().then(() => formEl?.requestSubmit());
  }

  async function forkFromMessage(message: MessageView) {
    const sessionId = readTabSession();
    if (!sessionId || message.pending || message.streaming || forkingMessageId) return;
    forkingMessageId = message.id;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ atMessageId: message.id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.error?.message || `Fork failed (${response.status})`);
      const forkId = body?.result?.sessionId;
      if (!forkId) throw new Error("Fork did not return a conversation ID");
      // Retire the parent conversation's turn before navigating: cancel any
      // in-flight request (best-effort) and clear its active-turn latch so the
      // fork does not inherit a stale "thinking" state, and re-opening the
      // parent later does not either.
      if (activeRequestId) { try { ws?.send(JSON.stringify({ type: "cf_agent_chat_request_cancel", id: activeRequestId })); } catch {} }
      forgetActiveTurnFor(sessionId);
      void stopVoiceMode();
      writeTabSession(forkId);
      setActiveSession(forkId, body?.result?.name);
      sessionStorage.setItem(RESUME_SESSION_ONCE_KEY, "1");
      location.href = `/?session=${encodeURIComponent(forkId)}`;
    } catch (error) {
      pushError(error instanceof Error ? error.message : String(error));
      forkingMessageId = null;
    }
  }

  const lastUserIndex = $derived(messages.findLastIndex((message) => message.role === "user"));
  const lastAssistantIndex = $derived(messages.findLastIndex((message) => message.role === "assistant"));
  let waitingNowMs = $state(Date.now());
  const activeWaitingAnchorMs = $derived.by<number | null>(() => {
    if (turnIsLive || lastAssistantIndex < 0 || lastAssistantIndex <= lastUserIndex) return null;
    return waitingSinceMs(messages[lastAssistantIndex]);
  });
  $effect(() => {
    const anchor = activeWaitingAnchorMs;
    if (anchor === null || typeof window === "undefined") return;
    let timer: ReturnType<typeof setInterval> | null = null;
    const tickNow = () => { waitingNowMs = Date.now(); };
    const start = () => {
      if (timer !== null || document.visibilityState !== "visible") return;
      tickNow();
      timer = setInterval(tickNow, 1000);
    };
    const stop = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") start();
      else stop();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });
  function showsTurnDuration(message: MessageView, index: number): boolean {
    if (message.role !== "assistant" || typeof message.durationMs !== "number") return false;
    return !(turnIsLive && index > lastUserIndex);
  }
  function showsWaitingDuration(message: MessageView, index: number): boolean {
    if (turnIsLive || index !== lastAssistantIndex || index <= lastUserIndex) return false;
    return waitingSinceMs(message) !== null;
  }

  // ── Message helpers ────────────────────────────────────────────────
  function getOrCreateMessage(id: string, role: Role, init?: Partial<MessageView>): MessageView {
    let m = messages.find((x) => x.id === id);
    if (m) return m;
    onboardingHidden = true;
    m = {
      id,
      role,
      content: "",
      ...messagePhase(initialPhase(role)),
      parts: [],
      timestamp: Date.now(),
      ...init,
    };
    const wasPinned = isLogPinned();
    messages = [...messages, m];
    if (wasPinned) queueScrollToBottom();
    else if (role === "assistant") scrollFollower?.noteArrival();
    return m;
  }

  function updateMessage(id: string, updater: (m: MessageView) => MessageView) {
    messages = messages.map((m) => (m.id === id ? updater(m) : m));
  }

  function appendDelta(id: string, delta: string) {
    let exists = messages.find((m) => m.id === id);
    if (!exists) {
      exists = getOrCreateMessage(id, "assistant", messagePhase("streaming"));
    }
    const wasPinned = isLogPinned();
    updateMessage(id, (m) => {
      // Append to the last text part; create a new one if the last part
      // was a tool call. This preserves the chronological narrative.
      const parts = [...m.parts];
      const lastIdx = parts.length - 1;
      if (lastIdx >= 0 && parts[lastIdx].kind === "text") {
        const text = (parts[lastIdx] as any).text + delta;
        parts[lastIdx] = { kind: "text", text, rendered: renderMarkdown(text) };
      } else {
        parts.push({ kind: "text", text: delta, rendered: renderMarkdown(delta) });
      }
      return {
        ...m,
        content: (m.content || "") + delta,
        parts,
        ...messagePhase("streaming"),
      };
    });
    noteAgentActivity();
    if (wasPinned) queueScrollToBottom();
  }
  function appendReasoningDelta(id: string, delta: string) {
    let m = messages.find((x) => x.id === id);
    if (!m) m = getOrCreateMessage(id, "assistant");
    const wasPinned = isLogPinned();
    updateMessage(id, (msg) => {
      const parts = [...msg.parts];
      const last = parts[parts.length - 1];
      if (last && last.kind === "thinking") parts[parts.length - 1] = { kind: "thinking", text: last.text + delta };
      else parts.push({ kind: "thinking", text: delta });
      return { ...msg, parts, reasoning: (msg.reasoning || "") + delta };
    });
    if (wasPinned) queueScrollToBottom();
  }
  function appendToolCall(messageId: string, tool: { id: string; name: string; arguments: any }) {
    let m = messages.find((x) => x.id === messageId);
    if (!m) m = getOrCreateMessage(messageId, "assistant");
    const tc: ToolCallView = {
      id: tool.id,
      name: tool.name,
      arguments: tool.arguments,
      state: "pending",
      startedAt: Date.now(),
      elapsedText: "0s",
    };
    updateMessage(messageId, (msg) => ({
      ...msg,
      parts: [...msg.parts, { kind: "tool", tool: tc }],
    }));
    noteAgentActivity();
  }
  function attachToolResult(messageId: string, result: { toolCallId?: string; content: any; isError?: boolean }) {
    // Handle CONNECTOR_REAUTH_REQUIRED tag inside the result.
    const rawContent = typeof result.content === "string" ? result.content : JSON.stringify(result.content ?? "");
    const reauthMatch = rawContent.match(/CONNECTOR_REAUTH_REQUIRED:([a-z0-9-]+)/i);
    if (reauthMatch) {
      const server = reauthMatch[1];
      connectorBanner.state = "upstream-auth";
      connectorBanner.server = server;
      connectorBanner.visible = true;
      (window as any).__refreshConnectors?.();
    }
    updateMessage(messageId, (msg) => {
      const parts = msg.parts.map((p) => {
        if (p.kind !== "tool") return p;
        const t = p.tool;
        if (result.toolCallId ? t.id === result.toolCallId : t.state === "pending") {
          const isError = !!result.isError;
          return {
            kind: "tool" as const,
            tool: {
              ...t,
              state: isError ? ("error" as const) : ("done" as const),
              result: result.content,
              isError,
              elapsedText: formatElapsed(Date.now() - t.startedAt),
            },
          };
        }
        return p;
      });
      // If we only wanted the first matching pending (no toolCallId case)
      // — currently the map updates ALL pending tools; cap to the first.
      // Track flip-once via flag.
      if (!result.toolCallId) {
        let flipped = false;
        const single = msg.parts.map((p) => {
          if (p.kind !== "tool" || flipped) return p;
          if (p.tool.state !== "pending") return p;
          flipped = true;
          const isError = !!result.isError;
          return {
            kind: "tool" as const,
            tool: {
              ...p.tool,
              state: isError ? ("error" as const) : ("done" as const),
              result: result.content,
              isError,
              elapsedText: formatElapsed(Date.now() - p.tool.startedAt),
            },
          };
        });
        return { ...msg, parts: single };
      }
      return { ...msg, parts };
    });
    noteAgentActivity();
  }
  function finalizeStreaming() {
    messages = messages.map((m) => {
      if (!m.streaming || m.role !== "assistant") return m.streaming ? { ...m, ...messagePhase("settled") } : m;
      // Re-render text parts through markdown, AND finalize any tool part that
      // is still "pending": once a turn ends, an unresolved tool can't still be
      // running (its result frame never arrived — host timeout, disconnect, or
      // a dropped turn). Mark it errored so the card stops showing RUNNING
      // forever instead of hanging at a frozen elapsed time.
      const parts = m.parts.map((p) => {
        if (p.kind === "text" && p.text) return { kind: "text" as const, text: p.text, rendered: renderMarkdown(p.text) };
        if (p.kind === "tool" && p.tool.state === "pending") {
          return { kind: "tool" as const, tool: { ...p.tool, state: "error" as const, isError: true, result: p.tool.result ?? "No result — the turn ended before this tool returned (timed out, disconnected, or was cancelled).", elapsedText: formatElapsed(Date.now() - p.tool.startedAt) } };
        }
        return p;
      });
      return { ...m, ...messagePhase("settled"), parts };
    });
  }

  // ── Bootstrap & WebSocket ──────────────────────────────────────────
  let ws: WebSocket | null = null;
  let piTranscript: PiTranscript | null = null;
  let piTranscriptSessionId: string | null = null;
  let pendingSwitchSeq = 0;
  const isPiSession = (sessionId: string | null) => Boolean(sessionId);
  type SessionLookup = "known" | "missing" | "unknown";
  async function learnSessionEngine(sessionId: string): Promise<SessionLookup> {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/engine`, { credentials: "include" });
      if (response.status === 404) return "missing";
      const body = await response.json().catch(() => null);
      const engine = body?.result?.engine;
      if (engine === "pi" || engine === "think") rememberSessionEngine(sessionId, engine);
      return response.ok ? "known" : "unknown";
    } catch {
      return "unknown";
    }
  }
  let missingSessionId = $state<string | null>(null);
  function showMissingSession(sessionId: string) {
    missingSessionId = sessionId;
    piTranscript = null;
    piTranscriptSessionId = null;
    piSessionModel = null;
    messages = [];
    writeTabSession(null);
    setActiveSession(null);
    sessionGeneration.activate(null);
    bootstrapPending = false;
    sessionResumeVisible = false;
    resumingExistingSession = false;
    onboardingHidden = true;
    setConn("live");
  }
  function chatSocketUrl(sessionId: string) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    savingSnapshots = false;
    piOlderCount = 0;
    piCompacting = false;
    liveLayerBeats = [];
    pendingCommittedLayerBeats = [];
    pendingCommittedTurnMetric = null;
    layerTurnAnchorAssistantId = null;
    resetLiveOpenState();
    layerBeatSeq = 0;
    activeTurnMetric = null;
    turnMetricsByMsg = {};
    layerBeatsByMsg = readSavedLayerBeats(sessionId);
    reactionsByMsg = readSavedReactions(sessionId);
    cancelScheduledPiRender();
    cancelScheduledSnapshotWrite();
    clearPendingReaction();
    activeUserReaction = null;
    remoteTurn = null;
    turnState = idleStreamingTurnState;
    remoteTurnEpoch += 1;
    piTranscript = new PiTranscript();
    piTranscriptSessionId = sessionId;
    piSessionModel = null;
    return `${proto}//${location.host}/agents/pi-chat/${encodeURIComponent(sessionId)}`;
  }
  const LAYER_BEATS_STORAGE_PREFIX = "my-ax-layer-beats:";
  const REACTIONS_STORAGE_PREFIX = "my-ax-reactions:";
  function readStorageJson<T>(key: string): T | null {
    if (typeof localStorage === "undefined") return null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as T) : null;
    } catch {
      return null;
    }
  }
  function writeStorageJson(key: string, value: Record<string, unknown>, maxEntries: number) {
    if (typeof localStorage === "undefined") return;
    try {
      const entries = Object.entries(value).slice(-maxEntries);
      const serialized = JSON.stringify(Object.fromEntries(entries));
      if (localStorage.getItem(key) !== serialized) localStorage.setItem(key, serialized);
    } catch {}
  }
  function readSavedLayerBeats(sessionId: string): Record<string, LayerBeat[]> {
    return sessionId ? (readStorageJson<Record<string, LayerBeat[]>>(`${LAYER_BEATS_STORAGE_PREFIX}${sessionId}`) ?? {}) : {};
  }
  function saveLayerBeats(sessionId: string, next: Record<string, LayerBeat[]>) {
    if (sessionId) writeStorageJson(`${LAYER_BEATS_STORAGE_PREFIX}${sessionId}`, next, 40);
  }
  function readSavedReactions(sessionId: string): Record<string, { emoji: string; label?: string }> {
    return sessionId ? (readStorageJson<Record<string, { emoji: string; label?: string }>>(`${REACTIONS_STORAGE_PREFIX}${sessionId}`) ?? {}) : {};
  }
  function saveReactions(sessionId: string, next: Record<string, { emoji: string; label?: string }>) {
    if (sessionId) writeStorageJson(`${REACTIONS_STORAGE_PREFIX}${sessionId}`, next, 120);
  }
  let piBusy = $state(false);
  let piCompacting = $state(false);
  let liveLayerBeats = $state<LayerBeat[]>([]);
  let layerBeatSeq = 0;
  let layerTurnAnchorAssistantId: string | null = null;
  let pendingCommittedLayerBeats: LayerBeat[] = [];
  let pendingCommittedTurnMetric: TurnLayerMetrics | null = null;
  let layerBeatsByMsg = $state<Record<string, LayerBeat[]>>({});
  let reactionsByMsg = $state<Record<string, { emoji: string; label?: string }>>({});
  let activeUserReaction = $state<{ emoji: string; label?: string } | null>(null);
  let pendingReactionTimer: ReturnType<typeof setTimeout> | null = null;
  type ClientTurnMetric = { startedAt: number; layers: string[]; firstResponseMs: number | null; firstReasoningMs: number | null; approvalMs: number | null; finishMs: number | null; routedModel?: string | null };
  let activeTurnMetric: ClientTurnMetric | null = null;
  let turnMetricsByMsg = $state<Record<string, TurnLayerMetrics>>({});
  const effectiveConfiguredLayers = $derived(
    agentSettings?.layers === null || agentSettings?.layers === undefined
      ? activeLayerIds(modelLayersState)
      : agentSettings.layers,
  );
  const showTurnMetrics = $derived(Boolean(agentSettings?.showMetrics || modelLayersState.showMetrics || effectiveConfiguredLayers.length > 0));

  function lastSettledAssistantId(list: MessageView[]): string | null {
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      if (item.role === "assistant" && item.id !== "pi-partial") return item.id;
    }
    return null;
  }

  function mergeLayerBeats(existing: LayerBeat[] | undefined, incoming: LayerBeat[]): LayerBeat[] {
    let merged = existing ? [...existing] : [];
    for (const beat of incoming) merged = appendLayerBeat(merged, beat);
    return merged;
  }

  function currentTurnAssistantTarget(list: MessageView[]): { settled: MessageView | null; partial: MessageView | null } {
    let settled: MessageView | null = null;
    let partial: MessageView | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      if (item.role !== "assistant") continue;
      if (item.id === "pi-partial") {
        if (!partial) partial = item;
        continue;
      }
      if (item.id !== layerTurnAnchorAssistantId) settled = item;
      break;
    }
    return { settled, partial };
  }

  const liveLayerHostId = $derived.by(() => {
    if (liveLayerBeats.length === 0) return null;
    const { settled, partial } = currentTurnAssistantTarget(messages);
    return settled?.id ?? partial?.id ?? null;
  });
  const liveFrontVoice = $derived(liveLayerBeats.length > 0 ? frontLayerVoiceText(liveLayerBeats) : "");

  function commitLiveLayerBeats() {
    if (!liveLayerBeats.length && !pendingCommittedLayerBeats.length) return;
    if (piRenderRafId !== null) {
      cancelScheduledPiRender();
      renderPiTranscript();
    }
    const beatsToCommit = mergeLayerBeats(pendingCommittedLayerBeats, liveLayerBeats);
    liveLayerBeats = [];
    if (!beatsToCommit.length) return;
    const { settled, partial } = currentTurnAssistantTarget(messages);
    if (settled) {
      migrateLiveOpenState(settled.id);
      const next = { ...layerBeatsByMsg };
      delete next["pi-partial"];
      next[settled.id] = mergeLayerBeats(next[settled.id], beatsToCommit);
      layerBeatsByMsg = next;
      pendingCommittedLayerBeats = [];
      const sid = currentSessionId();
      if (sid) saveLayerBeats(sid, next);
      return;
    }
    pendingCommittedLayerBeats = beatsToCommit;
    if (partial) {
      layerBeatsByMsg = { ...layerBeatsByMsg, [partial.id]: beatsToCommit };
    }
  }

  function bindTurnMetric(metric: TurnLayerMetrics) {
    const { settled, partial } = currentTurnAssistantTarget(messages);
    if (settled) {
      const next = { ...turnMetricsByMsg };
      delete next["pi-partial"];
      next[settled.id] = metric;
      turnMetricsByMsg = next;
      pendingCommittedTurnMetric = null;
      return;
    }
    pendingCommittedTurnMetric = metric;
    if (partial) {
      turnMetricsByMsg = { ...turnMetricsByMsg, [partial.id]: metric };
    }
  }

  let snapshotWriteTimer: ReturnType<typeof setTimeout> | null = null;
  function cancelScheduledSnapshotWrite() {
    if (snapshotWriteTimer !== null) {
      clearTimeout(snapshotWriteTimer);
      snapshotWriteTimer = null;
    }
  }
  function flushSnapshotWrite(sessionId: string) {
    cancelScheduledSnapshotWrite();
    if (!piTranscript) return;
    if (
      !canWriteSessionSnapshot({
        sessionId,
        currentSessionId: currentSessionId(),
        transcriptSessionId: piTranscriptSessionId,
        savingSnapshots,
        sameTranscript: true,
      })
    ) return;
    savedSnapshots.writeDeferred(sessionId, piTranscript.toSnapshot());
  }
  function scheduleSnapshotWrite(sessionId: string) {
    const transcript = piTranscript;
    if (!transcript) return;
    if (
      !canWriteSessionSnapshot({
        sessionId,
        currentSessionId: currentSessionId(),
        transcriptSessionId: piTranscriptSessionId,
        savingSnapshots,
        sameTranscript: true,
      })
    ) return;
    if (snapshotWriteTimer !== null) return;
    snapshotWriteTimer = setTimeout(() => {
      snapshotWriteTimer = null;
      whenIdle(() => {
        if (
          canWriteSessionSnapshot({
            sessionId,
            currentSessionId: currentSessionId(),
            transcriptSessionId: piTranscriptSessionId,
            savingSnapshots,
            sameTranscript: piTranscript === transcript,
          })
        ) {
          savedSnapshots.writeDeferred(sessionId, transcript.toSnapshot());
        }
      });
    }, 1500);
  }

  let piRenderRafId: number | null = null;
  function cancelScheduledPiRender() {
    if (piRenderRafId !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(piRenderRafId);
      piRenderRafId = null;
    }
  }
  function schedulePiTranscriptRender(immediate: boolean) {
    if (immediate || typeof requestAnimationFrame === "undefined") {
      cancelScheduledPiRender();
      renderPiTranscript();
      return;
    }
    if (piRenderRafId !== null) return;
    piRenderRafId = requestAnimationFrame(() => {
      piRenderRafId = null;
      renderPiTranscript();
    });
  }
  function eventsNeedImmediateRender(events: ReadonlyArray<Record<string, unknown>>): boolean {
    return events.some((ev) => {
      const t = ev?.type;
      return t === "run_end" || t === "agent_end" || t === "message_end" || t === "tool_execution_end" || t === "entry_appended";
    });
  }

  function clearPendingReaction() {
    if (pendingReactionTimer !== null) {
      clearTimeout(pendingReactionTimer);
      pendingReactionTimer = null;
    }
  }

  function setLatestUserReaction(emoji: string, label?: string) {
    clearPendingReaction();
    activeUserReaction = { emoji, label };
    const lastUser = [...messages].reverse().find((item) => item.role === "user");
    if (lastUser) {
      const next = { ...reactionsByMsg, [lastUser.id]: { emoji, label } };
      reactionsByMsg = next;
      const sid = currentSessionId();
      if (sid) saveReactions(sid, next);
    }
  }

  function scheduleInitialReaction(text: string, hasAttachments: boolean) {
    clearPendingReaction();
    activeUserReaction = null;
    const picked = reactionForPrompt(text, hasAttachments);
    const delay = reactionAckDelayMs();
    pendingReactionTimer = setTimeout(() => {
      pendingReactionTimer = null;
      if (activeTurnMetric && activeTurnMetric.firstResponseMs === null) {
        activeTurnMetric.firstResponseMs = Math.max(0, Date.now() - activeTurnMetric.startedAt);
      }
      setLatestUserReaction(picked.emoji, picked.label);
    }, delay);
  }

  function noteTurnEventsForMetrics(events: ReadonlyArray<Record<string, unknown>>) {
    for (const event of events) {
      if (event.type === "run_start") {
        if (layerTurnAnchorAssistantId === null && !liveLayerBeats.length && !pendingCommittedLayerBeats.length) {
          layerTurnAnchorAssistantId = lastSettledAssistantId(messages);
        }
      }
      if (event.type === "run_end" && !activeTurnMetric) {
        commitLiveLayerBeats();
        setLatestUserReaction("✅", "done");
        window.dispatchEvent(new Event("my-ax:context-refresh"));
      }
    }
    if (!activeTurnMetric) return;
    const elapsed = Math.max(0, Date.now() - activeTurnMetric.startedAt);
    for (const event of events) {
      if (event.type === "message_update") {
        for (const change of (event.changes as Array<Record<string, unknown>>) ?? []) {
          if (change.type === "thinking_delta" && activeTurnMetric.firstReasoningMs === null) activeTurnMetric.firstReasoningMs = elapsed;
          if (change.type === "text_delta" && typeof change.delta === "string" && change.delta.trim() && activeTurnMetric.firstResponseMs === null) {
            activeTurnMetric.firstResponseMs = elapsed;
          }
          if (change.type === "message" && change.message && typeof change.message === "object") {
            const content = Array.isArray((change.message as { content?: unknown }).content) ? ((change.message as { content: Array<Record<string, unknown>> }).content) : [];
            for (const block of content) {
              if (block.type === "thinking" && activeTurnMetric.firstReasoningMs === null) activeTurnMetric.firstReasoningMs = elapsed;
              if (block.type === "text" && typeof block.text === "string" && block.text.trim() && activeTurnMetric.firstResponseMs === null) {
                activeTurnMetric.firstResponseMs = elapsed;
              }
              if (block.type === "toolCall") {
                if (activeTurnMetric.firstReasoningMs === null) activeTurnMetric.firstReasoningMs = elapsed;
                if (block.name === "ask_user" && activeTurnMetric.approvalMs === null) activeTurnMetric.approvalMs = elapsed;
              }
            }
          }
        }
      }
      if (event.type === "entry_appended") {
        const entry = event.entry as { model?: Array<{ role?: string; content?: Array<Record<string, unknown>> }> } | undefined;
        for (const msg of entry?.model ?? []) {
          if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
          for (const block of msg.content) {
            if (block.type === "thinking" && activeTurnMetric.firstReasoningMs === null) activeTurnMetric.firstReasoningMs = elapsed;
            if (block.type === "text" && typeof block.text === "string" && block.text.trim() && activeTurnMetric.firstResponseMs === null) {
              activeTurnMetric.firstResponseMs = elapsed;
            }
            if (block.type === "toolCall") {
              if (activeTurnMetric.firstReasoningMs === null) activeTurnMetric.firstReasoningMs = elapsed;
              if (block.name === "ask_user" && activeTurnMetric.approvalMs === null) activeTurnMetric.approvalMs = elapsed;
            }
          }
        }
      }
      if (event.type === "run_start") {
        if (layerTurnAnchorAssistantId === null && !liveLayerBeats.length && !pendingCommittedLayerBeats.length) {
          layerTurnAnchorAssistantId = lastSettledAssistantId(messages);
        }
      }
      if (event.type === "run_end") {
        activeTurnMetric.finishMs = elapsed;
        commitLiveLayerBeats();
        setLatestUserReaction("✅", "done");
        window.dispatchEvent(new Event("my-ax:context-refresh"));
        const finished: TurnLayerMetrics = {
          layers: [...activeTurnMetric.layers],
          firstResponseMs: activeTurnMetric.firstResponseMs,
          firstReasoningMs: activeTurnMetric.firstReasoningMs,
          approvalMs: activeTurnMetric.approvalMs,
          finishMs: activeTurnMetric.finishMs,
          ...(activeTurnMetric.routedModel ? { routedModel: activeTurnMetric.routedModel } : {}),
        };
        bindTurnMetric(finished);
        activeTurnMetric = null;
      }
    }
  }
  let queuedMessages = $state<readonly QueuedMessage[]>([]);
  const serverQueue = new ServerQueue({
    fetch: (path, init) => fetch(path, init),
    storage: typeof localStorage === "undefined" ? null : localStorage,
    changed: syncQueuedMessages,
    later: (task, delayMs) => window.setTimeout(task, delayMs),
    refused: (sessionId, message, reason) => {
      returnToComposer(sessionId, message);
      pushError(`Could not queue your message: ${reason}`);
    },
  });
  /** Put a message that will never be sent back where it was typed, even if another chat is open now. */
  function returnToComposer(sessionId: string, message: QueuedMessage) {
    const join = (text: string | undefined) => [message.display, text?.trim()].filter(Boolean).join("\n\n");
    if (sessionId === currentSessionId()) {
      composerText = join(composerText);
      pendingAttachments = [...message.attachments, ...pendingAttachments];
      void tick().then(() => autoGrow());
      return;
    }
    const key = DRAFT_KEY_PREFIX + sessionId;
    try {
      const draft = JSON.parse(localStorage.getItem(key) ?? "{}") as { text?: string; attachments?: Attachment[] };
      localDraft.queue(key, JSON.stringify({ at: Date.now(), text: join(draft.text), attachments: [...message.attachments, ...(draft.attachments ?? [])] }), true);
    } catch {}
  }
  function syncQueuedMessages() {
    const next = serverQueue.messages(currentSessionId());
    if (next.length || queuedMessages.length) queuedMessages = next;
  }
  function agentIsBusy(): boolean {
    return piTranscript ? piBusy : wsState.status !== "idle" && wsState.status !== "done";
  }
  function attachmentProblem(): string | null {
    if (pendingAttachments.length>32 || pendingAttachments.reduce((sum,a)=>sum+(a.visionBytes??0),0)>12*1024*1024) {
      return 'Send up to 32 images and 12 MiB of optimized images per message. Remove some and send them separately.';
    }
    return uploadingCount > 0 ? "Wait for the attachments to finish uploading" : null;
  }
  function withPastes(text: string, pastes = pendingLargePastes): string {
    const pasteBlocks = pastes.map((p) => `--- ${p.name} (${formatByteSize(p.bytes)}) ---\n${p.text}`);
    return pasteBlocks.length > 0 ? [text.trim(), ...pasteBlocks].filter(Boolean).join("\n\n") : text;
  }
  function queueComposer() {
    const sessionId = currentSessionId();
    if (!sessionId) return;
    const raw = composerText;
    const attachments = pendingAttachments;
    if (!raw.trim() && !attachments.length && !pendingFiles.length && !pendingLargePastes.length) return;
    const problem = attachmentProblem();
    if (problem) { pushError(problem); return; }
    const files = pendingFiles.map((file) => file.path);
    const pastes = pendingLargePastes;
    const assemble = (text: string, more: readonly string[] = []) => withAttachedFilesNote(withPastes(text, pastes), [...files, ...more]).trim();
    const display = assemble(raw);
    const expand = async () => {
      const expanded = await expandComposerText(raw);
      return expanded && assemble(expanded.text, expanded.files);
    };
    MENTION_PATTERN.lastIndex = 0;
    const expands = parseSlashInput(raw) !== null || MENTION_PATTERN.test(raw);
    MENTION_PATTERN.lastIndex = 0;
    pendingAttachments = [];
    pendingFiles = [];
    pendingLargePastes = [];
    composerText = "";
    cosmicHooks.note("send", { size: display.length, pulse: evaluateCosmicCircuit(display) });
    pinToLatest(450);
    void tick().then(() => autoGrow());
    const message = { id: `queued-${crypto.randomUUID()}`, display, text: display, attachments, ...piTurnSettings() };
    void serverQueue.add(sessionId, message, expands ? expand : undefined);
  }
  /** Move the queue back into the composer. Text the agent already took is removed again. */
  async function recallQueueForEditing() {
    const sessionId = currentSessionId();
    if (!sessionId || !queuedMessages.length) return;
    const recalled = queuedMessages;
    const textOf = (items: readonly QueuedMessage[]) => items.map((item) => item.display).filter(Boolean).join("\n\n");
    const recalledText = textOf(recalled);
    const earlier = pendingAttachments;
    const existingDraft = composerText.trim();
    composerText = existingDraft && recalledText ? `${recalledText}\n${existingDraft}` : recalledText || composerText;
    pendingAttachments = [...recalled.flatMap((item) => item.attachments), ...earlier];
    void tick().then(() => {
      autoGrow();
      inputEl?.focus();
    });
    const { sent, failed } = await serverQueue.takeBack(sessionId, recalled.map((item) => item.id));
    if (!failed && !sent.length) return;
    if (currentSessionId() === sessionId && composerText === recalledText) {
      const kept = failed ? [] : recalled.filter((item) => !sent.includes(item.id));
      composerText = textOf(kept);
      pendingAttachments = [...kept.flatMap((item) => item.attachments), ...earlier];
      void tick().then(() => autoGrow());
    }
    if (failed) pushError("Could not reach the server, so your message is still queued.");
    else window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text: "That message was already sent.", kind: "info" } }));
  }
  const mergedQueuedText = $derived(queuedMessages.map(queuedLabel).join("\n\n"));
  let queuedScrollEl = $state<HTMLDivElement | null>(null);
  let queuedThumb = $state<{ show: boolean; topPct: number; heightPct: number }>({
    show: false,
    topPct: 0,
    heightPct: 100,
  });
  function updateQueuedThumb() {
    const el = queuedScrollEl;
    if (!el) {
      queuedThumb = { show: false, topPct: 0, heightPct: 100 };
      return;
    }
    const { scrollTop, scrollHeight, clientHeight } = el;
    if (scrollHeight <= clientHeight + 1) {
      queuedThumb = { show: false, topPct: 0, heightPct: 100 };
      return;
    }
    const heightPct = Math.max(18, (clientHeight / scrollHeight) * 100);
    const maxScroll = scrollHeight - clientHeight;
    const topPct = maxScroll > 0 ? (scrollTop / maxScroll) * (100 - heightPct) : 0;
    queuedThumb = { show: true, topPct, heightPct };
  }
  $effect(() => {
    void mergedQueuedText;
    const el = queuedScrollEl;
    void tick().then(updateQueuedThumb);
    if (!el || typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => updateQueuedThumb());
    ro.observe(el);
    return () => ro.disconnect();
  });
  async function clearQueued() {
    const sessionId = currentSessionId();
    if (!sessionId) return;
    const { failed } = await serverQueue.takeBack(sessionId, queuedMessages.map((item) => item.id));
    if (failed) pushError("Could not reach the server, so your message is still queued.");
  }
  const piToolStarts = new Map<string, number>();
  const piToolEnds = new Map<string, number>();
  function piToolStart(id: string): number {
    const known = piToolStarts.get(id);
    if (known !== undefined) return known;
    const now = Date.now();
    piToolStarts.set(id, now);
    return now;
  }
  function piToolElapsed(id: string, state: string): string {
    const started = piToolStart(id);
    if (state === "pending") return formatElapsed(Date.now() - started);
    if (!piToolEnds.has(id)) piToolEnds.set(id, Date.now());
    return formatElapsed(piToolEnds.get(id)! - started);
  }
  function piImageAttachments(images: Array<{ uploadKey?: string; mime?: string }> | undefined): Attachment[] | undefined {
    const shown = (images ?? []).filter((image) => image.uploadKey);
    if (!shown.length) return undefined;
    return shown.map((image) => ({ id: image.uploadKey!, kind: "image" as const, mime: image.mime || "image/png", key: image.uploadKey!, bytes: 0 }));
  }
  function sameSettledParts(prev: MessageView["parts"], next: ReturnType<PiTranscript["messages"]>[number]["parts"]): boolean {
    if (prev.length !== next.length) return false;
    for (let i = 0; i < prev.length; i++) {
      const a = prev[i];
      const b = next[i];
      if (a.kind !== b.kind) return false;
      if (a.kind === "text" && b.kind === "text" && a.text !== b.text) return false;
      if (a.kind === "thinking" && b.kind === "thinking" && a.text !== b.text) return false;
      if (a.kind === "tool" && b.kind === "tool") {
        if (a.tool.id !== b.tool.id || a.tool.state !== b.tool.state || a.tool.result !== b.tool.result || a.tool.isError !== b.tool.isError) {
          return false;
        }
      }
    }
    return true;
  }

  function renderPiTranscript(flushSnapshot = false, options: { forcePinBottom?: boolean } = {}) {
    if (!piTranscript) return;
    const sessionId = currentSessionId();
    if (!sessionId || piTranscriptSessionId !== sessionId) return;
    const isLoadPin = Boolean(options.forcePinBottom || pendingLoadPin || bootstrapPending || resumingExistingSession || sessionResumeVisible);
    const followLatest = isLoadPin || isLogPinned();
    piBusy = piTranscript.busy;
    const wasCompacting = piCompacting;
    piCompacting = piTranscript.compacting;
    if (piCompacting !== wasCompacting) {
      window.dispatchEvent(new CustomEvent("my-ax:context-compacting", { detail: { sessionId, compacting: piCompacting } }));
      window.dispatchEvent(new Event("my-ax:context-refresh"));
    }
    piOlderCount = piTranscript.olderCount;
    if (!piBusy) restoreSuggestion(sessionId, piTranscript.latestEntryId());
    const optimistic = filterOptimisticMessagesForSession(messages, sessionId);
    const prevById = new Map<string, MessageView>();
    for (const prev of messages) {
      if (!prev.streaming && !prev.pending && prev.sessionId === sessionId) prevById.set(prev.id, prev);
    }
    const rendered: MessageView[] = piTranscript.messages().map((message) => {
      const prev = !message.streaming ? prevById.get(message.id) : undefined;
      if (
        prev &&
        prev.role === message.role &&
        prev.content === message.content &&
        prev.timestamp === message.timestamp &&
        prev.endedAt === message.endedAt &&
        sameSettledParts(prev.parts, message.parts)
      ) {
        return prev;
      }
      return {
        id: message.id,
        clientMsgId: message.voiceId,
        role: message.role,
        content: message.content,
        parts: message.parts.map((part) => part.kind === "text"
          ? { kind: "text" as const, text: part.text, rendered: renderMarkdown(part.text) }
          : part.kind === "thinking"
          ? { kind: "thinking" as const, text: part.text }
          : { kind: "tool" as const, tool: { id: part.tool.id, name: part.tool.name, arguments: part.tool.arguments, state: part.tool.state, startedAt: piToolStart(part.tool.id), elapsedText: piToolElapsed(part.tool.id, part.tool.state), result: part.tool.result, isError: part.tool.isError } }),
        reasoning: message.reasoning,
        compaction: message.compaction,
        attachments: piImageAttachments(message.images),
        imageCount: message.images?.length,
        timestamp: message.timestamp,
        endedAt: message.endedAt,
        ...messagePhase(initialPhase(message.role, message.streaming)),
        sessionId,
      };
    });
    // Match each confirmed user message to its optimistic copy (an image-only
    // send comes back with the server's default text) and keep that copy's
    // upload thumbnails, so the thumb never blinks out when the echo arrives.
    const pendingUsers = [...optimistic];
    const migratedReactions: Record<string, { emoji: string; label?: string }> = { ...reactionsByMsg };
    let reactionsChanged = false;
    for (const view of rendered) {
      if (view.role !== "user" || view.clientMsgId?.startsWith("voice-")) continue;
      const index = pendingUsers.findIndex((pending) => pending.content === view.content || (!pending.content.trim() && view.content === "Describe the attached image."));
      if (index < 0) continue;
      const [match] = pendingUsers.splice(index, 1);
      if (match?.attachments?.length && !view.attachments?.length) view.attachments = match.attachments;
      if (match && migratedReactions[match.id] && !migratedReactions[view.id]) {
        migratedReactions[view.id] = migratedReactions[match.id];
        delete migratedReactions[match.id];
        reactionsChanged = true;
      }
    }
    messages = annotateTurnDurations([...rendered, ...pendingUsers]);
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role !== "user" || migratedReactions[msg.id]) continue;
      const nextMsg = messages[i + 1];
      if (nextMsg && nextMsg.role === "assistant" && !nextMsg.streaming) {
        migratedReactions[msg.id] = { emoji: "✅", label: "done" };
        reactionsChanged = true;
      }
    }
    if (activeUserReaction) {
      const lastUser = [...messages].reverse().find((item) => item.role === "user");
      if (lastUser && migratedReactions[lastUser.id]?.emoji !== activeUserReaction.emoji) {
        migratedReactions[lastUser.id] = activeUserReaction;
        reactionsChanged = true;
      }
    }
    if (reactionsChanged) {
      reactionsByMsg = migratedReactions;
      if (sessionId) saveReactions(sessionId, migratedReactions);
    }
    const { settled: turnSettledAssistant, partial: turnPartialAssistant } = currentTurnAssistantTarget(messages);
    if (turnSettledAssistant) migrateLiveOpenState(turnSettledAssistant.id);
    const carriedBeats = mergeLayerBeats(
      layerBeatsByMsg["pi-partial"],
      pendingCommittedLayerBeats,
    );
    if (carriedBeats.length > 0) {
      if (turnSettledAssistant) {
        const nextBeats = { ...layerBeatsByMsg };
        delete nextBeats["pi-partial"];
        nextBeats[turnSettledAssistant.id] = mergeLayerBeats(nextBeats[turnSettledAssistant.id], carriedBeats);
        layerBeatsByMsg = nextBeats;
        pendingCommittedLayerBeats = [];
        if (sessionId) saveLayerBeats(sessionId, nextBeats);
      } else if (turnPartialAssistant && !layerBeatsByMsg["pi-partial"]) {
        layerBeatsByMsg = { ...layerBeatsByMsg, "pi-partial": carriedBeats };
      }
    }
    const carriedMetric = pendingCommittedTurnMetric ?? turnMetricsByMsg["pi-partial"] ?? null;
    if (carriedMetric && turnSettledAssistant) {
      const nextMetrics = { ...turnMetricsByMsg };
      delete nextMetrics["pi-partial"];
      nextMetrics[turnSettledAssistant.id] = carriedMetric;
      turnMetricsByMsg = nextMetrics;
      pendingCommittedTurnMetric = null;
    }
    if (sessionId && savingSnapshots) {
      if (flushSnapshot || !piTranscript.busy) flushSnapshotWrite(sessionId);
      else scheduleSnapshotWrite(sessionId);
    }
    if (!piTranscript.busy) {
      remoteTurn = null;
      remoteTurnEpoch += 1;
      if (turnState.tag === "active") turnState = idleStreamingTurnState;
      if (wsState.status !== "idle" && wsState.status !== "done") applyStatus("idle");
    } else if (wsState.status !== "running" && wsState.status !== "thinking") {
      applyStatus("running");
    }
    bootstrapPending = false;
    resumingExistingSession = false;
    sessionResumeVisible = false;
    onboardingHidden = messages.length > 0;
    if (isLoadPin) {
      if (messages.length > 0) pendingLoadPin = false;
      pinConversationLoad(600);
    } else if (followLatest) {
      queueScrollToBottom();
    } else {
      syncScrollToBottom();
    }
  }
  function onPiFrame(frame: any): boolean {
    if (!piTranscript) return false;
    lastTurnFrameAt = Date.now();
    if (frame.type === "pi_aura") {
      if (frame.session === currentSessionId()) void loadAuraSettingsFromServer(frame.session, { force: true });
      return true;
    }
    if (frame.type === "pi_reply_status") {
      if (frame.session === currentSessionId()) {
        setReplyGenerating(frame.status === "generating");
      }
      return true;
    }
    if (frame.type === "pi_reply_clear") {
      if (frame.session === currentSessionId()) {
        semanticReply = null;
        try { sessionStorage.removeItem("ax-reply:" + frame.session); } catch {}
      }
      return true;
    }
    if (frame.type === "pi_baro_loop") {
      if (frame.session === currentSessionId()) {
        baroLoop = frame.alert && typeof frame.alert === "object"
          ? { session: frame.session, alert: frame.alert as BaroLoopAlert }
          : null;
      }
      return true;
    }
    if (frame.type === "pi_reply_prompt") {
      if (frame.session === currentSessionId() && frame.entry === piTranscript.latestEntryId()) {
        serverReplyPrompt = {
          session: frame.session,
          entry: frame.entry,
          spec: frame.spec && typeof frame.spec === "object" ? (frame.spec as ReplyPromptSpec) : null,
        };
      }
      return true;
    }
    if (frame.type === "pi_reply_draft") {
      if (frame.session === currentSessionId()) setReplyGenerating(false);
      if (frame.session === currentSessionId() && frame.entry === piTranscript.latestEntryId()) {
        rememberSuggestion(frame.session, frame.entry, cleanPrediction(frame.text, frame.style ?? agentSettings?.replyStyle));
      }
      return true;
    }
    if (frame.type === "pi_reply_intent") {
      if (frame.session === currentSessionId()) setReplyGenerating(false);
      if (frame.session === currentSessionId() && frame.entry === piTranscript.latestEntryId()) {
        rememberSuggestion(frame.session, frame.entry, intentDraft(frame.choice, frame.confidence));
      }
      return true;
    }
    if (frame.type === "pi_snapshot") {
      const sessionId = currentSessionId();
      if (!sessionId || piTranscriptSessionId !== sessionId) return true;
      savingSnapshots = true;
      switchInFlight = false;
      setThreadSyncing(false);
      whenIdle(() => void prefetchRecentChats());
      const view = frame.view as PiSnapshot;
      serverQueue.apply(sessionId, view?.messageQueue);
      piSessionModel = typeof view?.model === "string" && view.model ? view.model : null;
      applyAgentSettings(frame.view?.agentSettings);
      const fp = piSnapshotFingerprint(view);
      if (lastRenderedSnapshot?.sessionId === sessionId && lastRenderedSnapshot.fingerprint === fp) {
        bootstrapPending = false;
        resumingExistingSession = false;
        sessionResumeVisible = false;
        savedSnapshots.writeDeferred(sessionId, view);
        return true;
      }
      piTranscript.applySnapshot(view);
      lastRenderedSnapshot = { sessionId, fingerprint: fp };
      renderPiTranscript(true);
      return true;
    }
    if (frame.type === "pi_queue") {
      if (typeof frame.session === "string") serverQueue.apply(frame.session, frame.queue);
      return true;
    }
    if (frame.type === "pi_events") {
      const evs = frame.events ?? [];
      piTranscript.recordEntryTimes(frame.entryTimes);
      piTranscript.applyEvents(evs);
      if (piTranscript.model) piSessionModel = piTranscript.model;
      schedulePiTranscriptRender(eventsNeedImmediateRender(evs));
      noteTurnEventsForMetrics(evs);
      return true;
    }
    if (frame.type === "pi_layer") {
      if (typeof frame.turnId==='string' && frame.turnId.startsWith('voice-') && !liveLayerBeats.length) layerTurnAnchorAssistantId=lastSettledAssistantId(messages);
      const elapsed = activeTurnMetric ? Math.max(0, Date.now() - activeTurnMetric.startedAt) : 0;
      if (frame.kind === "reaction" && typeof frame.emoji === "string") {
        setLatestUserReaction(frame.emoji, typeof frame.label === "string" ? frame.label : undefined);
      } else if (frame.kind === "route") {
        if (activeTurnMetric && typeof frame.targetModel === "string") {
          activeTurnMetric.routedModel = frame.targetModel;
          if (activeTurnMetric.firstResponseMs === null) activeTurnMetric.firstResponseMs = elapsed;
        }
        const beat = layerBeatFromFrame(frame as Record<string, unknown>, elapsed, ++layerBeatSeq);
        if (beat) liveLayerBeats = appendLayerBeat(liveLayerBeats, beat);
      } else if (frame.kind === "opener" || frame.kind === "status") {
        if (typeof frame.reaction === "string" && frame.reaction) {
          setLatestUserReaction(frame.reaction, frame.kind === "status" ? String(frame.toolName ?? "") : String(frame.layerId ?? ""));
        }
        const beat = layerBeatFromFrame(frame as Record<string, unknown>, elapsed, ++layerBeatSeq);
        if (beat) {
          liveLayerBeats = appendLayerBeat(liveLayerBeats, beat);
          if (activeTurnMetric) {
            if (activeTurnMetric.firstResponseMs === null) activeTurnMetric.firstResponseMs = elapsed;
            if (frame.kind === "status" && activeTurnMetric.firstReasoningMs === null) activeTurnMetric.firstReasoningMs = elapsed;
            if (frame.approval && activeTurnMetric.approvalMs === null) activeTurnMetric.approvalMs = elapsed;
          }
        }
      } else if (frame.kind === "metrics" && frame.metrics && typeof frame.metrics === "object") {
        commitLiveLayerBeats();
        bindTurnMetric(frame.metrics as TurnLayerMetrics);
        activeTurnMetric = null;
      }
      return true;
    }
    if (frame.type === "pi_error") {
      commitLiveLayerBeats();
      activeTurnMetric = null;
      remoteTurn = null;
      remoteTurnEpoch += 1;
      if (turnState.tag === "active") turnState = idleStreamingTurnState;
      if (!piTranscript.busy) {
        piBusy = false;
        applyStatus("idle");
      }
      setLatestUserReaction("⚠️", "error");
      pushError(String(frame.message ?? "Message failed"));
      return true;
    }
    if (frame.type === "pi_aborted") {
      commitLiveLayerBeats();
      activeTurnMetric = null;
      remoteTurn = null;
      remoteTurnEpoch += 1;
      if (turnState.tag === "active") turnState = idleStreamingTurnState;
      piTranscript.markAborted();
      piBusy = false;
      piCompacting = false;
      applyStatus("idle");
      renderPiTranscript();
      setLatestUserReaction("⏹️", "stopped");
      return true;
    }
    return frame.type === "pi_receipt" || frame.type === "pi_pong" || frame.type === "my_ax_pong";
  }
  function piTurnSettings(): { layers?: string[]; reasoning: string; model?: string } {
    const layers = effectiveConfiguredLayers;
    const model = resolvePiSubmitModel({ isChild: Boolean(sessionState.parentId), pinnedModel: agentSettings?.model, liveModel: piSessionModel, globalModel: modelState.current });
    return { ...(layers.length ? { layers: [...layers] } : {}), reasoning: modelState.reasoning, ...(model ? { model } : {}) };
  }
  function sendPiMessage(text: string, attachments: Attachment[], clientMsgId: string) {
    const layers = effectiveConfiguredLayers;
    liveLayerBeats = [];
    pendingCommittedLayerBeats = [];
    pendingCommittedTurnMetric = null;
    layerTurnAnchorAssistantId = lastSettledAssistantId(messages);
    resetLiveOpenState();
    layerBeatSeq = 0;
    activeTurnMetric = { startedAt: Date.now(), layers: [...layers], firstResponseMs: null, firstReasoningMs: null, approvalMs: null, finishMs: null };
    scheduleInitialReaction(text, attachments.length > 0);
    ws!.send(JSON.stringify({ type: "pi_submit", text, attachments, operationId: clientMsgId, ...piTurnSettings() }));
  }
  let activeRequestId: string | null = null;
  let thinkMessages: any[] = [];
  let streamingMsgId: string | null = null;
  // True when activeRequestId came from localStorage on reconnect/page load,
  // not from a user submit in this mounted tab. Treat it as provisional: it
  // should help recover a live stream, but must not block rendering stored
  // history forever when the saved request id is stale.
  let restoredActiveTurn = false;
  // True while rebuilding the visible assistant response from Think's stored
  // stream chunks after a reconnect or a foreground resume probe.
  let responseRecoveryPending = false;
  let lastSocketActivityAt = Date.now();
  // FR-2: last time ANY turn frame moved the FSM; the stall watchdog uses this.
  let lastTurnFrameAt = Date.now();
  let turnStallSurfaced = false;

  function firstPendingTool(): { name: string; startedAt: number } | null {
    for (const message of messages) {
      if (!message.streaming) continue;
      for (const part of message.parts) {
        if (part.kind === "tool" && part.tool.state === "pending") {
          return { name: part.tool.name, startedAt: part.tool.startedAt };
        }
      }
    }
    return null;
  }
  let connectionWatchdogId: ReturnType<typeof setInterval> | null = null;
  const ACTIVE_TURN_KEY_PREFIX = "my-ax-active-turn:";

  type AgentSettingsView = { model: string | null; reasoning: string | null; layers: string[] | null; instructions: string | null; showMetrics: boolean; replyStyle?: "short" | "off" | "semantic" };
  let agentSettings = $state<AgentSettingsView | null>(null);
  let piSessionModel = $state<string | null>(null);
  const childEffectiveModelId = $derived(agentSettings?.model || piSessionModel || null);
  const childEffectiveModelLabel = $derived(
    childEffectiveModelId
      ? PI_ENGINE_MODEL_CHOICES.find((choice) => choice.id === childEffectiveModelId)?.label ?? childEffectiveModelId
      : null,
  );

  const agentSettingsGuard = createSessionAsyncGuard();
  const pendingDecisionGuard = createSessionAsyncGuard();

  function applyAgentSettings(settings: AgentSettingsView | null | undefined, targetSessionId = readTabSession()) {
    agentSettings = settings ?? null;
    const active = Boolean(settings && Object.values(settings).some((value) => value !== null && value !== false));
    window.dispatchEvent(new CustomEvent("my-ax:agent-settings-overrides", { detail: { sessionId: targetSessionId, active } }));
  }

  async function refreshAgentSettings(targetId = readTabSession()) {
    const id = targetId;
    const token = agentSettingsGuard.next();
    if (!id) { applyAgentSettings(null, null); return; }
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/agent-settings`, { credentials: "include" });
      if (!response.ok) return;
      const body = await response.json();
      if (!agentSettingsGuard.isCurrent(token, id, readTabSession())) return;
      applyAgentSettings(body?.result?.settings, id);
    } catch {}
  }

  onMount(() => {
    const onSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; settings: AgentSettingsView }>).detail;
      if (detail?.sessionId === readTabSession()) applyAgentSettings(detail.settings);
    };
    void refreshAgentSettings();
    const onCompacting = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string; compacting?: boolean }>).detail;
      if (detail?.sessionId === currentSessionId()) {
        piCompacting = Boolean(detail.compacting);
      }
    };
    window.addEventListener("my-ax:agent-settings-saved", onSaved);
    window.addEventListener("my-ax:context-compacting", onCompacting);
    return () => {
      window.removeEventListener("my-ax:context-compacting", onCompacting);
      window.removeEventListener("my-ax:agent-settings-saved", onSaved);
    };
  });

  function currentSessionId() { return readTabSession() || "unknown"; }
  function activeTurnKeyFor(sessionId: string) { return ACTIVE_TURN_KEY_PREFIX + sessionId; }
  function activeTurnKey() { return activeTurnKeyFor(currentSessionId()); }
  function rememberActiveTurn(id: string, clientMsgId: string) {
    const sessionId = currentSessionId();
    localStorage.setItem(activeTurnKeyFor(sessionId), JSON.stringify({ id, clientMsgId, at: Date.now(), sessionId }));
  }
  function forgetActiveTurn() { localStorage.removeItem(activeTurnKey()); }
  function forgetActiveTurnFor(sessionId: string) { localStorage.removeItem(activeTurnKeyFor(sessionId)); }
  function restoreActiveTurn() {
    const currentId = currentSessionId();
    try {
      const saved = JSON.parse(localStorage.getItem(activeTurnKeyFor(currentId)) || "null");
      // Fail closed: only restore a latch that is bound to the mounted session
      // and fresh (<24h). A legacy latch without sessionId or one that belongs
      // to another conversation is stale and must be discarded so the next
      // mount does not falsely enter "thinking".
      if (activeTurnIsRestorable(saved, currentId)) {
        activeRequestId = saved.id;
        restoredActiveTurn = true;
        dispatchTurn({ type: "restore", requestId: saved.id });
        applyStatus("thinking");
      } else if (saved) forgetActiveTurnFor(currentId);
    } catch { forgetActiveTurnFor(currentId); }
  }

  // Connector banner state (in-chat red banner).
  const connectorBanner = $state({
    visible: false,
    state: "needs-auth" as "needs-auth" | "upstream-auth",
    server: null as string | null,
  });
  const authenticationRecovery = $state({
    accessRequired: false,
    modelRequired: false,
    message: "",
  });

  async function detectAccessAuthenticationExpiry() {
    try {
      const response = await fetch("/api/health", {
        credentials: "include",
        cache: "no-store",
        redirect: "manual",
        headers: { Accept: "application/json" },
      });
      authenticationRecovery.accessRequired = responseRequiresAuthentication(response);
    } catch {}
  }

  function retryAfterModelAuthenticationFailure() {
    authenticationRecovery.modelRequired = false;
    if (wsState.conn === "live" && (wsState.status === "idle" || wsState.status === "done")) formEl?.requestSubmit();
  }

  async function refreshPendingDecision(sessionId: string | null) {
    const token = pendingDecisionGuard.next();
    pendingDecision = null;
    if (!sessionId) return;
    try {
      const response = await fetch(`/api/decisions/pending?sessionId=${encodeURIComponent(sessionId)}`, { credentials: "include" });
      if (!response.ok) return;
      const body = await response.json();
      if (!pendingDecisionGuard.isCurrent(token, sessionId, readTabSession())) return;
      pendingDecision = body?.result?.decision ?? null;
    } catch {}
  }

  const sessionGeneration = new SessionGenerationGuard();
  const sessionWorkIsCurrent = (expected: SessionGeneration) =>
    sessionGeneration.isCurrent(expected, readTabSession());

  function attachFreshVoiceChatSession(sessionId: string) {
    pendingSwitchSeq += 1;
    sessionGeneration.activate(sessionId);
    pendingSends.clear();
    syncQueuedMessages();
    onboardingHidden = true;
    resumingExistingSession = false;
    sessionResumeVisible = false;
    setConn("reconnecting");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = makeReconnectingSocket(chatSocketUrl(sessionId), sessionId);
    void refreshPendingDecision(sessionId);
  }

  async function bootstrap() {
    setConn("reconnecting");
    showOAuthCallbackToast();
    const sessionId = await sessionForBootstrap();
    pendingSwitchSeq += 1;
    sessionGeneration.activate(sessionId);
    pendingLoadPin = true;
    scrollFollower?.pin({ settleMs: 600 });
    pendingSends.clear();
    syncQueuedMessages();
    if (!sessionId) {
      setConn("live");
      return;
    }
    const early = knowsSessionEngine(sessionId) && !isPiSession(sessionId) ? null : fetchPiLive(sessionId);
    if (!knowsSessionEngine(sessionId)) {
      const view = await early;
      if (view) rememberSessionEngine(sessionId, view.engine === "think" ? "think" : "pi");
      else if ((await learnSessionEngine(sessionId)) === "missing") return showMissingSession(sessionId);
    }
    ws = makeReconnectingSocket(chatSocketUrl(sessionId), sessionId);
    if (showSavedSnapshot(sessionId)) {
      bootstrapPending = false;
      sessionResumeVisible = false;
      if (piTranscript && early) { setThreadSyncing(true); applyEarlySnapshot(sessionId, early); }
      else if (piTranscript) { setThreadSyncing(true); fetchLiveSnapshot(sessionId); }
    } else if (piTranscript && early) {
      applyEarlySnapshot(sessionId, early);
    }
    void refreshPendingDecision(sessionId);
  }

  // In-place conversation switch — no full page reload. Closes the current
  // socket, swaps the active session, and reconnects so the server replays
  // history via cf_agent_chat_messages. Avoids the re-download/re-parse jank.
  function switchToSession(id: string, knownTitle?: string) {
    if (!id || id === readTabSession()) return;
    const seq = ++pendingSwitchSeq;
    if (knowsSessionEngine(id)) switchToSessionKnownEngine(id, knownTitle);
    else {
      void learnSessionEngine(id).then((lookup) => {
        if (pendingSwitchSeq !== seq) return;
        if (lookup === "missing") showMissingSession(id);
        else switchToSessionKnownEngine(id, knownTitle);
      });
    }
  }

  function switchToSessionKnownEngine(id: string, knownTitle?: string) {
    if (!id || id === readTabSession()) return;
    pendingSwitchSeq += 1;
    if (deferredSwitchMetaTimer !== null) {
      clearTimeout(deferredSwitchMetaTimer);
      deferredSwitchMetaTimer = null;
    }
    if (deferredDraftTimer !== null) {
      clearTimeout(deferredDraftTimer);
      deferredDraftTimer = null;
    }
    void stopVoiceMode();
    sessionGeneration.activate(id);
    pendingSends.clear();
    pendingFirstReady = false;
    savingSnapshots = false;
    try { ws?.close(); } catch {}
    ws = null;
    activeRequestId = null;
    restoredActiveTurn = false;
    streamingMsgId = null;
    responseRecoveryPending = false;
    dispatchTurn({ type: "session-switch" });
    stopConfirmController.onTurnEnded();
    switchInFlight = true;
    lastRenderedSnapshot = null;
    pendingLoadPin = true;
    scrollFollower?.pin({ settleMs: 600 });
    const hasSaved = isPiSession(id) && savedSnapshots.has(id);
    if (!hasSaved) messages = [];
    thinkMessages = [];
    if (binding.followsTab) toastBus.pending = [];
    applyStatus("idle");
    onboardingHidden = true;
    resumingExistingSession = true;
    sessionResumeVisible = !hasSaved;
    forgetActiveTurn();
    writeTabSession(id);
    syncQueuedMessages();
    const cleanTitle = typeof knownTitle === "string" && knownTitle.trim() ? knownTitle.trim() : undefined;
    setActiveSession(id, cleanTitle);
    voiceActivation.clear();
    voiceClient = null;
    voiceReady = false;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    void proto;
    setConn("reconnecting");
    ws = makeReconnectingSocket(chatSocketUrl(id), id);
    if (showSavedSnapshot(id)) {
      sessionResumeVisible = false;
      switchInFlight = false;
      if (piTranscript) { setThreadSyncing(true); fetchLiveSnapshot(id); }
    } else {
      setThreadSyncing(false);
      messages = [];
      if (piTranscript) fetchLiveSnapshot(id);
    }
    const targetIsPi = isPiSession(id);
    deferredSwitchMetaTimer = setTimeout(() => {
      deferredSwitchMetaTimer = null;
      if (readTabSession() !== id) return;
      void refreshPendingDecision(id);
      if (!targetIsPi) {
        void refreshAgentSettings(id);
        void refreshRemoteTurn(id);
      }
      if (!cleanTitle) void refreshActiveSessionTitle(id);
    }, 150);
  }

  const START_FRESH_ONCE_KEY = "my-ax-start-fresh-once";

  async function refreshActiveSessionTitle(id: string) {
    const epoch = captureTitleEpoch();
    try {
      const shared = await fetchSessionsShared(50);
      let row = shared?.result?.sessions?.find((session) => session.id === id);
      if (!row) {
        const body = await fetch("/api/sessions?limit=100", { credentials: "include" }).then((response) => response.json());
        row = body?.result?.sessions?.find((session: any) => session.id === id);
      }
      if (row?.name && readTabSession() === id && isTitleEpochCurrent(epoch)) setActiveSession(id, String(row.name));
    } catch {}
  }

  async function latestServerSessionId(): Promise<string | null> {
    const body = await fetchSessionsShared(50);
    if (!body) {
      const lookup = () => fetch("/api/sessions?limit=1", { credentials: "include", cache: "no-store" });
      let response = await lookup();
      if ([500, 502, 503, 504].includes(response.status)) {
        await new Promise(resolve => setTimeout(resolve, 350));
        response = await lookup();
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const fallback = await response.json();
      const first = fallback?.result?.sessions?.[0];
      const id = first?.id;
      if (typeof id !== "string" || !id) return null;
      if (first.engine === "pi" || first.engine === "think") rememberSessionEngine(id, first.engine);
      return id;
    }
    const first = body?.result?.sessions?.[0];
    const id = first?.id;
    if (typeof id !== "string" || !id) return null;
    if (first.engine === "pi" || first.engine === "think") rememberSessionEngine(id, first.engine);
    return id;
  }

  async function sessionForBootstrap(): Promise<string | null> {
    if (!binding.followsTab) {
      const fixed = readTabSession();
      onboardingHidden = true;
      resumingExistingSession = true;
      sessionResumeVisible = true;
      bootstrapPending = false;
      return fixed;
    }
    const requested = readTabSession();
    const shouldResume = sessionStorage.getItem(RESUME_SESSION_ONCE_KEY) === "1";
    const isFirstSendSession = sessionStorage.getItem(FIRST_SEND_SESSION_ONCE_KEY) === "1";
    const startFresh = sessionStorage.getItem(START_FRESH_ONCE_KEY) === "1";
    sessionStorage.removeItem(RESUME_SESSION_ONCE_KEY);
    sessionStorage.removeItem(FIRST_SEND_SESSION_ONCE_KEY);
    sessionStorage.removeItem(START_FRESH_ONCE_KEY);
    const cached = readLastUsedSession();

    if (startFresh) {
      writeTabSession(null);
      setActiveSession(null);
      bootstrapPending = false;
      return null;
    }

    let resumeId = requested || (shouldResume ? cached : null);
    if (!resumeId) {
      let outcome: LookupOutcome;
      let wasOffline = false;
      try {
        const found = await latestServerSessionId();
        outcome = found ? { kind: "found", sessionId: found } : { kind: "empty" };
      } catch (error) {
        wasOffline = isOfflineFailure(error);
        outcome = classifyLookup(error);
      }
      const plan = planResume({ cached, outcome });
      if (plan.forgetCachedSession) writeTabSession(null);
      if (plan.toast) pushError(plan.toast, { alreadyReported: wasOffline });
      resumeId = plan.resumeId;
    }
    if (resumeId) {
      writeTabSession(resumeId);
      setActiveSession(resumeId);
      void refreshActiveSessionTitle(resumeId);
      onboardingHidden = true;
      resumingExistingSession = !isFirstSendSession;
      sessionResumeVisible = !isFirstSendSession;
      bootstrapPending = false;
      return resumeId;
    }
    writeTabSession(null);
    setActiveSession(null);
    bootstrapPending = false;
    return null;
  }

  async function createSession(): Promise<string> {
    const session = await createPiSessionOrFallback();
    const previousSessionId = readTabSession();
    if (previousSessionId && previousSessionId !== session.sessionId) void stopVoiceMode();
    writeTabSession(session.sessionId);
    setActiveSession(session.sessionId, session.name);
    window.dispatchEvent(new Event("my-ax:sessions-refresh"));
    return session.sessionId;
  }

  async function createPiSessionOrFallback(): Promise<{ sessionId: string; name?: string }> {
    try {
      const response = await fetch("/api/pi/chats", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "New chat" }),
      });
      const body = await response.json().catch(() => null);
      const chatId = body?.result?.chatId;
      if (response.ok && typeof chatId === "string") {
        rememberSessionEngine(chatId, "pi");
        return { sessionId: chatId, name: "New chat" };
      }
    } catch {}
    return postSessionWithRetry(fetch);
  }

  function makeReconnectingSocket(url: string, socketSessionId: string) {
    mirrorVisible = false;
    mirrored = null;
    const expectedGeneration = sessionGeneration.capture();
    let socketHandle: WebSocket | null = null;
    const isCurrent = () =>
      isSocketEventCurrent({
        socketSessionId,
        currentSessionId: currentSessionId(),
        generationCurrent: Boolean(expectedGeneration && sessionWorkIsCurrent(expectedGeneration)),
        isCurrentSocket: socketHandle !== null && ws === socketHandle,
      });
    socketHandle = createReconnectingSocket(url, {
      onOpen() {
        if (!isCurrent()) return;
        lastSocketActivityAt = Date.now();
        onOpen();
      },
      onClose(e) {
        if (!isCurrent()) return;
        onClose(e);
      },
      onError() {
        if (!isCurrent()) return;
        setConn("reconnecting");
      },
      onMessage(data) {
        if (!isCurrent()) return;
        lastSocketActivityAt = Date.now();
        onMessage(data);
      },
      onExhausted() {
        if (!isCurrent()) return;
        setConn("offline");
        void detectAccessAuthenticationExpiry();
      },
    }, undefined, { maxAttempts: 8 }) as unknown as WebSocket;
    return socketHandle;
  }

  function retryConnection() {
    setConn("reconnecting");
    (ws as any)?.resume?.();
  }

  function onOpen() {
    setConn("live");
    flushPendingSends();
    sendVisibility();
    if (!piTranscript) {
      restoreActiveTurn();
      void refreshRemoteTurn();
      requestActiveResponseRecovery();
    }
    const pendingFirst = binding.followsTab ? sessionStorage.getItem("my-ax-pending-first-message") : null;
    const pendingFirstAttachments = binding.followsTab ? sessionStorage.getItem("my-ax-pending-first-attachments") : null;
    const pendingFirstSession = binding.followsTab ? sessionStorage.getItem("my-ax-pending-first-session") : null;
    // Fail closed: only adopt a pending first-message that was typed for the
    // session now mounted. A payload bound to a different (or missing) session
    // is dropped so it cannot leak across conversations.
    const pendingBelongsHere = pendingFirstBelongsHere(pendingFirstSession, currentSessionId());
    if ((pendingFirst || pendingFirstAttachments) && !pendingBelongsHere) {
      sessionStorage.removeItem("my-ax-pending-first-message");
      sessionStorage.removeItem("my-ax-pending-first-attachments");
      sessionStorage.removeItem("my-ax-pending-first-session");
    } else if (pendingFirst || pendingFirstAttachments) {
      sessionStorage.removeItem("my-ax-pending-first-message");
      sessionStorage.removeItem("my-ax-pending-first-attachments");
      sessionStorage.removeItem("my-ax-pending-first-session");
      composerText = pendingFirst || "Describe the attached image.";
      if (pendingFirstAttachments) {
        try {
          pendingAttachments = JSON.parse(pendingFirstAttachments);
        } catch {}
      }
      // Hydration + WS-open race on a brand-new session. Let the reactive
      // composer effect below submit once BOTH the form binding and live WS
      // state are settled; timer retries here were inherently racy.
      pendingFirstReady = true;
    }
  }
  function onClose(_e: CloseEvent) {
    dispatchTurn({ type: "connection-close" });
    // A non-manual close always schedules a retry. Manual closes are retired
    // inside createReconnectingSocket and never reach this callback.
    setConn("reconnecting");
    // Do not discard an active request here. Think persists stream chunks and
    // can replay a response after reconnect, including a response that
    // completed while this tab was suspended in the background.
    responseRecoveryPending = false;
  }

  function requestActiveResponseRecovery(requestId = activeRequestId) {
    if (!requestId || !ws || (ws as any).readyState !== WebSocket.OPEN) return;
    if (activeRequestId && activeRequestId !== requestId) return;
    if (responseRecoveryPending) return;
    if (!activeRequestId) {
      activeRequestId = requestId;
      dispatchTurn({ type: "server-resumable", requestId });
      applyStatus("running");
    }
    responseRecoveryPending = true;
    window.setTimeout(() => {
      if (!responseRecoveryPending || activeRequestId !== requestId || !restoredActiveTurn) return;
      // No resume answer arrived. The saved request id is stale; show the
      // existing transcript instead of pinning the restored session under the
      // loading veil / running state.
      responseRecoveryPending = false;
      dispatchTurn({ type: "resume-timeout", requestId });
      activeRequestId = null;
      restoredActiveTurn = false;
      streamingMsgId = null;
      forgetActiveTurn();
      applyStatus("idle");
      if (!messages.length && thinkMessages.length) renderThinkHistory(thinkMessages);
      else void revealResumedHistoryAtBottom();
    }, 8000);
    // Resume replay begins at chunk zero. Remove the transient rendering of
    // this one response before replay so already-seen prefixes are not doubled.
    if (streamingMsgId) {
      messages = messages.filter((message) => message.id !== streamingMsgId);
      streamingMsgId = null;
    }
    dispatchTurn({ type: "resume-requested", requestId });
    (ws as any).send(JSON.stringify({ type: "cf_agent_stream_resume_ack", id: requestId }));
  }

  function onMessage(raw: string) {
    lastSocketActivityAt = Date.now();
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m?.type === "voice_snapshot") {
      if (acceptVoiceSnapshot(m, currentSessionId(), mirrored)) {
        mirrored = m;
        mirrorVisible = true;
        queueScrollToBottom();
        clearTimeout(expireMirror);
        expireMirror = setTimeout(() => { mirrorVisible = false; }, Math.min(30000, m.remainingMs ?? 30000));
      }
      return;
    }
    if (onPiFrame(m)) {
      return;
    } else if (m.type === "my_ax_pong") {
      return;
    } else if (m.type === "desk.board") {
      window.dispatchEvent(new CustomEvent("my-ax:desk-board", { detail: m.board }));
      return;
    } else if (m.type === "desk.app") {
      window.dispatchEvent(new CustomEvent("my-ax:desk-app", { detail: (m as { app?: unknown }).app }));
      return;
    } else if (m.type === "page_call") {
      // The page.* codemode connector: the server-side agent drives the live UI
      // over this same socket. Execute the curated verb and reply with a
      // page_result frame keyed by requestId. Never throws (handlePageCall
      // returns a typed error frame).
      void handlePageCall(m as PageCallFrame).then(({ frame, after }) => {
        try { (ws as any)?.send(JSON.stringify(frame)); } catch {}
        // Run any disruptive side-effect (e.g. session switch that tears down
        // this socket) only AFTER the result frame has been handed to the
        // socket, so the awaiting server DO always receives its reply first.
        if (after) { try { queueMicrotask(after); } catch { after(); } }
      });
      return;
    } else if (m.type === "cf_agent_stream_resuming") {
      // Server advertised a resumable in-flight stream on connection. An
      // already-open tab normally owns activeRequestId; a newly mounted view
      // may learn it here while restoring a conversation.
      requestActiveResponseRecovery(typeof m.id === "string" ? m.id : null);
      void loadHistoryBeneathLiveTurn(currentSessionId());
    } else if (m.type === "cf_agent_stream_resume_none") {
      responseRecoveryPending = false;
      if (activeRequestId) {
        dispatchTurn({ type: "resume-none", requestId: activeRequestId });
        finalizeStreaming();
        messages = messages.map((message) => ({
          ...message,
          parts: message.parts.map((part) =>
            part.kind === "tool" && part.tool.state === "pending"
              ? {
                  kind: "tool" as const,
                  tool: {
                    ...part.tool,
                    state: "error" as const,
                    result: "Connection lost while this tool was running.",
                    isError: true,
                  },
                }
              : part,
          ),
        }));
        activeRequestId = null;
        streamingMsgId = null;
        restoredActiveTurn = false;
        forgetActiveTurn();
        applyStatus("idle");
        pushError("Response interrupted and could not be resumed after reconnect. Please retry.");
      }
    } else if (m.type === "my_ax_turn_stuck" || m.type === "my_ax_turn_aborted") {
      responseRecoveryPending = false;
      if (activeRequestId) dispatchTurn({ type: "resume-none", requestId: activeRequestId });
      finalizeStreaming();
      activeRequestId = null;
      streamingMsgId = null;
      restoredActiveTurn = false;
      forgetActiveTurn();
      applyStatus("idle");
      if (m.type === "my_ax_turn_stuck") pushError(String(m.message ?? "This turn stopped making progress."));
    } else if (m.type === "my_ax_connector_reauth") {
      connectorBanner.state = "upstream-auth";
      connectorBanner.server = m.server;
      connectorBanner.visible = true;
      (window as any).__refreshConnectors?.();
    } else if (m.type === "my_ax_model_auth_required") {
      if (typeof m.fallbackModel === "string" && m.fallbackModel) setModel(m.fallbackModel, "Kimi K2.7 Code", true);
      authenticationRecovery.modelRequired = true;
      authenticationRecovery.message = typeof m.message === "string" ? m.message : "Model access expired. Retry with the fallback model.";
      const lastUserMessage = [...messages].reverse().find((message) => message.role === "user");
      if (!composerText.trim() && typeof lastUserMessage?.content === "string") composerText = lastUserMessage.content;
    } else if (m.type === "cf_agent_chat_messages") {
      dispatchTurn({ type: "history-loaded" });
      if (activeRequestId && !restoredActiveTurn) {
        thinkMessages = m.messages || thinkMessages;
      } else {
        // A restored activeRequestId is only a recovery hint. Existing-session
        // resume must still render its durable history immediately; otherwise a
        // stale local active-turn marker can leave the conversation stuck behind
        // the spinner even though the socket is connected.
        renderThinkHistory(m.messages || []);
      }
    } else if (m.type === "cf_agent_use_chat_response" && m.id !== activeRequestId && !activeRequestId) {
      // A turn started by another live client (another device, tab, voice, or
      // automation) belongs to this session too. Adopt the server request id
      // before consuming its first chunk so every subscriber uses the same
      // authoritative stream identity and can resume it after reconnect.
      if (typeof m.id === "string" && m.id) {
        activeRequestId = m.id;
        restoredActiveTurn = false;
        rememberActiveTurn(m.id, "remote-client");
        dispatchTurn({ type: "adopt", requestId: m.id });
        applyStatus("running");
      }
      if (m.error) {
        dispatchTurn({ type: "frame", frame: { requestId: typeof m.id === "string" ? m.id : null, error: m.body || "Voice turn failed" } });
        pushError(m.body || "Agent request failed", { alreadyReported: true });
        activeRequestId = null;
        streamingMsgId = null;
        forgetActiveTurn();
        applyStatus("idle");
      } else if (m.done) {
        dispatchTurn({ type: "frame", frame: { requestId: typeof m.id === "string" ? m.id : null, done: true } });
        finalizeStreaming();
        activeRequestId = null;
        streamingMsgId = null;
        forgetActiveTurn();
        applyStatus("idle");
        (window as any).__refreshConnectors?.();
      } else if (m.body) {
        applyStatus("running");
        try { handleThinkChunk(JSON.parse(m.body)); } catch {}
      } else {
        applyStatus("running");
      }
    } else if (m.type === "cf_agent_use_chat_response" && m.id !== activeRequestId) {
      if (m.error) {
        dispatchTurn({ type: "frame", frame: { requestId: typeof m.id === "string" ? m.id : null, error: m.body || "Agent request failed" } });
        finalizeStreaming();
        pushError(m.body || "Agent request failed", { alreadyReported: true });
        responseRecoveryPending = false;
        activeRequestId = null;
        streamingMsgId = null;
        restoredActiveTurn = false;
        forgetActiveTurn();
        applyStatus("idle");
      } else if (m.done) {
        finalizeStreaming();
        if (!activeRequestId) streamingMsgId = null;
        applyStatus(activeRequestId ? "running" : "idle");
        (window as any).__refreshConnectors?.();
      } else {
        applyStatus("running");
        if (m.body) { try { handleThinkChunk(JSON.parse(m.body)); } catch {} }
      }
    } else if (m.type === "cf_agent_use_chat_response" && m.id === activeRequestId) {
      if (m.error) {
        dispatchTurn({ type: "frame", frame: { requestId: typeof m.id === "string" ? m.id : null, error: m.body || "Agent request failed" } });
        finalizeStreaming();
        pushError(m.body || "Agent request failed", { alreadyReported: true });
        responseRecoveryPending = false;
        activeRequestId = null;
        streamingMsgId = null;
        restoredActiveTurn = false;
        forgetActiveTurn();
        applyStatus("idle");
        window.dispatchEvent(new Event("my-ax:sessions-refresh"));
      } else if (m.done) {
        dispatchTurn({ type: "frame", frame: { requestId: typeof m.id === "string" ? m.id : null, done: true } });
        finalizeStreaming();
        // Don't silently leave an empty "Agent" card. Think can complete a
        // tool-only / interrupted turn without text; surface that as an
        // explicit recoverable error instead of looking like the agent died.
        // Inspect the latest assistant message, not just the captured
        // streamingMsgId (text and tool/artifact output can land in different
        // messages, which falsely tripped the "no visible response" error).
        const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
        const hasVisibleOutput = assistantTurnHasVisibleOutput(lastAssistant);
        if (shouldReportInvisibleCompletion(hasVisibleOutput)) pushError("Agent completed without a visible response. Please retry.", { stack: new Error("no-visible-response").stack });
        responseRecoveryPending = false;
        activeRequestId = null;
        streamingMsgId = null;
        restoredActiveTurn = false;
        forgetActiveTurn();
        applyStatus("idle");
        (window as any).__refreshConnectors?.();
      } else if (m.body) {
        try {
          handleThinkChunk(JSON.parse(m.body));
        } catch {}
      } else if (m.replayComplete) {
        // Stored prefix has been rebuilt; any subsequent chunks are live.
        dispatchTurn({ type: "frame", frame: { requestId: typeof m.id === "string" ? m.id : null, replayComplete: true } });
        responseRecoveryPending = false;
        applyStatus("running");
      }
    }
  }

  async function loadNewestEntries(expected: SessionGeneration, limit = 100): Promise<
    { outcome: "stale" } | { outcome: "current"; entries: any[]; olderCursor: string | null; hasOlder: boolean }
  > {
    if (!sessionWorkIsCurrent(expected)) return { outcome: "stale" };
    const res = await fetch(`/api/sessions/${encodeURIComponent(expected.sessionId)}/entries?order=desc&limit=${limit}`, { credentials: "include" });
    if (!res.ok || !sessionWorkIsCurrent(expected)) return { outcome: "stale" };
    const body = await res.json();
    if (!sessionWorkIsCurrent(expected)) return { outcome: "stale" };
    const r = body?.result ?? {};
    return { outcome: "current", entries: r.entries ?? [], olderCursor: r.olderCursor ?? null, hasOlder: !!r.hasOlder };
  }

  let thinkMessageTimes: Record<string, number> = {};
  let thinkMessageTimesFor = "";
  async function loadThinkMessageTimes(sessionId: string) {
    if (thinkMessageTimesFor === sessionId) return;
    thinkMessageTimesFor = sessionId;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/message-times`, { credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok || readTabSession() !== sessionId) return;
      thinkMessageTimes = body?.result?.times ?? {};
      messages = annotateTurnDurations(messages.map((message) => {
        const savedAt = thinkMessageTimes[String(message.sourceId ?? message.id)];
        return savedAt !== undefined && (message.timestamp === undefined || message.timestampInterpolated) ? { ...message, timestamp: savedAt, timestampInterpolated: false } : message;
      }));
    } catch {
      thinkMessageTimesFor = "";
    }
  }

  function earlierTurnsOnly(historyMessages: any[]): any[] {
    const lastUser = historyMessages.map((message) => message?.role).lastIndexOf("user");
    return lastUser < 0 ? [] : historyMessages.slice(0, lastUser + 1);
  }

  async function loadHistoryBeneathLiveTurn(sessionId: string) {
    if (piTranscript || messages.some((message) => message.role === "user")) return;
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/transcript`, { credentials: "include" });
      const body = await response.json().catch(() => null);
      if (!response.ok || readTabSession() !== sessionId || !Array.isArray(body?.result?.messages)) return;
      renderThinkHistory(earlierTurnsOnly(body.result.messages), { beneathLiveTurn: true });
    } catch {}
  }

  function renderThinkHistory(historyMessages: any[], options: { beneathLiveTurn?: boolean } = {}) {
    if (piTranscript) return;
    if (activeRequestId && !options.beneathLiveTurn) return;
    const isLoadPin = pendingLoadPin || bootstrapPending || resumingExistingSession || sessionResumeVisible;
    thinkMessages = historyMessages || [];
    const ownerHistory = ownerVisibleTranscript(thinkMessages);
    const existingTimestamps = new Map(messages.map((message) => [message.id, message.timestamp]));
    const thinkViews: MessageView[] = [];
    const { values: thinkTimestamps, interpolated: thinkTimestampInterpolated } = fillChronologicalTimestampsWithFlags(
      ownerHistory.map((message: any) => {
        const rawId = typeof message.id === "string" && message.id ? message.id : "";
        return toMillis(message.createdAt) ?? thinkMessageTimes[rawId] ?? existingTimestamps.get(rawId);
      }),
    );
    if (thinkMessages.length > 0) onboardingHidden = true;
    resumingExistingSession = false;
    const seenViewIds = new Map<string, number>();
    for (const [messageIndex, message] of ownerHistory.entries()) {
      const text = (message.parts || [])
        .filter((p: any) => p.type === "text")
        .map((p: any) => p.text || "")
        .join("");
      const reasoning = (message.parts || [])
        .filter((p: any) => p.type === "reasoning")
        .map((p: any) => p.text || "")
        .join("");
      const attachments = (message.parts || [])
        .filter((p: any) => p.type === "data-attachment")
        .map((p: any) => p.data)
        .filter(Boolean);
      // Walk parts in source order, preserving the chronological
      // interleaving of text and tool calls.
      const orderedParts: Part[] = [];
      for (const part of message.parts || []) {
        if (part.type === "text" && part.text) {
          orderedParts.push({ kind: "text", text: part.text, rendered: message.role === "assistant" ? renderMarkdown(part.text) : undefined });
        } else if (part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
          orderedParts.push({ kind: "thinking", text: part.text });
        } else if (part.type?.startsWith("tool-") && part.toolCallId) {
          const isErr = part.state === "output-error" || part.state === "output-denied";
          const done = part.state === "output-available";
          // CRITICAL: a tool part loaded from HISTORY can never be live-running.
          // If it has no output and isn't an explicit error, it's an
          // incomplete/abandoned call from a past turn (interrupted, timed out,
          // never resolved). Render it as a terminal "error" — NOT "pending",
          // which would start the elapsed ticker and show RUNNING forever.
          const incomplete = !done && !isErr;
          orderedParts.push({
            kind: "tool",
            tool: {
              id: part.toolCallId,
              name: part.toolName || part.type.slice(5),
              arguments: part.input || {},
              state: done ? "done" : "error",
              startedAt: Date.now(),
              elapsedText: "",
              result: part.output ?? part.errorText ?? (incomplete ? "Incomplete tool call from an earlier turn (no result was recorded — it was interrupted, timed out, or never returned)." : ""),
              isError: isErr || incomplete,
            },
          });
        }
      }
      const rawId = typeof message.id === "string" && message.id ? message.id : `history-${messages.length}`;
      const occurrence = seenViewIds.get(rawId) ?? 0;
      seenViewIds.set(rawId, occurrence + 1);
      const m: MessageView = {
        // Think history should provide stable unique ids, but a duplicated id
        // must not crash the entire Svelte chat mount during recovery.
        id: occurrence === 0 ? rawId : `${rawId}-replay-${occurrence}`,
        sourceId: rawId,
        role: message.role,
        content: text,
        parts: orderedParts,
        reasoning: reasoning || undefined,
        attachments,
        timestamp: thinkTimestamps[messageIndex],
        timestampInterpolated: thinkTimestampInterpolated[messageIndex],
        ...messagePhase("settled"),
        sessionId: currentSessionId(),
      };
      thinkViews.push(m);
    }
    // #4 preserve scroll: capture whether the user was pinned at the bottom AND the
    // pre-merge geometry BEFORE mutating `messages`, so the Think replay reconcile
    // never yanks the viewport. If they were at the bottom we settle at the bottom;
    // if they had scrolled up, we hold their position across any height change.
    const wasPinned = isLoadPin || isLogPinned();
    const prevTop = logEl?.scrollTop ?? 0;
    const prevHeight = logEl?.scrollHeight ?? 0;
    const sessionId = currentSessionId();
    const historyIds = new Set(thinkViews.map((view) => view.id));
    const liveViews = options.beneathLiveTurn ? messages.filter((message) => !historyIds.has(message.id)) : [];
    messages = annotateTurnDurations(boundToSession([...thinkViews, ...liveViews], sessionId));
    if (thinkViews.some((view) => view.timestamp === undefined)) void loadThinkMessageTimes(sessionId);
    if (wasPinned) {
      if (thinkViews.length > 0) pendingLoadPin = false;
      void revealResumedHistoryAtBottom();
    } else {
      void tick().then(() => {
        if (!logEl) return;
        const nextTop = prevTop + (logEl.scrollHeight - prevHeight);
        if (scrollFollower) {
          scrollFollower.adjustScrollTop(nextTop);
        } else {
          logEl.scrollTop = nextTop;
        }
      });
    }
  }

  function handleThinkChunk(chunk: any) {
    if (typeof chunk?.type === "string") {
      dispatchTurn({ type: "frame", frame: { requestId: activeRequestId, chunkType: chunk.type } });
    }
    const serverMessageId = chunkMessageId(chunk);
    if (serverMessageId) {
      streamingMsgId = serverMessageId;
    } else if (
      !streamingMsgId &&
      ["text-start", "text-delta", "reasoning-start", "reasoning-delta", "tool-input-start", "tool-input-available"].includes(chunk.type)
    ) {
      streamingMsgId = `a-${activeRequestId || Date.now()}`;
    }
    const id = streamingMsgId;
    if (!id) return;
    if (chunk.type === "text-delta") {
      appendDelta(id, chunk.delta || "");
      applyStatus("running");
    } else if (chunk.type === "reasoning-delta") {
      appendReasoningDelta(id, chunk.delta || "");
    } else if (chunk.type === "tool-input-available") {
      appendToolCall(id, { id: chunk.toolCallId, name: chunk.toolName, arguments: chunk.input || {} });
    } else if (chunk.type === "tool-output-available" || chunk.type === "tool-output-error") {
      attachToolResult(id, {
        toolCallId: chunk.toolCallId,
        content: chunk.output ?? chunk.errorText ?? "",
        isError: chunk.type === "tool-output-error",
      });
      // Tool output can create or resolve owner attention (notably ask_user).
      // Reconcile from the durable decision index immediately instead of
      // waiting for a reload/session switch or trusting tool payload shape.
      void refreshPendingDecision(readTabSession());
    } else if (chunk.type === "finish") {
      finalizeStreaming();
    }
  }

  // ── Composer ──────────────────────────────────────────────────────
  let formEl = $state<HTMLFormElement | undefined>(undefined);
  let composerEl = $state<HTMLDivElement | undefined>(undefined);

  function sendFromOutside(text: string) {
    composerText = text;
    void tick().then(() => formEl?.requestSubmit());
  }

  $effect(() => {
    if (!onSender) return;
    onSender(sendFromOutside);
    return () => onSender(null);
  });

  $effect(() => {
    if (!binding.followsTab) return;
    const onVoiceAsk = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (typeof text === "string" && text.trim()) sendFromOutside(text);
    };
    const onVoiceStop = () => cancelAgent();
    window.addEventListener("my-ax:voice-ask", onVoiceAsk);
    window.addEventListener("my-ax:voice-stop", onVoiceStop);
    return () => {
      window.removeEventListener("my-ax:voice-ask", onVoiceAsk);
      window.removeEventListener("my-ax:voice-stop", onVoiceStop);
    };
  });

  $effect(() => {
    if (!composerEl || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    let prevHeight = composerEl.getBoundingClientRect().height;
    if (binding.followsTab) {
      root.style.setProperty("--page-composer-height", `${prevHeight}px`);
    }
    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const nextHeight = composerEl?.getBoundingClientRect().height ?? 0;
        const delta = nextHeight - prevHeight;
        if (Math.abs(delta) < 0.5) return;
        prevHeight = nextHeight;
        if (binding.followsTab) {
          root.style.setProperty("--page-composer-height", `${nextHeight}px`);
        }
        if (logEl && scrollFollower) {
          scrollFollower.adjustScrollTop(logEl.scrollTop + delta, { onlyWhenFollowing: true });
        }
      });
    });
    observer.observe(composerEl);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  });
  let slashMenu = $state<{ handleKey: (event: KeyboardEvent) => boolean; invalidate: () => void } | undefined>(undefined);

  async function applySlashReplacement(replacement: Replacement) {
    composerText = replacement.text;
    await tick();
    inputEl?.focus();
    inputEl?.setSelectionRange(replacement.caret, replacement.caret);
    autoGrow();
  }

  function sendComposedText(text: string) {
    composerText = text;
    void tick().then(() => formEl?.requestSubmit());
  }

  async function composerFetchJson(path: string, init?: RequestInit) {
    const response = await fetch(path, { credentials: "include", ...init });
    return response.json().catch(() => ({ ok: false, error: { message: `HTTP ${response.status}` } }));
  }

  async function runSlashCommand(command: Command) {
    composerText = "";
    await runCommand(command, {}, "", {
      sessionId: () => readTabSession() || null,
      send: sendComposedText,
      toast: (text, kind) => (kind === "error" ? pushError(text) : window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text, kind: "info" } }))),
      fetchJson: composerFetchJson,
    });
  }

  async function expandComposerText(raw: string): Promise<{ text: string; files: string[] } | null> {
    MENTION_PATTERN.lastIndex = 0;
    const hasMention = MENTION_PATTERN.test(raw);
    MENTION_PATTERN.lastIndex = 0;
    const slash = parseSlashInput(raw);
    if (!hasMention && !slash) return { text: raw, files: [] };
    if (slash && slash.trigger === "aura") {
      const arg = (slash.rest ?? "").trim().toLowerCase();
      if (!arg || arg === "auto") { writeAuraSettings({ mode: "auto" }); return null; }
      if (arg === "off" || arg === "static") { writeAuraSettings({ mode: "off" }); return null; }
      writeAuraSettings({ mode: "pin", pinnedMood: arg as AuraSettings["pinnedMood"] });
      return null;
    }
    if (slash && (slash.trigger === "rewind" || slash.trigger === "undo")) {
      const target = [...messages].reverse().find((m) => !m.pending && !m.streaming);
      if (!target) { pushError("Nothing to rewind yet."); return null; }
      void forkFromMessage(target);
      return null;
    }
    if (slash && slash.trigger === "diff") {
      const otherId = (slash.rest ?? "").trim();
      const sessionId = readTabSession();
      if (!sessionId || !otherId) { pushError("Usage: /diff <other-session-id>"); return null; }
      const res = await composerFetchJson(`/api/sessions/${encodeURIComponent(sessionId)}/diff?other=${encodeURIComponent(otherId)}`).catch(() => null);
      if (!res?.ok || !res.result?.diff) { pushError(res?.error?.message || "Diff failed"); return null; }
      const d = res.result.diff as { added: string[]; removed: string[]; modified: Array<{ path: string; deltaLines: number }>; unchanged: number };
      const summary = `Branch diff vs ${res.result.right?.name ?? otherId}: +${d.added.length} added, -${d.removed.length} removed, ~${d.modified.length} modified, ${d.unchanged} unchanged`;
      window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text: summary, kind: "info" } }));
      return null;
    }
    const body = await composerFetchJson("/api/commands/expand", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: raw, sessionId: readTabSession() || null }) }).catch(() => null);
    if (!body?.ok) return { text: raw, files: [] };
    const result = body.result as { text: string; files: string[]; skill: { name: string } | null; unresolved: unknown[] };
    if (slash && !result.skill) {
      const commands = await composerFetchJson(`/api/commands?connectors=0&q=${encodeURIComponent(slash.trigger)}`).catch(() => null);
      const match = (commands?.result?.commands as Command[] | undefined)?.find((command) => command.trigger === slash.trigger && command.kind !== "skill");
      if (match) {
        composerText = "";
        await runCommand(match, slash.args, slash.rest, { sessionId: () => readTabSession() || null, send: sendComposedText, toast: (text, kind) => (kind === "error" ? pushError(text) : window.dispatchEvent(new CustomEvent("my-ax:toast", { detail: { text, kind: "info" } }))), fetchJson: composerFetchJson });
        return null;
      }
    }
    return { text: result.text, files: result.files };
  }

  function onCommandEvent(event: Event) {
    const detail = (event as CustomEvent<CommandEventDetail>).detail;
    if (detail.name === "voice") toggleVoiceMode();
    else if (detail.name === "model") window.dispatchEvent(new CustomEvent("my-ax:settings-open", { detail: { section: "model" } }));
    else if (detail.name === "fork") {
      const latest = [...messages].reverse().find((message) => !message.pending && !message.streaming);
      if (latest) void forkFromMessage(latest);
      else pushError("There is nothing to fork yet");
    }
  }

  $effect(() => {
    if (!binding.followsTab) return;
    window.addEventListener(COMMAND_EVENT, onCommandEvent);
    return () => window.removeEventListener(COMMAND_EVENT, onCommandEvent);
  });
  let pendingFirstReady = $state(false);

  let autoGrowRaf: number | null = null;
  function measureAndApplyAutoGrow() {
    if (!inputEl) return;
    const sizingText = effectiveComposerSizingText(composerText, composerPromptPlaceholder);
    if (!composerWrapped && !sizingText.includes("\n")) {
      const w = inputEl.clientWidth;
      if (w > 40) composerSingleLineWidthPx = w;
    }
    const m = composerSizer.measure(inputEl, sizingText, composerSingleLineWidthPx);
    const nextWrapped = shouldStayMultiline({
      text: sizingText,
      currentlyMultiline: composerWrapped,
      scrollHeight: m.contentHeight,
      singleLineHeight: m.metrics.singleLineHeight,
      measuredTextWidthPx: m.textWidthPx,
      singleLineSlotWidthPx: composerSingleLineWidthPx,
    });
    if (nextWrapped !== composerWrapped) {
      composerWrapped = nextWrapped;
      void tick().then(() => {
        if (!inputEl) return;
        const latestSizing = effectiveComposerSizingText(composerText, composerPromptPlaceholder);
        applyComposerHeight(inputEl, composerSizer.measure(inputEl, latestSizing, composerSingleLineWidthPx).height);
      });
      return;
    }
    applyComposerHeight(inputEl, m.height);
  }
  function autoGrow() {
    if (!inputEl || autoGrowRaf !== null) return;
    autoGrowRaf = requestAnimationFrame(() => {
      autoGrowRaf = null;
      measureAndApplyAutoGrow();
    });
  }
  onDestroy(() => {
    if (autoGrowRaf !== null) {
      cancelAnimationFrame(autoGrowRaf);
      autoGrowRaf = null;
    }
  });
  $effect(() => {
    void composerPromptPlaceholder;
    if (inputEl) autoGrow();
  });
  $effect(() => {
    const el = inputEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    const form = el.closest(".grok-composer");
    if (!form) return;
    let lastFormWidth = form.clientWidth;
    const ro = new ResizeObserver(() => {
      const nextWidth = form.clientWidth;
      if (Math.abs(nextWidth - lastFormWidth) < 4) return;
      lastFormWidth = nextWidth;
      if (composerWrapped) {
        const estimatedSlot = nextWidth - 112;
        if (estimatedSlot > 40) composerSingleLineWidthPx = estimatedSlot;
      }
      autoGrow();
    });
    ro.observe(form);
    return () => ro.disconnect();
  });
  function acceptMobileReply() {
    if (!replyGuess || composerText) return;
    composerText = replyGuess;
    inputEl?.focus();
    void tick().then(() => {
      autoGrow();
      inputEl?.setSelectionRange(composerText.length, composerText.length);
    });
  }
  function onInputInput() {
    autoGrow();
  }
  function onInputKeydown(e: KeyboardEvent) {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "v") {
      forceInlinePasteUntil = Date.now() + 500;
    }
    if (slashMenu?.handleKey(e)) return;
    const action = replyAction(e, replyGuess);
    if (action) {
      e.preventDefault();
      if (action === "accept") {
        composerText = replyGuess;
        void tick().then(() => {
          autoGrow();
          inputEl?.setSelectionRange(composerText.length, composerText.length);
        });
      }
      if (action === "dismiss") dismissSuggestion();
      return;
    }
    if (shouldRecallQueue({ key: e.key, composerText, queued: queuedMessages.length, modifier: e.shiftKey || e.altKey || e.metaKey || e.ctrlKey })) {
      e.preventDefault();
      void recallQueueForEditing();
      return;
    }
    if (!e.isComposing && shouldRecallLastMessage({ key: e.key, composerText, queued: queuedMessages.length, modifier: e.shiftKey || e.altKey || e.metaKey || e.ctrlKey })) {
      const last = messages.findLast((message) => message.role === "user" && message.content.trim() && !isScheduledJobRunMessage(message.content));
      if (last) {
        e.preventDefault();
        editUserMessage(last);
        return;
      }
    }
    if (e.key === "Escape") {
      if (composerOwnsEscape(e) && turnIsCancellable()) {
        e.preventDefault();
        e.stopPropagation();
        requestStopTurn();
      }
      return;
    }
    const decision = decideComposerKey({
      key: e.key,
      shiftKey: e.shiftKey,
      isComposing: e.isComposing || (e as any).keyCode === 229,
      isMobile: isMobileComposer(),
    });
    // "newline" / "ignore": let the textarea insert the newline or handle the
    // key normally. On mobile, plain Enter is "newline" — it must NOT send;
    // sending is the explicit Send button only.
    if (decision !== "send") return;
    e.preventDefault();
    if (agentIsBusy()) {
      queueComposer();
      return;
    }
    formEl?.requestSubmit();
  }
  async function onInputPaste(e: ClipboardEvent) {
    const pasted = Array.from(e.clipboardData?.files ?? []);
    if (pasted.length) {
      e.preventDefault();
      await attachDroppedFiles(pasted);
      return;
    }
    const plain = e.clipboardData?.getData("text/plain") ?? "";
    if (plain && Date.now() > forceInlinePasteUntil && isLargePasteText(plain)) {
      e.preventDefault();
      const bytes = new TextEncoder().encode(plain).byteLength;
      const num = pendingLargePastes.length + 1;
      pendingLargePastes = [
        ...pendingLargePastes,
        { id: `paste-${Date.now()}-${num}`, name: `pasted-text-${num}.txt`, bytes, text: plain },
      ];
    }
  }
  function removeLargePaste(id: string) {
    pendingLargePastes = pendingLargePastes.filter((p) => p.id !== id);
  }
  function inlineLargePaste(id: string) {
    const found = pendingLargePastes.find((p) => p.id === id);
    if (!found) return;
    pendingLargePastes = pendingLargePastes.filter((p) => p.id !== id);
    composerText = composerText ? `${composerText}\n${found.text}` : found.text;
    void tick().then(() => {
      autoGrow();
      inputEl?.focus();
    });
  }
  async function uploadImage(file: File) {
    const formData = new FormData();
    formData.set("file", file);
    formData.set("sessionId", readTabSession() || "draft");
    const response = await fetch("/api/uploads", {
      method: "POST",
      credentials: "include",
      body: formData,
    });
    const body = await response.json();
    if (!response.ok) {
      pushError(body?.error?.message || "Image upload failed");
      return;
    }
    return body.result;
  }
  async function addImageFile(file:File){
    const session=readTabSession();
    try {
      const original=await uploadImage(file);
      if(!original || session!==readTabSession())return;
      const copy=await visionCopy(file).catch(()=>file);
      if (session!==readTabSession()) return;
      const vision=copy===file?original:await uploadImage(copy);
      if(!vision || session!==readTabSession())return;
      pendingAttachments=[...pendingAttachments,{...original,visionKey:vision.key,visionBytes:vision.bytes}];
    } catch {pushError('Image upload failed. Please reattach the image.');}
  }
  const WORKSPACE_UPLOAD_TIMEOUT_MS = 90_000;
  async function addWorkspaceFile(file: File) {
    const sessionId = readTabSession();
    if (!sessionId || !ws) {
      pushError(`Send a first message, then drop ${file.name || "the file"} again`);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), WORKSPACE_UPLOAD_TIMEOUT_MS);
    try {
      const formData = new FormData();
      formData.set("file", file);
      const response = await fetch(`/api/workspaces/${encodeURIComponent(sessionId)}/attachments`, {
        method: "POST",
        credentials: "include",
        body: formData,
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (sessionId !== readTabSession()) return;
      if (!response.ok || !body?.ok) {
        pushError(body?.error?.message || `Could not attach ${file.name || "file"}`);
        return;
      }
      pendingFiles = [...pendingFiles, { path: body.result.path, name: file.name || body.result.path }];
    } catch (error) {
      if (sessionId !== readTabSession()) return;
      const timedOut = error instanceof DOMException && error.name === "AbortError";
      pushError(timedOut ? `Timed out uploading ${file.name || "file"}. Try again.` : `Could not upload ${file.name || "file"}. Please try again.`);
    } finally {
      window.clearTimeout(timer);
    }
  }
  async function attachDroppedFiles(dropped: File[]) {
    const plan = planDroppedFiles(dropped);
    if (pendingAttachments.length+plan.images.length>32) {
      pushError('Select up to 32 images per message. Nothing from this batch was uploaded.');
      return;
    }
    if (plan.files.some(file=>file.type.startsWith('image/'))) {
      pushError('Images must be PNG, JPEG, WebP or GIF up to 10 MB each. Nothing from this batch was uploaded.');
      return;
    }
    for (const { reason } of plan.rejected) pushError(reason);
    uploadingCount += plan.images.length + plan.files.length;
    try {
      await Promise.all([
        (async () => {
          const session=readTabSession();
          for (const file of plan.images) {
            try {
              if (session===readTabSession()) await addImageFile(file);
            } finally {
              uploadingCount = Math.max(0, uploadingCount - 1);
            }
          }
        })(),
        ...plan.files.map((file) => addWorkspaceFile(file).finally(() => { uploadingCount = Math.max(0, uploadingCount - 1); })),
      ]);
    } finally {
      if (!isMobileComposer()) inputEl?.focus();
    }
  }
  function onFileDragEnter(e: DragEvent) {
    if (!isFileDrag(e.dataTransfer?.types) || voiceEnabled) return;
    e.preventDefault();
    fileDragDepth += 1;
  }
  function onFileDragOver(e: DragEvent) {
    if (!isFileDrag(e.dataTransfer?.types) || voiceEnabled) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  }
  function onFileDragLeave(e: DragEvent) {
    if (!isFileDrag(e.dataTransfer?.types)) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
  }
  function onFileDrop(e: DragEvent) {
    if (!isFileDrag(e.dataTransfer?.types)) return;
    e.preventDefault();
    fileDragDepth = 0;
    if (voiceEnabled) return;
    void attachDroppedFiles(Array.from(e.dataTransfer?.files ?? []));
  }
  function removePendingFile(idx: number) {
    pendingFiles = pendingFiles.filter((_, i) => i !== idx);
  }
  function removeAttachment(idx: number) {
    pendingAttachments = pendingAttachments.filter((_, i) => i !== idx);
  }
  function openImageFile() {
    imageFileEl?.click();
  }

  // Consolidated composer "+" menu: Add File / Camera.
  let plusMenuOpen = $state(false);
  function togglePlusMenu() { plusMenuOpen = !plusMenuOpen; }
  function closePlusMenu() { plusMenuOpen = false; }
  function plusAddFile() { closePlusMenu(); openImageFile(); }
  function plusCamera() { closePlusMenu(); void toggleCamera(); }

  // ── Webcam vision (#10): capture a still and attach it so the agent can see ──
  let cameraOn = $state(false);
  let cameraEl = $state<HTMLVideoElement | undefined>(undefined);
  let cameraStream: MediaStream | null = null;
  async function toggleCamera() {
    if (cameraOn) { stopCamera(); return; }
    try {
      // Explicit user-gesture camera open (privacy): never automatic.
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
      cameraOn = true;
      await tick();
      if (cameraEl) { cameraEl.srcObject = cameraStream; await cameraEl.play().catch(() => {}); }
    } catch (error) {
      stopCamera();
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        const attach = await confirmDialog({title:"Camera access was denied",body:"Allow camera access in site and device settings, then try again. You can also attach an existing photo.",confirmLabel:"Choose file"});
        if (attach) imageFileEl?.click();
        return;
      }
      pushError(`Camera access is required to share your webcam: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  function stopCamera() {
    cameraStream?.getTracks().forEach((t) => t.stop());
    cameraStream = null;
    if (cameraEl) cameraEl.srcObject = null;
    cameraOn = false;
  }
  // Draw the current frame to an offscreen canvas and attach it as a JPEG via
  // the same owner-scoped upload path as any image, so it becomes a removable
  // pending attachment the owner sees before sending.
  async function captureFrame() {
    if (!cameraOn || !cameraEl) return;
    const dims = frameDimensions(cameraEl.videoWidth, cameraEl.videoHeight);
    if (!dims) { pushError("Camera is still warming up — try again in a moment."); return; }
    const cfg = captureConfig();
    const canvas = document.createElement("canvas");
    canvas.width = dims.width; canvas.height = dims.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(cameraEl, 0, 0, dims.width, dims.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, cfg.mimeType, cfg.quality));
    if (!blob) { pushError("Could not capture a webcam frame."); return; }
    await addImageFile(new File([blob], frameFilename(), { type: cfg.mimeType }));
  }
  async function onImageInputChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const files = input.files;
    if (!files || files.length === 0) return;
    const selected = Array.from(files);
    input.value = "";
    await attachDroppedFiles(selected);
  }

  function makeClientMsgId() {
    return "u-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now().toString(36);
  }

  const pendingSends = createPendingSendQueue<{ text: string; sessionId: string }>({
    schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
    cancel: (handle) => window.clearTimeout(handle as number),
  });

  function queueSendUntilOpen(text: string) {
    if (pendingSends.size() > 0) return;
    pushError(RECONNECTING_SEND_ERROR, { alreadyReported: true });
    pendingSends.enqueue(makeClientMsgId(), { text, sessionId: currentSessionId() }, () => undefined);
  }

  function flushPendingSends() {
    pendingSends.flush(({ text, sessionId }) => {
      if (sessionId !== currentSessionId()) return;
      if (composerText !== text) return;
      queueMicrotask(() => formEl?.requestSubmit());
    });
  }

  let submitting = false;
  async function onSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    if (shouldSendToRoot(binding.followsTab, composerRoute)) {
      const text = composerText;
      if (!text.trim()) return;
      composerText = "";
      composerRoute.sendToRoot?.(text);
      pinToLatest(450);
      await tick();
      autoGrow();
      return;
    }
    if (agentIsBusy() && ws) {
      queueComposer();
      return;
    }
    const problem = attachmentProblem();
    if (problem) {
      pushError(problem);
      return;
    }
    const submitSessionId = currentSessionId();
    const submitGeneration = sessionGeneration.capture();
    const submitSocket = ws;
    submitting = true;
    try {
      const expanded = await expandComposerText(composerText);
      if (expanded === null) return;
      const generationStillCurrent = submitGeneration
        ? sessionWorkIsCurrent(submitGeneration)
        : !readTabSession();
      if (
        !canCommitSubmitForSession({
          submitSessionId,
          currentSessionId: currentSessionId(),
          generationCurrent: generationStillCurrent,
        })
      ) return;
      const combinedText = withPastes(expanded.text);
      const text = withAttachedFilesNote(combinedText, [...pendingFiles.map((file) => file.path), ...expanded.files]);
      if (!text.trim() && pendingAttachments.length === 0) return;
      if (ws !== submitSocket) return;
      if (ws && wsState.conn !== "live") {
        queueSendUntilOpen(text);
        return;
      }

      if (!ws) {
        let createdSessionId: string;
        try {
          createdSessionId = await createSession();
        } catch (err: any) {
          pushError(sessionCreateErrorMessage(err));
          return;
        }
        if (currentSessionId() !== createdSessionId) return;
        sessionStorage.setItem(RESUME_SESSION_ONCE_KEY, "1");
        sessionStorage.setItem(FIRST_SEND_SESSION_ONCE_KEY, "1");
        sessionStorage.setItem("my-ax-pending-first-session", createdSessionId);
        sessionStorage.setItem("my-ax-pending-first-message", text || "Describe the attached image.");
        sessionStorage.setItem("my-ax-pending-first-attachments", JSON.stringify(pendingAttachments));
        pendingLargePastes = [];
        location.reload();
        return;
      }

      if (binding.followsTab) toastBus.pending = [];
      const clientMsgId = makeClientMsgId();
      const outgoingAttachments = pendingAttachments;
      pendingAttachments = [];
      pendingFiles = [];
      pendingLargePastes = [];
      onboardingHidden = true;
      messages = [
        ...messages,
        {
          id: clientMsgId,
          clientMsgId,
          role: "user",
          content: text,
          attachments: outgoingAttachments,
          timestamp: Date.now(),
          ...messagePhase("optimistic"),
          parts: [],
          sessionId: submitSessionId,
        },
      ];
      pinToLatest(450);

      if (piTranscript && piTranscriptSessionId === submitSessionId) {
        sendPiMessage(text, outgoingAttachments, clientMsgId);
      } else if (!piTranscript) {
        sendThinkMessage(text, outgoingAttachments, clientMsgId);
      }

      composerText = "";
      cosmicHooks.note("send", { size: text.length });
      applyStatus("thinking");
      await tick();
      autoGrow();
      if (scrollFollower?.following()) scrollFollower.followIfPinned(true);
    } finally {
      submitting = false;
    }
  }

  $effect(() => {
    if (wsState.conn === "live") untrack(() => serverQueue.resume());
  });

  // One-shot first-send replay after session creation reload. This effect is
  // the convergence point for Svelte hydration + <form bind:this> + WS-open.
  $effect(() => {
    if (!pendingFirstReady || !formEl || wsState.conn !== "live") return;
    pendingFirstReady = false;
    queueMicrotask(() => formEl?.requestSubmit());
  });

  function sendThinkMessage(text: string, attachments: Attachment[], clientMsgId: string) {
    const user = {
      id: clientMsgId,
      role: "user",
      parts: [
        { type: "text", text },
        ...attachments.map((a) => ({ type: "data-attachment", data: a })),
      ],
    };
    thinkMessages = [...thinkMessages, user];
    activeRequestId = crypto.randomUUID();
    restoredActiveTurn = false;
    dispatchTurn({ type: "submit", requestId: activeRequestId, clientMessageId: clientMsgId });
    rememberActiveTurn(activeRequestId, clientMsgId);
    streamingMsgId = null;
    ws!.send(
      JSON.stringify({
        type: "cf_agent_use_chat_request",
        id: activeRequestId,
        init: {
          method: "POST",
          body: JSON.stringify({
            messages: thinkMessages,
            trigger: "submit-message",
            model: modelState.current,
            reasoningEffort: modelState.reasoning,
          }),
        },
      }),
    );
  }

  function onPrimaryButtonClick(e: MouseEvent) {
    if (primaryAction === "disabled" || primaryAction === "error-disabled") {
      e.preventDefault();
      return;
    }
    if (primaryAction === "retry") {
      e.preventDefault();
      if (voiceError) {
        retryVoiceNow();
      } else {
        retryConnection();
      }
      return;
    }
    if (primaryAction === "voice") {
      e.preventDefault();
      toggleVoiceMode();
      return;
    }
    if (primaryAction === "stop") {
      e.preventDefault();
      e.stopPropagation();
      requestStopTurn();
      return;
    }
    onSendClick(e);
  }

  let stopConfirmOpen = $state(false);
  let stopInFlight = $state(false);
  let stopPopoverEl: HTMLDivElement | null = $state(null);
  let stopButtonWrapEl: HTMLDivElement | null = $state(null);

  function turnIsCancellable(): boolean {
    return piBusy || turnIsLive || (wsState.status !== "idle" && wsState.status !== "done");
  }

  const stopConfirmController = createStopConfirmController({
    onStateChange: (next) => {
      stopConfirmOpen = next.confirmOpen;
      stopInFlight = next.stopping;
    },
    onExecuteStop: () => executeStopTurn(),
  });
  onDestroy(() => stopConfirmController.dispose());

  $effect(() => {
    const active = turnIsCancellable();
    if (!active) stopConfirmController.onTurnEnded();
  });

  $effect(() => {
    if (!binding.followsTab || !turnIsCancellable() || stopConfirmOpen) return;
    const onGlobalEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || event.repeat || event.isComposing || (event as any).keyCode === 229) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (plusMenuOpen) return;
      const target = event.target as HTMLElement | null;
      if (target && target !== inputEl) {
        if (target.closest('dialog[open], [aria-modal="true"]:not([aria-hidden="true"]), [data-menu-open="1"], [data-canvas-menu="1"]')) return;
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
      }
      if (hasVisibleModal(document)) return;
      event.preventDefault();
      event.stopPropagation();
      requestStopTurn();
    };
    window.addEventListener("keydown", onGlobalEscape, true);
    return () => window.removeEventListener("keydown", onGlobalEscape, true);
  });

  $effect(() => {
    if (!stopConfirmOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      stopConfirmController.cancel();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (stopPopoverEl?.contains(target) || stopButtonWrapEl?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-stop-turn]")) return;
      stopConfirmController.cancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  });

  function requestStopTurn() {
    stopS0Voice();
    if (!turnIsCancellable()) {
      stopConfirmController.onTurnEnded();
      return;
    }
    stopConfirmController.cancel();
    executeStopTurn();
  }

  function onSendClick(e: MouseEvent) {
    if (sendStatus === "idle") return;
    if (!turnIsCancellable()) return;
    e.preventDefault();
    e.stopPropagation();
    requestStopTurn();
  }
  let stoppingTools = $state<Record<string, true>>({});
  function pendingToolIds(blocks: readonly StepGroupBlock[]): string[] {
    return blocks.flatMap((block) => block.kind === "tools" ? block.tools.flatMap((tool) => tool.state === "pending" && tool.name !== "ask_user" && tool.id ? [tool.id] : []) : []);
  }
  async function stopTools(event: MouseEvent, ids: readonly string[]) {
    event.preventDefault();
    event.stopPropagation();
    const sessionId = currentSessionId();
    const asked = ids.filter((id) => !stoppingTools[id]);
    if (!sessionId || !asked.length) return;
    stoppingTools = { ...stoppingTools, ...Object.fromEntries(asked.map((id) => [id, true as const])) };
    const response = await fetch(`/api/pi/chats/${encodeURIComponent(sessionId)}/tools/stop`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ callIds: asked }),
    }).catch(() => null);
    const outcomes: Record<string, string> = response?.ok ? (await response.json().catch(() => null))?.result?.tools ?? {} : {};
    const left = { ...stoppingTools };
    for (const id of asked) if (outcomes[id] !== "stopping") delete left[id];
    stoppingTools = left;
    if (!response?.ok && currentSessionId() === sessionId) pushError("Could not stop that tool. Try again, or stop the whole turn.");
  }
  async function stopTurnOnServer() {
    const sessionId = currentSessionId();
    if (!sessionId || sessionId === "unknown") return;
    await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST", credentials: "include" }).catch(() => undefined);
  }
  function executeStopTurn() {
    cancelAgent();
    return stopTurnOnServer();
  }
  function confirmStopTurn() {
    executeStopTurn();
  }
  function cancelAgent() {
    const active = piBusy || turnIsLive || (wsState.status !== "idle" && wsState.status !== "done");
    if (!active) return;
    cosmicHooks.note("stop");
    if (piTranscript) {
      if (ws && (ws as any).readyState === WebSocket.OPEN) {
        (ws as any).send(JSON.stringify({ type: "pi_abort" }));
      }
      commitLiveLayerBeats();
      activeTurnMetric = null;
      remoteTurn = null;
      remoteTurnEpoch += 1;
      if (turnState.tag === "active") turnState = idleStreamingTurnState;
      piTranscript.markAborted();
      piBusy = false;
      piCompacting = false;
      applyStatus("idle");
      renderPiTranscript();
      setLatestUserReaction("⏹️", "stopped");
      return;
    }
    if (ws && (ws as any).readyState === WebSocket.OPEN) {
      if (activeRequestId)
        (ws as any).send(JSON.stringify({ type: "cf_agent_chat_request_cancel", id: activeRequestId }));
    }
    // Clean up the local view: finalize the stream so any still-pending tool
    // card stops showing RUNNING, and clear the active-stream pointers.
    finalizeStreaming();
    activeRequestId = null;
    restoredActiveTurn = false;
    streamingMsgId = null;
    responseRecoveryPending = false;
    dispatchTurn({ type: "reset" });
    forgetActiveTurn();
    applyStatus("idle");
  }

  function hasVisibleModal(doc: Document): boolean {
    const nodes = doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([aria-hidden="true"]):not(dialog), :popover-open');
    for (const el of nodes) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
    return false;
  }

  function composerOwnsEscape(e: KeyboardEvent): boolean {
    const field = inputEl;
    if (!field || !binding.followsTab || e.target !== field || field.disabled || field.readOnly) return false;
    if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    const doc = field.ownerDocument;
    if (doc.activeElement !== field || !doc.hasFocus() || field.closest("[inert], [hidden]")) return false;
    if (hasVisibleModal(doc)) return false;
    const rect = field.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }
  // ── Onboarding cards ──────────────────────────────────────────────
  // Owner-editable conversation starters. Seeded with sensible defaults so the
  // empty state is never blank; replaced by the owner's saved list (Settings
  // or the manage_starters agent tool) once /api/starters resolves. Kept in
  // sync across devices server-side.
  type Starter = { title: string; hint?: string; prompt: string };
  let prompts = $state<Starter[]>([
    { title: "Inspect my workspace", hint: "Uses the persistent My AX Workspace.", prompt: "What's in /home/user? Pick anything interesting and tell me about it." },
    { title: "Add an MCP server", hint: "Settings → Connectors → Add MCP server (BYO OAuth).", prompt: "How do I add a new MCP server here? Walk me through Settings → Connectors." },
    { title: "Quick research question", hint: "Plain reasoning, no tool calls.", prompt: "Explain the difference between Cloudflare Sandbox SDK and Containers in 5 bullets." },
    { title: "Script + run end-to-end", hint: "Writes a script, then runs it.", prompt: "Write a small Python script to /home/user/hello.py that prints the date, then run it." },
  ]);
  async function loadStarters() {
    try {
      const body = await fetchJsonShared("/api/starters", {
        ttlMs: 3000,
        fetcher: () => fetch("/api/starters", { credentials: "include" }),
      });
      if (!body) return;
      const list = body?.result?.starters;
      if (Array.isArray(list) && list.length) prompts = list;
    } catch {}
  }
  function pickPrompt(p: string) {
    composerText = p;
    autoGrow();
    inputEl?.focus();
  }

  // ── OAuth callback toast ──────────────────────────────────────────
  function showOAuthCallbackToast() {
    const params = new URLSearchParams(location.search);
    const connector = params.get("connector");
    const result = params.get("result");
    if (!connector || !result) return;
    history.replaceState(null, "", location.pathname + location.hash);
    if (result === "ok") {
      pushSystem(`Authorized ${connector}. You can now use its tools.`);
      connectorBanner.visible = false;
    } else {
      const reason = params.get("reason")?.trim().slice(0, 400);
      pushError(`Couldn't sign in to ${connector}.${reason ? ` ${reason}` : ""} You can try again from Settings → Connectors.`);
      connectorBanner.server = connector;
      connectorBanner.state = "upstream-auth";
      connectorBanner.visible = true;
    }
  }

  // ── Live elapsed-time ticker for pending tool calls ─────────────────
  let elapsedTickerId: ReturnType<typeof setInterval> | null = null;
  function tickElapsed() {
    const now = Date.now();
    let anyPending = false;
    messages = messages.map((m) => {
      // Only tick the actively-streaming message. A pending tool on a
      // non-streaming message is stale (history/orphan) and must not spin a
      // forever-climbing RUNNING timer.
      if (!m.streaming && !(piTranscript && piBusy)) return m;
      const pending = m.parts.some((p) => p.kind === "tool" && p.tool.state === "pending");
      if (!pending) return m;
      anyPending = true;
      return {
        ...m,
        parts: m.parts.map((p) =>
          p.kind === "tool" && p.tool.state === "pending"
            ? { kind: "tool" as const, tool: { ...p.tool, elapsedText: formatElapsed(now - p.tool.startedAt) } }
            : p,
        ),
      };
    });
    if (!anyPending && elapsedTickerId) {
      clearInterval(elapsedTickerId);
      elapsedTickerId = null;
    }
  }
  const hasPendingTool = $derived(
    (piBusy || sendStatus === "running" || sendStatus === "thinking") &&
    messages.some((m) => m.parts.some((p) => p.kind === "tool" && p.tool.state === "pending")),
  );
  $effect(() => {
    if (!hasPendingTool) {
      if (elapsedTickerId) {
        clearInterval(elapsedTickerId);
        elapsedTickerId = null;
      }
      return;
    }
    if (!elapsedTickerId) elapsedTickerId = setInterval(tickElapsed, 1000);
    return () => {
      if (elapsedTickerId) {
        clearInterval(elapsedTickerId);
        elapsedTickerId = null;
      }
    };
  });

  $effect(() => {
    void composerText;
    void pendingAttachments;
    untrack(saveDraft);
  });
  onMount(() => {
    const onVisibility = () => { if (document.hidden) flushDrafts(); };
    window.addEventListener("pagehide", flushDrafts);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushDrafts);
      document.removeEventListener("visibilitychange", onVisibility);
      flushDrafts();
    };
  });

  const taskRunning = $derived(sendStatus === "thinking" || sendStatus === "running");
  const turnIsLive = $derived(taskRunning || piBusy || sessionTurnLocksComposer(remoteTurn));
  const taskElapsedText = $derived(taskStartedAt === null ? "" : formatTurnDuration(taskNow - taskStartedAt));
  const IDLE_TITLE = "My Agent Experience";
  const liveTurnStartedAt = $derived(lastUserIndex >= 0 ? messages[lastUserIndex]?.timestamp ?? null : null);
  $effect(() => {
    if (!turnIsLive) {
      taskStartedAt = null;
      if (binding.followsTab) document.title = IDLE_TITLE;
      return;
    }
    untrack(() => {
      if (taskStartedAt === null) taskStartedAt = Math.min(Date.now(), liveTurnStartedAt ?? Date.now());
      taskNow = Date.now();
    });
    const ticker = setInterval(() => { taskNow = Date.now(); }, 1000);
    return () => clearInterval(ticker);
  });
  $effect(() => {
    if (binding.followsTab && turnIsLive && taskElapsedText) document.title = `Working · task ${taskElapsedText} · my ax`;
  });

  // A detected deployment waits for durable turn/voice work to become idle.
  $effect(() => {
    void wsState.status;
    void voiceEnabled;
    void voiceStarting;
    if (deployRefreshPending) queueMicrotask(refreshForDeploymentWhenSafe);
  });

  // ── Lifecycle ─────────────────────────────────────────────────────
  onMount(() => {
    const onLinkClick = (event: MouseEvent) => handleReplyLinkClick(event, sessionState.id);
    document.addEventListener("click", onLinkClick);
    return () => document.removeEventListener("click", onLinkClick);
  });

  onMount(() => {
    const launchDecisionId = decisionIdFromLocation(location.href);
    if (launchDecisionId) {
      const url = new URL(location.href);
      url.searchParams.delete("decision");
      history.replaceState(history.state, "", url.pathname + url.search + url.hash);
      void focusDecision(launchDecisionId, decisionFocusEnv());
    }
    const shareLaunch = parseShareTargetQuery(location.search);
    if (shareLaunch) {
      const draft = formatShareDraft(shareLaunch);
      if (draft) {
        composerText = composerText ? `${composerText}\n\n${draft}` : draft;
        void tick().then(() => {
          autoGrow();
          inputEl?.focus();
        });
      }
      history.replaceState(history.state, "", stripShareQueryFromUrl(location.href));
    }
    const promptLink = parsePromptLink(location.href);
    if (promptLink && binding.followsTab) {
      if (promptLink.isNewDraft) {
        writeTabSession(null);
        setActiveSession(null, "New conversation");
      }
      if (promptLink.model) {
        modelState.current = promptLink.model;
        try { localStorage.setItem("model", promptLink.model); } catch {}
      }
      if (promptLink.prompt.trim()) {
        composerText = promptLink.prompt;
        void tick().then(() => {
          autoGrow();
          inputEl?.focus();
        });
      }
      if (promptLink.strippedCount > 0) {
        promptLinkWarning = `Stripped ${promptLink.strippedCount} hidden character${promptLink.strippedCount === 1 ? "" : "s"} from prompt link. Review before sending.`;
      }
      history.replaceState(history.state, "", stripPromptLinkParams(location.href));
    }
    installLaunchQueueConsumer(window as unknown as { launchQueue?: { setConsumer(fn: (params: { files?: ReadonlyArray<{ getFile(): Promise<File> }> }) => void | Promise<void>): void } }, (files) => {
      void attachDroppedFiles(files);
    });
    const removeLocationBridge = typeof window === "undefined" ? () => {} : installLocationBridge(window, { enabled: () => webFeatures.location, pushSystem, receipt: (text) => recordWebReceipt("location", text) });
    ensureMarkedHljs().then(async () => {
      // Re-render completed text once lazy syntax highlighting is ready so
      // fenced code receives the same finalized styling as restored history.
      messages = messages.map((m) => {
        if (m.role !== "assistant" || m.streaming) return m;
        const parts = m.parts.map((p) =>
          p.kind === "text" && p.text
            ? { kind: "text" as const, text: p.text, rendered: renderMarkdown(p.text) }
            : p,
        );
        return { ...m, parts };
      });
    });
    // Do not auto-start the microphone on reload; a fresh user gesture is
    // required by browser permission and audio playback policies.
    localStorage.setItem("my-ax-voice-mode", "0");
    restoreDeployRefreshDraft();
    restoreDraft();
    void tick().then(() => {
      autoGrow();
      if (!voiceEnabled && matchMedia("(pointer: fine)").matches) inputEl?.focus({ preventScroll: true });
    });
    void loadStarters();
    bootstrap();
    connectionWatchdogId = setInterval(() => {
      if (!ws || document.visibilityState !== "visible") return;
      const age = Date.now() - lastSocketActivityAt;
      if ((ws as any).readyState === WebSocket.OPEN && age > 30_000) {
        (ws as any).forceReconnect?.();
      } else if ((ws as any).readyState === WebSocket.OPEN && age > 10_000) {
        (ws as any).send(JSON.stringify(piTranscript ? { type: "pi_ping", at: Date.now() } : { type: "my_ax_ping", at: Date.now() }));
      }
      if (responseRecoveryPending && age > 15_000) responseRecoveryPending = false;
      // FR-2: silently-stalled turn. The socket is OPEN and recently active (so
      // it's not a disconnect), the composer is locked on an active turn, but no
      // turn frame has moved the FSM for TURN_STALL_MS. Surface a truthful,
      // NON-destructive affordance: tell the owner the agent went quiet and
      // unlock the composer so they can retry/steer. We do NOT cancel the turn —
      // a genuinely-slow server turn can still land and reconcile via the normal
      // frame/adopt path. Fire once per stall (turnStallSurfaced resets on the
      // next real frame in dispatchTurn).
      const verdict = evaluateTurnStall({
        now: Date.now(),
        composerLocked: composerLocked && !piTranscript,
        socketOpen: (ws as any).readyState === WebSocket.OPEN,
        alreadySurfaced: turnStallSurfaced,
        lastTurnFrameAt,
        pendingTool: firstPendingTool(),
      });
      if (verdict.kind === "stalled") {
        turnStallSurfaced = true;
        void surfaceStall(verdict);
      }
    }, 5_000);

    const onDeployUpdate = (event: Event) => {
      event.preventDefault();
      deployRefreshPending = true;
      refreshForDeploymentWhenSafe();
    };
    if (binding.followsTab) window.addEventListener("my-ax:deploy-update", onDeployUpdate);
    window.addEventListener("online", onVisibilityChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const onSwitch = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; title?: string }>).detail;
      if (detail?.id) {
        window.dispatchEvent(new Event("my-ax:switch-session-ack"));
        switchToSession(detail.id, detail.title);
      }
    };
    const onPrefetch = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; engine?: string; force?: boolean }>).detail;
      if (detail?.id && (!detail.engine || detail.engine === "pi")) {
        void prefetchSessionSnapshot(detail.id, Boolean(detail.force));
      }
    };
    const followDeepLink = (target: MyAxDeepLink) => {
      const intent = myAxDeepLinkIntent(target);
      if (intent.kind === "preserve") return;
      if (intent.kind === "session") {
        history.replaceState(null, "", location.pathname + location.hash);
        switchToSession(intent.sessionId);
        if (intent.decisionId) void focusDecision(intent.decisionId, browserDecisionFocusEnv());
        return;
      }
      if (intent.kind === "attention") {
        window.dispatchEvent(new CustomEvent("my-ax:attention-open", { detail: { attentionId: intent.attentionId } }));
        return;
      }
      if (intent.kind === "settings") { window.dispatchEvent(new Event("my-ax:settings-open")); return; }
      if (intent.kind === "desk") { window.dispatchEvent(new Event("my-ax:desk-open")); return; }
      if (intent.kind === "run-receipt") { window.dispatchEvent(new CustomEvent("my-ax:run-receipt-open", { detail: { runId: intent.runId } })); return; }
      location.assign(intent.href);
    };
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<MyAxDeepLink>).detail;
      const target = detail?.href ? parseMyAxDeepLink(detail.href, location.href) : null;
      if (target) followDeepLink(target);
    };
    const declineServiceWorkerNavigation = (event: MessageEvent, href: string) => {
      try { (event.source as any)?.postMessage?.({ type: "my-ax:navigate-nack", href }); } catch {}
      try { navigator.serviceWorker?.controller?.postMessage({ type: "my-ax:navigate-nack", href }); } catch {}
    };
    const onServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === "my-ax:attention") {
        void refreshPendingDecision(readTabSession());
        return;
      }
      if (event.data?.type !== "my-ax:navigate" || typeof event.data.href !== "string") return;
      const target = parseMyAxDeepLink(event.data.href, location.href);
      if (target) {
        // Ack so the service worker does not also hard-navigate this open PWA
        // (which would double-navigate / remount). The in-page switch owns the
        // happy path; the SW only falls back to .navigate() if no ack arrives.
        try { (event.source as any)?.postMessage?.({ type: "my-ax:navigate-ack", href: event.data.href }); } catch {}
        try { navigator.serviceWorker?.controller?.postMessage({ type: "my-ax:navigate-ack", href: event.data.href }); } catch {}
        followDeepLink(target);
        return;
      }
      declineServiceWorkerNavigation(event, event.data.href);
    };
    const onStartersRefresh = () => { void loadStarters(); };
    const onDecisionAnswered = (event: Event) => {
      const detail = (event as CustomEvent<{ decisionId?: string; optimistic?: boolean }>).detail;
      if (!pendingDecision || detail?.decisionId !== pendingDecision.id) return;
      if (detail?.optimistic) {
        // Hide immediately on tap while keeping pendingDecision intact for rollback if POST fails.
        dismissedDecisionId = pendingDecision.id;
      } else {
        if (dismissedDecisionId === pendingDecision.id) dismissedDecisionId = null;
        cosmicHooks.note("answer", { id: pendingDecision.id });
        pendingDecision = null;
      }
    };
    const onDecisionReopen = (event: Event) => {
      const detail = (event as CustomEvent<{ decisionId?: string }>).detail;
      if (detail?.decisionId && dismissedDecisionId === detail.decisionId) {
        dismissedDecisionId = null;
      }
    };
    // Artifact -> chat bridge. An interactive Svelte artifact runs in a
    // sandbox="allow-scripts" iframe (no same-origin), so its only channel back
    // is window.parent.postMessage. It can send:
    //   { type: "my-ax:artifact-submit", value: "<text>", send?: boolean }
    // We accept it ONLY from a live artifact iframe on this page, validate the
    // shape, bound the length, and drop it into the composer for the user to
    // review. We do NOT auto-send unless the artifact explicitly asks AND the
    // value is non-trivial — the human stays in the loop (no silent turns from
    // sandboxed code). This is the previously-missing return path for
    // create_svelte_artifact forms.
    const artifactFrames = () => [...document.querySelectorAll(SURFACE_FRAME_SELECTOR)] as HTMLIFrameElement[];
    // page connector v2: ONE canonical SurfaceBridge owns message parsing, the
    // G1 trust anchor (artifactId resolved FROM the source window's server-minted
    // data-artifact-id, never from the message), the artifact tool registry, and
    // ready-gated invokes (waits for iframe (re-)registration before dispatch).
    const surfaceBridge = new SurfaceBridge({ frames: artifactFrames });
    const outboundBridge = new ArtifactOutboundBridge({
      artifactIdForWindow: surfaceBridge.frameHost.artifactIdForWindow,
      postToArtifact: (artifactId, frame) => surfaceBridge.post(artifactId, frame),
      runVerb: async (verb: OutboundVerb, args) => {
        const outcome = await handlePageCall({ type: "page_call", requestId: `artifact-${verb}`, verb, args } as PageCallFrame);
        if (!outcome.frame.ok) throw new Error(outcome.frame.error || "host_invoke_failed");
        outcome.after?.();
        return outcome.frame.result ?? null;
      },
    });
    const hydrateDesk = async (artifactId?: string) => {
      try {
        const response = await fetch("/api/desk", { credentials: "include" });
        if (!response.ok) return;
        const body = await response.json();
        const state = body?.result ?? { cards: [] };
        const ids = artifactId ? [artifactId] : surfaceBridge.listTools().filter((tool) => tool.name === "setBoard").map((tool) => tool.artifactId);
        for (const id of [...new Set(ids)]) surfaceBridge.pushState(id, state);
      } catch {}
    };
    if (binding.followsTab) setArtifactBridge({
      listTools: () => surfaceBridge.listTools(),
      invokeTool: (artifactId, name, args) => surfaceBridge.invoke(artifactId, name, args),
      pushState: (artifactId, state) => surfaceBridge.pushState(artifactId, state),
    });
    const onArtifactMessage = (event: MessageEvent) => {
      // SurfaceBridge validates shape + source (must be one of THIS page's
      // surface iframes) and handles register / invoke-result internally.
      const action = surfaceBridge.handleMessage(event.source, event.data);
      if (action.kind === "resize") {
        // +2px for the frame border (border-box); height is already bounded.
        (action.frame as HTMLIFrameElement).style.setProperty("--artifact-frame-height", `${action.height + 2}px`);
        return;
      }
      if (action.kind === "registered") {
        if (action.tools.includes("setBoard")) void hydrateDesk(action.artifactId);
        return;
      }
      if (action.kind === "host-invoke") {
        void outboundBridge.handleCall(event.source, action.frame);
        return;
      }
      if (action.kind !== "submit") return;
      const value = action.value;
      if (composerLocked) return; // don't stomp an in-flight turn
      composerText = value;
      autoGrow();
      inputEl?.focus();
      // Auto-send only on an explicit, trusted request for a substantive value.
      // Use the real form submit path (requestSubmit) — onSendClick is the
      // cancel-active-turn CLICK handler and early-returns while idle, so it
      // never actually sent the message (FR-1/L2 R3 defect).
      if (action.send && value.length >= 1 && !composerLocked) {
        queueMicrotask(() => formEl?.requestSubmit());
      }
    };
    const onPageToast = (e: Event) => {
      const d = (e as CustomEvent<{ text?: string; kind?: string }>).detail;
      const text = String(d?.text ?? "").slice(0, 500);
      if (!text) return;
      if (d?.kind === "error") pushError(text); else pushSystem(text);
    };
    const onTerminalOpen = () => { terminalOpen = true; void ensureTerminalLoaded(); };
    const onAgentSettingsTrigger = (event: Event) => {
      if (AgentSettingsModal) return;
      void ensureAgentSettingsLoaded(event);
    };
    const onPaletteTrigger = (event: Event) => {
      if (CommandPaletteComp) return;
      void ensurePaletteLoaded(event);
    };
    const onPaletteShortcut = (event: KeyboardEvent) => {
      if (CommandPaletteComp) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        void ensurePaletteLoaded(new Event("my-ax:palette-open"));
      }
    };
    window.addEventListener("my-ax:agent-settings-open", onAgentSettingsTrigger);
    installPageDiagnosticsListener();
    window.addEventListener("my-ax:palette-open", onPaletteTrigger);
    document.addEventListener("keydown", onPaletteShortcut);
    if (binding.followsTab) {
      window.addEventListener("my-ax:switch-session", onSwitch as EventListener);
      window.addEventListener("my-ax:prefetch-session", onPrefetch as EventListener);
      window.addEventListener("my-ax:navigate", onNavigate as EventListener);
      window.addEventListener("my-ax:toast", onPageToast as EventListener);
      window.addEventListener("my-ax:terminal-open", onTerminalOpen);
      window.addEventListener("my-ax:starters-refresh", onStartersRefresh);
      window.addEventListener("my-ax:decision-answered", onDecisionAnswered);
    window.addEventListener("my-ax:decision-reopen", onDecisionReopen);
      navigator.serviceWorker?.addEventListener("message", onServiceWorkerMessage);
    }
    const onPageHideFlush = () => savedSnapshots.flushPending();
    window.addEventListener("pagehide", onPageHideFlush);
    window.addEventListener("message", onArtifactMessage);
    return () => {
      window.removeEventListener("pagehide", onPageHideFlush);
      savedSnapshots.flushPending();
      if (deferredSwitchMetaTimer !== null) {
        clearTimeout(deferredSwitchMetaTimer);
        deferredSwitchMetaTimer = null;
      }
      if (deferredDraftTimer !== null) {
        clearTimeout(deferredDraftTimer);
        deferredDraftTimer = null;
      }
      removeLocationBridge();
      window.removeEventListener("my-ax:deploy-update", onDeployUpdate);
      window.removeEventListener("my-ax:starters-refresh", onStartersRefresh);
      window.removeEventListener("my-ax:decision-answered", onDecisionAnswered);
      window.removeEventListener("my-ax:decision-reopen", onDecisionReopen);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("my-ax:switch-session", onSwitch as EventListener);
      window.removeEventListener("my-ax:prefetch-session", onPrefetch as EventListener);
      window.removeEventListener("my-ax:navigate", onNavigate as EventListener);
      window.removeEventListener("my-ax:toast", onPageToast as EventListener);
      window.removeEventListener("my-ax:terminal-open", onTerminalOpen);
      window.removeEventListener("my-ax:agent-settings-open", onAgentSettingsTrigger);
      window.removeEventListener("my-ax:palette-open", onPaletteTrigger);
      document.removeEventListener("keydown", onPaletteShortcut);
      window.removeEventListener("message", onArtifactMessage);
      surfaceBridge.dispose();
      if (binding.followsTab) setArtifactBridge(null);
      navigator.serviceWorker?.removeEventListener("message", onServiceWorkerMessage);
      window.removeEventListener("online", onVisibilityChange);
      if (connectionWatchdogId) clearInterval(connectionWatchdogId);
      void wakeLockSentinel?.release?.();
      wakeLockSentinel = null;
      void stopVoiceMode();
      stopCamera();
      if (elapsedTickerId) clearInterval(elapsedTickerId);
    };
  });

  // Attach copy buttons after each markdown re-render.
  $effect(() => {
    void messages;
    if (!logEl) return;
    const container = logEl;
    const timer = setTimeout(() => {
      if (logEl === container) attachCopyButtons(container);
    }, piBusy ? 180 : 0);
    return () => clearTimeout(timer);
  });
</script>

{#if CommandPaletteComp}
  <CommandPaletteComp />
{/if}
{#if AgentSettingsModal}
  <AgentSettingsModal {compareReplies} />
{/if}
<div class="h-full flex flex-col">
  {#if authenticationRecovery.accessRequired}
    <div class="connector-banner" data-show="1" data-state="needs-auth" role="alert">
      <span class="connector-banner__dot" aria-hidden="true"></span>
      <div class="connector-banner__body">
        <strong class="connector-banner__title">Your My AX session expired</strong>
        <span class="connector-banner__hint">Sign in again to return to this conversation. Your draft stays in the composer.</span>
      </div>
      <a
        href={accessReauthenticationHref(location.origin, readTabSession())}
        class="connector-banner__cta"
      >
        Sign in again
      </a>
    </div>
  {:else if authenticationRecovery.modelRequired}
    <div class="connector-banner" data-show="1" data-state="upstream-auth" role="alert">
      <span class="connector-banner__dot" aria-hidden="true"></span>
      <div class="connector-banner__body">
        <strong class="connector-banner__title">Model access expired</strong>
        <span class="connector-banner__hint">{authenticationRecovery.message}</span>
      </div>
      <button type="button" class="connector-banner__cta" onclick={retryAfterModelAuthenticationFailure}>
        Retry with fallback
      </button>
    </div>
  {/if}

  <!-- Connector banner -->
  {#if connectorBanner.visible}
    <div
      class="connector-banner"
      data-show="1"
      data-state={connectorBanner.state}
    >
      <span class="connector-banner__dot" aria-hidden="true"></span>
      <div class="connector-banner__body">
        <strong class="connector-banner__title">
          {`${connectorBanner.server || "A connector"} needs authorization`}
        </strong>
        <span class="connector-banner__hint">
          Open Settings → Connectors and re-authorize this server to continue.
        </span>
      </div>
      <a
        href="#"
        onclick={(e) => {
          e.preventDefault();
          window.dispatchEvent(new Event("my-ax:settings-open"));
        }}
        class="connector-banner__cta"
      >
        Settings
      </a>
    </div>
  {/if}

  {#if binding.followsTab && sessionState.parentId}
    <div class="mx-3 sm:mx-4 mt-2 flex items-center justify-between gap-2 rounded-lg border border-line bg-surface-1/70 px-3 py-1 text-xs text-fg-mut" data-parent-lineage={sessionState.parentId}>
      <span class="truncate">
        Child of <button type="button" class="inline-flex min-h-6 items-center font-semibold text-fg hover:underline" onclick={() => {
          const pid = sessionState.parentId;
          if (!pid) return;
          writeTabSession(pid);
          location.assign(`/?session=${encodeURIComponent(pid)}`);
        }}>{sessionState.parentTitle || sessionState.parentId.slice(0, 8)}</button>
      </span>
      {#if childEffectiveModelLabel}
        <span class="flex-none rounded-full border border-line bg-bg px-2 py-0.5 text-[11px] font-mono text-fg" data-child-model={childEffectiveModelId} title={childEffectiveModelId ?? undefined}>{childEffectiveModelLabel}</span>
      {/if}
      <button type="button" class="flex-none inline-flex min-h-6 items-center text-fg-mut hover:text-fg font-medium" onclick={() => {
        const pid = sessionState.parentId;
        if (!pid) return;
        writeTabSession(pid);
        location.assign(`/?session=${encodeURIComponent(pid)}`);
      }}>Open parent</button>
    </div>
  {/if}

  {#if promptLinkWarning}
    <div class="mx-3 sm:mx-4 mt-2 flex items-center justify-between gap-2 rounded-lg border border-brand/40 bg-brand/10 px-3 py-1 text-xs text-fg" data-prompt-link-warning="1" role="status">
      <span>{promptLinkWarning}</span>
      <button type="button" class="flex-none inline-flex min-h-6 min-w-6 items-center justify-center rounded text-fg-mut hover:text-fg" aria-label="Dismiss warning" onclick={() => { promptLinkWarning = null; }}>×</button>
    </div>
  {/if}

  {#if pendingDecision && dismissedDecisionId !== pendingDecision.id && !(Array.isArray(pendingDecision.options) && pendingDecision.options.length > 0)}
    <div class="decision-banner relative" data-decision-banner>
    <button type="button" class="decision-banner__close" aria-label="Dismiss question" data-decision-banner-close onclick={() => { if (!pendingDecision) return; const id = pendingDecision.id; dismissedDecisionId = id; pendingDecision = null; void dismissDecisionOnServer(id, fetch); }}>×</button>
    <a bind:this={decisionAuraTargetEl} href={pendingDecision.href} onclick={(event) => { if (!pendingDecision) return; const href = pendingDecision.href; event.preventDefault(); dismissedDecisionId = pendingDecision.id; void focusDecision(pendingDecision.id, decisionFocusEnv()).then((found) => { if (!found && href.startsWith("/")) location.assign(href); }); }} class="decision-aura-card relative mx-3 sm:mx-4 mt-2 flex items-center justify-between gap-3 rounded-lg border border-await/40 bg-await/10 px-3 py-2 text-sm text-fg hover:bg-await/15" aria-label="Reopen pending decision"><canvas class="lock-aura-overlay" aria-hidden="true" use:composerAuraAction={{ target: decisionAuraTargetEl, mood: "approval", surface: "hitl", sessionId: readTabSession() || null }}></canvas>
      <span class="min-w-0"><strong class="text-brand">Needs your input</strong><span class="ml-2 text-fg-mut">{pendingDecision.question}</span></span>
      <span class="flex-none text-brand font-semibold pr-6">Go to decision</span>
    </a>
    {#if pendingDecision.inline && Array.isArray(pendingDecision.options) && pendingDecision.options.length > 0}
      <div class="mx-3 sm:mx-4 mt-2" data-mission-inline-decision={pendingDecision.id}>
        <DecisionWidget decisionId={pendingDecision.id} options={pendingDecision.options} />
      </div>
    {/if}
    </div>
  {/if}

  <div class="flex-1 min-h-0 flex">
    <!-- Chat column -->
    <div
      class="relative flex-1 min-w-0 flex flex-col h-full"
      role="region"
      aria-label="Chat"
      data-file-drop-zone="1"
      ondragenter={onFileDragEnter}
      ondragover={onFileDragOver}
      ondragleave={onFileDragLeave}
      ondrop={onFileDrop}
    >
      {#if fileDragDepth > 0}
        <div class="file-drop-overlay" data-file-drop-overlay="1" aria-hidden="true">
          <div class="file-drop-overlay__card">Drop images or files to attach</div>
        </div>
      {/if}
      {#if bootstrapPending || sessionResumeVisible}
        <div
          class="absolute inset-0 z-10 grid place-items-center bg-bg/80 backdrop-blur-[1px]"
          role="status"
          aria-label="Resuming conversation"
        >
          <span class="session-resume-spinner" aria-hidden="true"></span>
        </div>
      {/if}
      {#if threadSyncing && !bootstrapPending && !sessionResumeVisible}
        <div class="thread-sync-bar" data-thread-syncing="1" role="status" aria-live="polite" aria-label="Syncing conversation"></div>
      {/if}
      {#if !bootstrapPending && !sessionResumeVisible && (noiseAnalysis.pulse.totalMachineEvents > 0 || noiseAnalysis.pulse.alertCount > 0 || noiseAnalysis.pulse.latestRefs.length > 0)}
        {@const pulse = noiseAnalysis.pulse}
        <section class="thread-pulse" data-thread-pulse="1" aria-label="Ongoing thread summary">
          <div class="thread-pulse__bar">
            <button
              type="button"
              class="thread-pulse__toggle"
              aria-expanded={threadPulseOpen}
              onclick={() => (threadPulseOpen = !threadPulseOpen)}
            >
              <span
                class="thread-pulse__dot"
                data-tone={pulse.alertCount > 0 ? "bad" : pulse.latestQuestion ? "warn" : "good"}
                aria-hidden="true"
              ></span>
              <span class="thread-pulse__title">Now</span>
              <span class="thread-pulse__meta font-mono">
                {pulse.circuitId} · {pulse.foldedCount} folded{#if pulse.vetoedCount > 0} · {pulse.vetoedCount} kept{/if}{#if pulse.alertCount > 0} · {pulse.alertCount} alert{/if}
              </span>
              {#if pulse.latestRefs.length > 0}
                <span class="thread-pulse__refs">
                  {#each pulse.latestRefs.slice(0, 2) as ref (ref)}
                    <code class="thread-pulse__ref">{ref}</code>
                  {/each}
                </span>
              {/if}
            </button>
            <button
              type="button"
              class="thread-pulse__btn thread-pulse__btn--icon"
              onclick={() => (noiseFoldEnabled = !noiseFoldEnabled)}
              aria-label={noiseFoldEnabled ? "Show all messages" : "Fold noise messages"}
              aria-pressed={!noiseFoldEnabled}
              title={noiseFoldEnabled ? "Show all" : "Fold noise"}
            >
              {#if noiseFoldEnabled}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/></svg>
              {:else}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 18 5-5 5 5"/><path d="m7 11 5-5 5 5"/></svg>
              {/if}
            </button>
          </div>
          {#if threadPulseOpen}
            <div class="thread-pulse__sheet" data-thread-pulse-sheet="1">
              <div class="thread-pulse__spec font-mono">
                bias {fmtCircuitNum(NOISE_CIRCUIT_SPEC.bias)} · threshold {fmtCircuitNum(NOISE_CIRCUIT_SPEC.threshold)} · {noiseFoldEnabled ? "folding active" : "override: showing all"}
              </div>
              {#if pulse.latestQuestion}
                <div class="thread-pulse__row thread-pulse__row--question">
                  <span class="thread-pulse__tag">waiting</span>
                  <span class="thread-pulse__summary">{pulse.latestQuestion.text}</span>
                  <button type="button" class="thread-pulse__btn" onclick={() => jumpToNoiseMessage(pulse.latestQuestion!.id)}>Jump</button>
                </div>
              {/if}
              {#each pulse.items as item (item.id)}
                <div class="thread-pulse__row" data-pulse-collapsed={item.collapsed ? "1" : "0"}>
                  <span class="thread-pulse__tag">{item.label}</span>
                  <span class="thread-pulse__score font-mono">{fmtCircuitNum(item.score)}</span>
                  <span class="thread-pulse__summary">{item.vetoedReason ? `kept: ${item.vetoedReason} — ${item.summary}` : item.summary}</span>
                  <button type="button" class="thread-pulse__btn" onclick={() => jumpToNoiseMessage(item.id)}>Jump</button>
                </div>
              {/each}
            </div>
          {/if}
        </section>
      {/if}
      <main
        bind:this={logEl}
        use:stepFlip
        class="relative flex-1 min-w-0 overflow-x-hidden overflow-y-auto overscroll-x-none touch-pan-y px-3 sm:px-6 lg:px-8 py-4 sm:py-6"
        tabindex={-1}
        aria-live="polite"
        aria-label="Conversation"
        inert={bootstrapPending || sessionResumeVisible}
        onscroll={syncScrollToBottom}
      >
        {#if webFeatures.scrollProgress}
          <div data-scroll-progress aria-hidden="true"></div>
        {/if}
        <!-- Onboarding -->
        {#if missingSessionId && messages.length === 0}
          <div class="session-missing" role="alert" data-session-missing>
            <h2 class="session-missing__title">Conversation not found</h2>
            <p class="session-missing__body">There is no conversation <code>{missingSessionId.slice(0, 40)}</code> on your account. It may have been deleted, or the link is wrong.</p>
            <button type="button" class="session-missing__action" onclick={() => { missingSessionId = null; onboardingHidden = false; }}>Start a new conversation</button>
          </div>
        {/if}
        {#if !bootstrapPending && !onboardingHidden && timelineRows.length === 0}
          <div class="w-full min-w-0 max-w-3xl mx-auto mt-6 sm:mt-12 px-1 sm:px-6 text-center">
            <div class="grid sm:grid-cols-2 gap-2 text-left">
              {#each prompts.slice(0, 5) as p (p.title)}
                <button type="button" class="prompt-card" onclick={() => pickPrompt(p.prompt)}>
                  <span class="prompt-card__title">{p.title}</span>
                  <span class="prompt-card__hint">{p.hint}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}

        {#if piOlderCount > 0}
          <div class="msg-older">
            <button type="button" class="msg-older__button" onclick={loadOlderPiEntries} disabled={loadingOlderEntries}>
              {loadingOlderEntries ? "Loading…" : "Show earlier messages"}
            </button>
          </div>
        {/if}
        {#each timelineRows as m, mIdx (m.clientMsgId?.startsWith("voice-") ? m.clientMsgId : m.id)}
          {#if m.compaction}
            {@const c = m.compaction}
            {@const cTime = m.timestamp ? formatMsgTime(new Date(m.timestamp)) : ""}
            <article class="msg ctx-chat-note" data-id={m.id} data-compaction-note={c.kind}>
              <div class="ctx-chat-note__row">
                {#if c.kind === "stopped"}
                  <span class="ctx-chat-note__icon inline-flex items-center justify-center" aria-hidden="true">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                  </span>
                  <span class="ctx-chat-note__label font-mono text-[12px]" data-user-stopped>
                    User Stopped # {formatLedgerTimestamp(m.timestamp) || m.content.replace(/^User Stopped\s*#\s*/, "")}
                  </span>
                {:else}
                  <span class="ctx-chat-note__icon" aria-hidden="true">{c.kind === "compacted" ? "✓" : "↺"}</span>
                  <span class="ctx-chat-note__label">
                    {#if c.kind === "compacted"}
                      Compacted earlier history{c.summaryTokens > 0 ? ` to ~${c.summaryTokens >= 1000 ? `${+(c.summaryTokens / 1000).toFixed(1)}K` : c.summaryTokens} tok` : ""}{cTime ? ` at ${cTime}` : ""}
                    {:else}
                      Started fresh context{cTime ? ` at ${cTime}` : ""}
                    {/if}
                  </span>
                  <button type="button" class="ctx-chat-banner__link" onclick={() => { const id = currentSessionId(); if (id) window.dispatchEvent(new CustomEvent("my-ax:agent-settings-open", { detail: { sessionId: id, title: sessionState.title, section: "context" } })); }}>
                    Inspect
                  </button>
                {/if}
              </div>
              {#if c.summaryText}
                <details class="ctx-chat-note__details">
                  <summary>{c.kind === "compacted" ? "View summary" : "View handoff note"}</summary>
                  <pre>{c.summaryText}</pre>
                </details>
              {/if}
            </article>
          {:else}
          {@const nc = noiseAnalysis.byId[m.id]}
          {#if nc && nc.collapsed && noiseFoldEnabled && !expandedNoiseIds[m.id]}
            <article
              class="msg noise-folded-row"
              data-id={m.id}
              data-noise-circuit="collapsed"
              data-noise-kind={nc.kind}
              data-noise-score={nc.score}
            >
              <div class="noise-folded__bar">
                <span class="noise-folded__label">{nc.label}</span>
                <span class="noise-folded__summary">{nc.summary}</span>
                <button
                  type="button"
                  class="noise-folded__score font-mono"
                  aria-expanded={signalTraceOpenId === m.id}
                  onclick={() => toggleSignalTrace(m.id)}
                  title="Inspect circuit weights and fired synapses"
                >{nc.circuitId} {fmtCircuitNum(nc.score)}</button>
                <button
                  type="button"
                  class="noise-folded__action"
                  onclick={() => toggleNoiseExpand(m.id)}
                  aria-label="Expand folded message"
                  aria-expanded="false"
                  title="Expand"
                ><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
              </div>
              {#if signalTraceOpenId === m.id}
                {@render noiseSignalTrace(nc)}
              {/if}
            </article>
          {:else}
          <article
            class={`msg msg-${m.role} min-w-0 overflow-x-hidden` + (m.role === "tool" ? " msg-tool-compact" : "")}
            data-noise-circuit={nc?.hasExcitation ? (nc.vetoedBy.length > 0 ? "vetoed" : "expanded") : undefined}
            data-id={m.id}
            data-pending={m.pending ? "1" : "0"}
            data-streaming={m.streaming ? "1" : "0"}
          >
            {#if m.role !== "tool"}
              <header class="msg-head">
                <span class="msg-head__role">
                  {m.role === "user" && isScheduledJobRunMessage(m.content) ? "Job" : m.role === "user" ? "You" : m.role === "assistant" ? "Agent" : m.role === "error" ? "Error" : "System"}
                </span>
                {#if m.timestamp}
                  {@const d = new Date(m.timestamp)}
                  <time class="msg-head__ts" datetime={d.toISOString()} title={d.toLocaleString()}>
                    {formatMsgTime(d)}
                  </time>
                {/if}
                {#if nc && nc.hasExcitation}
                  <button
                    type="button"
                    class="noise-head-chip font-mono"
                    data-vetoed={nc.vetoedBy.length > 0 ? "1" : "0"}
                    aria-expanded={signalTraceOpenId === m.id}
                    onclick={() => toggleSignalTrace(m.id)}
                    title="Inspect circuit decision signal"
                  >{nc.vetoedBy.length > 0 ? `kept · ${nc.vetoedBy[0].id.replace(/^f_/, "")} veto` : `${nc.circuitId} ${fmtCircuitNum(nc.score)}`}</button>
                  {#if nc.collapsed && expandedNoiseIds[m.id]}
                    <button
                      type="button"
                      class="noise-head-chip noise-head-chip--icon"
                      onclick={() => toggleNoiseExpand(m.id)}
                      aria-label="Collapse message"
                      aria-expanded="true"
                      title="Collapse"
                    ><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg></button>
                  {/if}
                {/if}
                {#if !m.pending && !m.streaming}
                  <button type="button" onclick={() => copyMessage(m)} class="ml-auto inline-flex h-6 w-6 items-center justify-center rounded text-fg-mut/60 hover:bg-surface-2 hover:text-fg" aria-label={copiedMessageId === m.id ? "Copied" : "Copy message as Markdown"} title={copiedMessageId === m.id ? "Copied" : "Copy as Markdown"}>
                    {#if copiedMessageId === m.id}
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg>
                    {:else}
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                    {/if}
                  </button>
                  {#if m.role === "user"}
                    <button type="button" onclick={() => retryUserMessage(m)} disabled={agentIsBusy()} class="inline-flex h-6 w-6 items-center justify-center rounded text-fg-mut/60 hover:bg-surface-2 hover:text-fg disabled:opacity-40" aria-label={agentIsBusy() ? "Retry is available when the agent is idle" : "Retry this message"} title="Retry">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>
                    </button>
                    <button type="button" onclick={() => editUserMessage(m)} class="inline-flex h-6 w-6 items-center justify-center rounded text-fg-mut/60 hover:bg-surface-2 hover:text-fg" aria-label="Edit this message" title="Edit">
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" /></svg>
                    </button>
                  {/if}
                  {#if sessionState.engine === "pi"}
                    <button type="button" onclick={() => forkFromMessage(m)} disabled={forkingMessageId !== null} class="inline-flex h-6 w-6 items-center justify-center rounded text-fg-mut/60 hover:bg-surface-2 hover:text-fg disabled:cursor-wait disabled:opacity-70" aria-label={forkingMessageId === m.id ? "Forking conversation" : "Branch off: fork conversation from this message"} title={forkingMessageId === m.id ? "Rewinding…" : "Rewind / branch from here (chat + files)"} aria-busy={forkingMessageId === m.id}>
                      {#if forkingMessageId === m.id}
                        <svg class="animate-spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>
                      {:else}
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="4" r="2"/><circle cx="18" cy="6" r="2"/><circle cx="6" cy="20" r="2"/><path d="M8 4h4a4 4 0 0 1 4 4v8"/><path d="M8 20h4a4 4 0 0 0 4-4V8"/></svg>
                      {/if}
                    </button>
                  {/if}
                {/if}
              </header>
              {#if nc && signalTraceOpenId === m.id}
                {@render noiseSignalTrace(nc)}
              {/if}
              {#if m.role === "assistant" && m.reasoning && !m.parts.some((part) => part.kind === "thinking") && !(layerBeatsByMsg[m.id]?.length || (m.streaming && liveLayerBeats.length > 0))}
                <details class="step-row" data-step="thinking" data-state="ok" use:stickyDetails={{ key: thinkingKey(m.id, "reasoning"), open: thinkingIsOpen(m.id, "reasoning"), hasManualState: thinkingKey(m.id, "reasoning") in thinkingOpen, onToggle: (next) => setThinkingOpen(m.id, "reasoning", next), onOpen: () => void loadFullMessageEntries(m.id) }}>
                  {@render stepRow("thinking", "ok", "Thinking", thinkingSummary(m.reasoning), "", traceVerdictFor(m.reasoning), m.id)}
                  <div class="step-row__body"><pre class="step-row__text">{m.reasoning}</pre></div>
                </details>
              {/if}
              <!-- Body: user messages render their content directly;
                   assistant messages walk the chronological parts array
                   so text and tool calls interleave in the order the
                   model produced them. -->
              {#if m.role === "user"}
                <div class="msg-body">{#if m.attachments && m.attachments.length}
                    <div class="mb-2 flex flex-wrap gap-2">
                      {#each m.attachments as a}
                        <img
                          src={`/api/uploads/${encodeURIComponent(a.key)}`}
                          alt={a.name || "uploaded image"}
                          class="h-20 w-20 rounded-md border border-line object-cover"
                        />
                      {/each}
                    </div>
                  {:else if m.imageCount}
                    <div class="mb-2 inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-xs text-fg-mut">{m.imageCount === 1 ? "1 image" : `${m.imageCount} images`}</div>
                  {/if}<div class="msg-user-content">{#each [userTextBlock(m.content)] as block}{@render textBlock(block)}{/each}</div></div>
                {#if reactionsByMsg[m.id]}
                  {@const ackIcon = reactionIconName(reactionsByMsg[m.id].emoji)}
                  <div class="mt-2 mr-0.5 flex justify-end">
                    {#key ackIcon}
                    <span
                      class="msg-reaction-pop msg-reaction-icon inline-flex items-center justify-center rounded-full border border-line bg-bg w-7 h-7 p-1.5 shadow-sm"
                      data-msg-reaction-icon={ackIcon}
                      title={reactionsByMsg[m.id].label ?? ackIcon}
                      aria-label={`Agent acknowledged (${reactionsByMsg[m.id].label ?? ackIcon})`}
                    >
                      {@render reactionIconSvg(ackIcon)}
                    </span>
                    {/key}
                  </div>
                {/if}
              {:else if m.role === "assistant"}
                {@const isLiveLayerHost = liveLayerHostId === m.id && liveLayerBeats.length > 0}
                {@const messageBeats = isLiveLayerHost ? mergeLayerBeats(layerBeatsByMsg[m.id], liveLayerBeats) : (layerBeatsByMsg[m.id] ?? [])}
                {@const isLayered = messageBeats.length > 0}
                {#if isLayered}
                  {@const lastBeatMs = messageBeats[messageBeats.length - 1]?.ms}
                  {@const sublayerActive = m.streaming || (isLiveLayerHost && turnIsLive)}
                  <div class="step-group" data-steps={messageBeats.length} data-layer-trace data-sublayer-drawer>
                    <details class="step-row" data-step={sublayerActive ? "tool" : "thinking"} data-state={sublayerActive ? "running" : "ok"} use:stickyDetails={{ key: `sublayer:${m.id}`, open: sublayerIsOpen(m.id), hasManualState: m.id in sublayerOpen || (m.id === "pi-partial" && liveSublayerOpen), onToggle: (next) => setSublayerOpen(m.id, next) }}>
                      {@render stepRow(sublayerActive ? "tool" : "thinking", sublayerActive ? "running" : "ok", "Sublayer", summarizeLayerBeats(messageBeats).replace(/^Layers\s*·\s*/, ""), typeof lastBeatMs === "number" ? `${lastBeatMs}ms` : "")}
                      <div class="step-row__body sublayer-drawer__body">
                        <dl class="step-row__args layer-trace__list">
                          {#each messageBeats as beat (beat.id)}
                            <div class="layer-beat" data-beat-id={beat.id}>
                              <dt class="layer-beat__key" data-layer-kind={beat.layerKind ?? beat.kind} data-route={beat.route ?? ""} data-approval={beat.approval ? "1" : "0"} data-fell-back={beat.fellBack ? "1" : "0"}>{beat.badge}{#if beat.fellBack}<span class="layer-beat__fb" title="Fell back after timeout" aria-label="fell back">*</span>{/if}</dt>
                              <dd class="layer-beat__val">
                                <span>{#if beat.slots}{beat.slots.action} {beat.slots.thing} now.{:else}{beat.text}{/if}</span>
                                <span class="layer-beat__ms">{beat.ms}ms</span>
                              </dd>
                            </div>
                          {/each}
                        </dl>
                      </div>
                    </details>
                  </div>
                {/if}
                {#if m.parts.length === 0}
                  {#if isLayered}
                    {@const frontVoice = frontLayerVoiceText(messageBeats)}
                    {#if frontVoice}
                      <div class="msg-body layer-front-voice" data-layer-voice={m.streaming ? "1" : undefined}>{frontVoice}</div>
                    {:else if !m.streaming}
                      <div class="msg-body" data-empty="1"></div>
                    {/if}
                  {:else if !m.streaming}
                    <div class="msg-body" data-empty="1"></div>
                  {/if}
                {:else}
                  {#if m.reasoning && !m.parts.some((part) => part.kind === "thinking")}
                    <div class="step-group" data-steps="1">
                      <details class="step-row" data-step="thinking" data-state="ok" use:stickyDetails={{ key: thinkingKey(m.id, "reasoning"), open: thinkingIsOpen(m.id, "reasoning"), hasManualState: thinkingKey(m.id, "reasoning") in thinkingOpen, onToggle: (next) => setThinkingOpen(m.id, "reasoning", next), onOpen: () => void loadFullMessageEntries(m.id) }}>
                        {@render stepRow("thinking", "ok", "Thinking", thinkingSummary(m.reasoning), "", traceVerdictFor(m.reasoning), m.id)}
                        <div class="step-row__body"><pre class="step-row__text">{m.reasoning}</pre></div>
                      </details>
                    </div>
                  {/if}
                  {#each groupStepRuns(groupParts(m.parts)) as run, runIdx (stepRunKey(run, runIdx))}
                    {#if run.kind === "text"}
                      <div class="msg-body">{@render textBlock(run.block)}</div>
                    {:else}
                    {@const runKey = stepRunKey(run, runIdx)}
                    {@const groupSummary = summarizeStepRun(
                      run.blocks as StepGroupBlock[],
                      (tool) => tool.name === "ask_user" || resolveToolResultWidget(tool.result, tool.name).kind === "decision",
                    )}
                    <div class="step-group" data-steps={run.blocks.length}>
                    {#if groupSummary.shouldCollapse}
                      <details
                        class="step-row step-group__fold"
                        data-step="group"
                        data-state={groupSummary.state}
                        data-tool-count={groupSummary.toolCount}
                        use:stickyDetails={{
                          key: stepGroupKey(m.id, runKey),
                          open: stepGroupIsOpen(m.id, runKey, groupSummary.autoOpen),
                          hasManualState: stepGroupKey(m.id, runKey) in stepGroupOpen,
                          onToggle: (next) => setStepGroupOpen(m.id, runKey, next),
                          onOpen: () => void loadFullMessageEntries(m.id),
                        }}
                      >
                        {@render stepRow("tool", groupSummary.state, groupSummary.label, groupSummary.summary, groupSummary.elapsed, traceVerdictForBlocks(run.blocks as StepGroupBlock[]), m.id, pendingToolIds(run.blocks as StepGroupBlock[]))}
                        <div class="step-group__items">
                          {#each run.blocks as block, offset (stepBlockKey(block, run.start + offset))}
                          {@const blockIdx = run.start + offset}
                          {#if block.kind === "thinking"}
                            <details class="step-row" data-step="thinking" data-state="ok" data-thinking-step={blockIdx} use:stickyDetails={{ key: thinkingKey(m.id, blockIdx), open: thinkingIsOpen(m.id, blockIdx), hasManualState: thinkingKey(m.id, blockIdx) in thinkingOpen, onToggle: (next) => setThinkingOpen(m.id, blockIdx, next), onOpen: () => void loadFullMessageEntries(m.id) }}>
                              {@render stepRow("thinking", "ok", "Thinking", thinkingSummary(block.text), "", traceVerdictFor(block.text), m.id)}
                              <div class="step-row__body"><pre class="step-row__text">{block.text}</pre></div>
                            </details>
                          {:else if block.kind === "tools"}
                            <div class="msg-tools" data-count={block.tools.length}>
                              {#each block.tools as tool, toolIdx (tool.id || `${m.id}-tool-${blockIdx}-${toolIdx}`)}
                                {@const resolved = resolveToolResultWidget(tool.result, tool.name)}
                                {@const isSuppressedCandidate = resolved.kind === "reusable-tool-candidate" && !visibleReusableCandidateIds.has(tool.id)}
                                {@const effectiveKind = isSuppressedCandidate ? "raw-text" : resolved.kind}
                                {@const toolSafety = traceVerdictForTool(tool)}
                                {@const toolInputSafety = traceVerdictForToolInput(tool)}
                                {@const toolResultSafety = traceVerdictForToolResult(tool)}
                                <details class="step-row tool-call" data-step="tool" data-tool-id={tool.id} data-state={tool.state} data-tool-widget={effectiveKind} data-suppressed-candidate={isSuppressedCandidate ? "1" : "0"} use:stickyDetails={{ key: `tool:${tool.id}`, open: !isSuppressedCandidate && toolIsOpen(tool, effectiveKind), hasManualState: tool.id in toolOpen, onToggle: (next) => setToolOpen(tool.id, next) }}>
                                  {@render stepRow("tool", toolRowState(tool.state), tool.name, toolArgSummary(tool.name, tool.arguments), tool.elapsedText, toolSafety, m.id, pendingToolIds([{ kind: "tools", tools: [tool] }]))}
                                  <div class="step-row__body">
                                    {#if effectiveKind !== "decision"}{@render toolArgs(tool.arguments, toolInputSafety, m.id)}{/if}
                                    <div class="step-row__section-label step-row__section-label--row"><span>Result</span>{#if toolResultSafety}<TraceSafetyDot verdict={toolResultSafety} compact={true} onFalsePositive={(v) => recordTraceSafetyFalsePositive(v, { turnId: m.id })} />{/if}</div>
                                    {#if tool.state === "pending"}
                                      <pre class="tool-call__result step-row__waiting">Waiting for the result…</pre>
                                    {:else if isSuppressedCandidate}
                                      <pre class="tool-call__result" data-tool-widget="raw-text">{formatToolResult(tool.result)}</pre>
                                    {:else}
                                      <ToolResultWidget result={tool.result} toolName={tool.name} />
                                    {/if}
                                  </div>
                                </details>
                              {/each}
                            </div>
                          {/if}
                          {/each}
                        </div>
                      </details>
                    {:else}
                      {#each run.blocks as block, offset (stepBlockKey(block, run.start + offset))}
                      {@const blockIdx = run.start + offset}
                      {#if block.kind === "thinking"}
                        <details class="step-row" data-step="thinking" data-state="ok" data-thinking-step={blockIdx} use:stickyDetails={{ key: thinkingKey(m.id, blockIdx), open: thinkingIsOpen(m.id, blockIdx), hasManualState: thinkingKey(m.id, blockIdx) in thinkingOpen, onToggle: (next) => setThinkingOpen(m.id, blockIdx, next), onOpen: () => void loadFullMessageEntries(m.id) }}>
                          {@render stepRow("thinking", "ok", "Thinking", thinkingSummary(block.text), "", traceVerdictFor(block.text), m.id)}
                          <div class="step-row__body"><pre class="step-row__text">{block.text}</pre></div>
                        </details>
                      {/if}
                      {/each}
                    {/if}
                    </div>
                    {/if}
                  {/each}
                {/if}
              {:else}
                <div class="msg-body">{m.content}</div>
              {/if}
            {:else}
              <!-- Legacy tool-role message (history replay). Route it through
                   the same trusted registry as native assistant tool parts. -->
              {@const toolName = historicalToolName(m.content)}
              {@const resultWidget = resolveToolResultWidget(m.content, toolName)}
              <details class="step-row tool-call tool-call--replay" data-step="tool" data-state="done" data-tool-widget={resultWidget.kind} open={resultWidget.kind !== "raw-text"}>
                {@render stepRow("tool", "ok", toolName, "from history", "", traceVerdictForToolResult({ id: m.id, name: toolName, result: m.content }), m.id)}
                <div class="step-row__body"><ToolResultWidget result={m.content} {toolName} /></div>
              </details>
            {/if}
            {#if m.role === "assistant" && m.parts.length > 0 && !m.streaming}
              {@const turnArtifacts = collectTurnArtifacts(m.parts, cachedToolWidget)}
              {#if turnArtifacts.show}
                <details class="artifact-tray" data-turn-artifacts={turnArtifacts.count}>
                  <summary class="artifact-tray__summary">
                    <span class="artifact-tray__count">{turnArtifacts.count} {turnArtifacts.count === 1 ? "artifact" : "artifacts"} generated</span>
                    {#if turnArtifacts.summary}
                      <span class="artifact-tray__kinds">{turnArtifacts.summary}</span>
                    {/if}
                  </summary>
                  <div class="artifact-tray__list">
                    {#each turnArtifacts.items as art (art.key)}
                      {@const rowKey = `${m.id}:${art.key}`}
                      {@const rowExpanded = openTrayItems[rowKey] === true}
                      <div class="artifact-tray__item" data-artifact-kind={art.widget.kind}>
                        <div class="artifact-tray__row">
                          <span class="artifact-tray__kind">{art.kindLabel}</span>
                          <span class="artifact-tray__title">{art.title}</span>
                          {#if art.updates > 1}
                            <span class="artifact-tray__meta">updated {art.updates}x</span>
                          {/if}
                          <button
                            type="button"
                            class="artifact-tray__btn"
                            onclick={() => toggleTrayItem(rowKey)}
                            aria-label={rowExpanded ? "Hide artifact preview" : "Show artifact preview"}
                            aria-expanded={rowExpanded}
                            title={rowExpanded ? "Hide" : "Show"}
                          >
                            {#if rowExpanded}
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>
                            {:else}
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                            {/if}
                          </button>
                        </div>
                        {#if rowExpanded}
                          <div class="artifact-tray__preview">
                            <ToolResultWidget result={art.result} toolName={art.toolName} />
                          </div>
                        {/if}
                      </div>
                    {/each}
                  </div>
                </details>
              {/if}
            {/if}
            {#if showsTurnDuration(m, mIdx) || showsWaitingDuration(m, mIdx)}
              {@const showRan = showsTurnDuration(m, mIdx)}
              {@const showWait = showsWaitingDuration(m, mIdx)}
              {@const waitAnchor = showWait ? waitingSinceMs(m) : null}
              <div class="msg-duration" data-wait-timer={showWait ? "1" : undefined} title="Time from your message to the end of this turn">
                {#if showRan}Ran for {formatTurnDuration(m.durationMs)}{/if}{#if showRan && showWait} · {/if}{#if showWait && waitAnchor !== null}<span data-waiting-elapsed>Waiting {formatWaitDuration(waitingNowMs - waitAnchor)}</span>{/if}
              </div>
            {/if}
            {#if showTurnMetrics && turnMetricsByMsg[m.id]}
              <div class="text-[11px] font-mono text-fg-mut mt-1" data-layer-metrics>{formatTurnLayerMetrics(turnMetricsByMsg[m.id])}</div>
            {/if}
          </article>
          {/if}
          {/if}
        {/each}

        <!-- Toasts (system / error) render AFTER messages so a transient
             notice sits in chronological position, never pinned above newer
             history. -->
        {#each binding.followsTab ? toastBus.pending : [] as t, toastIdx (`${t.id}-${toastIdx}`)}
          <article class={`msg msg-${t.kind}`}>
            <header class="msg-head">
              <span class="msg-head__role">{t.kind === "error" ? "Error" : "System"}</span>
            </header>
            <div class="msg-body">{t.text}</div>
          </article>
        {/each}

        {#if liveLayerBeats.length > 0 && liveLayerHostId === null}
          {@const latestLiveBeat = liveLayerBeats[liveLayerBeats.length - 1]}
          <article class="msg msg-assistant min-w-0 overflow-x-hidden" data-layer-voice role="status" aria-live="polite">
            <header class="msg-head">
              <span class="msg-head__role">Agent</span>
            </header>
            <div class="step-group" data-steps={liveLayerBeats.length} data-sublayer-drawer>
              <details class="step-row" data-step="tool" data-state="running" use:stickyDetails={{ key: "sublayer:pi-partial", open: liveSublayerOpen, hasManualState: liveSublayerOpen, onToggle: (next) => setSublayerOpen("pi-partial", next) }}>
                {@render stepRow("tool", "running", "Sublayer", summarizeLayerBeats(liveLayerBeats).replace(/^Layers\s*·\s*/, ""), `${latestLiveBeat.ms}ms`)}
                <div class="step-row__body">
                  <dl class="step-row__args layer-trace__list">
                    {#each liveLayerBeats as beat (beat.id)}
                      <div class="layer-beat" data-beat-id={beat.id}>
                        <dt class="layer-beat__key" data-layer-kind={beat.layerKind ?? beat.kind} data-route={beat.route ?? ""} data-approval={beat.approval ? "1" : "0"} data-fell-back={beat.fellBack ? "1" : "0"}>{beat.badge}{#if beat.fellBack}<span class="layer-beat__fb" title="Fell back after timeout" aria-label="fell back">*</span>{/if}</dt>
                        <dd class="layer-beat__val">
                          <span>{#if beat.slots}{beat.slots.action} {beat.slots.thing} now.{:else}{beat.text}{/if}</span>
                          <span class="layer-beat__ms">{beat.ms}ms</span>
                        </dd>
                      </div>
                    {/each}
                  </dl>
                </div>
              </details>
            </div>
            {#if liveFrontVoice}
              {#key liveFrontVoice}
                <div class="msg-body layer-front-voice layer-voice-swap">{liveFrontVoice}</div>
              {/key}
            {/if}
          </article>
        {/if}

        {#if piCompacting}
          <div class="msg ctx-chat-banner" data-compacting-banner role="status" aria-live="polite">
            <span class="ctx-chat-banner__dot" aria-hidden="true"></span>
            <span class="ctx-chat-banner__text">Compacting conversation…</span>
            <span class="ctx-chat-banner__sub">Summarizing older turns, keeping recent context</span>
            <button type="button" class="ctx-chat-banner__link" onclick={() => { const id = currentSessionId(); if (id) window.dispatchEvent(new CustomEvent("my-ax:agent-settings-open", { detail: { sessionId: id, title: sessionState.title, section: "context" } })); }}>
              Inspect
            </button>
          </div>
        {/if}

        {#if (turnIsLive && taskElapsedText) || thinkingVisible}
          <div class="msg msg-duration msg-duration--running" data-task-timer role="status" aria-label={taskElapsedText ? `Running for ${taskElapsedText}` : "Agent is thinking"} aria-live="off">
            <span class="agent-thinking" aria-hidden="true"><span class="agent-thinking__dot"></span><span class="agent-thinking__dot"></span><span class="agent-thinking__dot"></span></span>
            {#if taskElapsedText}<span>Running for {taskElapsedText}</span>{/if}
            {#if liveLayerHostId !== null && liveFrontVoice}
              <span class="layer-voice-sep" aria-hidden="true">·</span>
              {#key liveFrontVoice}
                <span class="layer-voice-ticker" data-layer-voice="1">{liveFrontVoice}</span>
              {/key}
            {/if}
            {#if turnIsLive && sendStatus !== "running" && sendStatus !== "thinking"}<button type="button" class="msg-duration__stop" data-stop-turn onclick={requestStopTurn}>Stop</button>{/if}
          </div>
        {/if}
        {#if terminalOpen}
          {#if TerminalComp}
            <TerminalComp onClose={() => (terminalOpen = false)} />
          {/if}
        {/if}
      </main>

      <div
        class="scroll-fab-anchor"
        data-scroll-state={scrollToBottomVisible ? "detached" : "glued"}
        data-streaming={turnIsLive ? "1" : "0"}
      >
        <div
          class="scroll-glue-hairline"
          data-scroll-glue="1"
          data-visible={!scrollToBottomVisible && (messages.length > 0 || turnIsLive) ? "1" : "0"}
          data-streaming={turnIsLive ? "1" : "0"}
          aria-hidden="true"
        ></div>
        {#if scrollToBottomVisible}
          <button
            type="button"
            onclick={() => pinToLatest()}
            data-scroll-latest="1"
            data-streaming-below={turnIsLive ? "1" : "0"}
            class="scroll-fab rounded-full ring ring-line bg-bg/95 shadow-raise min-w-11 h-11 px-3 text-fg text-sm hover:ring-brand/60 flex items-center gap-1.5"
            aria-label={unreadWhileAway > 0 ? `Scroll to latest message, ${unreadWhileAway} unread` : turnIsLive ? "Scroll to latest streaming message" : "Scroll to latest message"}
            title={turnIsLive ? "Follow live stream" : "Scroll to latest"}
          >
            {#if turnIsLive}<span class="scroll-fab__live-dot" data-scroll-live-dot="1" aria-hidden="true"></span>{/if}
            <span aria-hidden="true" class="text-xl leading-none">↓</span>
            {#if unreadWhileAway > 0}<span data-unread-count>{unreadWhileAway}</span>{/if}
          </button>
        {/if}
      </div>

      <!-- Composer -->
      <div bind:this={composerEl} class="flex-none bg-bg" class:hidden={composerHidden} inert={bootstrapPending || sessionResumeVisible} data-composer-target={binding.followsTab ? composerRoute.target : "embedded"}>
        {#if queuedMessages.length > 0}
          <div class="w-full min-w-0 max-w-[52rem] mx-auto px-3 sm:px-6 lg:px-8 pt-2" aria-label="Queued message">
            <div class="queued-messages-list" data-queued-list="1">
              <div class="queued-message-row rounded-2xl ring ring-line bg-bg-alt text-sm">
                <div
                  bind:this={queuedScrollEl}
                  class="queued-message-scroll"
                  onscroll={updateQueuedThumb}
                >
                  <button
                    type="button"
                    class="queued-message-row__text w-full text-left whitespace-pre-wrap break-words text-fg leading-relaxed"
                    title="Click or press ↑ to edit"
                    onclick={() => void recallQueueForEditing()}
                  >{mergedQueuedText}</button>
                </div>
                {#if queuedThumb.show}
                  <div class="queued-scrollbar" aria-hidden="true">
                    <div
                      class="queued-scrollbar__thumb"
                      style={`top:${queuedThumb.topPct}%;height:${queuedThumb.heightPct}%;`}
                    ></div>
                  </div>
                {/if}
                <button
                  type="button"
                  class="queued-message-row__close text-fg-mut hover:text-fg inline-flex items-center justify-center rounded-full"
                  aria-label="Clear queued message"
                  onclick={() => void clearQueued()}
                >×</button>
              </div>
            </div>
          </div>
        {/if}
        {#if activeBaroLoop}
          <div
            class="w-full min-w-0 max-w-[52rem] mx-auto px-3 sm:px-6 lg:px-8 pt-2"
            data-baro-loop={activeBaroLoop.id}
            use:replyPromptCosmAction={{
              spec: activeBaroLoop.spec,
              tone: "danger",
              onSend: (val) => {
                dismissedBaroId = activeBaroLoop.id;
                if (val === "__baro_stop__") { requestStopTurn(); return; }
                void sendPromptChoice(val);
              },
              onModify: () => { dismissedBaroId = activeBaroLoop.id; inputEl?.focus(); },
              onDismiss: () => { dismissedBaroId = activeBaroLoop.id; },
            }}
          ></div>
        {:else if pendingDecision && dismissedDecisionId !== pendingDecision.id && Array.isArray(pendingDecision.options) && pendingDecision.options.length > 0}
          <div
            data-locked-decision={pendingDecision.id}
            class="w-full min-w-0 max-w-[52rem] mx-auto px-3 sm:px-6 lg:px-8 pt-2"
            use:replyPromptCosmAction={{
              spec: {
                kind: "choice",
                prompt: pendingDecision.question,
                options: pendingDecision.options.map((opt) => ({ label: opt, value: opt })),
              },
              locked: true,
              onSend: (val) => void answerLockedDecision(val),
              onModify: () => {
                if (pendingDecision) void focusDecision(pendingDecision.id, decisionFocusEnv());
                inputEl?.focus();
              },
              onDismiss: () => {},
              onJump: () => {
                if (!pendingDecision) return;
                const id = pendingDecision.id;
                const href = pendingDecision.href;
                void focusDecision(id, decisionFocusEnv()).then((found) => {
                  if (!found && href.startsWith("/")) location.assign(href);
                });
              },
            }}
          ></div>
        {:else if activeReplyPrompt}
          <div
            data-question-prompt
            class="w-full min-w-0 max-w-[52rem] mx-auto px-3 sm:px-6 lg:px-8 pt-2"
            use:replyPromptCosmAction={{
              spec: activeReplyPrompt,
              onSend: sendPromptChoice,
              onModify: modifyPromptChoice,
              onDismiss: () => { dismissedPrompt = promptKey; },
            }}
          ></div>
        {/if}
        <form
          bind:this={formEl}
          onsubmit={onSubmit}
          class="safe-area-composer w-full min-w-0 max-w-[52rem] mx-auto px-3 sm:px-6 lg:px-8 pt-1.5 pb-2.5 sm:pb-3"
          autocomplete="off"
        >
          <input
            bind:this={imageFileEl}
            type="file"
            multiple
            class="hidden"
            onchange={onImageInputChange}
          />
          <div
            bind:this={composerAuraTargetEl}
            class="grok-composer"
            data-composer-state={composerVisualState}
            data-lock-aura-mood={composerAuraMood}
            data-voice-live={voiceBarLive ? "1" : "0"}
            data-voice-tone={voiceBarLive ? voiceBarPresentation.tone : undefined}
          >
            <canvas
              class="grok-composer__aura"
              aria-hidden="true"
              use:composerAuraAction={{ target: composerAuraTargetEl, mood: composerAuraMood, surface: "composer", sessionId: readTabSession() || null, signals: composerAuraSignals }}
            ></canvas>
            <div class="grok-composer__left" data-menu-open={plusMenuOpen ? "1" : "0"}>
              {#if cameraOn}
                <button
                  type="button"
                  onclick={captureFrame}
                  class="grok-composer__circle grok-composer__circle--active"
                  data-camera-button="1"
                  aria-label="Capture a webcam frame for the agent"
                  title="Capture frame"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                  </svg>
                </button>
              {:else}
                <div class="relative flex-none">
                  {#if plusMenuOpen}
                    <button type="button" class="fixed inset-0 z-40 cursor-default" aria-label="Close menu" onclick={closePlusMenu}></button>
                    <div
                      class="absolute bottom-full left-0 z-50 mb-2.5 min-w-[10.5rem] overflow-hidden rounded-xl ring ring-line bg-bg shadow-lg"
                      role="menu"
                      aria-label="Add to message"
                    >
                      <button type="button" role="menuitem" onclick={plusAddFile}
                        class="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-fg hover:bg-bg-alt">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                        Add file
                      </button>
                      <button type="button" role="menuitem" onclick={plusCamera}
                        class="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-fg hover:bg-bg-alt">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
                        Camera
                      </button>
                    </div>
                  {/if}
                  <button
                    type="button"
                    onclick={togglePlusMenu}
                    class="grok-composer__circle"
                    data-open={plusMenuOpen ? "1" : "0"}
                    data-plus-button="1"
                    aria-haspopup="menu"
                    aria-expanded={plusMenuOpen}
                    aria-label="Add file or camera"
                    title="Add…"
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                  </button>
                </div>
              {/if}
            </div>

            <div class="grok-composer__input relative min-w-0">
              {#if !voiceEnabled && !voiceStarting && !voiceReconnecting && !voiceError}
                <SlashMenu bind:this={slashMenu} input={inputEl} text={composerText} sessionId={readTabSession() || null} onReplace={applySlashReplacement} onRun={runSlashCommand} />
              {/if}
              {#if cameraOn}
                <div class="webcam-preview" data-camera-preview="1">
                  <!-- svelte-ignore a11y_media_has_caption -->
                  <video bind:this={cameraEl} class="webcam-preview__video" muted playsinline autoplay aria-label="Your webcam preview"></video>
                  <div class="webcam-preview__hint">Camera on — tap the camera button to capture a frame for the agent.</div>
                  <button type="button" class="webcam-preview__stop" onclick={stopCamera} aria-label="Turn off webcam" title="Turn off camera">×</button>
                </div>
              {/if}
              {#if voiceError}
                <div class="voice-mode-error" data-voice-error-banner="1" role="alert">
                  <span class="voice-mode-error__text">{voiceError}</span>
                  {#if voiceErrorRetryable}
                    <button type="button" class="voice-mode-error__btn" onclick={retryVoiceNow}>Reconnect</button>
                  {/if}
                  <button type="button" class="voice-mode-error__close" onclick={dismissVoiceError} aria-label="Dismiss voice error">×</button>
                </div>
              {:else if voiceEnabled}
                <div
                  class="voice-mode-active"
                  data-voice-status={voiceReconnecting ? "reconnecting" : voiceStatus}
                  data-voice-tone={voiceBarPresentation.tone}
                  aria-live="polite"
                  role="status"
                >
                  <div class="voice-mode-active__top">
                    <span class="voice-mode-active__status">
                      <span class="voice-eq" aria-hidden="true">
                        <span class="voice-eq__bar"></span>
                        <span class="voice-eq__bar"></span>
                        <span class="voice-eq__bar"></span>
                      </span>
                      <span class="voice-mode-active__label">{voiceBarPresentation.statusLabel}</span>
                    </span>
                    <div class="voice-model-picker" title={findVoiceTtsModel(voiceTts.model)?.label ?? voiceTts.model}>
                      <span class="voice-model-picker__pill" aria-hidden="true">
                        <span class="voice-model-picker__text">{voiceShortModelLabel}</span>
                        <svg class="voice-model-picker__chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>
                      </span>
                      <select
                        class="voice-model-picker__native"
                        aria-label="TTS voice model"
                        value={voiceTts.model}
                        onchange={(e) => {
                          const nextModel = (e.currentTarget as HTMLSelectElement).value;
                          const opt = findVoiceTtsModel(nextModel);
                          persistVoiceTts({ model: nextModel, speaker: opt?.defaultSpeaker ?? voiceTts.speaker });
                        }}
                      >
                        {#each VOICE_TTS_MODELS as opt (opt.id)}
                          <option value={opt.id}>{opt.label}</option>
                        {/each}
                      </select>
                    </div>
                  </div>
                  <span
                    class="voice-mode-active__interim"
                    data-live-interim={voiceBarPresentation.isLiveInterim ? "1" : "0"}
                  >{voiceBarPresentation.caption}</span>
                </div>
              {:else if voiceStarting || voiceReconnecting}
                <div
                  class="voice-mode-active"
                  data-voice-status={voiceReconnecting ? "reconnecting" : "idle"}
                  data-voice-tone={voiceBarPresentation.tone}
                  aria-live="polite"
                  role="status"
                >
                  <div class="voice-mode-active__top">
                    <span class="voice-mode-active__status">
                      <span class="voice-eq" aria-hidden="true">
                        <span class="voice-eq__bar"></span>
                        <span class="voice-eq__bar"></span>
                        <span class="voice-eq__bar"></span>
                      </span>
                      <span class="voice-mode-active__label">{voiceBarPresentation.statusLabel}</span>
                    </span>
                  </div>
                  <span class="voice-mode-active__interim" data-live-interim="0">{voiceBarPresentation.caption}</span>
                </div>
              {:else}
                {#if pendingFiles.length > 0 || pendingLargePastes.length > 0 || uploadingCount > 0}
                  <div class="grok-composer__chips" data-pending-files="1">
                    {#each pendingFiles as f, idx (`${f.path}-${idx}`)}
                      <span class="grok-composer__chip" title={f.path}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                        <span class="truncate max-w-[14rem]">{f.name}</span>
                        <button type="button" onclick={() => removePendingFile(idx)} aria-label={`Remove ${f.name}`}>×</button>
                      </span>
                    {/each}
                    {#each pendingLargePastes as paste (paste.id)}
                      <span class="grok-composer__chip" data-large-paste-chip="1" title={`${paste.name} · ${formatByteSize(paste.bytes)}`}>
                        <span class="truncate max-w-[14rem]">{paste.name} ({formatByteSize(paste.bytes)})</span>
                        <button type="button" onclick={() => inlineLargePaste(paste.id)} aria-label={`Paste ${paste.name} inline`}>inline</button>
                        <button type="button" onclick={() => removeLargePaste(paste.id)} aria-label={`Remove ${paste.name}`}>×</button>
                      </span>
                    {/each}
                    {#if uploadingCount > 0}
                      <span class="grok-composer__chip grok-composer__chip--mut" data-uploading="1">Uploading {uploadingCount}…</span>
                    {/if}
                  </div>
                {/if}
                {#if pendingAttachments.length > 0}
                  <span class="text-xs text-fg-mut" role="status">{pendingAttachments.length}/32 images · {((pendingAttachments.reduce((sum,a)=>sum+(a.visionBytes??0),0))/1048576).toFixed(1)} / 12 MiB optimized</span>
                  <div class="grok-composer__chips">
                    {#each pendingAttachments as a, idx (`${a.key}-${idx}`)}
                      <span class="grok-composer__chip">
                        <span class="truncate max-w-[14rem]">{a.name || "image"}</span>
                        <button
                          type="button"
                          onclick={() => removeAttachment(idx)}
                          aria-label="Remove image"
                        >×</button>
                      </span>
                    {/each}
                  </div>
                {/if}
                <div class="grok-composer__textarea-wrap">
                  <!-- Safari guesses an unlabelled field's type from the text around it, so a chat about names or addresses offered the owner's contact card. It ignores aria-label and autocomplete="off". -->
                  <label for={composerInputId} class="sr-only" aria-hidden="true">Message</label>
                  <textarea
                    id={composerInputId}
                    autocomplete="off"
                    bind:this={inputEl}
                    bind:value={composerText}
                    oninput={onInputInput}
                    onkeydown={onInputKeydown}
                    onpaste={onInputPaste}
                    rows={1}
                    placeholder={composerPromptPlaceholder}
                    aria-describedby={composerShortcutId}
                    class="grok-composer__textarea text-base sm:text-[15px]"
                    aria-label="Message"
                  ></textarea>
                  {#if replyGuess && isMobileComposer()}
                    <button
                      type="button"
                      class="grok-composer__reply-use"
                      data-reply-use="1"
                      aria-label="Use suggested reply"
                      onclick={acceptMobileReply}
                    >Use</button>
                  {/if}
                  {#if showReplySpinner}
                    <span class="grok-composer__reply-spinner" data-reply-spinner="1" role="status" aria-label="Generating reply suggestion">
                      <span class="grok-composer__reply-spinner-ring" aria-hidden="true"></span>
                    </span>
                  {/if}
                </div>
              {/if}
            </div>

            <div class="grok-composer__right" data-popover-open={stopConfirmOpen ? "1" : "0"} bind:this={stopButtonWrapEl}>
              {#if stopConfirmOpen}
                <div
                  bind:this={stopPopoverEl}
                  class="stop-confirm-popover"
                  role="dialog"
                  aria-label="Confirm stop"
                  data-stop-confirm-popover="1"
                >
                  <p class="stop-confirm-popover__title">Stop current turn?</p>
                  <p class="stop-confirm-popover__hint">Double-click Stop next time to cancel right away.</p>
                  <div class="stop-confirm-popover__actions">
                    <button
                      type="button"
                      class="stop-confirm-popover__btn stop-confirm-popover__btn--cancel"
                      data-stop-cancel="1"
                      onclick={() => stopConfirmController.cancel()}
                    >Cancel</button>
                    <button
                      type="button"
                      class="stop-confirm-popover__btn stop-confirm-popover__btn--stop"
                      data-stop-confirm="1"
                      disabled={stopInFlight}
                      onclick={() => stopConfirmController.confirm()}
                    >Stop</button>
                  </div>
                </div>
              {/if}
              <button
                type={primaryAction === "send" ? "submit" : "button"}
                onclick={onPrimaryButtonClick}
                data-status={sendStatus}
                data-primary-action={primaryAction}
                data-stop-confirm-open={primaryAction === "stop" && stopConfirmOpen ? "1" : "0"}
                data-voice-active={voiceEnabled || voiceStarting ? "1" : "0"}
                style={voiceEnabled ? `--voice-level: ${Math.max(0.16, Math.min(1, voiceOutputLevel * 8))}` : undefined}
                disabled={primaryAction === "disabled" || primaryAction === "error-disabled"}
                class="grok-composer__primary"
                aria-expanded={primaryAction === "stop" ? stopConfirmOpen : undefined}
                aria-label={primaryAction === "retry" ? (voiceError ? "Voice error — tap to reconnect" : "Offline — tap to retry") : primaryAction === "error-disabled" ? "Voice unavailable" : primaryAction === "disabled" ? "Connecting…" : primaryAction === "stop" ? "Cancel message" : primaryAction === "voice" ? (voiceEnabled ? "End voice conversation" : "Start voice conversation") : "Send message"}
                title={primaryAction === "retry" ? (voiceError ? "Voice error — tap to reconnect" : "Offline — tap to retry") : primaryAction === "error-disabled" ? (voiceError || "Unavailable") : primaryAction === "disabled" ? "Reconnecting…" : primaryAction === "stop" ? "Stop turn (double-click to stop immediately)" : primaryAction === "voice" ? (voiceEnabled ? "End voice mode" : "Start voice mode") : "Send (Enter)"}
              >
                {#if primaryAction === "stop"}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="6" width="12" height="12" rx="2.5" />
                  </svg>
                {:else if primaryAction === "send"}
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M22 2 11 13" />
                    <path d="m22 2-7 20-4-9-9-4Z" />
                  </svg>
                {:else if primaryAction === "retry"}
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                {:else if primaryAction === "error-disabled"}
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <line x1="12" y1="8" x2="12" y2="12" />
                    <line x1="12" y1="16" x2="12.01" y2="16" />
                  </svg>
                {:else if voiceEnabled}
                  <span class="voice-mode-button__live" aria-hidden="true"></span>
                {:else}
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
                    <line x1="4" y1="10" x2="4" y2="14" />
                    <line x1="8" y1="7" x2="8" y2="17" />
                    <line x1="12" y1="4" x2="12" y2="20" />
                    <line x1="16" y1="7" x2="16" y2="17" />
                    <line x1="20" y1="10" x2="20" y2="14" />
                  </svg>
                {/if}
              </button>
            </div>
          </div>
          <p id={composerShortcutId} class="sr-only">{isMobileComposer() ? "Return for new line, tap Send to send" : "Enter to send, Shift + Enter for new line"}</p>
        </form>
      </div>
    </div>

  </div>
</div>

<ImageLightbox />
<dialog bind:this={manualCopyDialog} aria-label="Clipboard unavailable" class="m-auto rounded-xl bg-bg text-fg p-4" onclose={() => manualCopyField.value = ""}>
  <p>Clipboard unavailable. Copy the selected text manually.</p>
  <textarea bind:this={manualCopyField} aria-label="Copy manually" readonly rows="6" class="w-full"></textarea>
  <button type="button" onclick={() => manualCopyDialog.close()}>Close</button>
</dialog>

{#snippet reactionIconSvg(icon: ReactionIconName)}
  {#if icon === "wrench" || icon === "hammer"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>
  {:else if icon === "check"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
  {:else if icon === "zap"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
  {:else if icon === "terminal"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
  {:else if icon === "search"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
  {:else if icon === "rocket"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/></svg>
  {:else if icon === "palette"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.43-.18-.83-.44-1.12-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2z"/></svg>
  {:else if icon === "flask"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/></svg>
  {:else if icon === "eraser"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/></svg>
  {:else if icon === "calendar"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
  {:else if icon === "send"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
  {:else if icon === "brain"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z"/></svg>
  {:else if icon === "folder"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
  {:else if icon === "globe"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
  {:else if icon === "image"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
  {:else if icon === "thumb"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>
  {:else if icon === "hand" || icon === "hand-stop"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 11V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2 2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2 2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>
  {:else if icon === "alert"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
  {:else if icon === "stop"}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
  {:else}
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>
  {/if}
{/snippet}

{#snippet noiseSignalTrace(nc: NoiseCircuitDecision)}
  <div class="noise-trace font-mono" data-noise-trace="1">
    <div class="noise-trace__head">
      <span>{nc.circuitId}</span>
      <span>bias {fmtCircuitNum(nc.bias)}</span>
      <span>score {fmtCircuitNum(nc.score)}</span>
      <span>threshold {fmtCircuitNum(nc.threshold)}</span>
      <span
        class="noise-trace__verdict"
        data-collapsed={nc.collapsed ? "1" : "0"}
        role="img"
        aria-label={nc.collapsed ? "Verdict: collapse" : "Verdict: keep open"}
        title={nc.collapsed ? "Verdict: collapse" : "Verdict: keep open"}
      >
        {#if nc.collapsed}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 14 5-5 5 5"/><line x1="6" y1="6" x2="18" y2="6"/></svg>
        {:else}
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5"/><line x1="6" y1="18" x2="18" y2="18"/></svg>
        {/if}
      </span>
    </div>
    <ul class="noise-trace__list">
      {#each nc.fired as syn (syn.id)}
        <li data-polarity={syn.polarity}>
          <span class="noise-trace__syn">{syn.id}</span>
          <span class="noise-trace__math">{syn.value} × {fmtCircuitNum(syn.weight)} = {fmtCircuitNum(syn.contrib)}</span>
          <span class="noise-trace__why">{syn.why}</span>
        </li>
      {/each}
    </ul>
  </div>
{/snippet}

{#snippet stepRow(step: "thinking" | "tool", state: ToolRowState, label: string, summary: string, elapsed: string, safety?: TraceSafetyVerdict | null, turnId?: string, stopIds: readonly string[] = [])}
  <summary class="step-row__summary">
    <span class="step-row__status" data-status={state} role="img" aria-label={step === "thinking" ? "Thinking" : TOOL_ROW_STATUS_LABEL[state]} title={step === "thinking" ? "Thinking" : TOOL_ROW_STATUS_LABEL[state]}>
      {#if step === "thinking"}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/></svg>
      {:else if state === "running"}
        <svg class="animate-spin" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>
      {:else if state === "error"}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      {:else}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
      {/if}
    </span>
    <span class="step-row__name tool-call__name">{label}</span>
    <span class="step-row__summary-text">{summary}</span>
    <span class="step-row__elapsed" aria-label="elapsed">{elapsed}</span>
    {#if stopIds.length}
      {@const stopping = stopIds.every((id) => stoppingTools[id])}
      <button type="button" class="step-row__stop" disabled={stopping} aria-label={`Stop ${label}`} title="Stop this and let the agent carry on" onclick={(event) => void stopTools(event, stopIds)}>{stopping ? "Stopping" : "Stop"}</button>
    {/if}
    {#if safety}<TraceSafetyDot verdict={safety} compact={true} onFalsePositive={turnId ? (v) => recordTraceSafetyFalsePositive(v, { turnId }) : undefined} />{/if}
    <svg class="step-row__chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
  </summary>
{/snippet}

{#snippet toolArgs(args: unknown, safety?: TraceSafetyVerdict | null, turnId?: string)}
  {@const fields = toolArgFields(args)}
  {#if fields.length}
    <div class="step-row__section-label step-row__section-label--row"><span>Input</span>{#if safety}<TraceSafetyDot verdict={safety} compact={true} onFalsePositive={turnId ? (v) => recordTraceSafetyFalsePositive(v, { turnId }) : undefined} />{/if}</div>
    <dl class="step-row__args">
      {#each fields as field (field.key)}
        <dt>{field.key}</dt>
        <dd class:step-row__arg-block={field.block}>{field.value}</dd>
      {/each}
    </dl>
  {/if}
{/snippet}

{#snippet textBlock(block: { text: string; rendered?: string })}
  {#if block.rendered}
                          <div class="prose prose-invert prose-sm max-w-none min-w-0 break-words [overflow-wrap:anywhere] [&_pre]:max-w-full [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto" use:decorateCodeTrust={traceSafetyCfg}>{@html block.rendered}</div>
                        {:else}
                          {block.text}
                        {/if}
{/snippet}

<style>
  .step-row__section-label--row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  :global(pre.has-code-trust) { position: relative; padding-right: 34px !important; }
  :global(.code-trust-slot) { position: absolute; top: 6px; right: 6px; z-index: 2; display: inline-flex; align-items: center; justify-content: center; }
    .ctx-chat-banner { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 9px 12px; margin-block: 6px; border-radius: 9px; border: 1px solid color-mix(in srgb, #d9a441 35%, var(--line)); background: color-mix(in srgb, #d9a441 8%, var(--bg)); font-size: 12.5px; color: var(--fg); }
  .ctx-chat-banner__dot { width: 7px; height: 7px; border-radius: 999px; background: #d9a441; flex: none; animation: ctx-banner-pulse 1.1s ease-in-out infinite; }
  .ctx-chat-banner__text { font-weight: 500; }
  .ctx-chat-banner__sub { font-size: 12px; color: var(--fg-mut); }
  .ctx-chat-banner__link { margin-left: auto; display: inline-flex; align-items: center; min-height: 24px; font-size: 12px; font-weight: 500; color: var(--fg-mut); padding: 2px 8px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); }
  .ctx-chat-banner__link:hover { color: var(--fg); }
  .ctx-chat-note { display: flex; flex-direction: column; gap: 6px; padding: 9px 12px; margin-block: 6px; border-radius: 9px; border: 1px solid var(--line); background: var(--color-surface-1); font-size: 12.5px; color: var(--fg); }
  .ctx-chat-note__row { display: flex; align-items: center; gap: 8px; }
  .ctx-chat-note__icon { font-size: 12px; font-weight: 600; color: #5fae7e; flex: none; }
  .ctx-chat-note__label { flex: 1; min-width: 0; color: var(--fg); font-variant-numeric: tabular-nums; }
  .ctx-chat-note__details summary { cursor: pointer; font-size: 11.5px; color: var(--fg-mut); }
  .ctx-chat-note__details pre { margin-top: 6px; max-height: 220px; overflow: auto; white-space: pre-wrap; font-size: 11.5px; color: var(--fg-mut); padding: 8px; border-radius: 6px; background: var(--bg); border: 1px solid var(--line); }
  @keyframes ctx-banner-pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.35; transform: scale(0.8); } }
  .msg-reaction-pop { animation: reaction-pop 160ms cubic-bezier(0.22, 1.4, 0.36, 1) both; transform-origin: right center; }
  .msg-reaction-icon { color: var(--fg-mut); }
  .msg-reaction-icon[data-msg-reaction-icon="check"] { color: color-mix(in srgb, #059669 84%, var(--fg)); }
  .msg-reaction-icon[data-msg-reaction-icon="zap"] { color: color-mix(in srgb, #d97706 84%, var(--fg)); }
  .msg-reaction-icon[data-msg-reaction-icon="alert"] { color: color-mix(in srgb, #dc2626 84%, var(--fg)); }
  .msg-reaction-icon[data-msg-reaction-icon="hand-stop"] { color: color-mix(in srgb, #ea580c 84%, var(--fg)); }
  @keyframes reaction-pop { from { opacity: 0; transform: scale(0.55) translateY(3px); } to { opacity: 1; transform: scale(1) translateY(0); } }
  /* content-visibility removed: caused long-thread scroll jumps/relayout on iOS Safari */
  .layer-trace__list { margin: 0 0 0 4px; padding-left: 10px; border-left: 1px solid var(--fork-line, var(--line)); display: flex; flex-direction: column; gap: 4px; }
  .layer-beat { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; min-width: 0; }
  .layer-beat__key { flex: none; font-family: var(--font-mono); font-size: 11px; text-transform: lowercase; color: var(--fg-mut); margin: 0; white-space: nowrap; }
  .layer-beat__fb { margin-left: 2px; color: var(--warn, var(--fg-mut)); }
  .layer-beat__val { flex: 1 1 12rem; min-width: 0; display: flex; align-items: baseline; justify-content: space-between; gap: 10px; font-size: 12px; color: var(--fg-mut); margin: 0; }
  .layer-beat__ms { flex: none; font-family: var(--font-mono); font-size: 11px; color: var(--fg-mut); font-variant-numeric: tabular-nums; }
  .sublayer-drawer__body { display: flex; flex-direction: column; gap: 8px; }
  .sublayer-drawer__group, .sublayer-drawer__item { margin: 0; }
  .layer-front-voice { color: var(--fg-mut); font-size: 0.96em; }
  .layer-voice-sep { opacity: 0.45; }
  .layer-voice-ticker,
  .layer-voice-swap {
    display: inline-block;
    color: var(--fg);
    animation: layer-voice-in 180ms cubic-bezier(0.22, 1, 0.36, 1) both;
  }
  @keyframes layer-voice-in {
    from { opacity: 0; transform: translateY(5px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .layer-voice-ticker,
    .layer-voice-swap { animation: none; }
  }
  @media (max-width: 360px) {
    .ctx-chat-banner__sub { display: none; }
    .ctx-chat-note, .ctx-chat-banner { padding: 7px 9px; font-size: 12px; }
  }
  .grok-composer {
    /* Height of the +/Send row. Always equals the Send button, so the smaller +
       stays on Send's center line in every composer state. */
    --composer-action-row: 42px;
    position: relative;
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr) auto;
    grid-template-areas: "left input right";
    align-items: center;
    column-gap: 8px;
    row-gap: 0;
    min-height: 48px;
    /* Concentric corner math: outer radius 24px - border 1px - 40px button radius 20px = 3px. */
    padding: 3px;
    border-radius: 24px;
    border: 1px solid var(--line);
    background: var(--s-card);
    transition: border-radius 180ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .grok-composer__aura {
    position: absolute;
    top: -7px;
    left: -7px;
    pointer-events: none;
    z-index: 0;
    contain: layout style;
  }
  .grok-composer > :not(.grok-composer__aura) {
    position: relative;
  }
  .grok-composer__left[data-menu-open="1"],
  .grok-composer__right[data-popover-open="1"] {
    z-index: 40;
  }
  .grok-composer:focus-within {
    border-color: color-mix(in srgb, var(--brand) 52%, var(--line));
  }
  .grok-composer[data-voice-live="1"] {
    --composer-action-row: 44px;
    grid-template-columns: auto minmax(0, 1fr) auto;
    column-gap: 10px;
    min-height: 60px;
    padding: 8px 10px;
    border-color: color-mix(in srgb, var(--brand) 44%, var(--line));
    background: color-mix(in srgb, var(--brand) 4.5%, var(--s-card));
    box-shadow:
      0 0 0 3px color-mix(in srgb, var(--brand) 10%, transparent),
      0 6px 20px color-mix(in srgb, var(--brand) 8%, transparent);
  }
  .grok-composer[data-voice-live="1"] .grok-composer__circle {
    width: 44px;
    height: 44px;
  }
  .grok-composer[data-voice-live="1"] .grok-composer__primary {
    width: 44px;
    height: 44px;
  }
  @media (pointer: coarse), (max-width: 639px) {
    .grok-composer {
      --composer-action-row: 48px;
    }
    .grok-composer[data-voice-live="1"] {
      --composer-action-row: 46px;
      column-gap: 8px;
      padding: 7px 8px;
    }
    .grok-composer[data-voice-live="1"] .grok-composer__primary {
      width: 46px;
      height: 46px;
    }
  }
  .grok-composer[data-composer-state="multiline"] {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas:
      "input input input"
      "left  .     right";
    align-items: end;
    row-gap: 6px;
    border-radius: 24px;
    /* Lock left/right/bottom identical to single-line so + and Send never jump. */
    padding: 12px 3px 3px;
  }
  .grok-composer[data-voice-live="1"][data-composer-state="multiline"] {
    padding: 12px 10px 8px;
  }
  @media (pointer: coarse), (max-width: 639px) {
    .grok-composer[data-voice-live="1"][data-composer-state="multiline"] {
      padding: 12px 8px 7px;
    }
  }
  .grok-composer[data-composer-state="multiline"] .grok-composer__input {
    padding-inline: 10px;
  }
  .grok-composer__left {
    grid-area: left;
    display: flex;
    align-items: center;
    min-height: var(--composer-action-row);
  }
  .grok-composer__input {
    grid-area: input;
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
  }
  .grok-composer__textarea-wrap {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    width: 100%;
  }
  .grok-composer__reply-use {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 24px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid color-mix(in srgb, var(--brand) 28%, transparent);
    background: color-mix(in srgb, var(--brand) 12%, transparent);
    color: var(--brand);
    font-size: 11px;
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
  }
  .grok-composer__reply-use:hover {
    background: color-mix(in srgb, var(--brand) 18%, transparent);
  }
  .grok-composer__reply-spinner {
    position: absolute;
    right: 6px;
    top: 50%;
    transform: translateY(-50%);
    pointer-events: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .grok-composer__reply-spinner-ring {
    width: 13px;
    height: 13px;
    border-radius: 999px;
    border: 1.75px solid color-mix(in srgb, var(--fg-mut) 28%, transparent);
    border-top-color: color-mix(in srgb, var(--fg-mut) 85%, transparent);
    animation: reply-spin 0.7s linear infinite;
  }
  @keyframes reply-spin {
    to { transform: rotate(360deg); }
  }
  .scroll-fab-anchor {
    position: relative;
    height: 0;
    flex: none;
    z-index: 20;
    pointer-events: none;
  }
  .scroll-glue-hairline {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 1.5px;
    margin: 0 auto;
    max-width: 52rem;
    pointer-events: none;
    opacity: 0;
    background: linear-gradient(
      90deg,
      transparent 10%,
      color-mix(in srgb, var(--brand) 52%, var(--line)) 50%,
      transparent 90%
    );
    transition: opacity 180ms ease;
  }
  .scroll-glue-hairline[data-visible="1"] {
    opacity: 0.32;
  }
  .scroll-glue-hairline[data-visible="1"][data-streaming="1"] {
    height: 2px;
    opacity: 0.78;
    background: linear-gradient(
      90deg,
      transparent 8%,
      var(--brand) 50%,
      transparent 92%
    );
    animation: scroll-glue-breathe 2.2s ease-in-out infinite;
  }
  .scroll-fab {
    position: absolute;
    right: 1rem;
    bottom: 14px;
    pointer-events: auto;
    touch-action: manipulation;
  }
  .scroll-fab[data-streaming-below="1"] {
    box-shadow:
      0 0 0 1px color-mix(in srgb, var(--brand) 55%, var(--line)),
      0 4px 14px color-mix(in srgb, var(--brand) 16%, transparent);
  }
  .scroll-fab__live-dot {
    width: 6px;
    height: 6px;
    border-radius: 9999px;
    background: var(--brand);
    flex: none;
    animation: scroll-fab-pulse 1.6s ease-in-out infinite;
  }
  @keyframes scroll-glue-breathe {
    0%, 100% { opacity: 0.78; }
    50% { opacity: 0.36; }
  }
  @keyframes scroll-fab-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.82); }
  }
  .queued-messages-list {
    padding: 1px;
  }
  .queued-message-row {
    position: relative;
    overflow: hidden;
  }
  .queued-message-scroll {
    max-height: 11rem;
    overflow-y: auto;
    overflow-x: hidden;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    padding: 10px 44px 10px 14px;
    scrollbar-width: none;
  }
  .queued-message-scroll::-webkit-scrollbar {
    display: none;
  }
  .queued-message-row__text {
    display: block;
    background: transparent;
    border: 0;
    padding: 0;
    cursor: pointer;
  }
  .queued-message-row__close {
    position: absolute;
    top: 8px;
    right: 10px;
    z-index: 2;
    width: 24px;
    height: 24px;
    background: transparent;
    border: 0;
    cursor: pointer;
  }
  .queued-message-row__close:hover {
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }
  .queued-scrollbar {
    position: absolute;
    top: 38px;
    bottom: 12px;
    right: 20.5px;
    width: 3px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--line) 55%, transparent);
    pointer-events: none;
    z-index: 1;
  }
  .queued-scrollbar__thumb {
    position: absolute;
    left: 0;
    right: 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg-mut) 52%, transparent);
  }
  .grok-composer__right {
    position: relative;
    grid-area: right;
    display: flex;
    align-items: center;
    min-height: var(--composer-action-row);
    gap: 6px;
    padding-left: 4px;
  }
  .stop-confirm-popover {
    position: absolute;
    right: 0;
    bottom: calc(100% + 10px);
    z-index: 40;
    width: min(244px, calc(100vw - 32px));
    padding: 12px 13px 11px;
    border-radius: 12px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    box-shadow: var(--shadow-raise, 0 10px 28px rgba(0, 0, 0, 0.16));
    animation: stop-popover-in 120ms cubic-bezier(0.22, 1, 0.36, 1);
  }
  .stop-confirm-popover__title {
    margin: 0;
    font-size: 14px;
    font-weight: 500;
    line-height: 1.3;
    color: var(--fg);
  }
  .stop-confirm-popover__hint {
    margin: 4px 0 0;
    font-size: 12px;
    line-height: 1.4;
    color: var(--fg-mut);
  }
  .stop-confirm-popover__actions {
    margin-top: 10px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }
  .stop-confirm-popover__btn {
    border-radius: 8px;
    padding: 5px 11px;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.3;
    cursor: pointer;
    touch-action: manipulation;
  }
  .stop-confirm-popover__btn--cancel {
    border: 1px solid var(--line);
    background: transparent;
    color: var(--fg-mut);
  }
  .stop-confirm-popover__btn--cancel:hover {
    color: var(--fg);
    background: color-mix(in srgb, var(--fg) 5%, transparent);
  }
  .stop-confirm-popover__btn--stop {
    border: 1px solid color-mix(in srgb, var(--bad) 40%, transparent);
    background: var(--bad);
    color: #ffffff;
  }
  .stop-confirm-popover__btn--stop:hover:not(:disabled) {
    background: color-mix(in srgb, var(--bad) 88%, #000);
  }
  .stop-confirm-popover__btn--stop:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  @keyframes stop-popover-in {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .stop-confirm-popover {
      animation: none;
    }
  }
  .grok-composer__textarea {
    width: 100%;
    resize: none;
    border: 0;
    outline: none;
    box-shadow: none;
    background: transparent;
    color: var(--fg);
    padding: 8px 4px;
    line-height: 24px;
    min-height: 40px;
    max-height: 168px;
    overflow-y: auto;
    scrollbar-width: none;
  }
  .grok-composer__textarea:focus {
    outline: none;
    box-shadow: none;
  }
  .grok-composer__textarea::-webkit-scrollbar {
    display: none;
  }
  .grok-composer__textarea::placeholder {
    color: color-mix(in srgb, var(--fg-mut) 78%, transparent);
  }
  .grok-composer[data-composer-state="multiline"] .grok-composer__textarea {
    padding: 2px 6px 4px;
    min-height: 28px;
  }
  .grok-composer__circle {
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: 9999px;
    border: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: color-mix(in srgb, var(--fg) 7.5%, transparent);
    color: var(--fg-mut);
    cursor: pointer;
    transition: transform 120ms ease;
  }
  .grok-composer__circle:hover {
    background: color-mix(in srgb, var(--fg) 13%, transparent);
    color: var(--fg);
  }
  .grok-composer__circle:active {
    transform: scale(0.95);
  }
  .grok-composer__circle[data-open="1"],
  .grok-composer__circle[data-active="1"],
  .grok-composer__circle--active {
    background: color-mix(in srgb, var(--brand) 16%, transparent);
    color: var(--brand);
  }
  .grok-composer__primary {
    position: relative;
    flex: none;
    width: 42px;
    height: 42px;
    border-radius: 9999px;
    border: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    touch-action: manipulation;
    background: var(--brand);
    color: var(--on-brand, #ffffff);
    cursor: pointer;
    transition:
      background-color 150ms ease,
      color 150ms ease,
      opacity 150ms ease,
      transform 120ms ease;
  }
  .grok-composer__primary::before {
    content: "";
    position: absolute;
    inset: -6px;
    border-radius: 9999px;
  }
  @media (pointer: coarse), (max-width: 639px) {
    .grok-composer__primary {
      width: 48px;
      height: 48px;
      margin-left: 2px;
    }
    .grok-composer__primary::before {
      inset: -6px;
    }
  }
  .grok-composer__primary:hover:not(:disabled) {
    background: color-mix(in srgb, var(--brand) 88%, #000);
  }
  .grok-composer__primary:active:not(:disabled) {
    transform: scale(0.94);
  }
  .grok-composer__primary[data-primary-action="stop"] {
    background: color-mix(in srgb, var(--bad) 14%, var(--s-card));
    color: var(--bad);
    border: 1.5px solid color-mix(in srgb, var(--bad) 58%, transparent);
  }
  .grok-composer__primary[data-primary-action="stop"]:hover:not(:disabled),
  .grok-composer__primary[data-primary-action="stop"][data-stop-confirm-open="1"] {
    background: var(--bad);
    color: #ffffff;
    border-color: var(--bad);
  }
  .grok-composer__primary[data-primary-action="offline"] {
    background: color-mix(in srgb, var(--fg) 12%, transparent);
    color: var(--fg-mut);
  }
  .grok-composer__primary:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .grok-composer__chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 6px 6px;
  }
  .grok-composer__chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    border-radius: 9999px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg);
    font-size: 12px;
  }
  .grok-composer__chip--mut {
    color: var(--fg-mut);
  }
  .grok-composer__chip button {
    border: 0;
    background: transparent;
    color: var(--fg-mut);
    cursor: pointer;
    padding: 0 2px;
  }
  .grok-composer__chip button:hover {
    color: var(--fg);
  }
  @media (prefers-reduced-motion: reduce) {
    .grok-composer,
    .grok-composer__circle,
    .grok-composer__primary,
    .scroll-glue-hairline {
      transition: none;
    }
    .scroll-glue-hairline[data-visible="1"][data-streaming="1"],
    .scroll-fab__live-dot {
      animation: none;
    }
  }
  @media (max-width: 280px), (max-height: 260px) {
    :global(.safe-area-composer) { padding: 4px 6px !important; }
    .grok-composer { --composer-action-row: 30px !important; min-height: 40px; padding: 4px 6px; border-radius: 20px; grid-template-columns: 30px minmax(0, 1fr) auto; }
    :global(.safe-area-composer .voice-mode-button) { display: none !important; }
    .grok-composer__textarea { min-height: 28px !important; padding: 3px 4px !important; font-size: 12.5px !important; line-height: 20px !important; }
    .grok-composer__circle, .grok-composer__primary { width: 30px !important; height: 30px !important; }
    :global(.msg-head__ts) { display: none; }
  }
  .artifact-tray {
    display: inline-flex;
    flex-direction: column;
    align-self: flex-start;
    max-width: 100%;
    margin-top: 8px;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: var(--card, var(--bg-alt));
    overflow: hidden;
  }
  .artifact-tray[open] {
    display: flex;
    width: 100%;
  }
  .artifact-tray__summary {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 10px;
    min-height: 28px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: var(--fg-mut);
    cursor: pointer;
    list-style: none;
    user-select: none;
  }
  .artifact-tray__summary::-webkit-details-marker { display: none; }
  .artifact-tray__summary::before {
    content: "▸";
    font-size: 10px;
    width: 9px;
    flex: none;
  }
  .artifact-tray[open] > .artifact-tray__summary::before { content: "▾"; }
  .artifact-tray__summary:hover { background: color-mix(in srgb, var(--fg) 4%, transparent); }
  .artifact-tray__count { font-weight: 600; color: var(--fg); white-space: nowrap; }
  .artifact-tray__kinds { opacity: 0.78; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .artifact-tray__list { border-top: 1px solid var(--line); display: flex; flex-direction: column; }
  .artifact-tray__item { border-bottom: 1px solid color-mix(in srgb, var(--fg) 7%, transparent); }
  .artifact-tray__item:last-child { border-bottom: 0; }
  .artifact-tray__row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    font-size: 12px;
  }
  .artifact-tray__kind {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px;
    color: var(--fg-mut);
    min-width: 48px;
    flex: none;
  }
  .artifact-tray__title {
    font-weight: 500;
    color: var(--fg);
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .artifact-tray__meta {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px;
    color: var(--fg-mut);
    opacity: 0.72;
    flex: none;
  }
  .artifact-tray__btn {
    margin-left: auto;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--fg-mut);
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex: none;
  }
  .artifact-tray__btn:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); }
  .artifact-tray__preview { padding: 8px 10px 10px; border-top: 1px solid color-mix(in srgb, var(--fg) 7%, transparent); }

  .thread-sync-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 2px;
    z-index: 9;
    pointer-events: none;
    overflow: hidden;
    background: color-mix(in srgb, var(--brand, #f6821f) 18%, transparent);
  }
  .thread-sync-bar::after {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 38%;
    background: var(--brand, #f6821f);
    animation: thread-sync-slide 1.1s ease-in-out infinite;
  }
  @keyframes thread-sync-slide {
    0% { transform: translateX(-110%); }
    100% { transform: translateX(370%); }
  }
  @media (prefers-reduced-motion: reduce) {
    .thread-sync-bar::after {
      width: 100%;
      opacity: 0.55;
      animation: none;
    }
  }

  /* Thread Pulse bar + noise-circuit-v1 folded event strips (Chrono/TVA calm stone tokens) */
  .thread-pulse {
    flex: none;
    border-bottom: 1px solid var(--line);
    background: var(--bg-alt);
    font-size: 12px;
  }
  .thread-pulse__bar {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 34px;
    padding: 4px 12px;
    max-width: 52rem;
    margin: 0 auto;
    width: 100%;
  }
  .thread-pulse__toggle {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 7px;
    background: transparent;
    border: 0;
    padding: 2px 0;
    text-align: left;
    color: var(--fg);
    cursor: pointer;
    overflow: hidden;
  }
  .thread-pulse__dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--good);
  }
  .thread-pulse__dot[data-tone="warn"] { background: var(--burnt-amber, var(--brand)); }
  .thread-pulse__dot[data-tone="bad"] { background: var(--bad); }
  .thread-pulse__title { font-weight: 600; flex: none; }
  .thread-pulse__meta {
    color: var(--fg-mut);
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .thread-pulse__refs {
    display: none;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    flex: none;
  }
  @media (min-width: 640px) {
    .thread-pulse__refs { display: inline-flex; }
  }
  .thread-pulse__ref {
    font-size: 10.5px;
    padding: 1px 6px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg-mut);
  }
  .thread-pulse__btn {
    flex: none;
    height: 24px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg-mut);
    font-size: 11px;
    cursor: pointer;
  }
  .thread-pulse__btn--icon {
    width: 24px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .thread-pulse__btn:hover { color: var(--fg); border-color: color-mix(in srgb, var(--fg-mut) 45%, var(--line)); }
  .thread-pulse__sheet {
    max-width: 52rem;
    margin: 0 auto;
    padding: 6px 12px 10px;
    border-top: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
    display: grid;
    gap: 5px;
    max-height: 15rem;
    overflow-y: auto;
  }
  .thread-pulse__spec {
    font-size: 10.5px;
    color: var(--fg-mut);
  }
  .thread-pulse__row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 4px 8px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
    background: var(--bg);
  }
  .thread-pulse__row--question {
    border-color: color-mix(in srgb, var(--burnt-amber, var(--brand)) 45%, var(--line));
  }
  .thread-pulse__tag {
    flex: none;
    font-size: 10.5px;
    font-weight: 600;
    color: var(--fg-mut);
    white-space: nowrap;
  }
  .thread-pulse__score {
    flex: none;
    font-size: 10.5px;
    color: var(--fg-mut);
  }
  .thread-pulse__summary {
    flex: 1;
    min-width: 0;
    font-size: 11.5px;
    color: var(--fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .noise-folded-row {
    margin: 2px auto !important;
    padding: 0 !important;
    border: 0 !important;
    background: transparent !important;
  }
  .noise-folded__bar {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 5px 10px;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--line) 70%, transparent);
    background: color-mix(in srgb, var(--bg-alt) 65%, transparent);
    font-size: 12px;
  }
  .noise-folded__label {
    flex: none;
    font-weight: 600;
    color: var(--fg-mut);
    white-space: nowrap;
  }
  .noise-folded__summary {
    flex: 1;
    min-width: 0;
    color: var(--fg-mut);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .noise-folded__score,
  .noise-folded__action,
  .noise-head-chip {
    flex: none;
    height: 20px;
    padding: 0 7px;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--bg);
    color: var(--fg-mut);
    font-size: 10.5px;
    cursor: pointer;
    white-space: nowrap;
  }
  .noise-head-chip[data-vetoed="1"] {
    border-color: color-mix(in srgb, var(--burnt-amber, var(--brand)) 50%, var(--line));
    color: var(--burnt-amber, var(--brand));
  }
  .noise-folded__action,
  .noise-head-chip--icon {
    width: 20px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .noise-folded__score:hover,
  .noise-folded__action:hover,
  .noise-head-chip:hover { color: var(--fg); }
  .noise-trace {
    margin-top: 5px;
    padding: 8px 10px;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: var(--bg-alt);
    font-size: 11px;
    display: grid;
    gap: 5px;
  }
  .noise-trace__head {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    color: var(--fg-mut);
  }
  .noise-trace__verdict {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 600;
    color: var(--good);
  }
  .noise-trace__verdict[data-collapsed="1"] {
    color: var(--fg-mut);
  }
  .noise-trace__list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 3px;
  }
  .noise-trace__list li {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: baseline;
  }
  .noise-trace__list li[data-polarity="veto"] .noise-trace__syn { color: var(--bad); }
  .noise-trace__list li[data-polarity="excite"] .noise-trace__syn { color: var(--burnt-amber, var(--brand)); }
  .noise-trace__syn { font-weight: 600; }
  .noise-trace__math { color: var(--fg); }
  .noise-trace__why { color: var(--fg-mut); }
</style>
