import { thinkingSummary } from "./chat-format";
import { toolArgSummary, type ToolRowState } from "./tool-row";

export type StepGroupTool = {
  id: string;
  name: string;
  arguments: unknown;
  state: "pending" | "done" | "error";
  elapsedText: string;
  result?: unknown;
};

export type StepGroupBlock =
  | { kind: "thinking"; text: string }
  | { kind: "tools"; tools: StepGroupTool[] };

export type StepGroupSummary = {
  shouldCollapse: boolean;
  state: ToolRowState;
  label: string;
  summary: string;
  elapsed: string;
  toolCount: number;
  thinkingCount: number;
  autoOpen: boolean;
};

function parseElapsedSeconds(text: string): number {
  const trimmed = (text || "").trim();
  if (!trimmed) return 0;
  const msMatch = trimmed.match(/^(\d+(?:\.\d+)?)ms$/);
  if (msMatch) return Number(msMatch[1]) / 1000;
  const minSecMatch = trimmed.match(/^(\d+)m\s*(\d+)s$/);
  if (minSecMatch) return Number(minSecMatch[1]) * 60 + Number(minSecMatch[2]);
  const minMatch = trimmed.match(/^(\d+)m$/);
  if (minMatch) return Number(minMatch[1]) * 60;
  const secMatch = trimmed.match(/^(\d+(?:\.\d+)?)s$/);
  if (secMatch) return Number(secMatch[1]);
  return 0;
}

function formatTotalElapsed(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function summarizeStepRun(
  blocks: readonly StepGroupBlock[],
  needsAttention?: (tool: StepGroupTool) => boolean,
): StepGroupSummary {
  let toolCount = 0;
  let thinkingCount = 0;
  let runningTool: StepGroupTool | null = null;
  let hasError = false;
  let autoOpen = false;
  let totalSeconds = 0;
  let lastThinking = "";
  const uniqueToolNames: string[] = [];
  const seenToolNames = new Set<string>();

  for (const block of blocks) {
    if (block.kind === "thinking") {
      thinkingCount += 1;
      if (block.text.trim()) lastThinking = block.text;
      continue;
    }
    for (const tool of block.tools) {
      toolCount += 1;
      if (tool.state === "pending") runningTool = tool;
      if (tool.state === "error") hasError = true;
      if (needsAttention?.(tool)) autoOpen = true;
      totalSeconds += parseElapsedSeconds(tool.elapsedText);
      if (tool.name && !seenToolNames.has(tool.name)) {
        seenToolNames.add(tool.name);
        uniqueToolNames.push(tool.name);
      }
    }
  }

  const shouldCollapse = toolCount > 0 || thinkingCount > 1;
  const state: ToolRowState = runningTool ? "running" : hasError ? "error" : "ok";
  const label =
    toolCount > 0
      ? `${toolCount} ${toolCount === 1 ? "tool call" : "tool calls"}`
      : `${thinkingCount} ${thinkingCount === 1 ? "thought" : "thoughts"}`;

  let summary = "";
  if (runningTool) {
    const arg = toolArgSummary(runningTool.name, runningTool.arguments);
    summary = arg ? `${runningTool.name} ${arg}` : runningTool.name;
  } else if (toolCount > 0) {
    const head = uniqueToolNames.slice(0, 3).join(", ");
    const toolsText = uniqueToolNames.length > 3 ? `${head} +${uniqueToolNames.length - 3}` : head;
    const thoughtPrefix =
      thinkingCount > 0 ? `${thinkingCount} ${thinkingCount === 1 ? "thought" : "thoughts"}` : "";
    summary = thoughtPrefix && toolsText ? `${thoughtPrefix} · ${toolsText}` : thoughtPrefix || toolsText;
  } else if (lastThinking) {
    summary = thinkingSummary(lastThinking);
  }

  const elapsed = runningTool ? runningTool.elapsedText : formatTotalElapsed(totalSeconds);

  return {
    shouldCollapse,
    state,
    label,
    summary,
    elapsed,
    toolCount,
    thinkingCount,
    autoOpen,
  };
}
