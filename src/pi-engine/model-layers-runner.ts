import {
  addsToEarlierLines,
  CLAIRIC_OPENER_ACTIONS,
  dedupeLayerIds,
  FALLBACK_LAYER_OPENER,
  FAST_ROUTED_MODEL_ID,
  findModelLayerOption,
  isSafeOpenerText,
  isSlowFlagshipModel,
  LAYER_HANDOFF_MS,
  LAYER_MODEL_DEADLINE_MS,
  LAYER_OPENER_DEADLINE_MS,
  LAYER_ROUTER_DEADLINE_MS,
  MYAX_OPENER_TOPICS,
  MYAX_TOPIC_CRITERIA,
  MYAX_TOPIC_REACTIONS,
  reactionForTool,
  sanitizeOpenerText,
  type ModelLayerKind,
  type ModelLayerOption,
  type TurnLayerMetrics,
} from "../model-layers";
import { generateText } from "ai";
import { CLEF_2_MODEL, CLEF_FLASH_MODEL, runClefModel } from "../clef-model";
import { gatewayConfig, resolveMyAxModel } from "../llm";
import { googleGatewayBaseUrl, googleGatewayHeaders } from "./gateway-models";
import { workersAiNoReasoningInput } from "./workers-ai-compat";
import type { Env } from "../types";
import { NarrationThrottle } from "../voice-narration";
import type { SpanSink } from "./span-log";
import { createLayerSpanRecord, LAYER_OPENER_SPAN_NAME, LAYER_ROUTE_SPAN_NAME } from "./span-store";
import type { ViewEvent } from "./view-events";

export function createLayerModelCompleter(env: Env): LayerModelCompleter {
  return async (modelId, systemPrompt, userPrompt, maxTokens) => {
    const { model, meta } = resolveMyAxModel(env, modelId);
    if (meta.route === "workers-ai" && env.AI) {
      const ai = env.AI as unknown as LayerAiBinding;
      const reply = (await ai.run(modelId, {
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        max_tokens: Math.max(64, maxTokens),
        temperature: 0.25,
        ...workersAiNoReasoningInput(modelId),
      })) as ChatReply;
      return chatContentOf(reply ?? {});
    }
    if (meta.route === "gateway-google") {
      const gw = gatewayConfig(env);
      const upstream = meta.upstreamId ?? modelId;
      const url = `${googleGatewayBaseUrl(gw.baseURL)}/models/${encodeURIComponent(upstream)}:generateContent`;
      const headers = {
        ...googleGatewayHeaders(gw.headers),
        "content-type": "application/json",
      };
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            maxOutputTokens: Math.max(64, maxTokens),
            temperature: 0.25,
            thinkingConfig: { thinkingBudget: 0 },
          },
        }),
      });
      if (!res.ok) return "";
      const json = (await res.json().catch(() => null)) as {
        candidates?: ReadonlyArray<{ content?: { parts?: ReadonlyArray<{ text?: unknown; thought?: unknown }> } }>;
      } | null;
      const parts = json?.candidates?.[0]?.content?.parts ?? [];
      return parts
        .filter((p) => p && p.thought !== true && typeof p.text === "string")
        .map((p) => p.text as string)
        .join(" ")
        .trim();
    }
    const result = await generateText({
      model,
      system: systemPrompt,
      prompt: userPrompt,
      maxOutputTokens: maxTokens,
      maxRetries: 0,
    });
    return result.text ?? "";
  };
}

export type LayerAiBinding = {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
};

export type LayerModelCompleter = (
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
) => Promise<string>;

export type LayerFrame =
  | {
      type: "pi_layer";
      kind: "opener";
      turnId: string;
      layerIndex: number;
      layerId: string;
      layerKind?: ModelLayerKind;
      text: string;
      topic?: string;
      slots?: { action: string; thing: string };
      reaction?: string;
      ms: number;
      fellBack: boolean;
    }
  | { type: "pi_layer"; kind: "reaction"; turnId: string; emoji: string; label?: string }
  | { type: "pi_layer"; kind: "route"; turnId: string; route: "fast" | "worker"; targetModel: string; topic: string; ms: number }
  | { type: "pi_layer"; kind: "status"; turnId: string; text: string; toolName: string; reaction?: string; approval?: boolean }
  | { type: "pi_layer"; kind: "metrics"; turnId: string; metrics: TurnLayerMetrics };

