import { DEFAULT_ROOM_AURA_SETTINGS, sanitizeRoomAuraSettings, type RoomAuraSettings } from "../aura-room-settings";
import { collectRuntimeSecrets, scrubSecrets } from "../secret-scrubber";
import { requireOwnedSession } from "../session-ownership";
import { SIGNET_PLACEHOLDER_TOKEN } from "../signet";
import { resolveSporeSignetPolicyForChat } from "../signet-providers";
import { currentSporeIfcState } from "../spore/cell";
import { UserEntry, AssistantEntry, LiveDoc } from '@earendil-works/pi-durable';
import { contactReply } from '../voice-contact';
import { ownedPartial } from "../voice-prefix";
import { VoiceReplay } from "../voice-mirror";
import { createModels } from "@earendil-works/pi-ai/models";
import { applySessionEvent } from "../fsm/session-status";
import { createRegistry, Harness, type EntryRecord } from "@earendil-works/pi-durable";
import { Agent, type Connection, type WSMessage } from "agents-pi";
import type { ConversationWatch, Report } from "@earendil-works/pi-durable";
import {
  cachedReplyMatches,
  cleanPrediction,
  fallbackPrediction,
  isWorkersAiReplyModel,
  latestEntryAnchor,
  predictionInput,
  resolveReplyModel,
  shouldReuseSpeculativeReply,
  streamingPredictionInput,
  type CachedReplyDraft,
} from "../predictive-reply";
import { parseReplyPrompt, replyPromptInput, type ReplyPromptSpec } from "../reply-prompt";
import { runReplyPromptCoi } from "../reply-prompt-coi";
import { detectBaroLoop, extractBaroToolSamples } from "../baro-loop";
import { createSporeCheckpoint, loadSporeFileMap } from "../spore/cell";
import { exchangeInput, intentDraft } from "../reply-intent";
import { CLEF_MODEL, runClefModel } from "../clef-model";
import { agentModel, inboxLength, isCompacting, liveDoc, runFailureText, viewEvents, type ViewEvent, type WatchedView } from "./view-events";
import { FAST_ROUTED_MODEL_ID, sanitizeLayerIds } from "../model-layers";
import { combineInstructions, defaultAgentSettings, resolveEffectiveSettings, sanitizeAgentSettings, type AgentSettings } from "../agent-settings";
import { MAX_CLASSIFIER_LOG, MAX_CLASSIFIER_WEIGHT_BYTES, sanitizeCustomClassifierConfig, type ClassifierStatus, type ClassifierVerdict } from "../custom-classifier";
import { createDecision } from "../routes/decisions";
import { buildPolicyContextSection, chatPolicyExtension, readChatPolicy, relayChildTurnToParent, resolveSignetPolicyForChat } from "../chat-policy";
import { classifierGateExtension, runCustomClassifier, type PersistedWardenState } from "./custom-classifier-runner";
import { decodeBase64Bytes, defaultWardenPackBytes, parseWardenPack } from "./warden-engine";
import { sanitizeThinkingLevel, type ThinkingLevel } from "./thinking-level";
import { workersAiNoReasoningInput, wrapCloudflareProvider } from "./workers-ai-compat";
import { createLayerModelCompleter, LayerTurnController, runClefJointRouter, type LayerAiBinding, type LayerFrame } from "./model-layers-runner";
import { imageReferences, imageExtension } from "./image-references";
import { MessageQueue, MessageQueueRelease, type MessageQueueView, type QueuedMessageInput } from "./message-queue";
import { judgeTurn, turnLimitsFromEnv, nextProgressSample, STUCK_TURN_NOTE, TURN_WATCHDOG_INTERVAL_SECONDS, type ProgressSample } from "../turn-watchdog";
import type { Attachment } from "../types";
import { PiHarness } from "agents-pi/harness/pi";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { forkEntriesUpTo, type ForkEntry } from "./fork";
import { transferEntries, type TransferEntry } from "./chat-transfer";
import { indexRowsFor, type ConversationMemory } from "./conversation-index";
import { chatMemoryExtension, memoryToolsExtension } from "./memory-tools";
import { sharedToolsExtension } from "./shared-tools";
import { ownerInstructionsExtension } from "./owner-instructions-tools";
import type { ConnectorRunner } from "./connector-tools";
import { mcpToolsExtension } from "./mcp-tools";
import { signSporeVerdictArgs } from "./crew-signer";
import {
  enrichBlankToolArgs,
  extractWorkRefsFromToolResult,
  isBlankRefTargetTool,
  mergeWorkRefs,
  querySessionUsageForRefs,
  type WorkRefs,
} from "./run-refs";
import { makeOAuthClientStore } from "../oauth-store";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import { withRadar } from "./radar-connector";
import { createToolContext } from "../tool-context";
import { PUBLIC_SYSTEM } from "../system-prompt";
import { widgetWording } from "../widget-names";
import { selectLivePageConnection, type PageConnectionState } from "../page-connection";
import { DEFAULT_OWNER_INSTRUCTIONS, getOwnerInstructions } from "../owner-instructions";
import { Effect } from "effect";
import { runKillableWorkspaceShell } from "../killable-shell";
import { queuePauseExtension } from "./message-queue-pause";
import { stoppableRegistry, toolStopExtension, ToolStops, type ToolStopReason } from "./tool-stop";
import { buildConversationSearchQuery } from "../conversation-search";
import { createAI } from "agents-pi/models/pi-ai";
import type { AccessIdentity } from "../auth";
import type { Env } from "../types";
import { resolveWorkspacePath } from "../workspace-path";
import { saveWorkspaceDisk, snapshotWorkspace, workspaceFor, type WorkspaceStub } from "../workspace";
import { WORKSPACE_HOME } from "../workspace-path";
import { workspaceSandboxId } from "../workspace-policy";
import { compactionFinished } from "../workspace-save-policy";
import { SpanLogContext, consoleSpanSink, type SpanRecord } from "./span-log";
import { brainToolsExtension } from "./brain-tools";
import { SpanBuffer } from "./span-store";
import { compactionSettingsWithOverride, buildContextSnapshot, type ContextSnapshot } from "../context-management";
import { compactionQualityExtension } from "./compaction-guard";
import { publishWorkspaceChange } from "../workspace-hub-client";
import { lastTurnFailed } from "./last-turn-failed";
import { SLIM_ENTRY_WINDOW, slimEntries, slimEvent, type SlimmableEntry } from "./slim-entries";
import { latestTranscriptWindow, pageEntriesBefore, type EntryPageResult } from "./entries-page";
import { chatWorkspaceExtension, type ChatWorkspace } from "./workspace-tools";
import { siblingWorkspaceExtension } from "./sibling-tools";
import { nextDoneDelivery, parentMessage } from "../agent-tree";
import { createWorkspaceDirectory } from "../workspace-directory";
import { forkPiChat, openPiChat } from "./routes";
import { machineToolsExtension, type MachineToolRunner } from "./machine-tools";
import { MACHINECTL_CODE_TOOL, MACHINECTL_TOOL } from "../routes/machinectl";
import type { ToolContext } from "../types";
import { installGatewayModels, isGatewayProvider, PI_ENGINE_GATEWAY_DEFAULT_MODEL, PI_GATEWAY_PROVIDER_ID, PI_OPENAI_GATEWAY_PROVIDER_ID, resolvePiModelChoice, gatewayModelWindows } from "./gateway-models";
import { hasFederatedAnthropic, hasFederatedOpenAI } from "../oidc-bindings";
import {
  buildPublicPersistentStatus,
  createPersistentReasoningRuntime,
  isPersistentReasoningActive,
  persistentWatchdogLimits,
  type PersistentReasoningPublicStatus,
} from "./persistent-reasoning";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

export const PI_ENGINE_DEFAULT_MODEL = "@cf/zai-org/glm-5.3";

const PI_ENGINE_INSTRUCTIONS = [
  "You are My AX running on the Pi engine.",
  `Each chat has its own Linux workspace with home ${WORKSPACE_HOME}. Use exec, read_file, write_file and list_files. Use search_conversations and read_conversation for earlier chats.`,
  "Keep working until the task is done. There is no step limit.",
].join("\n");

type PiChatState = { ownerEmail?: string; chatId?: string };

export type PiChatSubmitResult = { operationId: string; accepted: boolean };
export type PiChatWaitResult = { status: string; text?: string; reason?: string };
export type PiChatLiveView = {
  busy: boolean;
  compacting?: boolean;
  model: string;
  entries: unknown[];
  partial: unknown | null;
  tools: unknown[];
  queued: number;
  retry: { at: number; error: string } | null;
  entryTimes: Record<number, number>;
  agentSettings: AgentSettings;
  persistentReasoning?: PersistentReasoningPublicStatus;
};

type CachedSlimView = PiChatLiveView & { olderCount: number };
export type PiChatSlimView = CachedSlimView & { messageQueue: MessageQueueView };

function hasGatewayModels(env: Env): boolean {
  return Boolean((env as unknown as { LLM_GATEWAY_URL?: string }).LLM_GATEWAY_URL?.trim());
}

function isPiProviderAvailable(env: Env, provider: string | undefined): boolean {
  if (!isGatewayProvider(provider)) return true;
  if (hasGatewayModels(env)) return true;
  if (provider === PI_GATEWAY_PROVIDER_ID) return hasFederatedAnthropic(env);
  if (provider === PI_OPENAI_GATEWAY_PROVIDER_ID) return hasFederatedOpenAI(env);
  return false;
}

