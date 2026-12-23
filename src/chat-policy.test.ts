import { describe, it } from "node:test";
import assert from "node:assert/strict";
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
  summarizeChildTurn,
  validateChatPolicyPatch,
  writeChatPolicy,
} from "./chat-policy";
import type { Env } from "./types";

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
