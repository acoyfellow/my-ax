import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { testDb } from "./domain/test-db";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "./domain/Session/Session.store";
import {
  buildPolicyContextSection,
  inheritChildPolicyOnSpawn,
  isChatTitleLocked,
  isProtectedGitBranchCommand,
  isToolAllowedInMode,
  maybeWakeParentOnce,
  readChatPolicy,
  relayChildTurnToParent,
  relayDecisionOpenedToParent,
  relayDecisionResolvedToParent,
  resolveInheritedChildModel,
  resolveSignetPolicyForChat,
  summarizeChildTurn,
  validateChatPolicyPatch,
  writeChatPolicy,
} from "./chat-policy";
import { SPAWN_CHILD_TOOL } from "./agent-tree-tools";
import { MANAGE_CONVERSATIONS_TOOL } from "./manage-tools";
import { brainToolsExtension } from "./pi-engine/brain-tools";
import { machineToolsExtension } from "./pi-engine/machine-tools";
import { chatMemoryExtension, memoryToolsExtension } from "./pi-engine/memory-tools";
import { forkPiChat } from "./pi-engine/routes";
import { sharedToolsExtension } from "./pi-engine/shared-tools";
import { siblingWorkspaceExtension } from "./pi-engine/sibling-tools";
import { chatWorkspaceExtension } from "./pi-engine/workspace-tools";
import type { AppEnv } from "./app-env";
import { investigateCloudflareAlert } from "./cloudflare-alerts";
import { createDecision } from "./routes/decisions";
import { registerSessionRoutes } from "./routes/sessions";
import { ASK_USER_TOOL } from "./tools";
import type { Env, ToolContext } from "./types";

const EMAIL = "owner@example.com";

describe("chat-policy tool mode guards", () => {
  it("coordinate mode blocks file edits and shell tools while allowing read and delegation", () => {
    for (const tool of ["write", "edit", "write_file", "edit_file", "exec", "bash", "shell", "work_code", "workspace_write", "machine_exec"]) {
      const verdict = isToolAllowedInMode("coordinate", tool, { command: "echo hi" });
      assert.equal(verdict.allowed, false, `expected ${tool} to be blocked in coordinate mode`);
      if (!verdict.allowed) assert.equal(verdict.rule, "coordinate_guard");
    }
    for (const tool of ["read_file", "spawn_child", "wait_child", "ask_user", "mission", "work_search"]) {
      assert.deepEqual(isToolAllowedInMode("coordinate", tool, {}), { allowed: true });
    }
  });

  it("work mode blocks merges and pushes to default branch while allowing safe git and edits", () => {
    assert.deepEqual(isToolAllowedInMode("work", "write_file", { path: "a.ts" }), { allowed: true });
    for (const bad of [
      "gh pr merge 42",
      "glab mr merge 101",
      "git merge main",
      "git pull origin main",
      "git push origin main",
      "git push -f origin HEAD:master",
      "git -C /repo push origin +refs/heads/main",
    ]) {
      assert.ok(isProtectedGitBranchCommand(bad), `expected blocked command: ${bad}`);
      const verdict = isToolAllowedInMode("work", "exec", { command: bad });
      assert.equal(verdict.allowed, false, `expected blocked in work mode: ${bad}`);
      if (!verdict.allowed) assert.equal(verdict.rule, "work_git_guard");
    }
    for (const safe of [
      "git status",
      "git pull --ff-only origin main",
      "git pull --rebase origin main",
      "git pull -r origin main",
      "git push origin feat/my-branch",
      "git merge --abort",
    ]) {
      assert.equal(isProtectedGitBranchCommand(safe), null, `expected safe command: ${safe}`);
      assert.deepEqual(isToolAllowedInMode("work", "exec", { command: safe }), { allowed: true });
    }
  });

  it("validates policy patches strictly against live model choices", () => {
    const ok = validateChatPolicyPatch({
      mode: "coordinate",
      childModel: "claude-haiku-5-5",
      childReasoning: "low",
      titleLocked: true,
      scope: ["src/chat-policy.ts"],
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.patch.mode, "coordinate");
      assert.equal(ok.patch.childModel, "claude-haiku-5-5");
      assert.equal(ok.patch.childReasoning, "low");
      assert.equal(ok.patch.titleLocked, true);
    }

    const badModel = validateChatPolicyPatch({ childModel: "not-a-real-model-xyz" });
    assert.equal(badModel.ok, false);
    const badMode = validateChatPolicyPatch({ mode: "captain" });
    assert.equal(badMode.ok, false);
  });
});

