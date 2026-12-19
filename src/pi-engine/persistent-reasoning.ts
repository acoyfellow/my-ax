export const ASTRA_PERSISTENT_MODEL_ID = "gpt-6.3-astra";
export const PERSISTENT_REASONING_DEADLINE = "24h";
export const PERSISTENT_META_KEY = "persistent-reasoning:meta";
export const PERSISTENT_REC_PREFIX = "persistent-reasoning:rec:";
export const MAX_PERSISTENT_OUTPUT_RECORDS = 48;
export const PERSISTENT_EXPIRY_BUFFER_MS = 60_000;
export const PERSISTENT_WATCHDOG_GRACE_MS = 10 * 60 * 1000;

export type PersistentOutputItem = Record<string, unknown>;

export type PersistentOutputRecord = {
  responseId: string;
  model: string;
  recordedAt: number;
  status: string;
  incompleteReason: string | null;
  deadline: string | null;
  deadlineReason: string | null;
  output: PersistentOutputItem[];
};

export type PersistentReasoningMeta = {
  version: 1;
  deadline: string | null;
  deadlineReason: string | null;
  deadlineExpiredAt: number | null;
  lastResponseId: string | null;
  lastStatus: string | null;
  lastIncompleteReason: string | null;
  lastOutputCount: number;
  pendingRenewal: boolean;
  responseIds: string[];
};

export type PersistentReasoningPublicStatus = {
  enabled: boolean;
  active: boolean;
  modelSupported: boolean;
  deadline: string | null;
  reason: string | null;
  expired: boolean;
  expiredAt: number | null;
  lastResponseId: string | null;
  lastStatus: string | null;
  lastIncompleteReason: string | null;
  outputCount: number;
  pendingRenewal: boolean;
};

export type PersistentReasoningKvStore = {
  get<T>(key: string): T | undefined;
  put(key: string, value: unknown): void;
  delete(key: string): void;
};

export type PersistentReasoningRuntime = {
  isEnabled: () => boolean;
  readMeta: () => PersistentReasoningMeta;
  readRecord: (responseId: string) => PersistentOutputRecord | undefined;
  recordResponse: (response: unknown, fallbackItems?: ReadonlyMap<number, PersistentOutputItem>) => PersistentReasoningMeta;
  markPendingRenewal: (reason?: string) => PersistentReasoningMeta;
  clearHistory: () => void;
  now: () => number;
};

export type PersistentTranscriptMessage = {
  role: string;
  provider?: string;
  api?: string;
  model?: string;
  responseId?: string;
  stopReason?: string;
  providerThinkingLevel?: string;
  toolCallId?: string;
  content?: unknown;
};

export function isAstraPersistentModel(modelId: string | null | undefined): boolean {
  return modelId === ASTRA_PERSISTENT_MODEL_ID;
}

export function isPersistentReasoningActive(enabled: boolean, modelId: string | null | undefined): boolean {
  return enabled === true && isAstraPersistentModel(modelId);
}

export function defaultPersistentReasoningMeta(): PersistentReasoningMeta {
  return {
    version: 1,
    deadline: null,
    deadlineReason: null,
    deadlineExpiredAt: null,
    lastResponseId: null,
    lastStatus: null,
    lastIncompleteReason: null,
    lastOutputCount: 0,
    pendingRenewal: false,
    responseIds: [],
  };
}