type ChatReply = { readonly response?: string; readonly choices?: ReadonlyArray<{ readonly message?: { readonly content?: string | null } }> };
type ClefReply = { readonly answers?: Record<string, { readonly choice?: string; readonly value?: boolean; readonly noul?: number }> };
type ClairicReply = { readonly answers?: Record<string, { readonly value?: unknown }> };

const OPENER_SYSTEM_PROMPT =
  "You are the fast spoken opener for a personal assistant that just started working on the user's request. Say what you are about to do in present progressive first person, in one line under 8 words. Never claim you finished, never use past tense, and never state any fact or number. Examples: Checking your files now. Looking into that now.";

const NEXT_LINE_SYSTEM_PROMPT = `You write the next short status line while an assistant starts on a request. The user has already seen the lines under "Already said". Your line must add something new to them.
Name the specific thing in the request being worked on, using the user's own words. If that is already named, say the first concrete thing that will be checked or changed instead. If an earlier line is about the wrong thing, name the right one.
One line, under 8 words, starting with an -ing verb. Never repeat what was already said. Never claim anything is finished, and never state a result, a cause or a number.
When the request does not name a specific thing, such as "yes", "ok", "do it", "go ahead" or "thanks", you cannot know what it is about: reply with exactly SKIP.`;

const NEXT_LINE_MAX_WORDS = 12;

function openerPrompt(userText: string, said: readonly string[]): { system: string; user: string } {
  const request = userText.slice(0, 600);
  if (!said.length) return { system: OPENER_SYSTEM_PROMPT, user: request };
  return { system: NEXT_LINE_SYSTEM_PROMPT, user: `Request:\n${request}\n\nAlready said:\n${said.map((line) => `- ${line}`).join("\n")}` };
}

/** Fixed and Clef lines come from a short list, so they never follow a line that names the real subject. */
function lineDetail(kind: ModelLayerKind | undefined): 0 | 1 | 2 {
  if (kind === "fixed") return 0;
  return kind === "clef" || kind === "clef-router" ? 1 : 2;
}

function chatContentOf(reply: ChatReply): string {
  return (reply.response ?? reply.choices?.[0]?.message?.content ?? "").trim();
}

export type ClefRouteDecision = {
  readonly topic: string;
  readonly opener: string;
  readonly reaction: string;
  readonly route: "fast" | "worker";
  readonly targetModel: string;
  readonly ms: number;
  readonly fellBack: boolean;
};

const FAST_ROUTE_MAX_CHARS = 180;
const FAST_ROUTE_MAX_WORDS = 28;
const FAST_ROUTE_NOUL_THRESHOLD = 0.25;
const ANALYTICAL_PROMPT_PATTERN =
  /\b(analy[sz]e|analysis|architect(?:ure)?|compare|comparison|contrast|critique|debug|design|diagnose|draft|essay|evaluate|explain\s+(?:in\s+detail|why|how)|implement|optimize|plan(?:ning)?|pros\s+and\s+cons|refactor|review|strategy|summarize|synthesis|synthesize|trade-?offs?|walk\s+through|why\s+does|why\s+is|write\s+(?:a|an|the|me))\b/i;
const REPLY_LEAD_PATTERN =
  /^(?:and|so|but|or|then|well|also|still|now|actually|wait|hold|hmm+|uh+|oh|ah|anyway|besides|instead|yes|yeah|yep|yup|no|nope|nah|ok|okay|sure|please)\b/i;
const CONTEXT_REF_PATTERN =
  /\b(?:i|i['’]?m|i['’]?ve|i['’]?d|i['’]?ll|me|my|mine|we|we['’]?re|we['’]?ve|we['’]?d|we['’]?ll|us|our|ours|you|you['’]?re|you['’]?ve|you['’]?d|you['’]?ll|your|yours|it|it['’]?s|its|that|that['’]?s|this|these|those|them|they|they['’]?re|they['’]?ve|they['’]?d|they['’]?ll|their|theirs|one|ones|both|either|neither|same|other|another|above|earlier|previous|prior|before|last|next|again|already|yet|still)\b/i;