describe("chat-policy D1 tree rules", () => {
  it("walks ancestors up to depth 10 for childModel and inherits work mode under coordinate", async () => {
    const db = testDb() as unknown as D1Database;
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, ["root", "Root", EMAIL]);
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, ["branch", "Branch", EMAIL, "root"]);
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, ["leaf", "Leaf", EMAIL, "branch"]);

    await writeChatPolicy(db, EMAIL, "root", {
      mode: "coordinate",
      childModel: "claude-haiku-5-5",
      childReasoning: "low",
      titleLocked: true,
      scope: ["src/"],
    });

    const inheritedAtBranch = await resolveInheritedChildModel(db, EMAIL, "branch");
    assert.equal(inheritedAtBranch.choice?.id, "claude-haiku-5-5");
    assert.equal(inheritedAtBranch.reasoning, "low");
    assert.equal(inheritedAtBranch.sourceSessionId, "root");

    const leafPolicy = await inheritChildPolicyOnSpawn(db, EMAIL, "root", "leaf");
    assert.equal(leafPolicy.mode, "work");
    assert.equal(leafPolicy.childModel, "claude-haiku-5-5");
    assert.deepEqual(leafPolicy.scope, ["src/"]);
    assert.ok(leafPolicy.openRequestId);
    assert.equal(await isChatTitleLocked(db, EMAIL, "root"), true);
    assert.equal(await isChatTitleLocked(db, EMAIL, "leaf"), false);
  });

  it("relays child turns, wakes parent at most once per request, and blocks wake while children run or decisions stay open", async () => {
    const db = testDb() as unknown as D1Database;
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, ["root", "Root", EMAIL]);
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, ["branch", "Branch", EMAIL, "root"]);
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, ["leaf", "Leaf", EMAIL, "branch"]);

    await writeChatPolicy(db, EMAIL, "branch", {
      mode: "coordinate",
      openRequestId: "req-1",
    });

    const injected: Array<{ parentId: string; message: string; key: string }> = [];
    const inject = async (parentId: string, message: string, key: string) => {
      injected.push({ parentId, message, key });
    };

    await db.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").bind("leaf").run();
    const blockedBusy = await maybeWakeParentOnce(db, EMAIL, "branch", inject);
    assert.equal(blockedBusy.woken, false);
    assert.equal(blockedBusy.reason, "active_children");

    await db.prepare("UPDATE sessions SET status = 'idle' WHERE id = ?").bind("leaf").run();
    const opened = await relayDecisionOpenedToParent(db, EMAIL, "leaf", "dec-1", "Ship fix?", inject);
    assert.equal(opened.relayed, true);
    assert.equal(opened.parentId, "branch");
    const branchWithNeed = await readChatPolicy(db, EMAIL, "branch");
    assert.equal(branchWithNeed.needs.length, 1);
    assert.equal(branchWithNeed.needs[0].decisionId, "dec-1");

    const blockedDecision = await maybeWakeParentOnce(db, EMAIL, "branch", inject);
    assert.equal(blockedDecision.woken, false);
    assert.equal(blockedDecision.reason, "waiting_decision");

    const resolved = await relayDecisionResolvedToParent(db, EMAIL, "leaf", "dec-1", "Ship fix?", "Yes", inject);
    assert.equal(resolved.cleared, true);
    assert.equal((await readChatPolicy(db, EMAIL, "branch")).needs.length, 0);

    const firstWake = await maybeWakeParentOnce(db, EMAIL, "branch", inject);
    assert.equal(firstWake.woken, true);
    assert.equal(firstWake.parentId, "root");

    const secondWake = await maybeWakeParentOnce(db, EMAIL, "branch", inject);
    assert.equal(secondWake.woken, false);
    assert.equal(secondWake.reason, "already_noticed");

    const turnRelay = await relayChildTurnToParent(
      { DB: db } as unknown as Env,
      EMAIL,
      "leaf",
      42,
      "Finished checking all 5 files without writing a DONE marker.",
      { inject },
    );
    assert.equal(turnRelay.delivered, true);
    assert.equal(turnRelay.parentId, "branch");
    assert.ok(injected.some((entry) => entry.key === "child-done:leaf:42" && entry.message.includes("DONE: Finished checking")));
    assert.equal(summarizeChildTurn("hello\nDONE: All checks green."), "DONE: All checks green.");

    // Redundant [Child idle] echo suppression: a child finishing with DONE: wakes parent ONCE (no second [Child idle] inject).
    const idleSuppressedInjected: Array<{ parentId: string; message: string; key: string }> = [];
    await db
      .prepare(
        `INSERT INTO chat_policies (session_id, owner_email, open_request_id, noticed_request_id, updated_at)
         VALUES ('leaf', ?, 'req-dedup', NULL, datetime('now'))
         ON CONFLICT(session_id) DO UPDATE SET open_request_id = 'req-dedup', noticed_request_id = NULL, updated_at = datetime('now')`,
      )
      .bind(EMAIL)
      .run();
    const dedupRelay = await relayChildTurnToParent(
      { DB: db } as unknown as Env,
      EMAIL,
      "leaf",
      43,
      "DONE: Single delivery only.",
      { inject: async (parentId, message, key) => { idleSuppressedInjected.push({ parentId, message, key }); } },
    );
    assert.equal(dedupRelay.delivered, true);
    assert.equal(idleSuppressedInjected.length, 1);
    assert.equal(idleSuppressedInjected[0].key, "child-done:leaf:43");
    const afterDoneWake = await maybeWakeParentOnce(db, EMAIL, "leaf", async (parentId, message, key) => {
      idleSuppressedInjected.push({ parentId, message, key });
    });
    assert.equal(afterDoneWake.woken, false);
    assert.equal(afterDoneWake.reason, "already_noticed");
    assert.equal(idleSuppressedInjected.length, 1);
  });

  it("injects mission contract and open child decisions into runtime policy briefing", async () => {
    const db = testDb() as unknown as D1Database;
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, ["root", "Root", EMAIL]);
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S05_OPEN, ["leaf", "Leaf", EMAIL, "root"]);
    await db
      .prepare(
        `INSERT INTO missions (id, owner_email, title, north_star, goal, gate, proof, scope_json, status, session_id)
         VALUES ('msn_test1', ?, 'Ship OIDC', 'Zero static keys', 'All checks pass', 'Spock + prod green', 'npm test', '["src/"]', 'running', 'root')`,
      )
      .bind(EMAIL)
      .run();
    await writeChatPolicy(db, EMAIL, "root", {
      mode: "coordinate",
      childModel: "claude-haiku-5-5",
      missionId: "msn_test1",
      scope: ["src/chat-policy.ts"],
    });
    await relayDecisionOpenedToParent(db, EMAIL, "leaf", "dec-9", "Approve deploy?");
    const briefing = await buildPolicyContextSection(db, EMAIL, "root");
    assert.ok(briefing.includes("mode=coordinate"));
    assert.ok(briefing.includes("claude-haiku-5-5"));
    assert.ok(briefing.includes("Ship OIDC"));
    assert.ok(briefing.includes("Spock + prod green"));
    assert.ok(briefing.includes("Approve deploy?"));
  });
});