export function sanitizePersistentReasoningMeta(raw: unknown): PersistentReasoningMeta {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const responseIds = Array.isArray(source.responseIds)
    ? source.responseIds.filter((id): id is string => typeof id === "string" && id.length > 0).slice(-MAX_PERSISTENT_OUTPUT_RECORDS)
    : [];
  return {
    version: 1,
    deadline: typeof source.deadline === "string" && source.deadline.length > 0 ? source.deadline : null,
    deadlineReason: typeof source.deadlineReason === "string" && source.deadlineReason.length > 0 ? source.deadlineReason : null,
    deadlineExpiredAt: typeof source.deadlineExpiredAt === "number" && Number.isFinite(source.deadlineExpiredAt) ? source.deadlineExpiredAt : null,
    lastResponseId: typeof source.lastResponseId === "string" && source.lastResponseId.length > 0 ? source.lastResponseId : null,
    lastStatus: typeof source.lastStatus === "string" && source.lastStatus.length > 0 ? source.lastStatus : null,
    lastIncompleteReason: typeof source.lastIncompleteReason === "string" && source.lastIncompleteReason.length > 0 ? source.lastIncompleteReason : null,
    lastOutputCount: typeof source.lastOutputCount === "number" && Number.isFinite(source.lastOutputCount) && source.lastOutputCount >= 0 ? Math.floor(source.lastOutputCount) : 0,
    pendingRenewal: source.pendingRenewal === true,
    responseIds,
  };
}

export function isDeadlineExpired(deadline: string | null, nowMs: number, bufferMs = 0): boolean {
  if (!deadline) return false;
  const parsed = Date.parse(deadline);
  if (!Number.isFinite(parsed)) return false;
  return parsed <= nowMs + bufferMs;
}

export function isExpiredDeadlineApiError(status: number, bodyText: string): boolean {
  if (status !== 400) return false;
  return /reasoning_deadline|deadline[\s_-]*(exceeded|expired|passed|reached)|persistent[\s_-]*deadline/i.test(bodyText);
}

export function buildPublicPersistentStatus(input: {
  enabled: boolean;
  modelId: string | null | undefined;
  meta: PersistentReasoningMeta;
  now?: number;
}): PersistentReasoningPublicStatus {
  const nowMs = input.now ?? Date.now();
  const modelSupported = isAstraPersistentModel(input.modelId);
  const expired = input.meta.deadlineExpiredAt !== null || isDeadlineExpired(input.meta.deadline, nowMs, 0);
  return {
    enabled: input.enabled === true,
    active: input.enabled === true && modelSupported,
    modelSupported,
    deadline: input.meta.deadline,
    reason: input.meta.deadlineReason,
    expired,
    expiredAt: input.meta.deadlineExpiredAt,
    lastResponseId: input.meta.lastResponseId,
    lastStatus: input.meta.lastStatus,
    lastIncompleteReason: input.meta.lastIncompleteReason,
    outputCount: input.meta.lastOutputCount,
    pendingRenewal: input.meta.pendingRenewal,
  };
}

export function ensureClockTool(tools: unknown): Record<string, unknown>[] {
  const list = Array.isArray(tools)
    ? tools.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
    : [];
  const hasClock = list.some((entry) => entry.type === "clock");
  return hasClock ? [...list] : [...list, { type: "clock" }];
}

export function stripClockTool(tools: unknown): Record<string, unknown>[] {
  const list = Array.isArray(tools)
    ? tools.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
    : [];
  return list.filter((entry) => entry.type !== "clock");
}

export function persistentRenewalItem(tools?: Record<string, unknown>): PersistentOutputItem {
  return {
    type: "configuration_update",
    reasoning: {
      experimental: {
        persistent: {
          deadline: PERSISTENT_REASONING_DEADLINE,
        },
      },
    },
    ...(tools ? { tools } : {}),
  };
}

function isPersistentRenewalItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  if (record.type !== "configuration_update") return false;
  const reasoning = record.reasoning as Record<string, unknown> | undefined;
  const experimental = reasoning?.experimental as Record<string, unknown> | undefined;
  const persistent = experimental?.persistent as Record<string, unknown> | undefined;
  return typeof persistent?.deadline === "string";
}

function isEffortConfigurationUpdate(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  if (record.type !== "configuration_update") return false;
  if (isPersistentRenewalItem(record)) return false;
  const reasoning = record.reasoning as Record<string, unknown> | undefined;
  return reasoning !== undefined && "effort" in reasoning;
}

function isAssistantOutputItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  const type = record.type;
  if (
    type === "reasoning"
    || type === "function_call"
    || type === "custom_tool_call"
    || type === "reasoning_deadline"
    || type === "current_time_reminder"
    || type === "clock_call"
    || type === "clock_call_output"
  ) {
    return true;
  }
  return (type === "message" || type === undefined) && record.role === "assistant";
}

function isToolResultItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const type = (item as Record<string, unknown>).type;
  return type === "function_call_output" || type === "custom_tool_call_output";
}

function isSystemOrToolDeclarationItem(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  const record = item as Record<string, unknown>;
  if (record.type === "additional_tools" || record.type === "tool_search_call" || record.type === "tool_search_output") {
    return true;
  }
  return record.role === "system" || record.role === "developer";
}

function cloneOutputItems(items: readonly PersistentOutputItem[]): PersistentOutputItem[] {
  return items.map((item) => structuredClone(item));
}

function normalizeIdPart(part: string): string {
  const sanitized = part.replace(/[^a-zA-Z0-9_-]/g, "_");
  const normalized = sanitized.length > 64 ? sanitized.slice(0, 64) : sanitized;
  return normalized.replace(/_+$/, "");
}

function collectRunFingerprints(items: readonly PersistentOutputItem[]): Set<string> {
  const keys = new Set<string>();
  for (const item of items) {
    if (typeof item.call_id === "string" && item.call_id) keys.add(`call:${item.call_id}`);
    if (typeof item.id === "string" && item.id) keys.add(`id:${item.id}`);
  }
  return keys;
}

function assistantMessageProducesOutput(msg: PersistentTranscriptMessage, modelId: string): boolean {
  if (msg.role !== "assistant") return false;
  if (msg.stopReason === "error" || msg.stopReason === "aborted") return false;
  const blocks = Array.isArray(msg.content) ? msg.content : [];
  const sameModel = msg.model === modelId;
  for (const raw of blocks) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as Record<string, unknown>;
    if (block.type === "thinking") {
      if (sameModel && typeof block.thinkingSignature === "string" && block.thinkingSignature.length > 0) return true;
    } else if (block.type === "text" || block.type === "toolCall") {
      return true;
    }
  }
  return false;
}

function extractLatestDeadline(items: readonly PersistentOutputItem[]): { deadline: string | null; reason: string | null } {
  let deadline: string | null = null;
  let reason: string | null = null;
  for (const item of items) {
    if (item.type === "reasoning_deadline" && typeof item.deadline === "string" && item.deadline.length > 0) {
      deadline = item.deadline;
      reason = typeof item.reason === "string" && item.reason.length > 0 ? item.reason : null;
    }
  }
  return { deadline, reason };
}

function orderedOutputFromResponse(
  response: Record<string, unknown>,
  fallbackItems?: ReadonlyMap<number, PersistentOutputItem>,
): PersistentOutputItem[] {
  if (Array.isArray(response.output) && response.output.length > 0) {
    return response.output
      .filter((entry): entry is PersistentOutputItem => Boolean(entry && typeof entry === "object"))
      .map((entry) => structuredClone(entry));
  }
  if (!fallbackItems || fallbackItems.size === 0) return [];
  return [...fallbackItems.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => structuredClone(item));
}

