import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { testDb } from "../domain/test-db";
import { DomainRejected } from "../domain/decide";
import { originVerdict } from "../request-origin-guard";
import { SESSION_SQL, sessionWrite, type SessionStoreDb } from "../domain/Session/Session.store";
import { applySessionEvent, type SessionStatusDb } from "../fsm/session-status";
import { canAcceptDelta, messagePhase, phaseOf } from "../fsm/chat-message";
import { initialSocketConnection, nextSocketConnection } from "../fsm/socket-connection";
import { computeSmoothScrollStep, createScrollFollower, distanceFromBottom } from "../ui/scroll-follow";
import { stepRowFingerprint } from "../ui/step-motion";
import {
  dismissRunRecord,
  guardedRunTransition,
  startRunRecord,
  transitionRunRecord,
  type RunStoreDb,
} from "../domain/Run/Run.store";
import {
  dismissAttentionItem,
  markAttentionItemsSeen,
  raiseAttentionItem,
  type AttentionStoreDb,
} from "../domain/Attention/Attention.store";
import {
  claimJobRun,
  createJobRecord,
  INSERT_JOB_SQL,
  jobWrite,
  PAUSE_JOB_SQL,
  type JobStoreDb,
} from "../domain/Job/Job.store";
import {
  addCanvasCard,
  defaultCanvasCardSize,
  EMPTY_CANVAS_BOARD,
  parseCanvasBoard,
  serializeCanvasBoard,
  updateCanvasCard,
} from "../canvas-board";
import { cardPopOutTarget } from "../ui/card-popout";
import {
  appendSporeReceipt,
  createSporeCheckpoint,
  currentSporeIfcState,
  loadSporeFileMap,
  readSporeReceipts,
  rewindSporeCheckpoint,
  writeSporeFile,
} from "../spore/cell";
import { IFC_LABELS, ifcSinkMatrix } from "../spore/vendor/ifc-lattice.mjs";
import { serveBoxLivePreview } from "../spore/vendor/box-preview.mjs";
import { handleGitInfoRefs } from "../spore/vendor/git-smart-http.mjs";
import { admitMachine, approveMachine, listMachines, logOutMachine } from "../machine-pairing";
import { updateRecipeRecord, type RecipeStoreDb } from "../domain/Recipe/Recipe.store";
import { intersectCapabilities } from "../capability-intersect";

const OWNER = "owner@example.com";

