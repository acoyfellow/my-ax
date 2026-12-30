export const CHILD_WAIT_DEFAULT_SECONDS = 120;
export const CHILD_WAIT_MAX_SECONDS = 600;
export const CHILD_TASK_MAX_CHARS = 64_000;

export type ChildRuntime = "auto" | "spore" | "sandbox";
const BOARD_BOX_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

export type SpawnRequest = {
  task: string;
  name: string;
  model?: string;
  reasoning?: string;
  boardBox?: string;
  runtime?: ChildRuntime;
};

export function parseSpawnArgs(args: Record<string, unknown>): SpawnRequest {
  const task = typeof args.task === "string" ? args.task.trim() : "";
  if (!task) throw new Error("task is required");
  if (task.length > CHILD_TASK_MAX_CHARS) throw new Error(`task is longer than ${CHILD_TASK_MAX_CHARS} characters`);
  const requested = typeof args.name === "string" ? args.name.replace(/\s+/g, " ").trim() : "";
  const name = (requested || task.replace(/\s+/g, " ")).slice(0, 80);
  const model = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
  const reasoning = typeof args.reasoning === "string" && args.reasoning.trim() ? args.reasoning.trim() : undefined;
  const rawBoard = typeof args.boardBox === "string" ? args.boardBox.trim() : "";
  if (rawBoard && !BOARD_BOX_RE.test(rawBoard)) {
    throw new Error("boardBox must be a valid Spore box slug (lowercase letters, digits, ., _, -)");
  }
  const boardBox = rawBoard || undefined;
  const rawRuntime = typeof args.runtime === "string" ? args.runtime.trim() : "";
  if (rawRuntime && rawRuntime !== "auto" && rawRuntime !== "spore" && rawRuntime !== "sandbox") {
    throw new Error("runtime must be auto, spore, or sandbox");
  }
  const runtime = (rawRuntime || undefined) as ChildRuntime | undefined;
  return {
    task,
    name,
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(boardBox ? { boardBox } : {}),
    ...(runtime ? { runtime } : {}),
  };
}

export function waitSeconds(raw: unknown): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return CHILD_WAIT_DEFAULT_SECONDS;
  return Math.min(Math.max(Math.floor(value), 1), CHILD_WAIT_MAX_SECONDS);
}

export function childTaskMessage(
  parentId: string,
  task: string,
  options: { childId?: string; boardBox?: string; runtime?: ChildRuntime } = {},
): string {
  const lines = [`[task from parent conversation ${parentId}]`, task, ""];
  const runtime = options.runtime ?? "auto";
  if (runtime === "spore") {
    lines.push("Runtime: stay zero-container in Spore DO (spore / exec_spore: sh, qjs, jq, sqlite3, tcc, tsrs, blood, zero, previews). Do not wake the Linux sandbox container.");
  } else if (runtime === "auto") {
    lines.push("Runtime: prefer zero-container Spore DO tools (spore / exec_spore: sh, qjs, jq, sqlite3, tcc, tsrs, blood, zero) first; wake the Linux sandbox container (exec/read_file/write_file) only for native toolchains (node, bun, python3, cargo, clang, playwright) or exitCode 127.");
  }
  if (options.boardBox) {
    const cid = options.childId || "this-session";
    lines.push(`Swarm board: Spore box "${options.boardBox}". Claim with board_claim (box="${options.boardBox}", taskId="${cid}", sessionId="${cid}") and post updates/results via board_post (box="${options.boardBox}", taskId="${cid}", sessionId="${cid}", status="checkpoint"|"done"|"blocked", summary="...") instead of dumping long reports to your parent.`);
    lines.push("When you finish, end your reply with one compact line: DONE: <shortSha> <one-sentence verdict>. That line is sent back to the parent.");
  } else {
    lines.push("When you finish, end your reply with one line that starts with DONE: and says the result in one sentence. That line is sent back to the parent.");
  }
  return lines.join("\n");
}

export function doneLine(text: string): string | null {
  const lines = text.split("\n").map((each) => each.trim()).filter((each) => each.startsWith("DONE:"));
  return lines.length ? lines[lines.length - 1] : null;
}

export type AssistantReply = { entryId: number; text: string };

export function nextDoneDelivery(replies: readonly AssistantReply[], deliveredThrough: number): { entryId: number; line: string } | null {
  for (const reply of [...replies].sort((a, b) => b.entryId - a.entryId)) {
    if (reply.entryId <= deliveredThrough) return null;
    const line = doneLine(reply.text);
    if (line) return { entryId: reply.entryId, line };
  }
  return null;
}

export function parentMessage(childId: string, childName: string, line: string): string {
  return `[message from child conversation ${childName} (${childId})]\n${line}`;
}

export type WaitOutcome = { done: boolean; answer: string };

/** The wait ended early so the owner's message can be read. */
export function waitCutShort(childName: string): WaitOutcome {
  return { done: false, answer: `${childName} is still working. This wait ended early because the owner sent a message, which comes next. Deal with that first, then call wait_child again if you still need the result.` };
}

export function waitOutcome(childName: string, running: boolean, lastAnswer: string, seconds: number, failure: string | null = null): WaitOutcome {
  if (!running && failure) return { done: true, answer: `${childName} stopped with an error: ${failure}` };
  if (!running && lastAnswer) return { done: true, answer: lastAnswer };
  if (!running) return { done: true, answer: `${childName} finished with no answer` };
  return { done: false, answer: `${childName} is still working after ${seconds}s; call wait_child again later.` };
}

export function childAgentSettingsPatch(
  choice: { id: string } | null | undefined,
  reasoning: string | null | undefined,
): { model?: string; reasoning?: string } | null {
  const patch: { model?: string; reasoning?: string } = {};
  if (choice?.id) patch.model = choice.id;
  if (reasoning) patch.reasoning = reasoning;
  return Object.keys(patch).length > 0 ? patch : null;
}

export function resolvePiSubmitModel(input: {
  isChild: boolean;
  pinnedModel: string | null | undefined;
  liveModel: string | null | undefined;
  globalModel: string | null | undefined;
}): string | undefined {
  if (input.pinnedModel) return input.pinnedModel;
  // Preserve legacy unpinned child threads' live harness model instead of overwriting with the global default.
  if (input.isChild && input.liveModel) return undefined;
  return input.globalModel || undefined;
}
