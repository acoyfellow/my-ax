import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";

/** Why one tool call was stopped while the rest of the turn goes on. */
export type ToolStopReason = "owner" | "stuck";

/** Stops by call id: why each was asked for, and what the tool reported once stopped, until the call has ended. */
export class ToolStops {
  readonly reasons = new Map<string, ToolStopReason>();
  readonly reports = new Map<string, string>();
}

/** The engine drops what a tool says after it was stopped, so the report is added to the result it writes instead. */
export function toolStopExtension(stops: ToolStops) {
  return defineExtension({
    name: "myax.tool-stop",
    hooks: [hook(ToolTask, {
      afterTool: async (call, result) => {
        const report = stops.reports.get(call.id);
        if (report === undefined) return undefined;
        stops.reports.delete(call.id);
        return { ...result, output: [...(result.output ?? []), { type: "text" as const, text: report }] };
      },
    })],
  });
}

/** How long a stopped tool may take to clean up and report before its call ends without it. */
export const TOOL_STOP_GRACE_MS = 3_000;

type ToolApi = { callId?: string; output: (chunk: string, skipped?: unknown) => void };
type StoppableTool = { name: string; execute?: (args: unknown, api: ToolApi, context: { abortSignal?: AbortSignal }) => unknown };

export function toolStopNote(name: string, elapsedMs: number, reason: ToolStopReason | undefined): string {
  const took = `${(Math.max(0, elapsedMs) / 1000).toFixed(1)}s`;
  if (reason === undefined) return `The owner stopped the turn while ${name} was running (${took}). It may have partly run, so check before running it again.`;
  return reason === "stuck"
    ? `My AX stopped ${name} after ${took} because it stopped making progress. The owner did not stop it. It may have partly run, so check before running it again.`
    : `The owner stopped ${name} after ${took}. It may have partly run. Do not run it again unless the owner asks. Continue the turn without it.`;
}

function textOf(result: unknown): string {
  const output = (result as { output?: unknown } | null | undefined)?.output;
  if (!Array.isArray(output)) return "";
  return output.flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("\n");
}

function stoppable<T extends StoppableTool>(tool: T, stops: ToolStops, graceMs: number): T {
  const run = tool.execute;
  if (typeof run !== "function") return tool;
  const execute: NonNullable<StoppableTool["execute"]> = async (args, api, context) => {
    const callId = api.callId ?? "";
    if (stops.reasons.delete(callId)) {
      throw new Error(`The owner stopped ${tool.name} before it started, so it did not run. Continue the turn without it.`);
    }
    const signal = context.abortSignal;
    if (!signal) return run.call(tool, args, api, context);
    const startedAt = Date.now();
    const said: string[] = [];
    let over = false;
    const watched = Object.create(api, {
      output: {
        value: (chunk: string, skipped?: unknown) => {
          if (!signal.aborted) api.output(chunk, skipped);
          else if (!over) said.push(chunk);
        },
      },
    }) as ToolApi;
    const note = (result?: unknown) => {
      const reason = stops.reasons.get(callId);
      const own = said.join("") || textOf(result);
      const why = !said.length || reason === "stuck" ? toolStopNote(tool.name, Date.now() - startedAt, reason) : "";
      stops.reports.set(callId, [own.trim(), why].filter(Boolean).join("\n"));
    };
    const stopped = () => new DOMException(`${tool.name} was stopped`, "AbortError");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await new Promise((resolve, reject) => {
        const end = (settle: () => void) => {
          if (over) return;
          over = true;
          settle();
        };
        onAbort = () => {
          timer = setTimeout(() => end(() => { note(); reject(stopped()); }), graceMs);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
        (async () => run.call(tool, args, watched, context))().then(
          (result) => end(() => {
            if (!signal.aborted) return resolve(result);
            note(result);
            reject(stopped());
          }),
          (error) => end(() => {
            if (signal.aborted) note();
            reject(error);
          }),
        );
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
      stops.reasons.delete(callId);
    }
  };
  return { ...tool, execute };
}

/** Makes every tool an extension brings end soon after its call is stopped, even one that ignores the stop. */
export function withStoppableTools<E extends object>(extension: E, stops: ToolStops, graceMs = TOOL_STOP_GRACE_MS): E {
  const tools = (extension as { tools?: ReadonlyArray<StoppableTool> }).tools;
  if (!tools?.length) return extension;
  return { ...extension, tools: tools.map((tool) => stoppable(tool, stops, graceMs)) };
}

/** A registry whose installed tools can all be stopped one at a time. */
export function stoppableRegistry<R extends { install: (extension: never) => unknown }>(registry: R, stops: ToolStops): R {
  const install = registry.install.bind(registry) as (extension: object) => unknown;
  registry.install = ((extension: object) => install(withStoppableTools(extension, stops))) as unknown as R["install"];
  return registry;
}