const WORK_ACTION_PATTERN =
  /\b(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|sure|fine|agree|agreed|approve|approved|confirm|confirmed|reject|cancel|abort|stop|wait|hold|pause|resume|continue|proceed|skip|retry|deploy|deployed|live|prod|production|staging|preview|branch|commit|pr|pull|push|merge|revert|rollback|ship|publish|release|build|fix|fixed|edit|change|changed|update|updated|delete|remove|run|ran|test|tests|check|verify|show|open|read|write|send|sent|tell|ask|queue|queued|layer|layers|model|models|widget|canvas|aura|session|chat|tab|worker|mac|machine|server|file|files|repo|bug|error)\b/i;
const ARITHMETIC_QUESTION_PATTERN = /\d\s*[+\-*/^×÷]\s*\d/;

export function isFastRouteEligiblePrompt(userText: string): boolean {
  const trimmed = userText.trim();
  if (!trimmed || trimmed.length > FAST_ROUTE_MAX_CHARS) return false;
  if (trimmed.includes("\n") || trimmed.includes("`")) return false;
  const words = trimmed.split(/\s+/);
  if (words.length > FAST_ROUTE_MAX_WORDS) return false;
  if (!trimmed.endsWith("?")) return false;
  if ((trimmed.match(/\?/g) ?? []).length > 1) return false;
  if (words.length < 3 && !ARITHMETIC_QUESTION_PATTERN.test(trimmed)) return false;
  if (ANALYTICAL_PROMPT_PATTERN.test(trimmed)) return false;
  if (REPLY_LEAD_PATTERN.test(trimmed)) return false;
  if (CONTEXT_REF_PATTERN.test(trimmed)) return false;
  if (WORK_ACTION_PATTERN.test(trimmed)) return false;
  return true;
}