export function createPersistentReasoningRuntime(
  store: PersistentReasoningKvStore,
  isEnabled: () => boolean,
  clock: () => number = Date.now,
): PersistentReasoningRuntime {
  const readMeta = (): PersistentReasoningMeta => {
    return sanitizePersistentReasoningMeta(store.get<unknown>(PERSISTENT_META_KEY));
  };

  const writeMeta = (meta: PersistentReasoningMeta): PersistentReasoningMeta => {
    store.put(PERSISTENT_META_KEY, meta);
    return meta;
  };

  const readRecord = (responseId: string): PersistentOutputRecord | undefined => {
    if (!responseId) return undefined;
    const raw = store.get<PersistentOutputRecord>(`${PERSISTENT_REC_PREFIX}${responseId}`);
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.output)) return undefined;
    return raw;
  };

  const recordResponse = (
    rawResponse: unknown,
    fallbackItems?: ReadonlyMap<number, PersistentOutputItem>,
  ): PersistentReasoningMeta => {
    const meta = readMeta();
    if (!rawResponse || typeof rawResponse !== "object") return meta;
    const response = rawResponse as Record<string, unknown>;
    const responseId = typeof response.id === "string" && response.id.length > 0 ? response.id : null;
    if (!responseId) return meta;
    const output = orderedOutputFromResponse(response, fallbackItems);
    const status = typeof response.status === "string" ? response.status : "completed";
    const incompleteDetails = response.incomplete_details as Record<string, unknown> | undefined;
    const incompleteReason = typeof incompleteDetails?.reason === "string" ? incompleteDetails.reason : null;
    const model = typeof response.model === "string" ? response.model : ASTRA_PERSISTENT_MODEL_ID;
    const { deadline: itemDeadline, reason: itemReason } = extractLatestDeadline(output);
    const nowMs = clock();

    const record: PersistentOutputRecord = {
      responseId,
      model,
      recordedAt: nowMs,
      status,
      incompleteReason,
      deadline: itemDeadline,
      deadlineReason: itemReason,
      output,
    };
    store.put(`${PERSISTENT_REC_PREFIX}${responseId}`, record);

    const nextIds = [...meta.responseIds.filter((id) => id !== responseId), responseId];
    while (nextIds.length > MAX_PERSISTENT_OUTPUT_RECORDS) {
      const evicted = nextIds.shift();
      if (evicted) store.delete(`${PERSISTENT_REC_PREFIX}${evicted}`);
    }

    const nextDeadline = itemDeadline ?? meta.deadline;
    const nextDeadlineReason = itemDeadline ? itemReason : meta.deadlineReason;
    const hitDeadlineExceeded = status === "incomplete" && incompleteReason === "reasoning_deadline_exceeded";
    const freshValidDeadline = Boolean(itemDeadline && !isDeadlineExpired(itemDeadline, nowMs, 0));

    const nextMeta: PersistentReasoningMeta = {
      version: 1,
      deadline: nextDeadline,
      deadlineReason: nextDeadlineReason,
      deadlineExpiredAt: hitDeadlineExceeded
        ? nowMs
        : freshValidDeadline
          ? null
          : meta.deadlineExpiredAt,
      lastResponseId: responseId,
      lastStatus: status,
      lastIncompleteReason: incompleteReason,
      lastOutputCount: output.length,
      pendingRenewal: hitDeadlineExceeded
        ? true
        : freshValidDeadline
          ? false
          : meta.pendingRenewal,
      responseIds: nextIds,
    };
    return writeMeta(nextMeta);
  };

  const markPendingRenewal = (reason?: string): PersistentReasoningMeta => {
    const meta = readMeta();
    const nowMs = clock();
    return writeMeta({
      ...meta,
      deadlineExpiredAt: meta.deadlineExpiredAt ?? nowMs,
      lastIncompleteReason: reason ?? meta.lastIncompleteReason,
      pendingRenewal: true,
    });
  };

  const clearHistory = (): void => {
    const meta = readMeta();
    for (const id of meta.responseIds) {
      store.delete(`${PERSISTENT_REC_PREFIX}${id}`);
    }
    store.delete(PERSISTENT_META_KEY);
  };

  return {
    isEnabled,
    readMeta,
    readRecord,
    recordResponse,
    markPendingRenewal,
    clearHistory,
    now: clock,
  };
}

