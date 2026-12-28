import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import { jsonSchema, tool, type Tool, type ToolSet } from "ai";
import { parseJobListQuery, queryJobList, type JobListRow } from "./job-list-query";
import { Effect } from "effect";
import { coerceToolArguments } from "./tool-arguments";
import { runGenerateImage, type GenerateImageArgs } from "./image-gen";
import { PERSONAL_APP_TOOL } from "./personal-apps-tool";
import { MISSION_TOOL } from "./missions-tool";
import { CLOUDFLARE_ALERTS_TOOL } from "./cloudflare-alerts-tool";
import { MCP_EVENTS_TOOL } from "./mcp-events-tool";
import type { ToolDef, ToolContext } from "./types";
import { createDecision } from "./routes/decisions";
import { ownerDeskClear, ownerDeskGet, ownerDeskPromote, ownerDeskPromotionPreview, ownerDeskRemove, ownerDeskUpsert } from "./routes/desk";
import { WORK_CODE_TOOL, WORK_SEARCH_TOOL } from "./work-tools";
import { CODE_DIFF_MAX_TEXT_BYTES } from "./code-diff";
import { createVerifiedCodeDiffReceipt } from "./code-diff-read";
import { ATTACH_VIDEO_TOOL } from "./attach-video";
import { VIEW_IMAGE_TOOL } from "./view-image";
import { createMachineWorkProvider } from "./routes/machinectl";
import { JobService } from "./job-service";
import type { RecurringJobThreadMode } from "./jobs";
import { issueSessionTitle } from "./session-title";
import { readOwnerIssue } from "./owner-issue";
import { loadChatPolicy, sharedRepoLimit, writeChatPolicy } from "./chat-policy";
import { computerPreviewSrc } from "./computer-id";
import { COMPUTER_EXEC_TOOL, COMPUTER_INPUT_TOOL, COMPUTER_RECORD_TOOL, COMPUTER_SCREENSHOT_TOOL, COMPUTER_WAIT_TOOL } from "./computer-screen-tools";
import { MANAGE_TOOLS } from "./manage-tools";
import { deleteComputer, getComputerRow, getNamedComputer, listNamedComputers, recordComputer, renameComputer, snapshotNamedComputer } from "./named-computer";
import { limitModelToolOutputWithSpill } from "./tool-output-limit";
import { widgetToolName, widgetWording } from "./widget-names";
import { getConversationStarters, setConversationStarters } from "./conversation-starters-program";
import { databaseLayer } from "./effect/database";
import { PUBLIC_WEB_SEARCH_TOOL } from "./web-search";
import { createCmuxObserveTool, type CmuxReader } from "./cmux-observer";
import { SPAWN_CHILD_TOOL, WAIT_CHILD_TOOL } from "./agent-tree-tools";
import { READ_TILE_PANEL_TOOL, SET_TILE_PANEL_TOOL, UPDATE_TILE_STATE_TOOL } from "./tile-panel-tools";
import { CANVAS_BOARD_TOOL } from "./canvas-tools";
import { SPORE_TOOL } from "./spore/spore-tool";

export const DESK_UPSERT_TOOL: ToolDef = {
  name: "desk_upsert",
  description: "Upsert one card on the owner's durable desk board at /?action=desk. Use this instead of flattening Approve/Reject into notify_owner body text. Pair with notify_owner href /?action=desk to wake the owner. If the PWA tab is open and page.listArtifactTools has setBoard, also invoke that tool.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "Stable card id, reused on later updates." },
      title: { type: "string", description: "Short card title." },
      body: { type: "string", description: "Optional short body. No secrets." },
      href: { type: "string", description: "https GitLab or GitHub source URL, or a same-origin path." },
      decisionHref: { type: "string", description: "Optional same-origin Decide link." },
      status: { type: "string", enum: ["pending", "approved", "rejected"] },
    },
    required: ["id", "title"],
  },
  execute: async (args, ctx) => JSON.stringify({ ok: true, board: await ownerDeskUpsert(ctx.env, ctx.identity.email, args) }),
};

export const DESK_GET_TOOL: ToolDef = {
  name: "desk_get",
  description: "Read the owner's durable desk board.",
  parameters: { type: "object", properties: {} },
  execute: async (_args, ctx) => JSON.stringify({ ok: true, board: await ownerDeskGet(ctx.env, ctx.identity.email) }),
};