function registeredTools(): string[] {
  const unused = (() => { throw new Error("not called"); }) as never;
  return [
    chatWorkspaceExtension(unused, ""),
    siblingWorkspaceExtension(unused, unused),
    machineToolsExtension(unused),
    memoryToolsExtension(unused),
    chatMemoryExtension(unused),
    brainToolsExtension(unused, unused),
    sharedToolsExtension({ context: unused, instructions: "" }),
  ].flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)).sort();
}

describe("limited modes name what they allow", () => {
  const READ = ["ask_user", "brain_query", "browser_open", "desk_get", "desk_upsert", "get_widget", "list_files", "memory_write", "notify_owner", "read_conversation", "read_file", "read_tile_panel", "search_conversations", "search_widgets", "spawn_child", "wait_child", "web_search", "work_search", "workspace_list", "workspace_read_file"];
  const WORK = [...READ, "create_widget", "exec", "spore", "write_file"];
  const UNKNOWN = { action: "unlisted", source: "machine" };

  it("refuses every registered tool that is not listed, and full mode refuses none", () => {
    const tools = registeredTools();
    assert.ok(tools.length > 60 && tools.includes("machinectl_call") && tools.includes("work_code"));
    const allowed = (mode: "coordinate" | "work" | "full") => tools.filter((name) => isToolAllowedInMode(mode, name, UNKNOWN).allowed);
    assert.deepEqual(allowed("coordinate"), [...READ].sort());
    assert.deepEqual(allowed("work"), [...WORK].sort());
    assert.deepEqual(allowed("full"), tools);
    for (const mode of ["coordinate", "work"] as const) {
      for (const name of ["mcp__mail__send", "a_tool_added_tomorrow", "MACHINECTL_CALL", "constructor"]) assert.equal(isToolAllowedInMode(mode, name, {}).allowed, false, name);
    }
  });

  it("checks the action when a tool can both read and act", () => {
    for (const mode of ["coordinate", "work"] as const) {
      const allowed = (tool: string, args: unknown) => isToolAllowedInMode(mode, tool, args).allowed;
      assert.equal(allowed("mission", { action: "record_tick" }), true);
      assert.equal(allowed("mission", { action: "start" }), false);
      assert.equal(allowed("mission", { action: "start " }), false);
      assert.equal(allowed("mission", '{"action":"start"}'), false);
      assert.equal(allowed("view_image", { path: "a.png" }), true);
      assert.equal(allowed("view_image", { path: "a.png", source: "machine" }), false);
      assert.equal(allowed("manage_computers", { action: "list" }), true);
      assert.equal(allowed("manage_computers", { action: "delete" }), false);
    }
  });
});