export function buildPersistentReasoningPayload(input: {
  params: Record<string, unknown>;
  messages: readonly PersistentTranscriptMessage[];
  modelId: string;
  meta: PersistentReasoningMeta;
  readRecord: (responseId: string) => PersistentOutputRecord | undefined;
  now?: number;
}): { params: Record<string, unknown>; replayedResponses: number; renewalAppended: boolean } {
  const nowMs = input.now ?? Date.now();
  const nextParams: Record<string, unknown> = { ...input.params };
  nextParams.store = false;
  delete nextParams.truncation;

  const existingInclude = Array.isArray(nextParams.include)
    ? nextParams.include.filter((entry): entry is string => typeof entry === "string")
    : [];
  nextParams.include = existingInclude.includes("reasoning.encrypted_content")
    ? existingInclude
    : [...existingInclude, "reasoning.encrypted_content"];

  delete nextParams.reasoning;
  const standardTools = stripClockTool(nextParams.tools);
  const persistentTools = ensureClockTool(standardTools);

  const rawInput = Array.isArray(nextParams.input) ? nextParams.input : [];
  const filteredInput = rawInput.filter((item) => !isEffortConfigurationUpdate(item));

  const eligibleAssistantMessages = input.messages.filter((msg) => assistantMessageProducesOutput(msg, input.modelId));
  const candidateRecords = new Map<string, PersistentOutputRecord>();
  for (const msg of eligibleAssistantMessages) {
    if (msg.responseId) {
      const rec = input.readRecord(msg.responseId);
      if (rec && rec.model === input.modelId && rec.output.length > 0) {
        candidateRecords.set(msg.responseId, rec);
      }
    }
  }

  const recordByFingerprint = new Map<string, PersistentOutputRecord>();
  const normalizedCallIdToOriginal = new Map<string, string>();
  for (const rec of candidateRecords.values()) {
    for (const key of collectRunFingerprints(rec.output)) {
      recordByFingerprint.set(key, rec);
    }
    for (const item of rec.output) {
      if ((item.type === "function_call" || item.type === "custom_tool_call") && typeof item.call_id === "string") {
        normalizedCallIdToOriginal.set(item.call_id, item.call_id);
        normalizedCallIdToOriginal.set(normalizeIdPart(item.call_id), item.call_id);
        if (typeof item.id === "string" && item.id) {
          normalizedCallIdToOriginal.set(normalizeIdPart(`${item.call_id}|${item.id}`), item.call_id);
        }
      }
    }
  }

  const rebuiltInput: unknown[] = [];
  let mode: "standard" | "persistent" | undefined = nextParams.previous_response_id ? "standard" : undefined;
  function activate() {
    if (!mode) nextParams.reasoning = persistentRenewalItem().reasoning;
    else if (mode === "standard") rebuiltInput.push(persistentRenewalItem({ add: [{ definition: { type: "clock" } }] }));
    mode = "persistent";
  }
  let assistantRunIndex = 0;
  let replayedResponses = 0;
  let i = 0;
  while (i < filteredInput.length) {
    const item = filteredInput[i];
    if (isAssistantOutputItem(item)) {
      const run: PersistentOutputItem[] = [];
      while (i < filteredInput.length && isAssistantOutputItem(filteredInput[i])) {
        run.push(filteredInput[i] as PersistentOutputItem);
        i += 1;
      }
      const ordinalMsg = eligibleAssistantMessages[assistantRunIndex];
      assistantRunIndex += 1;

      let matched: PersistentOutputRecord | undefined;
      if (ordinalMsg?.responseId) {
        matched = candidateRecords.get(ordinalMsg.responseId);
      }
      if (!matched) {
        for (const fp of collectRunFingerprints(run)) {
          const hit = recordByFingerprint.get(fp);
          if (hit) {
            matched = hit;
            break;
          }
        }
      }

      if (matched) {
        activate();
        rebuiltInput.push(...cloneOutputItems(matched.output));
        replayedResponses += 1;
      } else {
        if (mode === "persistent") {
          rebuiltInput.push({
            type: "configuration_update",
            reasoning: { effort: ordinalMsg?.providerThinkingLevel ?? "medium" },
            tools: { remove: [{ type: "clock" }] },
          });
        }
        mode = "standard";
        rebuiltInput.push(...run);
      }
      continue;
    }

    if (isPersistentRenewalItem(item)) mode = "persistent";
    if (isToolResultItem(item)) {
      mode ??= "standard";
      const toolItem = { ...(item as Record<string, unknown>) };
      if (typeof toolItem.call_id === "string") {
        const [splitCallId] = toolItem.call_id.split("|");
        const restored = normalizedCallIdToOriginal.get(toolItem.call_id)
          ?? normalizedCallIdToOriginal.get(splitCallId)
          ?? normalizedCallIdToOriginal.get(normalizeIdPart(toolItem.call_id));
        if (restored) toolItem.call_id = restored;
      }
      rebuiltInput.push(toolItem);
      i += 1;
      continue;
    }

    rebuiltInput.push(item);
    i += 1;
  }

  activate();
  const topLevelPersistent = Boolean(
    nextParams.reasoning &&
    typeof nextParams.reasoning === "object" &&
    (nextParams.reasoning as { experimental?: { persistent?: unknown } }).experimental?.persistent,
  );
  nextParams.tools = topLevelPersistent ? persistentTools : standardTools;
  let lastNonSystem: unknown = undefined;
  for (let idx = rebuiltInput.length - 1; idx >= 0; idx -= 1) {
    if (!isSystemOrToolDeclarationItem(rebuiltInput[idx]) && !isPersistentRenewalItem(rebuiltInput[idx])) {
      lastNonSystem = rebuiltInput[idx];
      break;
    }
  }
  const isContinuationAfterTools = isToolResultItem(lastNonSystem);
  const alreadyHasRenewal = rebuiltInput.length > 0 && isPersistentRenewalItem(rebuiltInput[rebuiltInput.length - 1]);
  const needsRenewal = isContinuationAfterTools
    && !alreadyHasRenewal
    && (input.meta.pendingRenewal || isDeadlineExpired(input.meta.deadline, nowMs, PERSISTENT_EXPIRY_BUFFER_MS));

  if (needsRenewal) {
    rebuiltInput.push(persistentRenewalItem());
  }

  nextParams.input = rebuiltInput;
  return {
    params: nextParams,
    replayedResponses,
    renewalAppended: needsRenewal,
  };
}