export const DESK_PROMOTE_TOOL: ToolDef = {
  name: "desk_promote_artifact",
  description: "Put an existing artifact on the owner's desk at /?action=desk, where it becomes the live app every open client sees. The desk holds exactly ONE app, so this replaces whatever is there now. Call it first with confirm omitted to get a summary naming the app you would take down, tell the owner that sentence, and only call again with confirm true after they agree. Use search_artifacts or the id returned by create_svelte_artifact to find the id.",
  parameters: {
    type: "object",
    properties: {
      artifactId: { type: "string", description: "The artifact to put on the desk." },
      confirm: { type: "boolean", description: "Only true after the owner agreed to replace the named app." },
    },
    required: ["artifactId"],
  },
  execute: async (args, ctx) => {
    const artifactId = String((args as { artifactId?: unknown }).artifactId ?? "");
    const confirm = (args as { confirm?: unknown }).confirm === true;
    const preview = await ownerDeskPromotionPreview(ctx.env, ctx.identity, artifactId);
    if (!confirm && preview.replaces) {
      return JSON.stringify({ ok: false, needsConfirmation: true, summary: preview.summary, replaces: preview.replaces });
    }
    const promoted = await ownerDeskPromote(ctx.env, ctx.identity, artifactId, preview.replaces?.id ?? null);
    return JSON.stringify({ ok: true, summary: promoted.preview.summary, desk: { artifactId: promoted.app.artifactId } });
  },
};

export const DESK_REMOVE_TOOL: ToolDef = {
  name: "desk_remove",
  description: "Remove one card by id from the owner's durable desk board at /?action=desk, without changing the other cards.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "Stable id of the card to remove." },
    },
    required: ["id"],
  },
  execute: async (args, ctx) => JSON.stringify({ ok: true, board: await ownerDeskRemove(ctx.env, ctx.identity.email, args.id) }),
};

export const DESK_CLEAR_TOOL: ToolDef = {
  name: "desk_clear",
  description: "Replace the owner's durable desk board with an empty artifact. Use when the owner asks to clear the desk.",
  parameters: { type: "object", properties: {} },
  execute: async (_args, ctx) => JSON.stringify({ ok: true, board: await ownerDeskClear(ctx.env, ctx.identity.email) }),
};