describe("no chat makes a chat that can do more than itself", () => {
  const FULL = "full-chat";
  const LIMITED = "limited-chat";

  async function setup(mode: "coordinate" | "work") {
    const db = testDb() as unknown as D1Database;
    for (const id of [FULL, LIMITED]) await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [id, id, EMAIL]);
    await writeChatPolicy(db, EMAIL, LIMITED, { mode });
    return db;
  }
  const context = (db: D1Database, sessionId: string) => ({ env: { DB: db } as unknown as Env, identity: { email: EMAIL, sub: "o" }, sessionId }) as unknown as ToolContext;
  async function newChat(db: D1Database) {
    const { results } = await db.prepare("SELECT id FROM sessions WHERE id NOT IN (?, ?)").bind(FULL, LIMITED).all<{ id: string }>();
    assert.ok(results.length <= 1);
    return results[0]?.id;
  }
  // Starting the chat needs a live runtime; by then the chat and its policy are saved.
  const spawn = (args: Record<string, unknown>, ctx: ToolContext) => SPAWN_CHILD_TOOL.execute({ task: "go", ...args }, ctx).catch(() => "");

  for (const mode of ["coordinate", "work"] as const) {
    for (const [where, parentId] of [["at the top level", null], ["under a full chat", FULL], ["under itself", LIMITED]] as const) {
      it(`${mode} chat, new chat ${where}`, async () => {
        for (const make of [
          (db: D1Database, more: object) => spawn({ parentId, ...more }, context(db, LIMITED)),
          (db: D1Database, more: object) => MANAGE_CONVERSATIONS_TOOL.execute({ action: "create", parentId, ...more }, context(db, LIMITED)),
        ]) {
          const db = await setup(mode);
          assert.match(await make(db, { mode: "full" }), /Cannot spawn child with mode/);
          assert.equal(await newChat(db), undefined);
          await make(db, {});
          const id = await newChat(db);
          assert.ok(id);
          assert.equal((await readChatPolicy(db, EMAIL, id)).mode, "work");
        }
      });
    }
  }

  it("a full chat still makes full chats, with or without a parent", async () => {
    for (const parentId of [null, FULL]) {
      const db = await setup("work");
      await MANAGE_CONVERSATIONS_TOOL.execute({ action: "create", parentId }, context(db, FULL));
      assert.equal((await readChatPolicy(db, EMAIL, (await newChat(db)) ?? "")).mode, "full");
    }
  });

  it("a fork keeps its source's mode", async () => {
    const db = await setup("work");
    const chat = { __unsafe_ensureInitialized: async () => {}, setName: async () => {}, bind: async () => {}, forkEntriesAt: async () => [], seedFromFork: async () => 0 };
    const env = { DB: db, PI_CHAT: { idFromName: (name: string) => name, get: () => chat, getByName: () => chat } } as unknown as Env;
    const fork = await forkPiChat(env, EMAIL, LIMITED, "Limited", "pi-1-1");
    assert.equal((await readChatPolicy(db, EMAIL, fork.sessionId)).mode, "work");
  });

  it("a chat limited to some repositories passes that limit on, wherever the new chat goes", async () => {
    const chat = { __unsafe_ensureInitialized: async () => {}, setName: async () => {}, bind: async () => {}, forkEntriesAt: async () => [], seedFromFork: async () => 0 };
    const allowed = async (db: D1Database, id: string) => resolveSignetPolicyForChat(await readChatPolicy(db, EMAIL, id), { GITHUB_ALLOWED_REPOS: "acme/*" }).allowedRepos;
    const limited = async (full: string[] = []) => {
      const db = await setup("work");
      await writeChatPolicy(db, EMAIL, LIMITED, { mode: "full", scope: ["acme/one", "Only fix the header."] });
      if (full.length) await writeChatPolicy(db, EMAIL, FULL, { scope: full });
      return db;
    };
    for (const parentId of [null, FULL, LIMITED]) {
      for (const make of [
        (db: D1Database) => spawn({ parentId }, context(db, LIMITED)),
        (db: D1Database) => MANAGE_CONVERSATIONS_TOOL.execute({ action: "create", parentId }, context(db, LIMITED)),
      ]) {
        const db = await limited();
        await make(db);
        const id = await newChat(db);
        assert.ok(id);
        assert.deepEqual(await allowed(db, id), ["acme/one"], `under ${parentId}`);
      }
    }
    const fork = await limited();
    const env = { DB: fork, PI_CHAT: { idFromName: (name: string) => name, get: () => chat, getByName: () => chat } } as unknown as Env;
    assert.deepEqual(await allowed(fork, (await forkPiChat(env, EMAIL, LIMITED, "Limited", "pi-1-1")).sessionId), ["acme/one"]);

    const wider = await limited(["acme/*"]);
    await MANAGE_CONVERSATIONS_TOOL.execute({ action: "create", parentId: FULL }, context(wider, LIMITED));
    assert.deepEqual(await allowed(wider, (await newChat(wider)) ?? ""), ["acme/one"]);

    const apart = await limited(["acme/two"]);
    assert.match(await MANAGE_CONVERSATIONS_TOOL.execute({ action: "create", parentId: FULL }, context(apart, LIMITED)), /no repository in common/);
    assert.equal(await newChat(apart), undefined);
  });

  it("a policy that cannot be read gives the lowest mode, and is not saved as the chat's own", async () => {
    const db = await setup("work");
    const broken = (when: RegExp) => ({ prepare: (sql: string) => { if (when.test(sql)) throw new Error("D1 down"); return db.prepare(sql); } }) as unknown as D1Database;
    const noReads = broken(/SELECT[^]*FROM chat_policies/);
    assert.equal((await readChatPolicy(noReads, EMAIL, FULL)).mode, "coordinate");
    await assert.rejects(writeChatPolicy(noReads, EMAIL, FULL, { titleLocked: true }));
    assert.equal((await readChatPolicy(db, EMAIL, FULL)).mode, "full");
    await db.prepare("UPDATE chat_policies SET mode = 'captain' WHERE session_id = ?").bind(LIMITED).run();
    assert.equal((await readChatPolicy(db, EMAIL, LIMITED)).mode, "coordinate");

    const noWrites = broken(/INSERT INTO chat_policies/);
    assert.match(await MANAGE_CONVERSATIONS_TOOL.execute({ action: "create" }, context(noWrites, LIMITED)), /was not created/);
    assert.equal(await newChat(db), undefined);
  });
});

