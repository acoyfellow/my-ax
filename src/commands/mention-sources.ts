import type { Context } from "hono";
import type { AppEnv } from "../app-env";
import { withTimeout } from "../rpc/timeout";
import { WORKSPACE_HOME } from "../workspace-path";

export const FILE_MENTION_LIMIT = 12;
export const MENTION_SOURCE_TIMEOUT_MS = 1_500;
export const WORKSPACE_MENTION_TIMEOUT_MS = 750;

export type MentionEntry = {
  kind: "file" | "chat" | "skill";
  ref: string;
  label: string;
  detail: string;
};

export type MentionSourceTask = {
  name: string;
  timeoutMs?: number;
  load: () => Promise<MentionEntry[]>;
};

export type CollectedMentions = {
  mentions: MentionEntry[];
  timedOutSources: string[];
  failedSources: string[];
};

const SKIPPED_SEGMENTS = /(^|\/)(node_modules|\.git|\.cache|dist|build)(\/|$)/;

type BoundedOutcome<T> =
  | { status: "ok"; value: T }
  | { status: "timeout" }
  | { status: "error"; error: unknown };

function runBounded<T>(load: () => Promise<T>, timeoutMs: number): Promise<BoundedOutcome<T>> {
  return new Promise<BoundedOutcome<T>>((resolve) => {
    let settled = false;
    const finish = (outcome: BoundedOutcome<T>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ status: "timeout" }), Math.max(1, timeoutMs));
    Promise.resolve()
      .then(load)
      .then(
        (value) => finish({ status: "ok", value }),
        (error) => finish({ status: "error", error }),
      );
  });
}

export async function collectMentions(
  sources: readonly MentionSourceTask[],
  defaultTimeoutMs = MENTION_SOURCE_TIMEOUT_MS,
): Promise<CollectedMentions> {
  const settled = await Promise.allSettled(
    sources.map(async (source) => ({
      name: source.name,
      outcome: await runBounded(source.load, source.timeoutMs ?? defaultTimeoutMs),
    })),
  );
  const mentions: MentionEntry[] = [];
  const timedOutSources: string[] = [];
  const failedSources: string[] = [];
  for (const entry of settled) {
    if (entry.status !== "fulfilled") continue;
    const { name, outcome } = entry.value;
    if (outcome.status === "ok") {
      mentions.push(...outcome.value);
    } else if (outcome.status === "timeout") {
      timedOutSources.push(name);
    } else {
      failedSources.push(name);
    }
  }
  return { mentions, timedOutSources, failedSources };
}

export function rankFilePaths(paths: string[], query: string, limit = FILE_MENTION_LIMIT): string[] {
  const q = query.toLowerCase();
  return paths
    .filter((path) => !SKIPPED_SEGMENTS.test(path))
    .map((path) => {
      const lower = path.toLowerCase();
      const base = lower.split("/").pop() ?? lower;
      const score = !q ? 1 : base === q ? 100 : base.startsWith(q) ? 60 : base.includes(q) ? 40 : lower.includes(q) ? 20 : 0;
      return { path, score: score - path.split("/").length * 0.1 };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((entry) => entry.path);
}

export async function listWorkspaceFiles(
  c: Context<AppEnv>,
  sessionId: string | null,
  query: string,
  timeoutMs = WORKSPACE_MENTION_TIMEOUT_MS,
): Promise<string[]> {
  const identity = c.get("identity");
  const { workspaceFor } = await import("../workspace-object");
  const scope = sessionId ? { kind: "chat" as const, chatId: sessionId } : { kind: "owner" as const };
  const timed = await withTimeout({
    promise: (async () => (await workspaceFor(c.env, identity, scope)).list(WORKSPACE_HOME, { recursive: true }))(),
    timeoutMs,
    op: "Workspace.listForMention",
  });
  if (!timed.ok) return [];
  const relative = timed.value.filter((file) => file.type === "file").map((file) => file.absolutePath.replace(`${WORKSPACE_HOME}/`, ""));
  return rankFilePaths(relative, query);
}