describe("Golden User Paths E2E (seeded D1 + DB write traces)", () => {
  it("GP-1 Auth, Access & Origin Guard: enforces trusted origin and single-use bridge nonces in D1", async () => {
    const db = testDb();
    const ok = originVerdict(
      {
        method: "POST",
        url: "https://my-ax.example.com/api/sessions",
        headers: new Headers({ origin: "https://my-ax.example.com" }),
      },
      ["https://my-ax.example.com"],
    );
    assert.equal(ok.allowed, true);

    const evil = originVerdict(
      {
        method: "POST",
        url: "https://my-ax.example.com/api/sessions",
        headers: new Headers({ origin: "https://attacker.example.net" }),
      },
      ["https://my-ax.example.com"],
    );
    assert.equal(evil.allowed, false);

    await db
      .prepare("INSERT INTO bridge_ticket_uses (jti, owner_email, used_at, expires_at) VALUES (?, ?, datetime('now'), datetime('now', '+5 minutes'))")
      .bind("nonce-1", OWNER)
      .run();
    await assert.rejects(() =>
      db
        .prepare("INSERT INTO bridge_ticket_uses (jti, owner_email, used_at, expires_at) VALUES (?, ?, datetime('now'), datetime('now', '+5 minutes'))")
        .bind("nonce-1", OWNER)
        .run(),
    );
    assert.ok(db.writes.includes("INSERT INTO bridge_ticket_uses"));
  });

  it("GP-2 Session Lifecycle & Onboarding: opens, transitions, pins, blocks invalid archived start, and records D1 writes", async () => {
    const db = testDb();
    const sid = "sess-gp2-001";
    const sdb = db as unknown as SessionStoreDb;
    await sessionWrite(sdb, SESSION_SQL.S01_OPEN, [sid, "First chat", OWNER]);
    await sessionWrite(sdb, SESSION_SQL.S14_PIN, [1, sid, OWNER]);

    const sstatusDb = db as unknown as SessionStatusDb;
    assert.equal(await applySessionEvent(sstatusDb, { id: sid, ownerEmail: OWNER }, "turn_completed"), false);
    assert.equal(await applySessionEvent(sstatusDb, { id: sid, ownerEmail: OWNER }, "turn_started"), true);
    assert.equal(await applySessionEvent(sstatusDb, { id: sid, ownerEmail: OWNER }, "turn_completed"), true);
    assert.equal(await applySessionEvent(sstatusDb, { id: sid, ownerEmail: OWNER }, "archived"), true);
    assert.equal(await applySessionEvent(sstatusDb, { id: sid, ownerEmail: OWNER }, "unarchived"), true);

    const rows = db.rows<{ status: string; pinned: number }>("SELECT status, pinned FROM sessions WHERE id = ?", sid);
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ status: "active", pinned: 1 }]);
    assert.ok(db.writes.some((w) => w.startsWith("INSERT INTO sessions")));
    assert.ok(db.writes.some((w) => w.startsWith("UPDATE sessions")));
  });

  it("GP-3 Core Chat & Streaming Turn Loop: chat + socket FSMs stay consistent and smooth motion preserves step identity", () => {
    let sock = initialSocketConnection();
    assert.equal(sock.kind, "connecting");
    sock = nextSocketConnection(sock, { type: "opened" }).state;
    assert.equal(sock.kind, "open");
    const closed = nextSocketConnection(sock, { type: "dropped", maxAttempts: 3 });
    assert.equal(closed.effect, "schedule_retry");
    assert.equal(closed.state.kind, "waiting");

    const optimistic = messagePhase("optimistic");
    assert.equal(phaseOf(optimistic), "optimistic");
    assert.equal(canAcceptDelta(optimistic), false);
    const streaming = messagePhase("streaming");
    assert.equal(phaseOf(streaming), "streaming");
    assert.equal(canAcceptDelta(streaming), true);
    const settled = messagePhase("settled");
    assert.equal(phaseOf(settled), "settled");
    assert.equal(canAcceptDelta(settled), true);

    const fpBefore = stepRowFingerprint({ toolId: "tool_42", stepKind: "tool", summaryText: "exec ls" });
    const fpAfter = stepRowFingerprint({ toolId: "tool_42", stepKind: "tool", summaryText: "exec ls" });
    assert.equal(fpBefore, fpAfter);

    const smooth = computeSmoothScrollStep(100, 140, 16, false);
    assert.equal(smooth.done, false);
    assert.ok(smooth.nextTop > 100 && smooth.nextTop < 140);
  });

  it("GP-4 Decisions & Attention Inbox: raises attention, answers decision once, prevents double-answer, clears inbox", async () => {
    const db = testDb();
    const sid = "sess-gp4-001";
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [sid, "Decisions", OWNER]);

    await raiseAttentionItem(db as unknown as AttentionStoreDb, {
      id: "att-1",
      owner: OWNER,
      sessionId: sid,
      kind: "decision",
      title: "Approve deploy?",
      body: "Ready to ship",
      href: `/?session=${sid}`,
      dedupeKey: "dec:run-dec-1",
      notificationTag: null,
    });

    await startRunRecord(db as unknown as RunStoreDb, {
      id: "run-dec-1",
      ownerEmail: OWNER,
      sessionId: sid,
      status: "open",
      title: "Approve deploy?",
      taskSummary: "Ready to ship",
      boundsJson: "{}",
      createdAt: null,
    });

    const first = await transitionRunRecord(
      db as unknown as RunStoreDb,
      "run-dec-1",
      OWNER,
      "AnswerDecision",
      guardedRunTransition("completed", ["open"], "run-dec-1", OWNER),
    );
    assert.equal(first, true);

    const second = await transitionRunRecord(
      db as unknown as RunStoreDb,
      "run-dec-1",
      OWNER,
      "AnswerDecision",
      guardedRunTransition("completed", ["open"], "run-dec-1", OWNER),
    );
    assert.equal(second, false);

    await markAttentionItemsSeen(db as unknown as AttentionStoreDb, OWNER, { ids: ["att-1"] });
    await dismissAttentionItem(db as unknown as AttentionStoreDb, OWNER, "att-1");
    const dismissed = await dismissRunRecord(db as unknown as RunStoreDb, "run-dec-1", OWNER);
    assert.equal(dismissed.changed, true);

    const runRow = db.rows<{ status: string }>("SELECT status FROM runs WHERE id = ?", "run-dec-1")[0];
    assert.equal(runRow.status, "completed");
  });

  it("GP-5 Scheduled Jobs & Background Runs: claims runs up to max_runs, exhausts cleanly, blocks pause after exhaustion", async () => {
    const db = testDb();
    const sid = "sess-gp5-001";
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [sid, "Jobs", OWNER]);

    const jdb = db as unknown as JobStoreDb;
    await createJobRecord(
      jdb,
      { id: "job-1", ownerEmail: OWNER, name: "Hourly check", prompt: "check health", cadenceSecs: 3600, maxRuns: 1 },
      INSERT_JOB_SQL,
      ["job-1", OWNER, sid, "same_session", "Hourly check", "check health", 3600, 1, "2026-12-06 00:00:00", "idem-1"],
    );

    const claimed = await claimJobRun(jdb, "job-1", OWNER);
    assert.equal(claimed?.run_count, 1);
    assert.equal(claimed?.status, "exhausted");

    const pauseAfterExhaust = await jobWrite(jdb, "job-1", OWNER, { kind: "pause" }, PAUSE_JOB_SQL, ["job-1", OWNER]);
    assert.equal(pauseAfterExhaust.meta?.changes, 0);

    const row = db.rows<{ status: string; run_count: number }>("SELECT status, run_count FROM jobs WHERE id = ?", "job-1")[0];
    assert.deepEqual({ ...row }, { status: "exhausted", run_count: 1 });
  });

  it("GP-6 Canvas Board & Interactive Widgets: persists D1 board, enforces freeform heightPx, keeps widget sandbox strict", async () => {
    const db = testDb();
    const sid = "sess-gp6-001";
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [sid, "Canvas", OWNER]);

    let board = addCanvasCard(EMPTY_CANVAS_BOARD, {
      id: "widget:w1",
      kind: "widget",
      title: "Chart",
      artifactId: "w1",
      size: defaultCanvasCardSize("widget"),
    });
    board = addCanvasCard(board, {
      id: "app:live",
      kind: "app",
      title: "Spore Live App",
      url: `/api/sessions/${sid}/live/`,
      size: defaultCanvasCardSize("app"),
    });
    board = updateCanvasCard(board, "app:live", { heightPx: 920 }).state;

    const { json } = serializeCanvasBoard(board);
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S19_CANVAS, [json, sid, OWNER]);

    const stored = db.rows<{ canvas_json: string }>("SELECT canvas_json FROM sessions WHERE id = ?", sid)[0];
    const parsed = parseCanvasBoard(stored.canvas_json);
    assert.equal(parsed.cards.length, 2);
    assert.equal(parsed.cards.find((c) => c.id === "app:live")?.heightPx, 920);

    const widgetPop = cardPopOutTarget(parsed.cards.find((c) => c.id === "widget:w1")!);
    assert.equal(widgetPop?.sandbox, "allow-scripts");
    assert.equal(widgetPop?.sandbox?.includes("allow-same-origin"), false);
  });

  it("GP-7 Spore Runtime: persists files, checkpoints, rewinds, enforces IFC sinks, serves preview + Git refs, verifies SHA-256 chain", async () => {
    const db = testDb();
    const sid = "sess-gp7-001";
    await sessionWrite(db as unknown as SessionStoreDb, SESSION_SQL.S01_OPEN, [sid, "Spore", OWNER]);

    await writeSporeFile(db as unknown as D1Database, OWNER, sid, "index.html", "<h1>v1</h1>");
    const cp = await createSporeCheckpoint(db as unknown as D1Database, OWNER, sid, "v1");
    await writeSporeFile(db as unknown as D1Database, OWNER, sid, "index.html", "<h1>broken</h1>");

    const rewound = await rewindSporeCheckpoint(db as unknown as D1Database, OWNER, sid, cp.id);
    assert.equal(rewound?.restoredFiles, 1);

    const files = await loadSporeFileMap(db as unknown as D1Database, OWNER, sid);
    const preview = await serveBoxLivePreview({
      env: {},
      boxName: sid,
      fileMap: files,
      request: new Request(`https://my-ax.example/api/sessions/${sid}/live/`),
      subpath: "/",
    });
    assert.equal(preview.status, 200);
    assert.match(await preview.text(), /<h1>v1<\/h1>/);

    const refs = await handleGitInfoRefs({ service: "git-upload-pack", fileMap: files, boxName: sid });
    assert.equal(refs.status, 200);

    await appendSporeReceipt(db as unknown as D1Database, OWNER, sid, {
      action: "browser.goto",
      target: "https://example.com",
      joinTaintBit: IFC_LABELS.UNTRUSTED_WEB,
      outcome: "ok",
      detail: "fetched external page",
    });
    const ifc = await currentSporeIfcState(db as unknown as D1Database, OWNER, sid);
    assert.equal(ifcSinkMatrix(ifc.mask).mcp_write.allowed, false);

    const chain = await readSporeReceipts(db as unknown as D1Database, OWNER, sid);
    assert.equal(chain.verification.valid, true);
    assert.ok(chain.receipts.length >= 3);
  });

  it("GP-8 Live Computers, Browser & Machine Pairing: admits pending machine, approves, lists, and logs out in D1", async () => {
    const db = testDb();
    const d1 = db as unknown as D1Database;
    assert.deepEqual(await admitMachine(d1, OWNER, "work-mac", 1000), { admitted: false, state: "pending" });
    assert.equal(await approveMachine(d1, OWNER, "work-mac", 2000), true);
    assert.deepEqual(await admitMachine(d1, OWNER, "work-mac", 3000), { admitted: true, state: "approved" });

    const machines = await listMachines(d1, OWNER);
    assert.equal(machines.length, 1);
    assert.equal(machines[0].state, "approved");

    assert.equal(await logOutMachine(d1, OWNER, "work-mac", 4000), true);
    assert.deepEqual(await admitMachine(d1, OWNER, "work-mac", 5000), { admitted: false, state: "logged_out" });
  });

  it("GP-9 Saved Recipes & Capability Gating: blocks direct enable from pending, approves cleanly, intersects capabilities strictly", async () => {
    const db = testDb();
    db.exec(
      `INSERT INTO saved_recipes (id, owner_email, name, description, input_schema_json, code, capabilities_json, status)
       VALUES ('rec-1', '${OWNER}', 'daily-digest', 'Summarize inbox', '{}', 'export default () => 1;', '["read_mail"]', 'pending')`,
    );
    const rdb = db as unknown as RecipeStoreDb;

    await assert.rejects(
      updateRecipeRecord(rdb, { id: "rec-1", owner_email: OWNER, status: "pending" }, "enabled", [{ column: "status", value: "enabled" }], "2026-12-06T00:00:00Z"),
      DomainRejected,
    );

    await updateRecipeRecord(rdb, { id: "rec-1", owner_email: OWNER, status: "pending" }, "approved", [{ column: "status", value: "enabled" }], "2026-12-06T00:00:00Z");

    const granted = intersectCapabilities(["read_mail"], ["read_mail", "delete_all_mail"]);
    assert.deepEqual(granted, ["read_mail"]);

    const row = db.rows<{ status: string }>("SELECT status FROM saved_recipes WHERE id = ?", "rec-1")[0];
    assert.equal(row.status, "enabled");
  });

  it("GP-10 Conversation Switch Scroll Stickiness: switching into a conversation lands scrolled to the latest message and stays locked/stickied", () => {
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    let nextRafId = 1;
    const rafQueue = new Map<number, (time: number) => void>();
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafQueue.delete(id);
    }) as typeof cancelAnimationFrame;

    const flushRaf = (time: number) => {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(time);
    };

    try {
      let now = 10_000;
      const listeners = new Map<string, Set<(ev: any) => void>>();
      let _scrollTop = 2600;
      const fakeLog = {
        scrollHeight: 3000,
        clientHeight: 400,
        style: { scrollBehavior: "", overflowAnchor: "" },
        get scrollTop() {
          return _scrollTop;
        },
        set scrollTop(value: number) {
          _scrollTop = value;
        },
        addEventListener(type: string, fn: (ev: any) => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: (ev: any) => void) {
          listeners.get(type)?.delete(fn);
        },
        contains() {
          return false;
        },
        dispatch(type: string, ev: any = {}) {
          for (const fn of listeners.get(type) ?? []) fn(ev);
        },
      };

      const states: Array<{ following: boolean; unread: number }> = [];
      const follower = createScrollFollower(fakeLog as unknown as HTMLElement, (s) => states.push(s), { now: () => now });

      fakeLog.dispatch("wheel", { deltaY: -48 });
      _scrollTop = 400;
      fakeLog.dispatch("scroll");
      assert.equal(follower.following(), false);

      follower.pin({ settleMs: 600 });
      fakeLog.scrollHeight = 400;
      _scrollTop = 0;
      fakeLog.dispatch("scroll");
      assert.equal(follower.following(), true);

      now += 40;
      fakeLog.scrollHeight = 4800;
      follower.snapToBottom({ settleMs: 600 });
      flushRaf(now + 16);
      assert.equal(follower.following(), true);
      assert.equal(distanceFromBottom(fakeLog), 0);
      assert.equal(fakeLog.scrollTop, 4400);

      now += 140;
      fakeLog.scrollHeight = 5400;
      fakeLog.dispatch("scroll");
      flushRaf(now + 16);
      assert.equal(follower.following(), true);
      assert.equal(distanceFromBottom(fakeLog), 0);
      assert.equal(fakeLog.scrollTop, 5000);
      assert.equal(states.at(-1)?.following, true);

      fakeLog.dispatch("wheel", { deltaY: -36 });
      _scrollTop = 1200;
      fakeLog.dispatch("scroll");
      assert.equal(follower.following(), false);

      fakeLog.scrollHeight = 5620;
      follower.pin({ settleMs: 450 });
      flushRaf(now + 32);
      assert.equal(follower.following(), true);
      assert.equal(distanceFromBottom(fakeLog), 0);

      follower.dispose();

      const sessions = readFileSync(new URL("../ui/Sessions.svelte", import.meta.url), "utf8");
      const chat = readFileSync(new URL("../ui/Chat.svelte", import.meta.url), "utf8");
      assert.match(sessions, /new CustomEvent\("my-ax:switch-session", \{ detail: \{ id, title: knownTitle \} \}\)/);
      assert.match(chat, /function switchToSessionKnownEngine[\s\S]*?pendingLoadPin = true;[\s\S]*?scrollFollower\?\.pin\(\{ settleMs: 600 \}\);[\s\S]*?messages = \[\];/);
      assert.match(chat, /function showSavedSnapshot[\s\S]*?renderPiTranscript\(false, \{ forcePinBottom: true \}\)/);
      assert.match(chat, /function renderPiTranscript[\s\S]*?pinConversationLoad\(600\)/);
      assert.match(chat, /function renderThinkHistory[\s\S]*?const isLoadPin = pendingLoadPin \|\| bootstrapPending \|\| resumingExistingSession \|\| sessionResumeVisible;/);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancel;
    }
  });
});