describe("one failed policy read changes nothing that is saved", () => {
  const seed = async () => {
    const db = testDb() as unknown as D1Database;
    const store = db as unknown as SessionStoreDb;
    await sessionWrite(store, SESSION_SQL.S01_OPEN, ["parent", "Parent", EMAIL]);
    await sessionWrite(store, SESSION_SQL.S05_OPEN, ["child", "Child", EMAIL, "parent"]);
    return db;
  };
  /** Only the nth read of a chat policy fails; everything else works. */
  const failingRead = (db: D1Database, nth: number) => {
    let reads = 0;
    return { prepare: (sql: string) => {
      if (/SELECT[^]*FROM chat_policies/.test(sql) && ++reads === nth) throw new Error("D1 down");
      return db.prepare(sql);
    } } as unknown as D1Database;
  };
  const saved = async (db: D1Database, id: string) => {
    const row = await db.prepare("SELECT mode, needs_json FROM chat_policies WHERE session_id = ?").bind(id).first<{ mode: string; needs_json: string }>();
    return row && { mode: row.mode, needs: (JSON.parse(row.needs_json) as Array<{ decisionId: string }>).map((need) => need.decisionId) };
  };
  const context = (db: D1Database, sessionId: string, more: object = {}) => ({ env: { DB: db } as unknown as Env, identity: { email: EMAIL, sub: "o" }, sessionId, ...more }) as unknown as ToolContext;
  const newChats = async (db: D1Database) => (await db.prepare("SELECT id FROM sessions WHERE id NOT IN ('parent', 'child')").all<{ id: string }>()).results.map((row) => row.id);

  it("a full parent stays full, with or without a saved policy, and keeps the decisions it is waiting on", async () => {
    const bare = await seed();
    await relayDecisionOpenedToParent(failingRead(bare, 1), EMAIL, "child", "d1", "Ship?").catch(() => undefined);
    assert.equal((await readChatPolicy(bare, EMAIL, "parent")).mode, "full");

    const waiting = await seed();
    await relayDecisionOpenedToParent(waiting, EMAIL, "child", "d1", "Ship?");
    await relayDecisionOpenedToParent(waiting, EMAIL, "child", "d2", "Which one?");
    await relayDecisionOpenedToParent(failingRead(waiting, 1), EMAIL, "child", "d3", "Now?").catch(() => undefined);
    await relayDecisionResolvedToParent(failingRead(waiting, 1), EMAIL, "child", "d1", "Ship?", "Yes").catch(() => undefined);
    assert.deepEqual(await saved(waiting, "parent"), { mode: "full", needs: ["d1", "d2"] });
    await relayDecisionResolvedToParent(waiting, EMAIL, "child", "d1", "Ship?", "Yes");
    assert.deepEqual(await saved(waiting, "parent"), { mode: "full", needs: ["d2"] });
  });

  it("the owner still gets a child's question when the parent cannot be told", async () => {
    const db = await seed();
    const pushed: Array<{ decision?: { id: string } }> = [];
    const answer = JSON.parse(await ASK_USER_TOOL.execute(
      { question: "Ship?", options: ["Yes", "No"] },
      context(failingRead(db, 1), "child", { notifyOwner: async (note: { decision?: { id: string } }) => { pushed.push(note); } }),
    )) as { decisionId: string };
    const open = await db.prepare("SELECT id, session_id FROM runs WHERE status = 'open'").all<{ id: string; session_id: string }>();
    assert.deepEqual(open.results.map((row) => ({ ...row })), [{ id: answer.decisionId, session_id: "child" }]);
    assert.deepEqual(pushed.map((note) => note.decision?.id), [answer.decisionId]);
    assert.equal(await saved(db, "parent"), null);
    assert.equal((await createDecision({ DB: db } as never, EMAIL, "child", "Ship?", ["Yes", "No"])).id, answer.decisionId);
  });

  it("a new chat gets the mode it should have, or is not made", async () => {
    const chat = { __unsafe_ensureInitialized: async () => {}, setName: async () => {}, bind: async () => {}, forkEntriesAt: async () => [], seedFromFork: async () => 0 };
    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => { c.set("identity", { email: EMAIL, sub: "o" }); await next(); });
    registerSessionRoutes(app);
    const post = (body: object) => (db: D1Database) => app.fetch(new Request("https://ax.test/api/sessions", { method: "POST", body: JSON.stringify(body) }), { DB: db } as never);
    const makers: Record<string, { make: (db: D1Database) => unknown; mode: (parent: "full" | "coordinate") => string }> = {
      tool: { make: (db) => MANAGE_CONVERSATIONS_TOOL.execute({ action: "create", parentId: "parent" }, context(db, "parent")), mode: (parent) => (parent === "full" ? "full" : "work") },
      fork: { make: (db) => forkPiChat({ DB: db, PI_CHAT: { idFromName: (name: string) => name, get: () => chat, getByName: () => chat } } as unknown as Env, EMAIL, "parent", "Parent", "pi-1-1"), mode: (parent) => parent },
      "route, under a parent": { make: post({ parentId: "parent" }), mode: (parent) => (parent === "full" ? "full" : "work") },
      "alert triage": { make: (db) => investigateCloudflareAlert({ DB: db } as unknown as Env, { email: EMAIL, sub: "o" } as never, { title: "Errors", parentSessionId: "parent" } as never, { inject: async () => {} }), mode: () => "coordinate" },
      "route, with a policy": { make: post({ policy: { mode: "work" } }), mode: () => "work" },
    };
    for (const [name, { make, mode }] of Object.entries(makers)) {
      for (const parent of ["full", "coordinate"] as const) {
        for (const nth of [0, 1, 2, 3, 4]) {
          const db = await seed();
          if (parent !== "full") await writeChatPolicy(db, EMAIL, "parent", { mode: parent });
          await Promise.resolve(make(failingRead(db, nth))).catch(() => undefined);
          const made = await newChats(db);
          if (nth === 0) assert.equal(made.length, 1, `${name} works when every read does`);
          for (const id of made) assert.equal((await readChatPolicy(db, EMAIL, id)).mode, mode(parent), `${name}, ${parent} parent, read ${nth} failed`);
          assert.equal((await readChatPolicy(db, EMAIL, "parent")).mode, parent);
        }
      }
    }
  });
});