export const ASK_USER_TOOL: ToolDef = {
  name: "ask_user",
  description: "Ask the owner a single multiple-choice question and pause for their answer. Creates an interactive decision widget, sends a push notification deep-linking to it, and records the decision. Use this when you genuinely need a human choice (approval, selection, direction) before continuing — especially if the user may be away. After calling this, stop and wait; the user's choice arrives as a new message in this conversation.",
  parameters: {
    type: "object",
    properties: {
      question: { type: "string", description: "The single question to ask." },
      options: { type: "array", items: { type: "string" }, description: "2-4 short answer choices." },
    },
    required: ["question", "options"],
  },
  execute: async (args, ctx) => {
    const question = typeof args.question === "string" ? args.question.trim() : "";
    const options = Array.isArray(args.options) ? args.options.map((o) => String(o).trim()).filter(Boolean).slice(0, 4) : [];
    if (!question) return JSON.stringify({ ok: false, error: "question is required" });
    if (options.length < 2) return JSON.stringify({ ok: false, error: "at least two options are required" });
    const decision = await createDecision(ctx.env, ctx.identity.email.toLowerCase(), ctx.sessionId, question, options);
    await import("./missions")
      .then((mod) => mod.linkDecisionToSessionMission(ctx.env, ctx.identity.email.toLowerCase(), ctx.sessionId, decision.id))
      .catch(() => undefined);
    if (!decision.reused) await ctx.notifyOwner({ kind: "job.needs_input", title: "My AX needs your input", body: question.slice(0, 160), href: decision.href, decision: { id: decision.id, options } }).catch(() => undefined);
    return JSON.stringify({ ok: true, awaiting: true, decisionId: decision.id, href: decision.href, options, note: "Stop and wait. The owner's choice will arrive as a new user message." });
  },
};

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`;
}

function createCmuxMachineReader(context: ToolContext): CmuxReader {
  const provider = createMachineWorkProvider(context);
  return async (request) => {
    const machine = await provider;
    if (!machine.connected) throw new Error("My Machine is not connected");
    if (request.kind === "status") {
      const status = machine.fns.cmux_workspace_list;
      if (!status) throw new Error("My Machine does not publish the read-only cmux_workspace_list tool");
      return status({});
    }
    const tail = machine.fns.cmux_surface_tail ?? machine.fns.cmux_pi_tail;
    if (!tail) throw new Error("My Machine does not publish the read-only cmux_surface_tail tool");
    return tail({
      workspaceId: request.workspaceId,
      surfaceId: request.surfaceId,
      lines: Math.min(200, Math.max(1, Math.ceil(request.maxBytes / 80))),
    });
  };
}

async function readMachineDiffFile(ctx: ToolContext, path: string): Promise<string> {
  const machine = await createMachineWorkProvider(ctx);
  if (!machine.connected) throw new Error("My Machine is not connected");
  const shell = machine.fns.shell;
  if (!shell) throw new Error("My Machine must publish the owner-authorized shell reader to show a diff");
  const result = await shell({ command: `dd if=${shellQuote(path)} bs=1 count=${CODE_DIFF_MAX_TEXT_BYTES + 1} status=none` });
  if (typeof result !== "object" || result === null || Array.isArray(result)) throw new Error("My Machine returned an invalid file-read receipt");
  const output = result as { stdout?: unknown; exitCode?: unknown };
  if (output.exitCode !== 0 || typeof output.stdout !== "string") throw new Error("My Machine file read failed");
  return output.stdout;
}

export const SHOW_DIFF_TOOL: ToolDef = {
  name: "show_diff",
  description: "Render a read-only code review diff from two owner-authorized real-file reads. Supply old and new as {source: workspace|machine, path}; My AX reads both values server-side through Workspace or the connected Machine shell. Do not supply file text, source claims, URLs, browser paths, write/apply actions, or generated content. path and title are display-only relative labels.",
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      old: {
        type: "object",
        additionalProperties: false,
        properties: {
          source: { type: "string", enum: ["workspace", "machine"] },
          path: { type: "string", maxLength: 1024, description: "Actual owner-authorized file path to read." },
        },
        required: ["source", "path"],
      },
      new: {
        type: "object",
        additionalProperties: false,
        properties: {
          source: { type: "string", enum: ["workspace", "machine"] },
          path: { type: "string", maxLength: 1024, description: "Actual owner-authorized file path to read." },
        },
        required: ["source", "path"],
      },
      path: { type: "string", maxLength: 240, description: "Safe display-only relative path, never an absolute path or URL." },
      title: { type: "string", maxLength: 160, description: "Optional safe display-only title." },
      language: { type: "string", maxLength: 48, description: "Optional syntax language identifier such as typescript or python." },
    },
    required: ["old", "new", "path"],
  },
  execute: async (args, ctx) => JSON.stringify(await createVerifiedCodeDiffReceipt(args, {
    readWorkspace: (path, maxBytes) => ctx.readFile(path, { maxBytes }),
    readMachine: (path) => readMachineDiffFile(ctx, path),
  })),
};

export const CMUX_OBSERVE_TOOL = createCmuxObserveTool({ readerForContext: createCmuxMachineReader });

export const CREATE_COMPUTER_TOOL: ToolDef = {
  name: "create_computer",
  description: "Open a named Ubuntu computer isolated from the owner Sandbox. Files persist under that computer id via snapshot_computer.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "Computer id: lowercase letters, digits, hyphens" },
      title: { type: "string", description: "Optional display name" },
    },
    required: ["id"],
  },
  execute: async (args, ctx) => {
    const id = typeof args.id === "string" ? args.id : "";
    const opened = await getNamedComputer(ctx.env, ctx.identity, id);
    await recordComputer(ctx.env, ctx.identity, opened.computerId, typeof args.title === "string" ? args.title : undefined);
    return JSON.stringify({
      ok: true,
      kind: "named-computer",
      computerId: opened.computerId,
      home: opened.home,
      src: computerPreviewSrc(opened.computerId),
      title: opened.computerId,
    });
  },
};

export const MANAGE_COMPUTERS_TOOL: ToolDef = {
  name: "manage_computers",
  description: "List, get, rename, or delete the owner's named computers. Use create_computer to make or open one, and snapshot_computer to save its files. Delete destroys the desktop and its saved files; ask the owner first.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "get", "rename", "delete"] },
      id: { type: "string", description: "Computer id, for get, rename and delete" },
      title: { type: "string", description: "New display name, for rename" },
    },
    required: ["action"],
  },
  execute: async (args, ctx) => {
    const id = typeof args.id === "string" ? args.id : "";
    if (args.action === "list") return JSON.stringify({ ok: true, computers: await listNamedComputers(ctx.env, ctx.identity) });
    if (args.action === "get") return JSON.stringify({ ok: true, computer: await getComputerRow(ctx.env, ctx.identity, id) });
    if (args.action === "rename") return JSON.stringify({ ok: await renameComputer(ctx.env, ctx.identity, id, String(args.title ?? "")) });
    if (args.action === "delete") return JSON.stringify({ ok: await deleteComputer(ctx.env, ctx.identity, id) });
    throw new Error("unknown computer action");
  },
};

export const SNAPSHOT_COMPUTER_TOOL: ToolDef = {
  name: "snapshot_computer",
  description: "Snapshot a named computer's /home/user to R2 so the next open restores those files.",
  parameters: {
    type: "object",
    properties: {
      id: { type: "string", description: "Computer id" },
    },
    required: ["id"],
  },
  execute: async (args, ctx) => {
    const id = typeof args.id === "string" ? args.id : "";
    const snap = await snapshotNamedComputer(ctx.env, ctx.identity, id);
    return JSON.stringify({ ok: true, computerId: snap.computerId, backupId: snap.backup.id });
  },
};

export const OPEN_ISSUE_SESSION_TOOL: ToolDef = {
  name: "open_issue_session",
  description: "Open or reuse one My AX conversation titled exactly Issue #<number>: <title> and send the first message. Only for issues the repo owner wrote; others are refused. The conversation runs in work mode, inside its own sandbox. Cap callers to 3 per turn.",
  parameters: {
    type: "object",
    properties: {
      number: { type: "number", description: "GitHub issue number" },
      title: { type: "string", description: "Issue title without the Issue #<n>: prefix" },
      content: { type: "string", description: "First message / continue heartbeat" },
    },
    required: ["number", "title", "content"],
  },
  execute: async (args, ctx) => {
    const number = Number(args.number);
    const content = typeof args.content === "string" ? args.content.trim() : "";
    if (!Number.isInteger(number) || number < 1) return JSON.stringify({ ok: false, error: "number must be a positive integer" });
    if (!content) return JSON.stringify({ ok: false, error: "content required" });
    const issue = await readOwnerIssue(ctx.env, number);
    if (!issue.ok) return JSON.stringify({ ok: false, error: issue.error });
    const name = issueSessionTitle(number, issue.title);
    const email = ctx.identity.email.toLowerCase();
    const existing = await ctx.env.DB.prepare(
      "SELECT id, name FROM sessions WHERE owner_email = ? AND name = ? ORDER BY updated_at DESC LIMIT 1",
    ).bind(email, name).first<{ id: string; name: string }>();
    const sessionId = existing?.id ?? crypto.randomUUID();
    const created = !existing;
    const callerRepos = sharedRepoLimit([await loadChatPolicy(ctx.env.DB, email, ctx.sessionId)]);
    if (callerRepos?.length === 0) {
      return JSON.stringify({
        ok: false,
        error: "The issue session was not opened: this chat is not allowed to access GitHub repositories.",
      });
    }
    const { mode } = await loadChatPolicy(ctx.env.DB, email, sessionId);
    const repos = created ? callerRepos : null;
    await writeChatPolicy(ctx.env.DB, email, sessionId, { mode: mode === "coordinate" ? mode : "work", ...(repos ? { scope: repos } : {}) });
    if (created) {
      await sessionWrite(ctx.env.DB as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [sessionId, name, email]);
    }
    const { sessionControl } = await import("./session-control");
    await (await sessionControl(ctx.env, ctx.identity, sessionId)).inject(content, `fanout:${number}:${created ? "open" : "continue"}:${Date.now()}`);
    return JSON.stringify({ ok: true, sessionId, name, created });
  },
};

export const TOOLS: ToolDef[] = [
  DESK_UPSERT_TOOL,
  DESK_GET_TOOL,
  DESK_PROMOTE_TOOL,
  DESK_REMOVE_TOOL,
  DESK_CLEAR_TOOL,
  ASK_USER_TOOL,
  SHOW_DIFF_TOOL,
  ATTACH_VIDEO_TOOL,
  VIEW_IMAGE_TOOL,
  CMUX_OBSERVE_TOOL,
  PUBLIC_WEB_SEARCH_TOOL,
  WORK_SEARCH_TOOL,
  WORK_CODE_TOOL,
  OPEN_ISSUE_SESSION_TOOL,
  SPAWN_CHILD_TOOL,
  WAIT_CHILD_TOOL,
  SET_TILE_PANEL_TOOL,
  UPDATE_TILE_STATE_TOOL,
  READ_TILE_PANEL_TOOL,
  CANVAS_BOARD_TOOL,
  SPORE_TOOL,
  CREATE_COMPUTER_TOOL,
  SNAPSHOT_COMPUTER_TOOL,
  MANAGE_COMPUTERS_TOOL,
  ...MANAGE_TOOLS,
  COMPUTER_SCREENSHOT_TOOL,
  COMPUTER_WAIT_TOOL,
  COMPUTER_RECORD_TOOL,
  COMPUTER_EXEC_TOOL,
  COMPUTER_INPUT_TOOL,
  {
    name: "manage_jobs",
    description: "List, create, update, pause, resume, run, delete, or inspect history for this owner's recurring prompt jobs. When creating a job from a conversation, omit sessionId to attach it to this current conversation; do not guess a prior session id for 'here'. threadMode defaults to 'same_session' and controls the destination each run: 'new_session_per_run' (a new thread each run), 'same_session' (this thread), or 'specific_session' (a specific thread whose id you must pass in sessionId). maxRuns is a positive run cap; use 1 for once or null for unlimited.",
    parameters: { type: "object", properties: { action: { type: "string", enum: ["list", "create", "update", "pause", "resume", "run", "delete", "history"] }, id: { type: "string" }, sessionId: { type: "string", description: "Target session id. For create, omit to use the current conversation. Required when threadMode is 'specific_session'." }, threadMode: { type: "string", enum: ["new_session_per_run", "same_session", "specific_session"], description: "Run destination. Defaults to same_session; specific_session requires a valid owned sessionId." }, name: { type: "string" }, prompt: { type: "string" }, cadenceSecs: { type: "number" }, maxRuns: { type: ["number", "null"], description: "Positive run cap; 1 runs once and null is unlimited." }, idempotencyKey: { type: "string" }, status: { type: "string", description: "list: only jobs with this status, e.g. active or paused." }, nameContains: { type: "string", description: "list: only jobs whose name contains this text (case-insensitive)." }, limit: { type: "number", description: "list: page size, default 50, max 200." }, offset: { type: "number", description: "list: skip this many matching jobs." } }, required: ["action"] },
    execute: async (args, ctx) => {
      const jobs = new JobService(ctx.env, ctx.identity.email);
      const id = typeof args.id === "string" ? args.id : "";
      const action = args.action;
      const threadMode = typeof args.threadMode === "string" ? args.threadMode as RecurringJobThreadMode : undefined;
      // A Specific thread must use the explicitly-provided id; never silently
      // substitute the current conversation. Only new/this thread create falls
      // back to ctx.sessionId.
      const explicitSessionId = typeof args.sessionId === "string" && args.sessionId.trim() ? args.sessionId : undefined;
      const sessionId = explicitSessionId ?? (action === "create" && threadMode !== "specific_session" ? ctx.sessionId : undefined);
      const input = { sessionId, threadMode, name: args.name as string | undefined, prompt: args.prompt as string | undefined, cadenceSecs: args.cadenceSecs as number | undefined, maxRuns: args.maxRuns === null ? null : args.maxRuns as number | undefined };
      const result = action === "list" ? queryJobList(await jobs.list() as JobListRow[], parseJobListQuery(args))
        : action === "create" ? await jobs.create(input, args.idempotencyKey as string | undefined)
        : action === "update" ? await jobs.update(id, input)
        : action === "pause" ? await jobs.setPaused(id, true)
        : action === "resume" ? await jobs.setPaused(id, false)
        : action === "run" ? await jobs.run(id, args.idempotencyKey as string | undefined)
        : action === "delete" ? await jobs.delete(id)
        : action === "history" ? await jobs.history(id)
        : (() => { throw new Error("unknown job action"); })();
      return JSON.stringify({ ok: true, result });
    },
  },
  {
    name: "search_conversations",
    description: "Search the user's prior my-ax conversation history using the D1 full-text memory index. Use this when they ask what you discussed before, or to find past context. Do not grep filesystem conversation logs.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Full-text query" },
        limit: { type: "number", description: "Maximum results, default 20, max 100" },
        sort: { type: "string", enum: ["relevance", "recent"], description: "Order by full-text relevance (default) or most recent first" },
        since: { type: "string", description: "Optional ISO date/time lower bound (inclusive)" },
        until: { type: "string", description: "Optional ISO date/time upper bound (inclusive)" },
      },
      required: ["query"],
    },
    execute: async (args, ctx) => {
      const rows = await ctx.searchConversations(args.query as string, {
        limit: typeof args.limit === "number" ? args.limit : undefined,
        sort: args.sort === "recent" ? "recent" : "relevance",
        since: typeof args.since === "string" ? args.since : undefined,
        until: typeof args.until === "string" ? args.until : undefined,
      });
      if (!rows.length) return "No matching prior conversations found.";
      return rows.map((row) => `${row.ts}\t${row.sessionId}\t${row.role}\t${row.snippet}`).join("\n");
    },
  },
  {
    name: "notify_owner",
    description: "Send an immediate one-off Web Push notification to this user's subscribed my-ax installed apps. When the user explicitly asks to send a push or notify them now, call this tool exactly once; no recurring job is needed. Also use for a completed background task or important action requiring attention. Never use for routine chat replies. Delivery is always restricted to the current owner.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["session.update", "job.complete", "job.needs_input", "watch.fired", "deploy.gate", "recipe.approval"], description: "Why the user needs attention" },
        title: { type: "string", description: "Short notification title" },
        body: { type: "string", description: "Short notification body; no secrets" },
        href: { type: "string", description: "Optional same-origin app deep link" },
      },
      required: ["kind", "title", "body"],
    },
    execute: async (args, ctx) => {
      const receipt = await ctx.notifyOwner({
        kind: args.kind as "session.update" | "job.complete" | "job.needs_input" | "watch.fired" | "deploy.gate",
        title: args.title as string,
        body: args.body as string,
        href: args.href as string | undefined,
      });
      const failures = receipt.failures?.length
        ? `; failure details: ${receipt.failures.map((f) => `${f.host}${f.status ? ` ${f.status}` : ""} ${f.reason}`.trim()).join(", ")}`
        : "";
      return `Notification delivery: ${receipt.delivered}/${receipt.devices} device(s) accepted${receipt.expired ? `; ${receipt.expired} expired subscription(s) removed` : ""}${receipt.failed ? `; ${receipt.failed} failed` : ""}${failures}.`;
    },
  },
  {
    name: "search_artifacts",
    description: "Search the owner’s reusable artifact library by intended purpose or title. Always use this before create_svelte_artifact unless the request is explicitly for a brand-new design. Reuse a strong match rather than generating another snapshot or minor variant.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What the artifact should do, such as CMUX steering cockpit or image viewer" },
        limit: { type: "number", description: "Maximum matches, default 10, max 20" },
      },
      required: ["query"],
    },
    execute: async (args, ctx) => JSON.stringify({ ok: true, artifacts: await ctx.searchArtifacts(String(args.query ?? ""), args.limit as number | undefined) }),
  },
  {
    name: "get_artifact",
    description: "Read the stored Svelte source for one owner-owned artifact by id. Use after search_artifacts or create_svelte_artifact when you need to inspect or revise a widget you already generated.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "Artifact id returned by search_artifacts or create_svelte_artifact" },
      },
      required: ["id"],
    },
    execute: async (args, ctx) => {
      const artifact = await ctx.getArtifact(String(args.id ?? ""));
      if (!artifact) return JSON.stringify({ ok: false, error: "artifact not found or not readable" });
      return JSON.stringify({ ok: true, artifact });
    },
  },
  {
    name: "create_svelte_artifact",
    description: "Create one durable interactive Svelte 5 artifact attached to this conversation and rendered inline in chat. Use when the user asks for a widget, visualization, dashboard, interactive explainer, calculator, form, or other useful UI artifact. Search with search_artifacts first and reuse a strong existing match. If creation is still needed, exact-source duplicates are automatically reused rather than stored again. Do not treat repeated snapshots as separate reusable artifacts. Source must be a complete self-contained .svelte component using Svelte 5 runes and no external imports. The artifact runs in a sandboxed iframe with no owner credentials; only the Svelte runtime module CDN required to mount it is permitted. TO SEND A RESULT BACK TO THE CHAT (e.g. a submitted form answer), call `window.parent.postMessage({ type: 'my-ax:artifact-submit', value: '<text to place in the composer>', send: false }, '*')`. The value lands in the message composer for the user to review and send; pass `send: true` only to submit it immediately on the user's behalf. TO MAKE THE ARTIFACT AGENT-DRIVABLE (a live instrument you can steer later), self-register tools on mount: `window.parent.postMessage({ type: 'my-ax:artifact-register', tools: [{ name: 'setFilter', description: '...', inputSchema: { status: 'string' } }] }, '*')` (inputSchema values are one of 'string'|'number'|'boolean' with optional '?' suffix; max 8 tools). Then handle invocations: on `message` where `event.data.type === 'my-ax:artifact-invoke'`, do the work and reply `window.parent.postMessage({ type: 'my-ax:artifact-invoke-result', callId: event.data.callId, ok: true, result }, '*')`. The agent discovers these via page.listArtifactTools() and calls page.invokeArtifactTool({artifactId,name,args}). NOTE: a freshly-created artifact's self-registered tools only become discoverable on the NEXT turn (the iframe must mount and post its registration first) — do NOT call page.listArtifactTools() in the same turn you create the artifact; it will return the not-yet-registered set. Use this for dashboards/cockpits the user wants to keep steering. These postMessages are the only channel out of the sandbox. SIZING: the inline chat frame auto-sizes to the content height, so lay out at natural height; do not use 100vh/100dvh, fixed outer heights, or an inner scroll area for the main view. The page has 0.875rem body padding; use :global(body){padding:0} for edge-to-edge layouts.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short human-readable artifact title" },
        source: { type: "string", description: "Complete self-contained Svelte 5 component source; no external imports" },
      },
      required: ["title", "source"],
    },
    execute: async (args, ctx) => JSON.stringify(await ctx.createSvelteArtifact({ title: args.title as string, source: args.source as string })),
  },
  {
    name: "send_voice_message",
    description: "Generate a standalone saved audio clip (MP3) and attach an inline audio player to this conversation. Only use when the user explicitly asks to save or send a replayable voice note — never use it to reply during a live voice call (My AX's built-in live voice mode already speaks your normal text replies aloud automatically). Keep clips under ~1000 characters.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "The text to speak. Keep it under ~1000 characters (under a minute of speech). No secrets." },
        voice: { type: "string", enum: ["alloy", "echo", "fable", "onyx", "nova", "shimmer"], description: "Optional TTS voice. Defaults to alloy." },
      },
      required: ["text"],
    },
    execute: async (args, ctx) => JSON.stringify(await ctx.sendVoiceMessage({ text: args.text as string, voice: args.voice as string | undefined })),
  },
  {
    name: "manage_starters",
    description: "List or replace the owner's conversation starters — the suggestion cards shown when starting a new conversation. Use when the owner asks to change, add, remove, or reset their starters (e.g. 'make my starters about X, Y, Z'). action 'list' returns the current starters; action 'set' replaces the whole list with the provided starters (each { title, prompt, hint? }); an empty set resets to defaults. Owner-scoped and synced across devices.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "set"] },
        starters: { type: "array", description: "For set: the full replacement list.", items: { type: "object", properties: { title: { type: "string" }, prompt: { type: "string" }, hint: { type: "string" } }, required: ["title", "prompt"] } },
      },
      required: ["action"],
    },
    execute: async (args, ctx) => {
      const email = ctx.identity.email;
      if (args.action === "set") {
        const starters = await Effect.runPromise(
          setConversationStarters(email, args.starters).pipe(Effect.provide(databaseLayer(ctx.env.DB))),
        );
        return JSON.stringify({ ok: true, action: "set", starters });
      }
      const starters = await Effect.runPromise(
        getConversationStarters(email).pipe(Effect.provide(databaseLayer(ctx.env.DB))),
      );
      return JSON.stringify({ ok: true, action: "list", starters });
    },
  },
  {
    name: "generate_image",
    description:
      "Generate or transform raster images with ANY model — Cloudflare Workers AI (flux, flux2, flux2-klein, flux2-klein-4b, lucid, phoenix, sdxl, sdxl-base, sd15-img2img, sd15-inpaint, dreamshaper, or any raw '@cf/...' / '@hf/...' id), Google Gemini / Nano Banana (gemini-image, nano-banana, nano-banana-2, or any 'gemini-...' / 'google/...' id via gateway), or OpenAI (gpt-image, gpt-image-1, dall-e-3, or any 'openai/...' id via gateway) — and render them inline in chat as owner-private R2 artifacts. Pass `models` (up to 4) to compare multiple models side by side. Pass `sourceImage` or `sourceImages` (up to 4: owner upload key, /api/artifacts/<id>, or public https:// URL) for img2img, multi-reference editing, or iterative refinement; when source images are passed without a model, defaults to flux2-klein. Pass `listModels: true` to inspect all presets, styles, and aspect ratios.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Detailed description of the image to generate or edit." },
        negative: { type: "string", description: "Optional negative prompt for models that support it." },
        model: {
          type: "string",
          description:
            "Model alias (flux, flux2, flux2-klein, flux2-klein-4b, lucid, phoenix, sdxl, sdxl-base, sd15-img2img, sd15-inpaint, dreamshaper, gemini-image, nano-banana, nano-banana-2, gpt-image, dall-e-3) or any raw '@cf/...', '@hf/...', 'gemini-...', 'google/...', or 'openai/...' model id.",
        },
        models: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of up to 4 models to run in parallel and display side by side.",
        },
        style: {
          type: "string",
          enum: ["photo", "editorial", "minimal-vector", "diagram", "isometric", "lego", "stylized", "cloudflare-lego", "nyc-realistic"],
          description: "Optional style preset appended to the prompt.",
        },
        aspectRatio: {
          type: "string",
          enum: ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
          description: "Optional aspect ratio preset (overridden if explicit width and height are supplied).",
        },
        width: { type: "number", description: "Optional width in pixels (256-2048, rounded to multiples of 16)." },
        height: { type: "number", description: "Optional height in pixels (256-2048, rounded to multiples of 16)." },
        steps: { type: "number", description: "Optional diffusion steps." },
        guidance: { type: "number", description: "Optional CFG guidance scale." },
        seed: { type: "number", description: "Optional integer seed for reproducibility." },
        strength: { type: "number", description: "Optional img2img denoise strength (0-1)." },
        sourceImage: {
          type: "string",
          description: "Optional input reference image (artifact id, /api/artifacts/<id>, uploads/<owner>/..., or https:// URL).",
        },
        sourceImages: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of up to 4 reference images for Flux 2 multi-reference generation.",
        },
        maskImage: {
          type: "string",
          description: "Optional mask image reference for sd15-inpaint.",
        },
        multipart: {
          type: "boolean",
          description: "Optional override to force multipart/form-data envelope for custom raw '@cf/...' models.",
        },
        listModels: {
          type: "boolean",
          description: "When true, returns the catalog of built-in aliases, styles, and aspect ratios without generating.",
        },
      },
    },
    execute: async (args, ctx) =>
      JSON.stringify(await runGenerateImage(ctx.env, ctx.identity, args as GenerateImageArgs)),
  },
  PERSONAL_APP_TOOL,
  MISSION_TOOL,
  CLOUDFLARE_ALERTS_TOOL,
  MCP_EVENTS_TOOL,
];

/**
 * Expose the existing my-ax domain tools through the AI SDK execution shape
 * expected by Think. Tool semantics remain unchanged; this adapter is the
 * bridge that lets the new runtime use the same Sandbox and connector code.
 */
export function createThinkTools(context: () => ToolContext): ToolSet {
  const sandboxOnly = context().sandboxOnly === true;
  const tools: Record<string, Tool<Record<string, unknown>, string>> = {};
  for (const definition of TOOLS) {
    if (sandboxOnly && definition.name === "cmux_observe") continue;
    tools[widgetToolName(definition.name)] = tool<Record<string, unknown>, string, {}>({
      description: widgetWording(definition.description),
      inputSchema: jsonSchema<Record<string, unknown>>(definition.parameters as Parameters<typeof jsonSchema>[0]),
      execute: async (input: Record<string, unknown>) => {
        const toolContext = context();
        return limitModelToolOutputWithSpill(
          await definition.execute(coerceToolArguments(input), toolContext),
          definition.name,
          toolContext.writeFile,
        );
      },
    });
  }
  return tools as ToolSet;
}
