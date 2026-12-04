export type ChatStreamPhase =
  | "idle"
  | "optimistic"
  | "layered"
  | "streaming"
  | "settled"
  | "errored";

export interface ChatStreamState {
  phase: ChatStreamPhase;
  sessionId: string | null;
  turnId: string | null;
  layerLine: string | null;
  layerSource: string | null;
  /** Stable set of open thinking/tool drawer keys ("msgId:stepKey"). */
  openDrawers: ReadonlySet<string>;
}

export type ChatStreamEvent =
  | { type: "session_switch"; sessionId: string | null }
  | { type: "send_optimistic"; turnId: string }
  | { type: "layer_update"; text: string; source: string }
  | { type: "stream_delta"; turnId?: string }
  | { type: "turn_settled" }
  | { type: "turn_errored" }
  | { type: "drawer_toggle"; key: string; open: boolean };

export function createChatStreamState(sessionId: string | null = null): ChatStreamState {
  return {
    phase: "idle",
    sessionId,
    turnId: null,
    layerLine: null,
    layerSource: null,
    openDrawers: new Set<string>(),
  };
}

export function reduceChatStream(state: ChatStreamState, event: ChatStreamEvent): ChatStreamState {
  switch (event.type) {
    case "session_switch":
      if (event.sessionId === state.sessionId) return state;
      return createChatStreamState(event.sessionId);

    case "send_optimistic":
      return {
        ...state,
        phase: "optimistic",
        turnId: event.turnId,
        layerLine: null,
        layerSource: null,
      };

    case "layer_update":
      // Never let a late layer opener resurrect a settled/errored turn.
      if (state.phase === "settled" || state.phase === "errored") return state;
      return {
        ...state,
        phase: state.phase === "streaming" ? "streaming" : "layered",
        layerLine: event.text,
        layerSource: event.source,
      };

    case "stream_delta":
      return {
        ...state,
        phase: "streaming",
        turnId: event.turnId ?? state.turnId,
        // Once real assistant tokens stream, clear the transient layer opener
        // so the thinking/layer bubble does not hop in and out.
        layerLine: null,
        layerSource: null,
      };

    case "turn_settled":
      return {
        ...state,
        phase: "settled",
        layerLine: null,
        layerSource: null,
      };

    case "turn_errored":
      return {
        ...state,
        phase: "errored",
        layerLine: null,
        layerSource: null,
      };

    case "drawer_toggle": {
      const has = state.openDrawers.has(event.key);
      if (has === event.open) return state;
      const next = new Set(state.openDrawers);
      if (event.open) next.add(event.key);
      else next.delete(event.key);
      return { ...state, openDrawers: next };
    }
  }
}

export interface ReconcilableMessage {
  id: string;
  role: string;
  content: string;
  reasoning?: string;
  streaming?: boolean;
  pending?: boolean;
  endedAt?: number;
  parts: ReadonlyArray<{
    kind: string;
    text?: string;
    rendered?: string;
    tool?: {
      id: string;
      state: string;
      result?: unknown;
      isError?: boolean;
      elapsedText?: string;
    };
  }>;
}

function sameParts(a: ReconcilableMessage["parts"], b: ReconcilableMessage["parts"]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i];
    const pb = b[i];
    if (pa.kind !== pb.kind) return false;
    if (pa.kind === "text" || pa.kind === "thinking") {
      if (pa.text !== pb.text || pa.rendered !== pb.rendered) return false;
    } else if (pa.kind === "tool") {
      const ta = pa.tool;
      const tb = pb.tool;
      if (!ta || !tb) return false;
      if (
        ta.id !== tb.id ||
        ta.state !== tb.state ||
        ta.isError !== tb.isError ||
        ta.elapsedText !== tb.elapsedText ||
        ta.result !== tb.result
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Preserve exact object identity for unchanged historical messages so Svelte's
 * keyed `{#each messages as m (m.id)}` skips untouched rows completely.
 * Eliminates DOM churn, layout hops, and `<details>` drawer resets on long threads.
 */
export function reconcileMessages<T extends ReconcilableMessage>(
  prev: ReadonlyArray<T>,
  next: ReadonlyArray<T>,
): T[] {
  if (prev.length === 0) return [...next];
  const prevById = new Map<string, T>();
  for (const m of prev) prevById.set(m.id, m);

  let changed = prev.length !== next.length;
  const out: T[] = new Array(next.length);
  for (let i = 0; i < next.length; i++) {
    const candidate = next[i];
    const existing = prevById.get(candidate.id);
    if (
      existing &&
      existing.role === candidate.role &&
      existing.content === candidate.content &&
      existing.reasoning === candidate.reasoning &&
      existing.streaming === candidate.streaming &&
      existing.pending === candidate.pending &&
      existing.endedAt === candidate.endedAt &&
      sameParts(existing.parts, candidate.parts)
    ) {
      out[i] = existing;
      if (prev[i] !== existing) changed = true;
    } else {
      out[i] = candidate;
      changed = true;
    }
  }
  return changed ? out : (prev as T[]);
}