export function persistentWatchdogLimits(
  defaultLimits: { idleMs: number; toolMs: number },
  meta: PersistentReasoningMeta,
  nowMs: number,
): { idleMs: number; toolMs: number } {
  const deadlineMs = meta.deadline ? Date.parse(meta.deadline) : NaN;
  const remainingMs = Number.isFinite(deadlineMs)
    ? Math.max(0, deadlineMs - nowMs) + PERSISTENT_WATCHDOG_GRACE_MS
    : 24 * 60 * 60 * 1000 + PERSISTENT_WATCHDOG_GRACE_MS;
  return {
    idleMs: Math.max(defaultLimits.idleMs, remainingMs),
    toolMs: Math.max(defaultLimits.toolMs, remainingMs),
  };
}

export function wrapPersistentReasoningFetch(
  baseFetch: typeof fetch,
  hooks: {
    onExpiredRejected: () => void;
  },
): typeof fetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (response.ok || response.status !== 400 || init?.signal?.aborted) {
      return response;
    }
    const bodyText = await response.clone().text().catch(() => "");
    if (!isExpiredDeadlineApiError(response.status, bodyText)) {
      return response;
    }
    if (typeof init?.body !== "string") {
      hooks.onExpiredRejected();
      return response;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      hooks.onExpiredRejected();
      return response;
    }
    if (!Array.isArray(parsed.input)) {
      hooks.onExpiredRejected();
      return response;
    }
    const alreadyRenewed = parsed.input.length > 0 && isPersistentRenewalItem(parsed.input[parsed.input.length - 1]);
    hooks.onExpiredRejected();
    if (alreadyRenewed) {
      return response;
    }
    const renewedPayload = {
      ...parsed,
      input: [...parsed.input, persistentRenewalItem()],
    };
    return baseFetch(input, {
      ...init,
      body: JSON.stringify(renewedPayload),
    });
  };
}