export async function runClefJointRouter(
  ai: LayerAiBinding | undefined,
  userText: string,
  requestedModel: string,
  hasAttachments: boolean,
  options?: { deadlineMs?: number; now?: () => number; model?: string; onSpan?: SpanSink; chatId?: string; traceId?: string; layerId?: string },
): Promise<ClefRouteDecision> {
  const now = options?.now ?? Date.now;
  const started = now();
  const canFastRoute = !hasAttachments && isSlowFlagshipModel(requestedModel) && isFastRouteEligiblePrompt(userText);
  const routerModel = options?.model ?? CLEF_FLASH_MODEL;
  const layerId = options?.layerId ?? (routerModel === CLEF_2_MODEL ? "clef-2-router" : "clef-router");
  const emitRouteSpan = (decision: ClefRouteDecision) => {
    if (!options?.onSpan || !options.chatId) return;
    options.onSpan(
      createLayerSpanRecord({
        name: LAYER_ROUTE_SPAN_NAME,
        chat: options.chatId,
        traceId: options.traceId,
        phase: decision.fellBack ? "fallback" : decision.route,
        layerId,
        model: decision.targetModel,
        startedMs: started,
        durMs: decision.ms,
        status: decision.fellBack ? "error" : "ok",
        ...(decision.fellBack ? { error: "router_fallback" } : {}),
      }),
    );
  };
  const fallback: ClefRouteDecision = {
    topic: "other",
    opener: MYAX_OPENER_TOPICS.other,
    reaction: MYAX_TOPIC_REACTIONS.other,
    route: "worker",
    targetModel: requestedModel,
    ms: 0,
    fellBack: true,
  };
  if (!ai) {
    const out = { ...fallback, ms: Math.max(0, now() - started) };
    emitRouteSpan(out);
    return out;
  }
  const deadlineMs = options?.deadlineMs ?? LAYER_ROUTER_DEADLINE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const runResult = await Promise.race([
      runClefModel(ai, routerModel, {
        state: userText.slice(0, 600),
        questions: {
          topic: {
            type: "choice",
            instructions: "What is this assistant request mainly about?",
            criteria: MYAX_TOPIC_CRITERIA,
          },
          needs_worker: {
            type: "noul",
            instructions: "Does this request need tools, shell commands, reading files, web browsing, memory lookup, building code/widgets, writing, analysis, comparison, or deep reasoning?",
            criteria: {
              true: "Needs tools, files, shell, computer, web, past chat context, replying to/confirming/continuing the conversation (e.g. yes, ok, no, sure, thanks, go ahead, which one), code generation, analysis, comparison, explanations, planning, writing, trade-offs, multi-sentence prompts, or deep multi-step thinking.",
              false: "ONLY a self-contained trivial factual or arithmetic question (e.g. What is 2+2?, Capital of France?) answerable in one brief sentence with zero conversation history, tools, or deep reasoning.",
            },
          },
        },
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deadlineMs);
      }),
    ]);
    const reply = runResult?.reply as ClefReply | null;
    const ms = Math.max(0, now() - started);
    if (!reply?.answers) {
      const out = { ...fallback, ms };
      emitRouteSpan(out);
      return out;
    }
    const rawTopic = reply.answers.topic?.choice ?? "other";
    const topic = rawTopic in MYAX_OPENER_TOPICS ? rawTopic : "other";
    const needsAnswer = reply.answers.needs_worker;
    const needsWorker = typeof needsAnswer?.noul === "number"
      ? needsAnswer.noul >= FAST_ROUTE_NOUL_THRESHOLD
      : needsAnswer?.value !== false;
    const useFast = canFastRoute && !needsWorker && topic === "other";
    const out: ClefRouteDecision = {
      topic,
      opener: useFast ? "Answering now." : MYAX_OPENER_TOPICS[topic],
      reaction: useFast ? "⚡" : MYAX_TOPIC_REACTIONS[topic],
      route: useFast ? "fast" : "worker",
      targetModel: useFast ? FAST_ROUTED_MODEL_ID : requestedModel,
      ms,
      fellBack: false,
    };
    emitRouteSpan(out);
    return out;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function callLayerOption(
  ai: LayerAiBinding | undefined,
  option: ModelLayerOption,
  userText: string,
  completeModel?: LayerModelCompleter,
  said: readonly string[] = [],
): Promise<{ text: string; reaction?: string; topic?: string; slots?: { action: string; thing: string } }> {
  if (option.kind === "fixed") return { text: MYAX_OPENER_TOPICS.other, reaction: "👀" };
  const prompt = openerPrompt(userText, said);
  if (option.kind === "model") {
    if (!completeModel) return { text: "" };
    const text = await completeModel(option.providerModel, prompt.system, prompt.user, option.maxTokens ?? 48);
    return { text: String(text ?? "").trim() };
  }
  if (!ai) return { text: "" };
  if (option.kind === "clef" || option.kind === "clef-router") {
    const { reply } = await runClefModel(ai, option.providerModel, {
      state: userText.slice(0, 600),
      questions: {
        topic: {
          type: "choice",
          instructions: "What is this assistant request mainly about?",
          criteria: MYAX_TOPIC_CRITERIA,
        },
      },
    });
    const rawTopic = reply?.answers?.topic?.choice ?? "other";
    const topic = rawTopic in MYAX_OPENER_TOPICS ? rawTopic : "other";
    return { text: MYAX_OPENER_TOPICS[topic], reaction: MYAX_TOPIC_REACTIONS[topic], topic };
  }
  if (option.kind === "clairic") {
    const reply = (await ai.run(option.providerModel, {
      state: userText.slice(0, 600),
      fields: {
        action: { type: "enum", enum: CLAIRIC_OPENER_ACTIONS, nullable: false, instructions: "What the user wants done" },
        thing: { type: "text", nullable: false, instructions: `Short object of the request, 1 to 3 lowercase words, e.g. sidebar layout, tests, notes${said.length ? `. More specific than what was already said: ${said.join(" ")}` : ""}` },
      },
    })) as ClairicReply;
    const action = String(reply?.answers?.action?.value ?? "").trim();
    const thing = String(reply?.answers?.thing?.value ?? "").trim();
    return action && thing ? { text: `${action} ${thing} now.`, slots: { action, thing } } : { text: "" };
  }
  const reply = (await ai.run(option.providerModel, {
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    max_tokens: option.maxTokens ?? 32,
    ...workersAiNoReasoningInput(option.providerModel),
    ...(option.extra ?? {}),
  })) as ChatReply;
  return { text: chatContentOf(reply ?? {}) };
}