function logHarnessReport(report: Report): void {
  const { error, ...info } = report;
  console.error("pi_harness_report", { info, err: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
}

const MCP_CATALOG_TIMEOUT_MS = 8_000;
const PI_MODEL_WINDOWS = gatewayModelWindows();

export class PiChatAgent extends Agent<Env, PiChatState> {
  static options = { sendIdentityOnConnect: false };
  initialState: PiChatState = {};
  ai = createAI({ binding: this.env.AI });
  private readonly toolStops = new ToolStops();
  private readonly autoStoppedTools = new Set<string>();
  registry = stoppableRegistry(createRegistry(), this.toolStops);
  spanBuffer = new SpanBuffer(this.env.DB, () => this.state?.ownerEmail, (flush) => this.ctx.waitUntil(flush));
  recordSpan = (record: SpanRecord): void => {
    consoleSpanSink(record);
    this.spanBuffer.add(record);
  };

  private rawHarness: Promise<Harness> | undefined;

  private cachedAgentSettings: AgentSettings | null = null;

  private readonly persistentReasoning = createPersistentReasoningRuntime(
    {
      get: <T>(key: string) => this.ctx.storage.kv.get<T>(key),
      put: (key: string, value: unknown) => this.ctx.storage.kv.put(key, value),
      delete: (key: string) => { this.ctx.storage.kv.delete(key); },
    },
    () => this.readAgentSettings().persistentReasoning,
  );

  harness = new PiHarness({
    harness: ({ storage, context, onWake }) => {
      const models = createModels();
      const cloudflare = this.ai.provider;
      const extraCloudflareModels = [
        this.ai("@cf/moonshotai/kimi-k3.1-pro", {
          name: "Kimi K3.1 Pro",
          input: ["text", "image"],
          reasoning: true,
          contextWindow: 1_048_576,
          maxTokens: 32_768,
          cost: {input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0},
        }),
        this.ai("@cf/deepseek-ai/deepseek-v4.1-flash-1214", {
          name: "DeepSeek V4.1 Flash 1214",
          input: ["text", "image"],
          reasoning: true,
          contextWindow: 1_048_576,
          maxTokens: 32_768,
          cost: {input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0},
        }),
        this.ai("@cf/zai-org/glm-5.3-flash", {
          name: "GLM 5.3 Flash",
          input: ["text", "image"],
          reasoning: true,
          contextWindow: 1_310_720,
          maxTokens: 32_768,
          cost: {input: 0.15, output: 0.6, cacheRead: 0.004, cacheWrite: 0},
        }),
        this.ai("@cf/qwen/qwen3.8-27b", {
          name: "Qwen 3.8 27B",
          input: ["text"],
          reasoning: true,
          contextWindow: 262_144,
          maxTokens: 32_768,
          cost: {input: 0.15, output: 0.6, cacheRead: 0.004, cacheWrite: 0},
        }),
        this.ai("@cf/thinkingmachines/inkling-2-small", {
          name: "Inkling 2 Small",
          input: ["text", "image"],
          reasoning: true,
          contextWindow: 1_048_576,
          maxTokens: 32_768,
          cost: {input: 0.15, output: 0.6, cacheRead: 0.004, cacheWrite: 0},
        }),
        this.ai("@cf/google/gemma-4-26b-a4b-it", {
          name: "Gemma 4 26B",
          input: ["text"],
          reasoning: true,
          contextWindow: 131_072,
          maxTokens: 16_384,
          cost: {input: 0.1, output: 0.4, cacheRead: 0.002, cacheWrite: 0},
        }),
      ];
      const extraIds = new Set(extraCloudflareModels.map((model) => model.id));
      const getModels = () => [...cloudflare.getModels().filter((model) => !extraIds.has(model.id)), ...extraCloudflareModels];
      models.setProvider(wrapCloudflareProvider(cloudflare, getModels));
      installGatewayModels(models, this.env, { persistentReasoning: this.persistentReasoning });
      const scrub = (t: string) => scrubSecrets(t, collectRuntimeSecrets(this.env)).text;
      this.registry.install(toolStopExtension(this.toolStops));
      this.registry.install(queuePauseExtension({ betweenSteps: () => this.joinQueuedMessages(), beforeNextTurn: () => this.joinQueuedMessages({ onlyIfPassedOver: true }) }));
      this.registry.install(chatWorkspaceExtension(() => this.chatWorkspace(), PI_ENGINE_INSTRUCTIONS, scrub));
      this.registry.install(siblingWorkspaceExtension(() => createWorkspaceDirectory(this.env, this.identity().email, { openChat: openPiChat, forkChat: forkPiChat, workspace: workspaceFor, publish: (change) => publishWorkspaceChange(this.env, this.identity().email, change) }), () => this.chatId(), async (path, content) => (await this.chatWorkspace()).writeFile(path, content)));
      this.registry.install(machineToolsExtension(() => this.machineRunner(), scrub, async (path, content) => (await this.chatWorkspace()).writeFile(path, content)));
      this.registry.install(memoryToolsExtension(() => this.conversationMemory(), async (path, content) => (await this.chatWorkspace()).writeFile(path, content)));
      this.registry.install(imageExtension(this.env,()=>this.identity(),bytesToBase64));
      this.registry.install(sharedToolsExtension({ context: (signal) => this.sharedToolContext(signal), instructions: widgetWording(PUBLIC_SYSTEM), scrub }));
      this.registry.install(ownerInstructionsExtension(() => this.ownerInstructions()));
      this.registry.install(
        chatPolicyExtension({
          readPolicy: () => readChatPolicy(this.env.DB, this.identity().email, this.chatId()),
          readBriefing: () => buildPolicyContextSection(this.env.DB, this.identity().email, this.chatId()),
        }),
      );
      this.registry.install(mcpToolsExtension([], () => this.connectorRunner()));
      this.registry.install(brainToolsExtension(() => this.env.DB, () => this.identity().email));
      this.registry.install(createToolSearchExtension());
      this.registry.install(compactionQualityExtension(() => this.readAgentSettings().context));
      this.registry.install(chatMemoryExtension(() => ({ read: () => this.ctx.storage.kv.get<string>("chat-memory") ?? "", write: (text) => this.ctx.storage.kv.put("chat-memory", text) })));
      this.registry.install(
        classifierGateExtension({
          readConfig: () => this.readAgentSettings().classifier,
          getAi: () => this.env.AI as unknown as LayerAiBinding | undefined,
          readWardenPack: () => this.readClassifierWeights(),
          readWardenState: () => this.readClassifierWardenState(),
          writeWardenState: (state) => this.writeClassifierWardenState(state),
          recordVerdict: (verdict) => this.appendClassifierVerdict(verdict),
          askOwnerApproval: (question) => this.requestClassifierDecision(question),
          onVerdict: (verdict) => {
            if (!verdict.triggered) return;
            this.emitLayerFrame({
              type: "pi_layer",
              kind: "status",
              turnId: crypto.randomUUID(),
              text: `Classifier (${verdict.engine}:${verdict.label} · ${verdict.enforced})`,
              toolName: verdict.toolName ?? "classifier",
              approval: verdict.enforced === "asked",
            });
          },
        }),
      );
      const opened = Harness.open(storage, { models, registry: this.registry, settings: () => ({ compaction: compactionSettingsWithOverride(PI_MODEL_WINDOWS, this.readAgentSettings().context) }), onWake, onReport: logHarnessReport, telemetry: new SpanLogContext(() => this.chatId(), this.recordSpan) }, context);
      this.rawHarness = opened;
      return opened;
    },
    defaults: this.agentDefaults(),
  });

  private agentDefaults(): { model: { provider: string; id: string }; thinkingLevel: ThinkingLevel } {
    return hasGatewayModels(this.env) || hasFederatedAnthropic(this.env)
      ? { model: { provider: PI_GATEWAY_PROVIDER_ID, id: PI_ENGINE_GATEWAY_DEFAULT_MODEL }, thinkingLevel: "medium" }
      : hasFederatedOpenAI(this.env)
        ? { model: { provider: PI_OPENAI_GATEWAY_PROVIDER_ID, id: "gpt-6.3-astra" }, thinkingLevel: "medium" }
        : { model: this.ai(PI_ENGINE_DEFAULT_MODEL), thinkingLevel: "low" };
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.lifecycle.use(this.harness);
  }

  async onStart(): Promise<void> {
    if ([...this.getConnections()].length || this.messageQueue.size) await this.ensureEventStream();
    this.releaseMessageQueue();
  }

  private readonly messageQueue = new MessageQueue(this.ctx.storage.kv);
  private stopping = 0;
  private readonly messageQueueRelease = this.createMessageQueueRelease();

  private createMessageQueueRelease(): MessageQueueRelease {
    return new MessageQueueRelease(this.messageQueue, {
      busy: async () => {
        if (this.stopping) return true;
        await this.ensureEventStream();
        return liveDoc(await this.currentView()).run !== undefined || this.stopping > 0;
      },
      submit: (turn, joining) => this.submitWithLayers(turn, false, joining),
      changed: () => this.broadcastMessageQueue(),
      failed: (turn, message) => {
        this.activeLayerTurn?.stop();
        this.activeLayerTurn = null;
        this.broadcast(JSON.stringify({ type: "pi_error", operationId: turn.operationId, message }));
      },
    });
  }

  private releaseMessageQueue(options: { retry?: boolean } = {}): void {
    if (!this.messageQueue.size) return;
    this.ctx.waitUntil(this.keepAliveWhile(() => this.messageQueueRelease.run(options)));
  }

  /**
   * Put waiting messages into the running turn. Without this they wait for the chat to go idle, which a long turn or a
   * steady flow of messages from other chats can put off for good: the engine starts the next turn as this one ends.
   */
  private async joinQueuedMessages(options: { onlyIfPassedOver?: boolean } = {}): Promise<void> {
    if (!this.messageQueue.size || this.stopping) return;
    if (options.onlyIfPassedOver && !inboxLength(await this.currentView())) return;
    await this.messageQueueRelease.join();
  }

  private broadcastMessageQueue(): void {
    this.broadcast(JSON.stringify({ type: "pi_queue", session: this.state?.chatId, queue: this.messageQueue.view() }));
  }

  /** Hold a message until the turn pauses between steps or ends. The release runs here, so no tab has to stay open. */
  async queueMessage(input: QueuedMessageInput): Promise<{ queue: MessageQueueView; rejected: string | null }> {
    try {
      imageReferences(input.attachments ?? [], this.identity());
      this.messageQueue.add(input);
    } catch (error) {
      return { queue: this.messageQueue.view(), rejected: error instanceof Error ? error.message : String(error) };
    }
    this.broadcastMessageQueue();
    await this.armTurnWatchdog();
    this.releaseMessageQueue({ retry: true });
    return { queue: this.messageQueue.view(), rejected: null };
  }

  async unqueueMessages(ids: string[]): Promise<{ sent: string[]; queue: MessageQueueView }> {
    const { sent } = this.messageQueue.remove(ids);
    this.broadcastMessageQueue();
    return { sent, queue: this.messageQueue.view() };
  }

  async clearMessageQueue(): Promise<void> {
    this.messageQueue.clear();
  }

  private eventStream: ConversationWatch | null = null;

  private watchedView: WatchedView | null = null;

  private activeLayerTurn: LayerTurnController | null = null;

  private emitLayerFrame = (frame: LayerFrame): void => {
    if(frame.kind==='opener' && !frame.fellBack){
      const lines=this.voiceTurnLines.get(frame.turnId);
      const text=frame.slots?`${frame.slots.action} ${frame.slots.thing} now.`:frame.text.trim();
      if(lines && text && !lines.includes(text))lines.push(text);
    }
    this.broadcast(JSON.stringify(frame));
  };

  private publishedRunning: boolean | null = null;

  private async publishRunStatus(running: boolean, entries?: readonly unknown[]): Promise<void> {
    const finished = this.publishedRunning === true && !running;
    if (this.publishedRunning === running) return;
    this.publishedRunning = running;
    const ownerEmail = this.state?.ownerEmail;
    const chatId = this.state?.chatId;
    if (!ownerEmail || !chatId) return;
    const status = running ? "running" : lastTurnFailed(entries ?? await this.currentEntries()) ? "error" : "active";
    console.info("pi_run_status_published", { chatId, status });
    this.ctx.waitUntil(publishWorkspaceChange(this.env, ownerEmail, { kind: "workspace.status", workspaceId: chatId, status }));
    await applySessionEvent(this.env.DB, { id: chatId, ownerEmail: ownerEmail.toLowerCase() }, status === "running" ? "pi_run_started" : status === "error" ? "pi_run_settled_failed" : "pi_run_settled")
      .catch((error: unknown) => console.error("pi_run_status_publish_failed", { err: String(error) }));
  }

  private publishing: Promise<void> = Promise.resolve();

  private publishCurrentRunStatus(entries?: readonly unknown[]): Promise<void> {
    this.publishing = this.publishing.then(async () => {
      const running = await this.harness.session().busy();
      await this.publishRunStatus(running, entries);
    }).catch((error: unknown) => console.error("pi_run_status_publish_failed", { err: String(error) }));
    return this.publishing;
  }

  private inFlightPredictionKey = "";
  private inFlightPromptKey = "";
  private lastBaroLoopId = "";
  private async checkpointSporeTurn(view: WatchedView) {
    const session = this.state?.chatId;
    const owner = this.identity().email?.toLowerCase();
    const anchor = latestEntryAnchor(view.entries);
    if (!session || !owner || anchor === null) return;
    const files = await loadSporeFileMap(this.env.DB, owner, session);
    const row = await this.env.DB.prepare("SELECT canvas_json FROM sessions WHERE id = ? AND owner_email = ?").bind(session, owner).first<{ canvas_json: string | null }>();
    if (!Object.keys(files).length && !row?.canvas_json) return;
    await createSporeCheckpoint(this.env.DB, owner, session, `turn:${anchor}`);
  }
  private speculativeRunKey = "";
  private speculativeReply: { runKey: string; text: string; sourceChars: number; model: string; style: string } | null = null;

  private streamingAssistantText(view: WatchedView): string {
    const content = liveDoc(view).generation?.message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .filter((part: { type?: unknown; text?: unknown }) => part?.type === "text" && typeof part.text === "string")
      .map((part: { text: string }) => part.text)
      .join(" ");
  }

  private async runReplyPredictionModel(
    modelId: string,
    messages: ReadonlyArray<{ role: string; content: string }>,
  ): Promise<unknown> {
    if (isWorkersAiReplyModel(modelId)) {
      const ai = this.env.AI as unknown as LayerAiBinding | undefined;
      if (!ai) return "";
      return ai.run(modelId, { messages, max_tokens: 128, temperature: 0.25, ...workersAiNoReasoningInput(modelId) });
    }
    const completeModel = createLayerModelCompleter(this.env);
    const systemPrompt = messages.find((m) => m.role === "system")?.content ?? "";
    const userPrompt = messages.find((m) => m.role === "user")?.content ?? "";
    return completeModel(modelId, systemPrompt, userPrompt, 320);
  }

  private emitReplyStatus(session: string, status: "generating" | "idle", model?: string) {
    this.broadcast(JSON.stringify({ type: "pi_reply_status", session, status, ...(model ? { model } : {}) }));
  }

  private async maybeSpeculateReply(view: WatchedView) {
    const session = this.state?.chatId;
    const settings = this.readAgentSettings();
    const style = settings.replyStyle ?? "default";
    if (!session || style === "off" || style === "semantic" || settings.replyTiming === "after-turn") return;
    if (![...this.getConnections()].length || inboxLength(view)) return;
    const run = liveDoc(view).run;
    if (!run) return;
    const runKey = typeof run === "object" && run && "id" in run ? String((run as { id?: unknown }).id ?? "live") : String(run);
    if (this.speculativeRunKey === runKey) return;
    const liveText = this.streamingAssistantText(view);
    const input = streamingPredictionInput(view.entries, liveText, { style });
    if (!input) return;
    this.speculativeRunKey = runKey;
    const modelId = resolveReplyModel(settings.replyModel);
    const started = Date.now();
    try {
      const raw = await this.runReplyPredictionModel(modelId, input.messages);
      const text = cleanPrediction(raw, style);
      if (!text || Date.now() - started > 8000) return;
      if ((this.readAgentSettings().replyStyle ?? "default") !== style) return;
      if (resolveReplyModel(this.readAgentSettings().replyModel) !== modelId) return;
      this.speculativeReply = { runKey, text, sourceChars: input.sourceChars, model: modelId, style };
    } catch {
    }
  }

  private async generateReplyDraft(view: WatchedView, options: { allowEmpty?: boolean } = {}) {
    const session = this.state?.chatId;
    const settings = this.readAgentSettings();
    const style = settings.replyStyle ?? "default";
    if (!session || style === "off" || style === "semantic" || ![...this.getConnections()].length) return;
    if ((!options.allowEmpty && liveDoc(view).runFailure) || inboxLength(view)) return;
    const modelId = resolveReplyModel(settings.replyModel);
    const anchorId = latestEntryAnchor(view.entries);
    const cached = this.ctx.storage.kv.get<CachedReplyDraft>("last-reply-draft");
    if (cachedReplyMatches(cached, anchorId, modelId, style)) {
      this.broadcast(JSON.stringify({ type: "pi_reply_draft", session, entry: cached!.entry, text: cached!.text, model: modelId, style }));
      return;
    }

    const input = predictionInput(view.entries, {
      style,
      allowEmpty: options.allowEmpty === true,
      chatTitle: this.state?.chatId ? undefined : null,
    });
    if (!input) return;

    const flightKey = `${input.id}:${modelId}:${style}`;
    if (this.inFlightPredictionKey === flightKey) return;
    this.inFlightPredictionKey = flightKey;

    const spec = this.speculativeReply;
    this.speculativeReply = null;
    this.speculativeRunKey = "";
    if (
      spec &&
      spec.style === style &&
      spec.model === modelId &&
      shouldReuseSpeculativeReply(spec.sourceChars, input.answerChars)
    ) {
      this.inFlightPredictionKey = "";
      this.ctx.storage.kv.put("last-reply-draft", { entry: input.id, text: spec.text, model: modelId, style });
      this.broadcast(JSON.stringify({ type: "pi_reply_draft", session, entry: input.id, text: spec.text, model: modelId, style, speculative: true }));
      return;
    }

    const started = Date.now();
    this.emitReplyStatus(session, "generating", modelId);
    try {
      let text = "";
      try {
        const raw = await this.runReplyPredictionModel(modelId, input.messages);
        text = cleanPrediction(raw, style);
      } catch {
        text = "";
      }
      if (!text && options.allowEmpty) {
        text = fallbackPrediction(view.entries, { style });
      }
      if (!text || Date.now() - started > 8000 || (this.readAgentSettings().replyStyle ?? "default") !== style) return;
      if (resolveReplyModel(this.readAgentSettings().replyModel) !== modelId) return;
      const currentView = this.watchedView ?? view;
      if (latestEntryAnchor(currentView.entries) !== input.id || liveDoc(currentView).run) return;
      this.ctx.storage.kv.put("last-reply-draft", { entry: input.id, text, model: modelId, style });
      this.broadcast(JSON.stringify({ type: "pi_reply_draft", session, entry: input.id, text, model: modelId, style }));
    } finally {
      if (this.inFlightPredictionKey === flightKey) this.inFlightPredictionKey = "";
      this.emitReplyStatus(session, "idle", modelId);
    }
  }

  private async generateReplyPrompt(view: WatchedView) {
    const session = this.state?.chatId;
    const settings = this.readAgentSettings();
    const style = settings.replyStyle ?? "default";
    if (!session || style === "off" || ![...this.getConnections()].length) return;
    if (liveDoc(view).runFailure || inboxLength(view)) return;
    const modelId = resolveReplyModel(settings.replyModel);
    const anchorId = latestEntryAnchor(view.entries);
    const cached = this.ctx.storage.kv.get<{ entry: number; model: string; spec: ReplyPromptSpec | null }>("last-reply-prompt");
    if (cached && cached.entry === anchorId && cached.model === modelId) {
      this.broadcast(JSON.stringify({ type: "pi_reply_prompt", session, entry: cached.entry, spec: cached.spec }));
      return;
    }
    const input = replyPromptInput(view.entries);
    if (!input) return;
    // System 0 (coi): resolve high-confidence shapes in <1ms / 0 tokens before calling S1.
    const s0 = runReplyPromptCoi(input.text);
    if (!s0.abstain) {
      this.ctx.storage.kv.put("last-reply-prompt", { entry: input.id, model: modelId, spec: s0.spec, source: s0.source, kernelDigest: s0.kernelDigest });
      this.broadcast(JSON.stringify({ type: "pi_reply_prompt", session, entry: input.id, spec: s0.spec, source: s0.source, kernelDigest: s0.kernelDigest }));
      return;
    }
    const flightKey = `${input.id}:${modelId}`;
    if (this.inFlightPromptKey === flightKey) return;
    this.inFlightPromptKey = flightKey;
    const started = Date.now();
    try {
      let spec: ReplyPromptSpec | null = null;
      try {
        const raw = await this.runReplyPredictionModel(modelId, input.messages);
        spec = parseReplyPrompt(raw);
      } catch {
        return;
      }
      if (Date.now() - started > 8000 || (this.readAgentSettings().replyStyle ?? "default") === "off") return;
      const currentView = this.watchedView ?? view;
      if (latestEntryAnchor(currentView.entries) !== input.id || liveDoc(currentView).run) return;
      this.ctx.storage.kv.put("last-reply-prompt", { entry: input.id, model: modelId, spec, source: "s1" });
      this.broadcast(JSON.stringify({ type: "pi_reply_prompt", session, entry: input.id, spec, source: "s1" }));
    } finally {
      if (this.inFlightPromptKey === flightKey) this.inFlightPromptKey = "";
    }
  }

  private lastIntentAt = 0;

  private async offerReply(view: WatchedView, options: { allowEmpty?: boolean } = {}) {
    if (this.readAgentSettings().replyStyle !== "semantic") return this.generateReplyDraft(view, options);
    const session = this.state?.chatId;
    const ai = this.env.AI as unknown as LayerAiBinding | undefined;
    if (!session || !ai || this.readAgentSettings().replyStyle !== "semantic" || ![...this.getConnections()].length) return;
    if (liveDoc(view).runFailure || inboxLength(view) || Date.now() - this.lastIntentAt < 10000) return;
    const exchange = exchangeInput(view.entries);
    if (!exchange) return;
    const started = Date.now();
    this.lastIntentAt = started;
    this.emitReplyStatus(session, "generating", CLEF_MODEL);
    try {
      const { reply } = await runClefModel(ai, CLEF_MODEL, exchange.input);
      const result = reply?.answers?.reply;
      if (!result || !intentDraft(result.choice, result.confidence) || Date.now() - started > 2500) return;
      if (this.watchedView?.entries.at(-1)?.id !== exchange.id || liveDoc(this.watchedView).run || this.readAgentSettings().replyStyle !== "semantic") return;
      this.broadcast(JSON.stringify({ type: "pi_reply_intent", session, entry: exchange.id, choice: result.choice, confidence: result.confidence }));
    } finally {
      this.emitReplyStatus(session, "idle", CLEF_MODEL);
    }
  }

  private eventStreamInFlight: Promise<void> | null = null;

  private async ensureEventStream(): Promise<void> {
    if (this.eventStream) return;
    if (this.eventStreamInFlight) return this.eventStreamInFlight;
    const starting = (async () => {
      const stream = await this.harness.session().watch();
      this.eventStream = stream;
      this.watchedView = stream.value as unknown as WatchedView;
      stream.start(async (call) => {
        if (call.kind !== "value") return;
        const next = call.value as unknown as WatchedView;
        const events = viewEvents(this.watchedView, next, call.ops);
        this.watchedView = next;
        if (!events.length) return;
        this.cachedSlimView = null;
        this.ctx.waitUntil(this.publishCurrentRunStatus());
        const entryTimes = this.recordEntryTimes(events);
        this.broadcast(JSON.stringify({ type: "pi_events", events: events.map(slimEvent), entryTimes }));
        if (this.activeLayerTurn?.onViewEvents(events, this.emitLayerFrame)) this.activeLayerTurn = null;
        if (events.some((event) => (event as { entry?: unknown }).entry)) this.ctx.waitUntil(this.indexConversation().catch((error) => console.error("pi_conversation_index_failed", { err: String(error) })));
        if (events.some((event) => event.type === "text_delta" || event.type === "message_update")) {
          this.ctx.waitUntil(this.maybeSpeculateReply(next).catch(() => undefined));
        }
        if (events.some((event) => event.type === "entry_appended") && liveDoc(next).run) {
          const alert = detectBaroLoop(extractBaroToolSamples(next.entries));
          if (alert && alert.id !== this.lastBaroLoopId) {
            this.lastBaroLoopId = alert.id;
            const sid = this.state?.chatId;
            if (sid) this.broadcast(JSON.stringify({ type: "pi_baro_loop", session: sid, alert }));
          }
        }
        if (events.some(event => event.type === "run_end")) {
          if (this.lastBaroLoopId) {
            this.lastBaroLoopId = "";
            const sid = this.state?.chatId;
            if (sid) this.broadcast(JSON.stringify({ type: "pi_baro_loop", session: sid, alert: null }));
          }
          this.releaseMessageQueue({ retry: true });
          this.ctx.waitUntil(this.offerReply(next).catch(() => undefined));
          this.ctx.waitUntil(this.checkpointSporeTurn(next).catch(() => undefined));
          this.ctx.waitUntil(this.generateReplyPrompt(next).catch(() => undefined));
          if (Date.now() - this.lastWorkspaceSaveAt >= 2 * 60_000) {
            this.lastWorkspaceSaveAt = Date.now();
            this.ctx.waitUntil(this.keepAliveWhile(() => this.saveWorkspaceAt("turn")));
          }
        }
        this.maybePeriodicWorkspaceSave(events);
        if (compactionFinished(events)) {
          this.lastWorkspaceSaveAt = Date.now();
          this.ctx.waitUntil(this.keepAliveWhile(() => this.saveWorkspaceAt("compaction")));
        }
      });
      void stream.closed.finally(() => {
        this.cachedSlimView = null;
        if (this.eventStream === stream) { this.eventStream = null; this.watchedView = null; }
      });
    })();
    this.eventStreamInFlight = starting;
    try {
      await starting;
    } finally {
      if (this.eventStreamInFlight === starting) this.eventStreamInFlight = null;
    }
  }

  private notifyUserAgentSocket(connected: boolean): void {
    const ownerEmail = this.state?.ownerEmail;
    const chatId = this.state?.chatId;
    if (!ownerEmail || !chatId) return;
    this.ctx.waitUntil((async () => {
      const { getUserAgent } = await import("../agent-stub");
      await (await getUserAgent(this.env, ownerEmail)).registerChatSocket(chatId, connected);
    })().catch(() => undefined));
  }

  private readonly voiceReplay = new VoiceReplay();

  async publishVoiceSnapshot(frame: string): Promise<void> {
    if (this.voiceReplay.accept(JSON.parse(frame), this.chatId())) this.broadcast(frame);
  }

  async onConnect(connection: Connection): Promise<void> {
    const snapshot = this.voiceReplay.read(this.chatId());
    if (snapshot) connection.send(JSON.stringify(snapshot));
    await this.ensureEventStream();
    this.notifyUserAgentSocket(true);
    const view = await this.slimLive();
    connection.send(JSON.stringify({ type: "pi_snapshot", view }));
    this.releaseMessageQueue();
    if (!view.busy) {
      const session = this.state?.chatId;
      const settings = this.readAgentSettings();
      const style = settings.replyStyle ?? "default";
      const modelId = resolveReplyModel(settings.replyModel);
      const anchorId = this.watchedView ? latestEntryAnchor(this.watchedView.entries) : latestEntryAnchor(view.entries as unknown as Record<string, unknown>[]);
      const cached = this.ctx.storage.kv.get<CachedReplyDraft>("last-reply-draft");
      if (session && style !== "off" && cachedReplyMatches(cached, anchorId, modelId, style)) {
        connection.send(JSON.stringify({ type: "pi_reply_draft", session, entry: cached!.entry, text: cached!.text, model: modelId, style }));
      } else if (style !== "off") {
        const replyView = this.watchedView ?? ({ entries: view.entries as unknown as Record<string, unknown>[], live: { run: null, runFailure: null, inbox: [] } } as unknown as WatchedView);
        this.ctx.waitUntil(this.offerReply(replyView, { allowEmpty: true }).catch(() => undefined));
      }
      const cachedPrompt = this.ctx.storage.kv.get<{ entry: number; model: string; spec: ReplyPromptSpec | null }>("last-reply-prompt");
      if (session && style !== "off" && cachedPrompt && cachedPrompt.entry === anchorId && cachedPrompt.model === modelId) {
        connection.send(JSON.stringify({ type: "pi_reply_prompt", session, entry: cachedPrompt.entry, spec: cachedPrompt.spec }));
      } else if (style !== "off") {
        const promptView = this.watchedView ?? ({ entries: view.entries as unknown as Record<string, unknown>[], live: { run: null, runFailure: null, inbox: [] } } as unknown as WatchedView);
        this.ctx.waitUntil(this.generateReplyPrompt(promptView).catch(() => undefined));
      }
    }
  }

  async onClose(): Promise<void> {
    if ([...this.getConnections()].length === 0) this.notifyUserAgentSocket(false);
  }

  async onMessage(connection: Connection, message: WSMessage): Promise<void> {
    if (typeof message !== "string") return;
    await this.ensureEventStream();
    let frame: { type?: string; text?: string; operationId?: string; attachments?: Attachment[]; model?: string; [key: string]: unknown } = {};
    try { frame = JSON.parse(message); } catch { return; }
    if (frame.type === "page_result") {
      const result = frame as { requestId?: string; ok?: boolean; result?: unknown; error?: string };
      const pending = result.requestId ? this.pendingPageCalls.get(result.requestId) : undefined;
      if (pending && result.requestId) {
        this.pendingPageCalls.delete(result.requestId);
        clearTimeout(pending.timer);
        if (result.ok) pending.resolve(result.result ?? null);
        else pending.reject(new Error(result.error || "page verb failed"));
      }
      return;
    }
    if (frame.type === "my_ax_visibility") {
      const visibility = frame as { visible?: boolean; standalone?: boolean; platform?: string; uaMobile?: boolean };
      connection.setState({ ...((connection.state ?? {}) as Record<string, unknown>), chatVisible: visibility.visible === true, standalone: visibility.standalone === true, platform: typeof visibility.platform === "string" ? visibility.platform.slice(0, 80) : null, uaMobile: visibility.uaMobile === true });
      return;
    }
    if (frame.type === "pi_ping") {
      connection.send(JSON.stringify({ type: "pi_pong" }));
      return;
    }
    if (frame.type === "pi_reply_request") {
      const view = await this.slimLive();
      if (!view.busy) {
        const session = this.state?.chatId;
        const settings = this.readAgentSettings();
        const style = settings.replyStyle ?? "default";
        const modelId = resolveReplyModel(settings.replyModel);
        const anchorId = this.watchedView ? latestEntryAnchor(this.watchedView.entries) : latestEntryAnchor(view.entries as unknown as Record<string, unknown>[]);
        const cached = this.ctx.storage.kv.get<CachedReplyDraft>("last-reply-draft");
        if (session && style !== "off" && cachedReplyMatches(cached, anchorId, modelId, style)) {
          connection.send(JSON.stringify({ type: "pi_reply_draft", session, entry: cached!.entry, text: cached!.text, model: modelId, style }));
        } else if (style !== "off") {
          const replyView = this.watchedView ?? ({ entries: view.entries as unknown as Record<string, unknown>[], live: { run: null, runFailure: null, inbox: [] } } as unknown as WatchedView);
          this.ctx.waitUntil(this.offerReply(replyView, { allowEmpty: true }).catch(() => undefined));
        }
        const cachedPrompt = this.ctx.storage.kv.get<{ entry: number; model: string; spec: ReplyPromptSpec | null }>("last-reply-prompt");
        if (session && style !== "off" && cachedPrompt && cachedPrompt.entry === anchorId && cachedPrompt.model === modelId) {
          connection.send(JSON.stringify({ type: "pi_reply_prompt", session, entry: cachedPrompt.entry, spec: cachedPrompt.spec }));
        } else if (style !== "off") {
          const promptView = this.watchedView ?? ({ entries: view.entries as unknown as Record<string, unknown>[], live: { run: null, runFailure: null, inbox: [] } } as unknown as WatchedView);
          this.ctx.waitUntil(this.generateReplyPrompt(promptView).catch(() => undefined));
        }
      }
      return;
    }
    if (frame.type === "my_ax_ping") {
      connection.send(JSON.stringify({ type: "my_ax_pong", at: frame.at }));
      return;
    }
    if (frame.type === "pi_abort") {
      await this.abortAll();
      return;
    }
    if (frame.type === "pi_submit") {
      try {
        const receipt=await this.submitWithLayers(frame);
        connection.send(JSON.stringify({ type: "pi_receipt", operationId: receipt.operationId, accepted: receipt.accepted }));
      } catch (error) {
        this.activeLayerTurn?.stop();
        this.activeLayerTurn = null;
        connection.send(JSON.stringify({ type: "pi_error", operationId: frame.operationId, message: error instanceof Error ? error.message : String(error) }));
      }
    }
  }

  private async submitWithLayers(frame:{text?:string;operationId?:string;attachments?:Attachment[];model?:string;reasoning?:unknown;layers?:unknown},voice=false,joining=false) {
    const effective = resolveEffectiveSettings(this.readAgentSettings(), { model: frame.model as string | undefined, reasoning: frame.reasoning as string | undefined, layers: frame.layers });
    // A message that joins the running turn starts no opener or router of its own.
    const layers = joining ? [] : effective.layers;
    const turnId = typeof frame.operationId === "string" && frame.operationId ? frame.operationId : crypto.randomUUID();
    const activeChatId = this.state?.chatId ?? "unbound";
    const aiBinding = this.env.AI as unknown as LayerAiBinding | undefined;
    const routerIdx = layers.findIndex((id) => id === "clef-2-router" || id === "clef-router");
    const routerLayerId = routerIdx >= 0 ? layers[routerIdx] : null;
    const requestedModel = effective.model ? effective.model : (await this.live()).model;
    if (!joining) this.activeLayerTurn?.stop();
    let targetModel = effective.model;
    let routedModel: string | null = null;
    let routerDecision: Awaited<ReturnType<typeof runClefJointRouter>> | null = null;
    const classifierConfig = this.readAgentSettings().classifier;
    if (classifierConfig.enabled && (classifierConfig.hook === "turn" || classifierConfig.hook === "both")) {
      const { verdict, nextWardenState } = await runCustomClassifier({
        ai: aiBinding,
        config: classifierConfig,
        phase: "turn",
        text: frame.text ?? "",
        wardenPackBytes: this.readClassifierWeights(),
        wardenState: this.readClassifierWardenState(),
        mutateState: true,
      });
      if (nextWardenState) this.writeClassifierWardenState(nextWardenState);
      if (verdict.triggered && classifierConfig.action === "block") {
        const enforced: ClassifierVerdict = { ...verdict, enforced: "blocked" };
        this.appendClassifierVerdict(enforced);
        throw new Error(`Blocked by custom classifier (${verdict.engine}:${verdict.label}).`);
      }
      if (verdict.triggered && classifierConfig.action === "ask") {
        const decision = await this.requestClassifierDecision(
          `Allow this turn? Classifier (${verdict.engine}:${verdict.label}) flagged: ${(frame.text ?? "").slice(0, 140)}`,
        );
        const enforced: ClassifierVerdict = { ...verdict, enforced: "asked" };
        this.appendClassifierVerdict(enforced);
        throw new Error(`Approval requested (decision ${decision.id}) before running this turn.`);
      }
      if (verdict.triggered && classifierConfig.action === "route_fast") {
        targetModel = FAST_ROUTED_MODEL_ID;
        routedModel = FAST_ROUTED_MODEL_ID;
        this.appendClassifierVerdict({ ...verdict, enforced: "routed_fast" });
        this.emitLayerFrame({
          type: "pi_layer",
          kind: "route",
          turnId,
          route: "fast",
          targetModel: FAST_ROUTED_MODEL_ID,
          topic: `classifier:${verdict.engine}`,
          ms: verdict.ms,
        });
      } else {
        this.appendClassifierVerdict(verdict);
      }
    }
    if (routerIdx >= 0 && routerLayerId && !routedModel) {
      routerDecision = await runClefJointRouter(aiBinding, frame.text ?? "", requestedModel, (frame.attachments ?? []).length > 0, {
        model: routerLayerId === "clef-2-router" ? "@cf/cloudflare/clef-2" : "@cf/cloudflare/clef-flash",
        layerId: routerLayerId,
        chatId: activeChatId,
        traceId: turnId,
        onSpan: this.recordSpan,
      });
      if (routerDecision.route === "fast") {
        targetModel = routerDecision.targetModel;
        routedModel = routerDecision.targetModel;
      }
    }
    if (targetModel) await this.applyModelChoice(targetModel);
    if (layers.length > 0) {
      const controller = new LayerTurnController(turnId, layers, {
        routedModel,
        chatId: activeChatId,
        onSpan: this.recordSpan,
      });
      this.activeLayerTurn = controller;
      if (routerDecision && routerLayerId) {
        this.emitLayerFrame({ type: "pi_layer", kind: "route", turnId, route: routerDecision.route, targetModel: routerDecision.targetModel, topic: routerDecision.topic, ms: routerDecision.ms });
        controller.recordPrecomputedOpener(routerIdx + 1, routerLayerId, routerDecision.opener, routerDecision.reaction, routerDecision.ms, routerDecision.fellBack, this.emitLayerFrame, routerDecision.topic);
      }
      const skip = routerDecision ? new Set([routerIdx + 1]) : undefined;
      const completeModel = createLayerModelCompleter(this.env);
      this.ctx.waitUntil(controller.start(aiBinding, frame.text ?? "", this.emitLayerFrame, undefined, skip, completeModel).catch(() => {}));
    } else if (!joining) {
      this.activeLayerTurn = null;
    }
    await this.applyThinkingLevel(effective.reasoning);
    return this.submitInput(frame.text??'',frame.attachments??[],frame.operationId,voice,joining);
  }

  private voiceTurnLines=new Map<string,string[]>();
  private voiceAdmissions=new Map<string,{text:string; receipt:Promise<PiChatSubmitResult>}>();

  async voiceOpeners(id:string):Promise<string[]>{return this.voiceTurnLines.get(id)?.slice()??[];}

  async submitVoice(text:string,operationId:string,layers?:string[]):Promise<PiChatSubmitResult>{
    if(!/^voice-[0-9a-f-]{36}$/.test(operationId)) throw new Error('Invalid voice turn');
    const prior=this.voiceAdmissions.get(operationId);
    if(prior){
      if(prior.text!==text)throw new Error('Conflicting voice turn');
      return {...await prior.receipt,accepted:false};
    }
    while(this.voiceAdmissions.size>=32){
      const oldest=this.voiceAdmissions.keys().next().value!;
      this.voiceAdmissions.delete(oldest);this.voiceTurnLines.delete(oldest);
    }
    this.voiceTurnLines.set(operationId,[]);
    const receipt=this.submitWithLayers({operationId,text,layers},true);
    this.voiceAdmissions.set(operationId,{text,receipt});
    return receipt;
  }

  private async ensureAvailableModel(): Promise<void> {
    if (!agentModel(await this.currentView())) {
      const { model } = this.agentDefaults();
      await this.setModel(model.provider, model.id);
    }
    if (hasGatewayModels(this.env)) return;
    const live = await this.live();
    const currentChoice = live.model ? resolvePiModelChoice(live.model) : undefined;
    if (currentChoice && !isPiProviderAvailable(this.env, currentChoice.provider)) {
      const fallback = this.ai(PI_ENGINE_DEFAULT_MODEL);
      await this.setModel(fallback.provider, fallback.id);
    }
  }

  private async applyModelChoice(modelId: string): Promise<void> {
    const fallback = this.ai(PI_ENGINE_DEFAULT_MODEL);
    const rawChoice = resolvePiModelChoice(modelId);
    const choice = resolvePiModelChoice(modelId, {
      gatewayAvailable: rawChoice ? isPiProviderAvailable(this.env, rawChoice.provider) : hasGatewayModels(this.env),
      fallbackProvider: fallback.provider,
      fallbackId: fallback.id,
    });
    if (!choice) return;
    const current = (await this.live()).model;
    if (current !== choice.id) await this.setModel(choice.provider, choice.id);
  }

  async submitInput(text: string, attachments: Attachment[], operationId?: string,voice=false,joining=false): Promise<PiChatSubmitResult> {
    await this.ensureAvailableModel();
    const images = imageReferences(attachments,this.identity());
    const content = images.length ? [{ type: "text" as const, text: text || "Describe the attached image." }, ...images] : text;
    await this.ensureEventStream();
    if (!joining) await this.refreshMcpTools();
    const receipt = await this.harness.submit(content, { whenBusy: joining ? "steer" : "followUp", ...(voice && operationId ? {entry:{kind:'voice.user',data:{voiceId:operationId}}}:{}), ...(operationId ? { operationId } : {}) });
    this.progressSample = undefined;
    await this.publishCurrentRunStatus();
    await this.armTurnWatchdog();
    return { operationId: receipt.operationId, accepted: receipt.accepted };
  }

  bind(identity: { email: string }, chatId: string): void {
    const ownerEmail = identity.email.toLowerCase();
    if (this.state?.ownerEmail === ownerEmail && this.state?.chatId === chatId) return;
    this.setState({ ownerEmail, chatId });
  }

  private identity(): AccessIdentity {
    const ownerEmail = this.state.ownerEmail;
    if (!ownerEmail) throw new Error("pi chat is not bound to an owner");
    return { email: ownerEmail } as AccessIdentity;
  }

  private chatId(): string {
    const chatId = this.state.chatId;
    if (!chatId) throw new Error("pi chat is not bound to a chat id");
    return chatId;
  }

  private pendingPageCalls = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  /** Looks are saved per chat, so reading or changing one must not depend on an open tab. */
  private async callPage(verb: string, args?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<unknown> {
    try {
      return await this.callOpenPage(verb, args, opts);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if ((verb !== "getAura" && verb !== "setAura") || !/^page_(unavailable|timeout|send_failed)\b/.test(message)) throw error;
      const { auraWithoutTab, sessionArgument } = await import("../aura-patch");
      const chatId = sessionArgument(args ?? {}) || this.chatId();
      const { query, command } = await import("../rpc/contract");
      if (chatId === this.chatId()) return auraWithoutTab(verb, args ?? {}, chatId, this);
      const email = this.identity().email;
      if (!(await requireOwnedSession(this.env, chatId, email))) throw new Error("session not found or not owned");
      const chat = await openPiChat(this.env, email, chatId);
      return auraWithoutTab(verb, args ?? {}, chatId, {
        getAuraSettings: () => query("PiChat.getAuraSettings", async () => chat.getAuraSettings()),
        setAuraSettings: (patch) => command("PiChat.setAuraSettings", async () => chat.setAuraSettings(patch)),
      });
    }
  }

  private callOpenPage(verb: string, args?: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<unknown> {
    const target = selectLivePageConnection([...this.getConnections<PageConnectionState>()]);
    if (!target) return Promise.reject(new Error("page_unavailable: no live Chat tab connected to this session"));
    const requestId = `page-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const timeoutMs = Math.min(Math.max(opts?.timeoutMs ?? 10_000, 1000), 30_000);
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPageCalls.delete(requestId);
        reject(new Error(`page_timeout: verb ${verb} did not reply within ${timeoutMs}ms`));
      }, timeoutMs);
      this.pendingPageCalls.set(requestId, { resolve, reject, timer });
      try {
        target.send(JSON.stringify({ type: "page_call", requestId, verb, args: args ?? {} }));
      } catch (error) {
        this.pendingPageCalls.delete(requestId);
        clearTimeout(timer);
        reject(new Error(`page_send_failed: ${String(error)}`));
      }
    });
  }

  private async scriptHost(id:string) {
    const {openScript}=await import('../amber-script');
    const key='script-alarm:'+id;
    const clearAlarm=async()=>{
      const prior=this.ctx.storage.kv.get<string>(key);
      if(prior) await this.cancelSchedule(prior);
      this.ctx.storage.kv.delete(key);
    };
    return openScript(id,this.ctx.storage,{
      clearAlarm,
      setAlarm:async(at:number)=>{
        const prior=this.ctx.storage.kv.get<string>(key);
        const next=await this.schedule(new Date(at),'resumeScriptAlarm',{id});
        this.ctx.storage.kv.put(key,next.id);
        if(prior) await this.cancelSchedule(prior);
      },
    },this.sharedToolContext());
  }

  async resumeScriptAlarm({id}:{id:string}) {
    await (await this.scriptHost(id)).recover();
  }

  async answerScript(id:string,token:string,choice:string) {
    await (await this.scriptHost(id)).answer(token,choice);
  }

  private sharedToolContext(signal?: AbortSignal): ToolContext {
    const identity = this.identity();
    const chatId = this.chatId();
    const context = createToolContext({
      env: this.env,
      identity,
      sessionId: chatId,
      scope: { kind: "chat", chatId },
      sandboxOnly: false,
      signal,
      ownerWaiting: () => this.messageQueue.size > 0 && !this.messageQueue.blocked,
      broadcast: (message) => this.broadcast(message),
      callPage: (verb, args, opts) => this.callPage(verb, args, opts),
      runSavedRecipe: async (body) => {
        const { runSavedRecipe } = await import("../saved-recipe-run");
        return runSavedRecipe({ env: this.env, identity, sessionId: chatId, context: this.sharedToolContext(signal) }, body);
      },
    });
    if(this.env.AMBER_ENABLED==='1' && (!this.env.AMBER_PROBE_SESSION || this.env.AMBER_PROBE_SESSION===chatId)){
      context.scriptRun=async source=>{
        if(!source.trim()||source.length>16000)throw Error('Invalid script size');
        const id='as_'+crypto.randomUUID().replaceAll('-','');
        return (await this.scriptHost(id)).run(source);
      };
      context.scriptInspect=async id=>(await this.scriptHost(id)).inspect();
    }
    return context;
  }

  private async connectorAgent() {
    const { getConnectorAgent } = await import("../agent-stub");
    const { command } = await import("../rpc/contract");
    return command("Connector.open", () => getConnectorAgent(this.env, this.identity()));
  }

  private async prepareMcpToolCall(event: {
    serverId: string;
    serverName: string;
    toolName: string;
    qualifiedName: string;
    args: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    let nextArgs = event.args;
    if (event.toolName === "record_verdict" && this.env.OAUTH_CLIENT) {
      const store = makeOAuthClientStore(this.env.OAUTH_CLIENT, this.env.BRIDGE_BASE_URL ?? "https://my.ax.local");
      const signingKey =
        (await store.getSigningKey(this.identity().email, event.serverName).catch(() => null))
        ?? (event.serverId !== event.serverName
          ? await store.getSigningKey(this.identity().email, event.serverId).catch(() => null)
          : null);
      if (signingKey) {
        const captured = this.ctx.storage.kv.get<WorkRefs>("work-refs");
        nextArgs = await signSporeVerdictArgs({
          args: nextArgs,
          signingKey,
          defaultBox: captured?.sporeBox,
        });
      }
    }
    if (isBlankRefTargetTool(event.toolName)) {
      const capturedRefs = this.ctx.storage.kv.get<WorkRefs>("work-refs") ?? {};
      const usage = await querySessionUsageForRefs(this.env.DB, this.identity().email, this.chatId());
      nextArgs = enrichBlankToolArgs({
        toolName: event.toolName,
        args: nextArgs,
        capturedRefs,
        agentLoopId: this.chatId(),
        usage,
      });
    }
    return nextArgs;
  }

  private async handleMcpToolResult(event: {
    serverName: string;
    toolName: string;
    qualifiedName: string;
    args: Record<string, unknown>;
    rawResult: string;
  }): Promise<string | null> {
    const extracted = extractWorkRefsFromToolResult(event.toolName, event.args, event.rawResult);
    if (Object.keys(extracted).length > 0) {
      const existing = this.ctx.storage.kv.get<WorkRefs>("work-refs") ?? {};
      this.ctx.storage.kv.put("work-refs", mergeWorkRefs(existing, extracted));
    }
    if (event.serverName !== "amber" && !event.toolName.startsWith("amber_")) return null;
    const {
      parseAmberExternalResolution,
      parseAmberWaitingAsk,
      resolveExternalAmberDecisions,
      surfaceAmberDecision,
    } = await import("../amber-hitl");
    const pending = parseAmberWaitingAsk(event.toolName, event.rawResult);
    if (pending) {
      const surfaced = await surfaceAmberDecision(this.env, this.identity(), this.chatId(), pending);
      return JSON.stringify({
        amber_hitl: true,
        awaiting: true,
        programId: surfaced.programId,
        decisionId: surfaced.decisionId,
        href: surfaced.href,
        options: surfaced.options,
        note: "Decision card and push alert were surfaced for the paused Amber program. Stop and wait; answering automatically resumes via amber_answer.",
      });
    }
    const external = parseAmberExternalResolution(event.toolName, event.rawResult, event.args);
    if (!external) return null;
    const resolved = await resolveExternalAmberDecisions(this.env, this.identity().email, external);
    if (resolved.resolvedDecisionIds.length === 0 && resolved.unlinkedMissionIds.length === 0 && !resolved.deskCleared) {
      return null;
    }
    return JSON.stringify({
      amber_hitl_resolved: true,
      programId: resolved.programId,
      outcome: resolved.outcome,
      resolvedDecisionIds: resolved.resolvedDecisionIds,
      unlinkedMissionIds: resolved.unlinkedMissionIds,
      deskCleared: resolved.deskCleared,
    });
  }

  private async refreshMcpTools(): Promise<void> {
    try {
      const catalog = await Promise.race([
        this.connectorRunner().list(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("connector catalog timed out")), MCP_CATALOG_TIMEOUT_MS)),
      ]);
      this.registry.install(
        mcpToolsExtension(catalog, () => this.connectorRunner(), {
          saveOutput: async (path, content) => (await this.chatWorkspace()).writeFile(path, scrubSecrets(content, collectRuntimeSecrets(this.env)).text),
          onBeforeToolCall: (event) => this.prepareMcpToolCall(event),
          onToolResult: (event) => this.handleMcpToolResult(event),
        }),
      );
    } catch (error) {
      console.error("pi_mcp_tools_refresh_failed", { err: error instanceof Error ? error.message : String(error) });
    }
  }

  private connectorRunner(): ConnectorRunner {
    return withRadar({
      list: async () => (await this.connectorAgent()).connectorCatalog(),
      call: async (serverId, toolName, args, options) => (await this.connectorAgent()).connectorCall(serverId, toolName, args, options?.callId),
      cancel: async (callId) => (await this.connectorAgent()).cancelConnectorCall(callId),
    }, this.env.RADAR);
  }

  private async ownerInstructions(): Promise<string> {
    const owner = await Effect.runPromise(getOwnerInstructions(this.env, this.identity().email)).catch(() => DEFAULT_OWNER_INSTRUCTIONS);
    return combineInstructions(owner, this.readAgentSettings());
  }

  private readAgentSettings(): AgentSettings {
    this.cachedAgentSettings ??= sanitizeAgentSettings(this.ctx.storage.kv.get<unknown>("agent-settings") ?? defaultAgentSettings());
    return this.cachedAgentSettings;
  }

  async readComposerDraft() {
    return this.ctx.storage.kv.get<{text:string;at:number}>("composer-draft") ?? {text:"",at:0};
  }

  async saveComposerDraft(text:string, at:number) {
    const current = this.ctx.storage.kv.get<{text:string;at:number}>("composer-draft");
    if (current && current.at >= at) return false;
    this.ctx.storage.kv.put("composer-draft", {text,at});
    return true;
  }

  async getAuraSettings(): Promise<RoomAuraSettings> {
    const raw = this.ctx.storage.kv.get<unknown>("aura-settings");
    return sanitizeRoomAuraSettings(raw, DEFAULT_ROOM_AURA_SETTINGS);
  }

  async setAuraSettings(patch: unknown): Promise<RoomAuraSettings> {
    const prev = await this.getAuraSettings();
    const merged = sanitizeRoomAuraSettings(
      { ...prev, ...(patch && typeof patch === "object" ? patch : {}) },
      prev,
    );
    this.ctx.storage.kv.put("aura-settings", merged);
    // Every open tab picks up a new scene, not only the one that saved it.
    if (merged.program !== prev.program || merged.pageProgram !== prev.pageProgram) {
      this.broadcast(JSON.stringify({ type: "pi_aura", session: this.state?.chatId ?? null }));
    }
    return merged;
  }

  async getAgentSettings(): Promise<AgentSettings> {
    return this.readAgentSettings();
  }

  async getActiveModel(): Promise<string | null> {
    const view = await this.currentView().catch(() => null);
    return (view ? agentModel(view) : "") || this.readAgentSettings().model || null;
  }

  async getPersistentReasoningStatus(): Promise<PersistentReasoningPublicStatus> {
    const settings = this.readAgentSettings();
    const view = await this.currentView().catch(() => null);
    const activeModel = settings.model ?? (view ? agentModel(view) : undefined);
    return buildPublicPersistentStatus({
      enabled: settings.persistentReasoning,
      modelId: activeModel,
      meta: this.persistentReasoning.readMeta(),
    });
  }

  async setAgentSettings(patch: unknown): Promise<AgentSettings> {
    const prev = this.readAgentSettings();
    const merged = sanitizeAgentSettings({ ...prev, ...(patch && typeof patch === "object" ? patch : {}) });
    this.ctx.storage.kv.put("agent-settings", merged);
    this.cachedAgentSettings = merged;
    this.cachedSlimView = null;
    const replyChanged =
      prev.replyStyle !== merged.replyStyle ||
      prev.replyModel !== merged.replyModel ||
      prev.replyTiming !== merged.replyTiming;
    if (replyChanged) {
      this.inFlightPredictionKey = "";
      this.speculativeReply = null;
      this.speculativeRunKey = "";
      this.ctx.storage.kv.delete("last-reply-draft");
      const session = this.state?.chatId;
      if (session) this.broadcast(JSON.stringify({ type: "pi_reply_clear", session }));
      if (this.watchedView && !liveDoc(this.watchedView).run && merged.replyStyle !== "off") {
        this.ctx.waitUntil(this.offerReply(this.watchedView, { allowEmpty: true }).catch(() => undefined));
      }
    }
    return merged;
  }

  private readClassifierWeights(): Uint8Array {
    const stored = this.ctx.storage.kv.get<string>("classifier:weights");
    if (stored) {
      try {
        return decodeBase64Bytes(stored);
      } catch {}
    }
    return defaultWardenPackBytes();
  }

  private readClassifierWardenState(): PersistedWardenState | undefined {
    return this.ctx.storage.kv.get<PersistedWardenState>("classifier:state") ?? undefined;
  }

  private writeClassifierWardenState(state: PersistedWardenState): void {
    this.ctx.storage.kv.put("classifier:state", state);
  }

  private readClassifierLog(): ClassifierVerdict[] {
    const raw = this.ctx.storage.kv.get<ClassifierVerdict[]>("classifier:log");
    return Array.isArray(raw) ? raw : [];
  }

  private appendClassifierVerdict(verdict: ClassifierVerdict): void {
    const next = [verdict, ...this.readClassifierLog()].slice(0, MAX_CLASSIFIER_LOG);
    this.ctx.storage.kv.put("classifier:log", next);
  }

  private async requestClassifierDecision(question: string): Promise<{ id: string }> {
    const owner = this.identity().email.toLowerCase();
    const decision = await createDecision(this.env, owner, this.chatId(), question, ["Allow once", "Deny"]);
    if (!decision.reused) {
      const ctx = this.sharedToolContext();
      await ctx
        .notifyOwner({
          kind: "job.needs_input",
          title: "My AX classifier check",
          body: question.slice(0, 160),
          href: decision.href,
          decision: { id: decision.id, options: ["Allow once", "Deny"] },
        })
        .catch(() => undefined);
    }
    return { id: decision.id };
  }

  async getClassifierStatus(): Promise<ClassifierStatus> {
    const hasCustom = Boolean(this.ctx.storage.kv.get<string>("classifier:weights"));
    const pack = parseWardenPack(this.readClassifierWeights());
    const state = this.readClassifierWardenState();
    return {
      packGeneration: pack.generation,
      packBytes: pack.byteLength,
      isCustomPack: hasCustom,
      stepCount: state?.stepCount ?? 0,
      blockedCount: state?.blockedCount ?? 0,
      recentVerdicts: this.readClassifierLog(),
    };
  }

  async testClassifier(input: { phase?: "turn" | "tool"; text: string; toolName?: string; config?: unknown }): Promise<{ verdict: ClassifierVerdict }> {
    const config = input.config ? sanitizeCustomClassifierConfig(input.config) : this.readAgentSettings().classifier;
    const { verdict } = await runCustomClassifier({
      ai: this.env.AI as unknown as LayerAiBinding | undefined,
      config,
      phase: "test",
      text: String(input.text ?? ""),
      toolName: input.toolName,
      wardenPackBytes: this.readClassifierWeights(),
      wardenState: this.readClassifierWardenState(),
      mutateState: false,
    });
    return { verdict };
  }

  async uploadClassifierWeights(base64: string): Promise<{ generation: number; bytes: number }> {
    const raw = decodeBase64Bytes(base64);
    if (raw.byteLength > MAX_CLASSIFIER_WEIGHT_BYTES) {
      throw new Error(`Weight pack exceeds ${MAX_CLASSIFIER_WEIGHT_BYTES} bytes`);
    }
    const pack = parseWardenPack(raw);
    this.ctx.storage.kv.put("classifier:weights", base64);
    this.ctx.storage.kv.delete("classifier:state");
    return { generation: pack.generation, bytes: pack.byteLength };
  }

  async resetClassifierState(clearCustomWeights = false): Promise<ClassifierStatus> {
    this.ctx.storage.kv.delete("classifier:state");
    this.ctx.storage.kv.delete("classifier:log");
    if (clearCustomWeights) this.ctx.storage.kv.delete("classifier:weights");
    return this.getClassifierStatus();
  }

  private machineRunner(): MachineToolRunner {
    const context = (signal?: AbortSignal) => ({ env: this.env, identity: this.identity(), signal }) as unknown as ToolContext;
    return {
      call: (args, signal) => MACHINECTL_TOOL.execute(args, context(signal)),
      code: (args, signal) => MACHINECTL_CODE_TOOL.execute(args, context(signal)),
    };
  }

  private chatScope() {
    return { kind: "chat" as const, chatId: this.chatId() };
  }

  private chatWorkspaceObject(): Promise<WorkspaceStub> {
    return workspaceFor(this.env, this.identity(), this.chatScope());
  }

  private async chatWorkspace(): Promise<ChatWorkspace> {
    return {
      exec: async (command, timeoutMs, signal) => {
        const ws = await this.chatWorkspaceObject();
        const chatPolicy = await readChatPolicy(this.env.DB, this.identity().email, this.chatId());
        const ifc = await currentSporeIfcState(this.env.DB, this.identity().email, this.chatId()).catch(() => ({ mask: 0 }));
        const ifcExtra = { ifcMask: ifc.mask, ifcTainted: ifc.mask !== 0 };
        const sporePolicy = this.env.SPORE_CREW_PASSPORT?.trim()
          ? resolveSporeSignetPolicyForChat(chatPolicy, this.env, ifcExtra)
          : null;
        const brokered = await ws.configureSignet(resolveSignetPolicyForChat(chatPolicy, this.env, ifcExtra), sporePolicy);
        if (signal) return runKillableWorkspaceShell(ws, command, { cwd: WORKSPACE_HOME, timeoutMs, env: this.toolEnv(brokered), signal });
        const result = await ws.shell(command, { cwd: WORKSPACE_HOME, timeout: timeoutMs, env: this.toolEnv(brokered) });
        return { stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
      },
      readFile: async (path) => (await this.chatWorkspaceObject()).read(resolveWorkspacePath(path)),
      writeFile: async (path, content) => (await this.chatWorkspaceObject()).write(resolveWorkspacePath(path), content),
      listFiles: async (path) => {
        const files = await (await this.chatWorkspaceObject()).list(resolveWorkspacePath(path));
        return files.map((file) => `${file.type === "directory" ? "d" : "-"} ${file.absolutePath}`);
      },
    };
  }

  private toolEnv(brokered: boolean): Record<string, string> {
    // Without the broker the placeholder would only make gh fail on public repos it can read signed out.
    const hasToken = brokered && Boolean(this.env.GITHUB_TOKEN?.trim());
    const home = { HOME: WORKSPACE_HOME };
    // Never inject the real GITHUB_TOKEN into the sandbox container.
    // Signet (ContainerProxy outbound handler) stamps the real credential outside the sandbox.
    return hasToken ? { ...home, GH_TOKEN: SIGNET_PLACEHOLDER_TOKEN } : home;
  }

  /** Creates a new chat with its default model. The engine's own `root()` creates one that has no model and cannot run. */
  private rootConversation() {
    return this.harness.conversation("1");
  }

  async applyThinkingLevel(level: ThinkingLevel | undefined): Promise<void> {
    if (!level || this.ctx.storage.kv.get<string>("thinking-level") === level) return;
    const conversation = await this.rootConversation();
    await conversation.configure({ thinkingLevel: level }, BACKGROUND_CONTEXT);
    this.ctx.storage.kv.put("thinking-level", level);
  }

  async setModel(provider: string, id: string): Promise<void> {
    await this.harness.session().setModel({ provider, id });
  }

  async submit(text: string, operationId?: string): Promise<PiChatSubmitResult> {
    return this.submitInput(text, [], operationId);
  }

  async wait(operationId: string): Promise<PiChatWaitResult> {
    const result = await this.harness.wait(operationId);
    await this.indexConversation().catch((error) => console.error("pi_conversation_index_failed", { err: String(error) }));
    return { status: result.status, text: result.text, reason: result.reason };
  }

  async forkEntriesAt(entryId: number): Promise<ForkEntry[]> {
    const entries: EntryRecord[] = await this.harness.messages();
    return forkEntriesUpTo(entries, entryId);
  }

  async exportEntries(): Promise<TransferEntry[]> {
    return transferEntries(await this.harness.messages(), this.entryTimes());
  }

  async importTransfer(entries: readonly TransferEntry[]): Promise<number> {
    const existing = transferEntries(await this.harness.messages(), {}).length;
    if (existing === entries.length) return existing;
    if (existing > 0) throw new Error("import target already has different messages");
    const conversation = await this.harness.conversation("1");
    const times: number[] = [];
    await conversation.commit(async (tx) => {
      for (const { at, ...entry } of entries) {
        const appended = await tx.appendEntry(conversation.id, entry as never) as { id: number };
        if (typeof at === "number") times[appended.id] = at;
      }
    }, BACKGROUND_CONTEXT);
    times.forEach((at, id) => this.ctx.storage.kv.put(`entry-time:${id}`, at));
    await this.indexConversation().catch((error) => console.error("pi_conversation_index_failed", { err: String(error) }));
    return entries.length;
  }

  async seedFromFork(entries: readonly ForkEntry[]): Promise<number> {
    if ((await this.harness.messages()).length > 0) throw new Error("fork target already has messages");
    const conversation = await this.harness.conversation("1");
    await conversation.commit(async (tx) => {
      for (const entry of entries) await tx.appendEntry(conversation.id, entry as never);
    }, BACKGROUND_CONTEXT);
    return entries.length;
  }

  async replaceFromImport(entries: readonly ForkEntry[]): Promise<number> {
    if (await this.isBusy()) throw new Error("TURN_RUNNING");
    const conversation = await this.harness.conversation("1");
    await conversation.reset(undefined, BACKGROUND_CONTEXT);
    await conversation.commit(async (tx) => {
      for (const entry of entries) await tx.appendEntry(conversation.id, entry as never);
    }, BACKGROUND_CONTEXT);
    await this.indexConversation().catch((error) => console.error("pi_conversation_index_failed", { err: String(error) }));
    return entries.length;
  }

  async getContextSnapshot(): Promise<ContextSnapshot> {
    const conversation = await this.rootConversation();
    const [contextView, entries, view] = await Promise.all([conversation.context(BACKGROUND_CONTEXT), this.harness.messages(), this.currentView()]);
    const modelId = agentModel(view);
    const contextWindow = PI_MODEL_WINDOWS.find((model) => model.id === modelId)?.contextWindow ?? 200_000;
    const compactionCount = (entries as ReadonlyArray<{ kind?: string }>).filter((entry) => entry.kind === "pi.compaction").length;
    return buildContextSnapshot({ model: modelId, contextWindow, policy: this.readAgentSettings().context, contextView, totalEntries: entries.length, compactionCount, compacting: isCompacting(view) });
  }

  async compactNow(instructions?: string): Promise<{ taskId: string }> {
    const conversation = await this.rootConversation();
    const taskId = await conversation.compact(instructions?.trim() || undefined, BACKGROUND_CONTEXT);
    return { taskId: String(taskId) };
  }

  async resetContext(handoff?: string): Promise<{ ok: true }> {
    if (await this.isBusy()) throw new Error("TURN_RUNNING");
    const conversation = await this.rootConversation();
    await conversation.reset(handoff?.trim() || undefined, BACKGROUND_CONTEXT);
    this.persistentReasoning.clearHistory();
    return { ok: true };
  }

  async clearContext(): Promise<{ cleared: boolean }> {
    if (await this.isBusy()) throw new Error("TURN_RUNNING");
    const conversation = await this.harness.conversation("1");
    await conversation.reset(undefined, BACKGROUND_CONTEXT);
    this.persistentReasoning.clearHistory();
    return { cleared: true };
  }

  async transcriptJson(): Promise<string> {
    const entries: EntryRecord[] = await this.harness.messages();
    return JSON.stringify(entries);
  }

  private recordEntryTimes(events: readonly ViewEvent[]): Record<number, number> {
    const now = Date.now();
    const recorded: Record<number, number> = {};
    for (const event of events as ReadonlyArray<{ entry?: { id?: unknown } }>) {
      const id = event.entry?.id;
      if (typeof id !== "number") continue;
      const existing = this.ctx.storage.kv.get<number>(`entry-time:${id}`);
      if (existing !== undefined) { recorded[id] = existing; continue; }
      this.ctx.storage.kv.put(`entry-time:${id}`, now);
      recorded[id] = now;
    }
    return recorded;
  }

  private entryTimes(): Record<number, number> {
    const times: Record<number, number> = {};
    for (const [key, value] of this.ctx.storage.kv.list<number>({ prefix: "entry-time:" })) times[Number(key.slice("entry-time:".length))] = value;
    return times;
  }

  private async currentEntries(): Promise<readonly unknown[]> {
    return this.harness.messages();
  }

  async broadcastFrame(frame: string): Promise<void> {
    this.broadcast(frame);
  }

  private voiceBinding?: {operationId: string; id: unknown};

  async voiceContact(text:string,voiceId?:string):Promise<string|null> {
    const reply=contactReply(text);
    if (!reply || await this.isBusy()) return null;
    const raw=await this.rawHarness;
    if (!raw) return null;
    const root=await this.rootConversation();
    return root.commit(async tx=>{
      const live=await tx.doc(LiveDoc,root.id);
      if(live.run || live.compactions?.length) return null;
      const timestamp=Date.now();
      if(voiceId) await tx.appendEntry(root.id,{kind:'voice.user',data:{voiceId},model:[{role:'user',content:[{type:'text',text}],timestamp}]});
      else await tx.appendEntry(UserEntry,root.id,{model:[{role:'user',content:[{type:'text',text}],timestamp}]});
      const usage={input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
      await tx.appendEntry(AssistantEntry,root.id,{model:[{role:'assistant',content:[{type:'text',text:reply}],timestamp,usage,api:'openai-completions',provider:'my-ax',model:'voice-contact',stopReason:'stop'}]});
      return reply;
    },BACKGROUND_CONTEXT);
  }

  async voicePartial(operationId: string): Promise<string> {
    if (!operationId.startsWith("voice-")) return "";
    const raw = await this.rawHarness;
    if (!raw || !this.watchedView) return "";
    if (this.voiceBinding?.operationId !== operationId) {
      const root = await raw.root(BACKGROUND_CONTEXT);
      const record = (await raw.inspect(BACKGROUND_CONTEXT)).submissions.find(r =>
        r.requestId === operationId && r.conversationId === root.id);
      if (!record) return "";
      this.voiceBinding = {operationId, id: record.id};
    }
    const live = liveDoc(this.watchedView);
    return ownedPartial(live.run, this.voiceBinding.id, live.generation?.message);
  }

  async voiceTurnProgress(sinceEntryId: number): Promise<{ busy: boolean; lastEntryId: number; entries: Array<{ id: number; model?: unknown[] }>; partial: unknown | null }> {
    const view = await this.live();
    const entries = view.entries as Array<{ id: number; model?: unknown[] }>;
    const lastEntryId = entries.reduce((max, entry) => Math.max(max, entry.id), -1);
    return {
      busy: view.busy,
      lastEntryId,
      entries: entries.filter((entry) => entry.id > sinceEntryId).map((entry) => ({ id: entry.id, model: entry.model })),
      partial: view.partial,
    };
  }

  /** Why the last turn stopped without finishing, or null. */
  async lastFailure(): Promise<string | null> {
    return runFailureText(liveDoc(await this.currentView()).runFailure);
  }

  async isBusy(): Promise<boolean> {
    return this.harness.session().busy();
  }

  async slimLiveFor(identity: { email: string }, chatId: string): Promise<PiChatSlimView> {
    this.bind(identity, chatId);
    return this.slimLive();
  }

  private cachedSlimView: CachedSlimView | null = null;
  private slimLiveInFlight: Promise<CachedSlimView> | null = null;

  async slimLive(): Promise<PiChatSlimView> {
    return { ...(await this.slimTranscript()), messageQueue: this.messageQueue.view() };
  }

  private async slimTranscript(): Promise<CachedSlimView> {
    await this.ensureEventStream();
    if (this.cachedSlimView && this.eventStream) {
      this.ctx.waitUntil(this.publishCurrentRunStatus());
      return this.cachedSlimView;
    }
    if (this.slimLiveInFlight) return this.slimLiveInFlight;
    const building = (async (): Promise<CachedSlimView> => {
      const [view, allTimes] = await Promise.all([this.currentView(), Promise.resolve(this.entryTimes())]);
      const windowed = await latestTranscriptWindow(
        async (limit) => {
          const page = await this.harness.session().entries({ order: "descending" }, limit);
          return { items: page.items as unknown as SlimmableEntry[], next: page.next };
        },
        allTimes,
        SLIM_ENTRY_WINDOW,
      );
      this.ctx.waitUntil(this.publishCurrentRunStatus(windowed.entries));
      const live = liveDoc(view);
      const settings = this.readAgentSettings();
      const slimView: CachedSlimView = {
        busy: live.run !== undefined,
        compacting: isCompacting(view),
        model: agentModel(view),
        entries: windowed.entries,
        partial: live.generation?.message ? slimEvent({ message: live.generation.message }).message ?? null : null,
        tools: [...(live.tools ?? [])],
        queued: inboxLength(view),
        retry: live.generation?.retry ?? null,
        entryTimes: windowed.entryTimes,
        olderCount: windowed.olderCount,
        agentSettings: settings,
        persistentReasoning: buildPublicPersistentStatus({
          enabled: settings.persistentReasoning,
          modelId: settings.model ?? agentModel(view),
          meta: this.persistentReasoning.readMeta(),
        }),
      };
      if (this.eventStream) this.cachedSlimView = slimView;
      return slimView;
    })();
    this.slimLiveInFlight = building;
    try {
      return await building;
    } finally {
      if (this.slimLiveInFlight === building) this.slimLiveInFlight = null;
    }
  }

  async entriesPage(before: number, limit: number): Promise<EntryPageResult> {
    const allTimes = this.entryTimes();
    return pageEntriesBefore(
      async (maxEntryId, pageLimit) => {
        const page = await this.harness.session().entries({ maxEntryId: maxEntryId as never, order: "descending" }, pageLimit);
        return { items: page.items as unknown as SlimmableEntry[], next: page.next };
      },
      before,
      limit,
      allTimes,
    );
  }

  async fullEntry(id: number): Promise<unknown | null> {
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const page = await this.harness.session().entries({ minEntryId: id as never, maxEntryId: id as never }, 1);
    return page.items[0] ?? ((await this.live()).entries as SlimmableEntry[]).find((entry) => entry.id === id) ?? null;
  }

  async live(): Promise<PiChatLiveView> {
    const entries = await this.harness.messages();
    const view = await this.currentView();
    this.ctx.waitUntil(this.publishCurrentRunStatus(entries));
    const live = liveDoc(view);
    return {
      busy: live.run !== undefined,
      compacting: isCompacting(view),
      model: agentModel(view),
      entries: [...entries],
      partial: live.generation?.message ?? null,
      tools: [...(live.tools ?? [])],
      queued: inboxLength(view),
      retry: live.generation?.retry ?? null,
      entryTimes: this.entryTimes(),
      agentSettings: this.readAgentSettings(),
      persistentReasoning: buildPublicPersistentStatus({
        enabled: this.readAgentSettings().persistentReasoning,
        modelId: this.readAgentSettings().model ?? agentModel(view),
        meta: this.persistentReasoning.readMeta(),
      }),
    };
  }

  private async currentView(): Promise<WatchedView> {
    if (this.eventStream && this.watchedView) return this.watchedView;
    const watch = await this.harness.session().watch({ min: 1 });
    const view = watch.value as unknown as WatchedView;
    await watch.stop();
    return view;
  }

  private lastStoppedEntryAt = 0;

  async busy(): Promise<boolean> {
    return (await this.harness.pending()).length > 0;
  }

  async abortAll(): Promise<void> {
    this.stopping += 1;
    try {
      await this.stopTurn();
    } finally {
      this.stopping -= 1;
    }
    this.releaseMessageQueue({ retry: true });
  }

  /** Stops single tool calls. The turn goes on, and the model is told which calls were stopped. */
  async stopTools(callIds: string[], reason: ToolStopReason = "owner"): Promise<Record<string, "stopping" | "finished">> {
    const view = await this.live();
    const raw = await this.rawHarness;
    const slots = view.tools as Array<{ callId: string; status?: string; taskId?: Parameters<Harness["abortTask"]>[0] }>;
    const outcomes = await Promise.all(callIds.map(async (callId) => {
      const slot = slots.find((candidate) => candidate.callId === callId);
      if (!view.busy || !raw || slot?.status === "done") return [callId, "finished"] as const;
      this.toolStops.reasons.set(callId, reason);
      if (slot?.taskId === undefined) return [callId, "stopping"] as const;
      const marked = await raw.abortTask(slot.taskId, BACKGROUND_CONTEXT);
      if (marked === "marked") return [callId, "stopping"] as const;
      this.toolStops.reasons.delete(callId);
      return [callId, "finished"] as const;
    }));
    return Object.fromEntries(outcomes);
  }

  private async stopTurn(): Promise<void> {
    const stoppedAt = Date.now();
    const tailEntries = this.watchedView?.entries ?? [];
    const tailIsStopped = tailEntries.length > 0 && tailEntries[tailEntries.length - 1]?.kind === "pi.stopped";
    const shouldAppendStopped = !tailIsStopped && stoppedAt - this.lastStoppedEntryAt >= 5_000;
    if (shouldAppendStopped) {
      this.lastStoppedEntryAt = stoppedAt;
    }
    this.activeLayerTurn?.stop();
    this.activeLayerTurn = null;
    const abortResult = await Promise.race([
      this.harness.abort().then(() => "aborted" as const),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 5_000)),
    ]);
    if (abortResult === "timeout") {
      console.warn("pi_abort_timeout_forcing_do_reset", { chatId: this.state.chatId });
      if (!this.messageQueue.size) await this.disarmTurnWatchdog().catch(() => undefined);
      this.progressSample = undefined;
      this.broadcast(JSON.stringify({ type: "pi_aborted", stoppedAt }));
      this.ctx.abort("abortAll timed out waiting for hung tool");
      return;
    }
    await this.disarmTurnWatchdog().catch(() => undefined);
    this.progressSample = undefined;
    if (shouldAppendStopped) {
      try {
        const conversation = await this.harness.conversation("1");
        const appended = (await conversation.commit(
          (tx) => tx.appendEntry(conversation.id, { kind: "pi.stopped", data: { stoppedAt } } as never),
          BACKGROUND_CONTEXT,
        )) as { id?: number } | undefined;
        if (typeof appended?.id === "number") {
          this.ctx.storage.kv.put(`entry-time:${appended.id}`, stoppedAt);
        }
      } catch (error) {
        console.error("pi_stopped_entry_failed", { err: String(error) });
      }
    }
    const entries = this.watchedView?.entries ?? [];
    await this.publishRunStatus(false, entries).catch(() => undefined);
    this.broadcast(JSON.stringify({ type: "pi_aborted", stoppedAt }));
  }

  private progressSample: ProgressSample | undefined;

  private async armTurnWatchdog(): Promise<void> {
    if ((await this.listSchedules()).some((schedule) => schedule.callback === "checkTurnProgress")) return;
    await this.scheduleEvery(TURN_WATCHDOG_INTERVAL_SECONDS, "checkTurnProgress").catch((error) => console.error("pi_turn_watchdog_arm_failed", { err: String(error) }));
  }

  private async disarmTurnWatchdog(): Promise<void> {
    for (const schedule of (await this.listSchedules()).filter((candidate) => candidate.callback === "checkTurnProgress")) {
      await this.cancelSchedule(schedule.id);
    }
  }

  async checkTurnProgress(): Promise<void> {
    const view = await this.live();
    const now = Date.now();
    const signatureOf = (snapshot: PiChatLiveView) => JSON.stringify([snapshot.entries.length, snapshot.partial, snapshot.tools, snapshot.queued, snapshot.retry]);
    const signature = signatureOf(view);
    this.progressSample = nextProgressSample(this.progressSample, signature, now);
    const baseLimits = turnLimitsFromEnv((this.env as { TURN_WATCHDOG_LIMIT_SECONDS?: string }).TURN_WATCHDOG_LIMIT_SECONDS);
    const settings = this.readAgentSettings();
    const effectiveLimits = isPersistentReasoningActive(settings.persistentReasoning, settings.model ?? view.model)
      ? persistentWatchdogLimits(baseLimits, this.persistentReasoning.readMeta(), now)
      : baseLimits;
    const sample = this.progressSample;
    const verdict = judgeTurn({ active: view.busy, lastProgressAt: sample.at, toolsRunning: view.tools.length }, now, effectiveLimits);
    await this.indexConversation().catch((error) => console.error("pi_conversation_index_failed", { err: String(error) }));
    if (verdict === "healthy" || this.progressSample !== sample) return;
    const current = await this.live();
    if (this.progressSample !== sample) return;
    if (current.busy !== view.busy || signatureOf(current) !== signature) {
      this.progressSample = {signature: signatureOf(current), at: Date.now()};
      return;
    }
    if (verdict === "idle") {
      await this.disarmTurnWatchdog();
      if (this.progressSample !== sample) {
        await this.armTurnWatchdog();
        return;
      }
      this.progressSample = undefined;
      this.publishedRunning = true;
      await this.publishRunStatus(false, view.entries);
      this.releaseMessageQueue();
      return;
    }
    const hung = (current.tools as Array<{ callId: string; status?: string }>)
      .filter((tool) => tool.status !== "done" && !this.autoStoppedTools.has(tool.callId))
      .map((tool) => tool.callId);
    if (hung.length) {
      for (const callId of hung) this.autoStoppedTools.add(callId);
      console.error("pi_tool_stuck_stopped", { chatId: this.state.chatId, tools: hung.length });
      await this.stopTools(hung, "stuck");
      return;
    }
    console.error("pi_turn_stuck_ended", { chatId: this.state.chatId, tools: view.tools.length });
    await this.abortAll();
    this.broadcast(JSON.stringify({ type: "pi_error", message: STUCK_TURN_NOTE }));
  }

  private indexing: Promise<void> = Promise.resolve();

  indexConversation(): Promise<void> {
    this.indexing = this.indexing.then(() => this.indexNewEntries());
    return this.indexing;
  }

  private async indexNewEntries(): Promise<void> {
    const ownerEmail = this.state.ownerEmail;
    const chatId = this.state.chatId;
    if (!ownerEmail || !chatId) return;
    const after = this.ctx.storage.kv.get<number>("indexed-through") ?? 0;
    const entries = (await this.harness.messages()) as unknown as Array<{ id: number; kind: string; model?: unknown[] }>;
    const rows = indexRowsFor(entries, after);
    const times = this.entryTimes();
    for (const row of rows) {
      const ts = new Date(times[row.piEntryId] ?? Date.now()).toISOString();
      const uiMessageId = `pi:${row.piEntryId}:${row.role}`;
      await this.env.DB.prepare(
        `INSERT INTO conversation_entries(session_id, owner_email, ts, role, tool, is_error, content, meta_json, sequence_number)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT MAX(sequence_number) + 1 FROM conversation_entries WHERE session_id = ? AND owner_email = ?), 1)
         WHERE NOT EXISTS (SELECT 1 FROM conversation_entries WHERE session_id = ? AND owner_email = ? AND role = ? AND ui_message_id = ?)`,
      ).bind(chatId, ownerEmail, ts, row.role, row.tool, row.isError ? 1 : 0, row.content, JSON.stringify({ uiMessageId, engine: "pi" }), chatId, ownerEmail, chatId, ownerEmail, row.role, uiMessageId).run();
    }
    const last = entries.reduce((max, entry) => Math.max(max, entry.id), after);
    if (last > after) this.ctx.storage.kv.put("indexed-through", last);
    if (rows.length && !(await this.isBusy())) await this.deliverDoneToParent(rows).catch((error) => console.error("pi_done_delivery_failed", { chatId, err: String(error) }));
  }

  private async deliverDoneToParent(rows: ReadonlyArray<{ piEntryId: number; role: string; content: string | null; isError?: boolean }>): Promise<void> {
    const ownerEmail = this.state.ownerEmail;
    const chatId = this.state.chatId;
    if (!ownerEmail || !chatId) return;
    const delivered = this.ctx.storage.kv.get<number>("done-delivered-through") ?? 0;
    const replies = rows
      .filter((row) => row.role === "assistant" && row.content && row.piEntryId > delivered)
      .map((row) => ({ entryId: row.piEntryId, text: row.content ?? "", isError: Boolean(row.isError) }));
    const nextDone = nextDoneDelivery(replies, delivered);
    const latestReply = replies.length > 0 ? replies[replies.length - 1] : null;
    const target = nextDone
      ? { entryId: nextDone.entryId, text: nextDone.line, isError: false }
      : latestReply;
    if (!target) return;
    this.ctx.storage.kv.put("done-delivered-through", target.entryId);
    await relayChildTurnToParent(this.env, ownerEmail, chatId, target.entryId, target.text, { isError: target.isError });
  }

  private conversationMemory(): ConversationMemory {
    const email = this.identity().email;
    return {
      search: async (query, options) => {
        const built = buildConversationSearchQuery(query, email, options);
        if (!built) return [];
        return (await this.env.DB.prepare(built.sql).bind(...built.params).all<{ sessionId: string; ts: string; role: string; snippet: string }>()).results ?? [];
      },
      read: async (sessionId, limit) => {
        const rows = await this.env.DB.prepare(
          "SELECT ts, role, tool, substr(content, 1, 4000) AS content FROM (SELECT id, ts, role, tool, content FROM conversation_entries WHERE session_id = ? AND owner_email = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC",
        ).bind(sessionId, email, limit).all<{ ts: string; role: string; tool: string | null; content: string }>();
        return rows.results ?? [];
      },
    };
  }

  async crash(): Promise<void> {
    console.warn("pi_chat_crash_requested", { chatId: this.state.chatId });
    this.ctx.abort("owner requested a crash test");
  }

  async recycleWorkspace(): Promise<{ snapshot: string; destroyed: boolean }> {
    const identity = this.identity();
    const scope = { kind: "chat" as const, chatId: this.chatId() };
    const disk = await saveWorkspaceDisk(this.env, identity, scope, "recycle").catch((error: unknown) => {
      console.error("pi_disk_snapshot_on_recycle_failed", { chatId: scope.chatId, err: String(error) });
      return null;
    });
    const outcome = await snapshotWorkspace(this.env, identity, "recycle", { scope }).catch((error: unknown) => {
      if (!disk) throw error;
      console.error("pi_directory_backup_on_recycle_failed", { chatId: scope.chatId, err: String(error) });
      return null;
    });
    if (!disk && outcome && !outcome.published) throw new Error(`snapshot not published: ${outcome.reason}`);
    await (await workspaceFor(this.env, identity, scope)).stopContainer();
    return { snapshot: disk?.id ?? (outcome?.published ? outcome.backup.id : ""), destroyed: true };
  }

  async snapshotWorkspaceAfterTurn(): Promise<void> {}

  async retryWorkspaceBackupAfterCooldown(): Promise<void> {}

  private lastWorkspaceSaveAt = 0;

  private maybePeriodicWorkspaceSave(events: readonly { type?: string }[]): void {
    if (!this.state?.chatId || !this.state?.ownerEmail) return;
    const now = Date.now();
    if (now - this.lastWorkspaceSaveAt < 15 * 60_000) return;
    if (!events.some((e) => e.type === "tool_end" || e.type === "tool_result" || e.type === "tool_execution_end")) return;
    this.lastWorkspaceSaveAt = now;
    this.ctx.waitUntil(this.keepAliveWhile(() => this.saveWorkspaceAt("periodic")));
  }

  private async saveWorkspaceAt(boundary: "compaction" | "periodic" | "turn"): Promise<void> {
    const identity = this.identity();
    const scope = this.chatScope();
    await saveWorkspaceDisk(this.env, identity, scope, boundary).catch((error: unknown) => console.error("pi_disk_snapshot_failed", { boundary, chatId: scope.chatId, err: String(error) }));
    await snapshotWorkspace(this.env, identity, boundary, { scope }).catch((error: unknown) => console.error("pi_workspace_snapshot_failed", { boundary, chatId: scope.chatId, err: String(error) }));
  }

  async sandboxId(): Promise<string> {
    return workspaceSandboxId(this.identity().email, { kind: "chat", chatId: this.chatId() });
  }
}