export async function runFrontLayerOpener(
  ai: LayerAiBinding | undefined,
  layerId: string,
  userText: string,
  options?: { deadlineMs?: number; now?: () => number; completeModel?: LayerModelCompleter; said?: readonly string[] },
): Promise<{
  text: string;
  reaction?: string;
  topic?: string;
  slots?: { action: string; thing: string };
  layerKind?: ModelLayerKind;
  ms: number;
  fellBack: boolean;
  /** The layer had nothing to add to the earlier lines. */
  passed?: boolean;
  layerId: string;
}> {
  const now = options?.now ?? Date.now;
  const started = now();
  const option = findModelLayerOption(layerId);
  if (!option) return { text: FALLBACK_LAYER_OPENER, ms: Math.max(0, now() - started), fellBack: true, layerId };
  if (option.kind === "fixed") {
    return { text: MYAX_OPENER_TOPICS.other, reaction: "👀", layerKind: "fixed", ms: Math.max(0, now() - started), fellBack: false, layerId };
  }
  const said = options?.said ?? [];
  const defaultDeadline = option.kind === "model" ? LAYER_MODEL_DEADLINE_MS : LAYER_OPENER_DEADLINE_MS;
  const deadlineMs = options?.deadlineMs ?? defaultDeadline;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw: { text: string; reaction?: string; topic?: string; slots?: { action: string; thing: string } } = await Promise.race([
      callLayerOption(ai, option, userText, options?.completeModel, said).catch((): { text: string; reaction?: string } => ({ text: "" })),
      new Promise<{ text: string; reaction?: string }>((resolve) => {
        timer = setTimeout(() => resolve({ text: "" }), deadlineMs);
      }),
    ]);
    const writes = option.kind === "chat" || option.kind === "model";
    const follows = writes && said.length > 0;
    const sanitized = follows ? capitalizeSentence(sanitizeOpenerText(raw.text, NEXT_LINE_MAX_WORDS)) : sanitizeOpenerText(raw.text);
    const safe = writes ? isSafeOpenerText(sanitized) : sanitized.length > 0;
    const ms = Math.max(0, now() - started);
    if (follows && /^skip\.$/i.test(sanitized)) return { text: "", layerKind: option.kind, ms, fellBack: false, passed: true, layerId };
    if (!safe) return { text: FALLBACK_LAYER_OPENER, reaction: raw.reaction, layerKind: option.kind, ms, fellBack: true, layerId };
    return {
      text: sanitized,
      reaction: raw.reaction,
      ...(raw.topic ? { topic: raw.topic } : {}),
      ...(raw.slots ? { slots: raw.slots } : {}),
      layerKind: option.kind,
      ms,
      fellBack: false,
      layerId,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function capitalizeSentence(phrase: string): string {
  const trimmed = phrase.trim();
  if (!trimmed) return "";
  const lead = trimmed[0].toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(lead) ? lead : `${lead}.`;
}

export class LayerTurnController {
  readonly turnId: string;
  readonly layers: string[];
  readonly startedAt: number;
  private readonly clock: () => number;
  private readonly throttle: NarrationThrottle;
  private readonly onSpan?: SpanSink;
  private readonly chatId?: string;
  private workerResponded = false;
  private stopped = false;
  private readonly said: string[] = [];
  private saidDetail = -1;
  private seenToolCalls = new Set<string>();
  private turnErrored = false;
  readonly metrics: TurnLayerMetrics;

  constructor(
    turnId: string,
    layers: readonly string[],
    options?: { now?: () => number; statusGapMs?: number; routedModel?: string | null; onSpan?: SpanSink; chatId?: string },
  ) {
    this.turnId = turnId;
    this.layers = dedupeLayerIds(layers);
    this.clock = options?.now ?? Date.now;
    this.startedAt = this.clock();
    this.throttle = new NarrationThrottle(options?.statusGapMs ?? 2_500);
    this.onSpan = options?.onSpan;
    this.chatId = options?.chatId;
    this.metrics = {
      layers: [...this.layers],
      firstResponseMs: null,
      firstReasoningMs: null,
      approvalMs: null,
      finishMs: null,
      ...(options?.routedModel ? { routedModel: options.routedModel } : {}),
    };
  }

  private recordOpenerSpan(
    layerId: string,
    phase: "emitted" | "fallback" | "suppressed_worker" | "suppressed_fallback" | "suppressed_repeat" | "passed",
    startedMs: number,
    durMs: number,
    fellBack: boolean,
  ): void {
    if (!this.onSpan || !this.chatId) return;
    const opt = findModelLayerOption(layerId);
    const error = fellBack
      ? phase === "suppressed_fallback" || phase === "suppressed_worker"
        ? "opener_fallback_suppressed"
        : "opener_fallback"
      : undefined;
    this.onSpan(
      createLayerSpanRecord({
        name: LAYER_OPENER_SPAN_NAME,
        chat: this.chatId,
        traceId: this.turnId,
        phase,
        layerId,
        model: opt?.providerModel ?? layerId,
        startedMs,
        durMs,
        status: fellBack ? "error" : "ok",
        ...(error ? { error } : {}),
      }),
    );
  }

  private elapsed(): number {
    return Math.max(0, this.clock() - this.startedAt);
  }

  stop(): void {
    this.stopped = true;
  }

  private remember(layerId: string, text: string): void {
    this.said.push(text);
    this.saidDetail = Math.max(this.saidDetail, lineDetail(findModelLayerOption(layerId)?.kind));
  }

  recordPrecomputedOpener(
    layerIndex: number,
    layerId: string,
    text: string,
    reaction: string,
    ms: number,
    fellBack: boolean,
    emit: (frame: LayerFrame) => void,
    topic?: string,
  ): void {
    const startedMs = Math.max(0, this.clock() - ms);
    if (this.stopped || this.workerResponded) {
      this.recordOpenerSpan(layerId, "suppressed_worker", startedMs, ms, fellBack);
      return;
    }
    this.remember(layerId, text);
    if (this.metrics.firstResponseMs === null) this.metrics.firstResponseMs = this.elapsed();
    this.recordOpenerSpan(layerId, fellBack ? "fallback" : "emitted", startedMs, ms, fellBack);
    const opt = findModelLayerOption(layerId);
    emit({
      type: "pi_layer",
      kind: "opener",
      turnId: this.turnId,
      layerIndex,
      layerId,
      ...(opt ? { layerKind: opt.kind } : {}),
      ...(topic ? { topic } : {}),
      text,
      reaction,
      ms,
      fellBack,
    });
  }

  async start(
    ai: LayerAiBinding | undefined,
    userText: string,
    emit: (frame: LayerFrame) => void,
    deadlineMs?: number,
    skipIndexes?: ReadonlySet<number>,
    completeModel?: LayerModelCompleter,
  ): Promise<void> {
    const running: Promise<void>[] = [];
    for (const [index, layerId] of this.layers.entries()) {
      const layerIndex = index + 1;
      if (skipIndexes?.has(layerIndex)) continue;
      const previous = running.at(-1);
      if (previous) await this.waitForHandoff(previous);
      running.push(this.speak(layerIndex, layerId, ai, userText, emit, deadlineMs, completeModel));
    }
    await Promise.all(running);
  }

  private async waitForHandoff(previous: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([previous, new Promise<void>((resolve) => { timer = setTimeout(resolve, LAYER_HANDOFF_MS); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async speak(
    layerIndex: number,
    layerId: string,
    ai: LayerAiBinding | undefined,
    userText: string,
    emit: (frame: LayerFrame) => void,
    deadlineMs?: number,
    completeModel?: LayerModelCompleter,
  ): Promise<void> {
    const openerStarted = this.clock();
    const detail = lineDetail(findModelLayerOption(layerId)?.kind);
    const tooGeneral = () => detail < 2 && detail <= this.saidDetail;
    if (this.stopped || this.workerResponded || tooGeneral()) {
      this.recordOpenerSpan(layerId, tooGeneral() ? "suppressed_repeat" : "suppressed_worker", openerStarted, 0, false);
      return;
    }
    const result = await runFrontLayerOpener(ai, layerId, userText, { deadlineMs, now: this.clock, completeModel, said: [...this.said] });
    const silent = (phase: "suppressed_worker" | "suppressed_fallback" | "suppressed_repeat" | "passed") =>
      this.recordOpenerSpan(layerId, phase, openerStarted, result.ms, result.fellBack);
    if (this.stopped || this.workerResponded) return silent("suppressed_worker");
    if (result.passed) return silent("passed");
    if (result.fellBack && this.said.length) return silent("suppressed_fallback");
    if (tooGeneral() || !addsToEarlierLines(result.text, this.said)) return silent("suppressed_repeat");
    this.remember(layerId, result.text);
    if (this.metrics.firstResponseMs === null) this.metrics.firstResponseMs = this.elapsed();
    this.recordOpenerSpan(layerId, result.fellBack ? "fallback" : "emitted", openerStarted, result.ms, result.fellBack);
    emit({
      type: "pi_layer",
      kind: "opener",
      turnId: this.turnId,
      layerIndex,
      layerId,
      ...(result.layerKind ? { layerKind: result.layerKind } : {}),
      ...(result.topic ? { topic: result.topic } : {}),
      ...(result.slots ? { slots: result.slots } : {}),
      text: result.text,
      ...(result.reaction ? { reaction: result.reaction } : {}),
      ms: result.ms,
      fellBack: result.fellBack,
    });
  }

  onViewEvents(events: readonly ViewEvent[], emit: (frame: LayerFrame) => void): boolean {
    if (this.stopped) return true;
    for (const event of events) {
      if (event.type === "message_update") {
        const changes = Array.isArray(event.changes) ? (event.changes as Array<Record<string, unknown>>) : [];
        for (const change of changes) {
          if (change.type === "thinking_delta" && this.metrics.firstReasoningMs === null) {
            this.metrics.firstReasoningMs = this.elapsed();
          }
          if (change.type === "text_delta" && typeof change.delta === "string" && change.delta.trim()) {
            this.workerResponded = true;
            if (this.metrics.firstResponseMs === null) this.metrics.firstResponseMs = this.elapsed();
          }
          if (change.type === "message" && change.message && typeof change.message === "object") {
            this.observeAssistantMessage(change.message as Record<string, unknown>, emit);
          }
        }
      }
      if (event.type === "entry_appended") {
        const entry = event.entry as { model?: Array<Record<string, unknown>> } | undefined;
        for (const message of entry?.model ?? []) {
          if (message.role === "assistant") this.observeAssistantMessage(message, emit);
        }
      }
      if (event.type === "message_end") {
        const msg = event.message as { stopReason?: string } | undefined;
        if (msg?.stopReason === "error") this.turnErrored = true;
      }
      if (event.type === "run_end") {
        this.stopped = true;
        this.metrics.finishMs = this.elapsed();
        emit({ type: "pi_layer", kind: "reaction", turnId: this.turnId, emoji: this.turnErrored ? "⚠️" : "✅", label: this.turnErrored ? "failed" : "done" });
        emit({ type: "pi_layer", kind: "metrics", turnId: this.turnId, metrics: { ...this.metrics } });
        return true;
      }
    }
    return false;
  }

  private observeAssistantMessage(message: Record<string, unknown>, emit: (frame: LayerFrame) => void): void {
    if (message.stopReason === "error") this.turnErrored = true;
    const content = Array.isArray(message.content) ? (message.content as Array<Record<string, unknown>>) : [];
    for (const block of content) {
      if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
        if (this.metrics.firstReasoningMs === null) this.metrics.firstReasoningMs = this.elapsed();
      }
      if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
        this.workerResponded = true;
        if (this.metrics.firstResponseMs === null) this.metrics.firstResponseMs = this.elapsed();
      }
      if (block.type === "toolCall") {
        const id = String(block.id ?? "");
        const name = String(block.name ?? "");
        if (!name || (id && this.seenToolCalls.has(id))) continue;
        if (id) this.seenToolCalls.add(id);
        this.workerResponded = true;
        if (this.metrics.firstReasoningMs === null) this.metrics.firstReasoningMs = this.elapsed();
        const emoji = reactionForTool(name);
        if (name === "ask_user") {
          if (this.metrics.approvalMs === null) this.metrics.approvalMs = this.elapsed();
          emit({
            type: "pi_layer",
            kind: "status",
            turnId: this.turnId,
            text: "Needs your approval before continuing.",
            toolName: name,
            reaction: emoji,
            approval: true,
          });
          continue;
        }
        const phrase = this.throttle.consider(name, this.clock());
        if (phrase) {
          if (this.metrics.firstResponseMs === null) this.metrics.firstResponseMs = this.elapsed();
          emit({
            type: "pi_layer",
            kind: "status",
            turnId: this.turnId,
            text: capitalizeSentence(phrase),
            toolName: name,
            reaction: emoji,
          });
        }
      }
    }
  }
}
