import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addCanvasCard,
  addCanvasCardWithMeta,
  CANVAS_EARLIER_AGE_MS,
  closeAllCanvasCards,
  defaultCanvasCardSize,
  effectiveCanvasCardStatus,
  EMPTY_CANVAS_BOARD,
  groupAndSortCanvasCards,
  MAX_CANVAS_CARDS,
  nextTerminalCardId,
  parseCanvasBoard,
  removeCanvasCard,
  reorderCanvasCards,
  sanitizeCanvasCard,
  serializeCanvasBoard,
  updateCanvasCard,
} from "./canvas-board";
import { SESSION_SQL } from "./domain/Session/Session.store";

describe("canvas-board", () => {
  it("starts empty and only holds cards explicitly placed on the board", () => {
    assert.deepEqual(parseCanvasBoard(null), EMPTY_CANVAS_BOARD);
    assert.deepEqual(parseCanvasBoard(""), EMPTY_CANVAS_BOARD);
    assert.deepEqual(parseCanvasBoard("not-json"), EMPTY_CANVAS_BOARD);
  });

  it("adds, updates, reorders, closes by id or title, and closes all", () => {
    let board = EMPTY_CANVAS_BOARD;
    const t1 = nextTerminalCardId(board.cards);
    board = addCanvasCard(board, {
      id: t1.id,
      kind: "terminal",
      title: t1.title,
      size: defaultCanvasCardSize("terminal"),
    });
    board = addCanvasCard(board, {
      id: "computer:desk",
      kind: "computer",
      title: "desk",
      computerId: "desk",
      size: defaultCanvasCardSize("computer"),
    });
    board = addCanvasCard(board, {
      id: "widget:w1",
      kind: "widget",
      title: "Metrics",
      artifactId: "w1",
      size: defaultCanvasCardSize("widget"),
    });

    assert.deepEqual(
      board.cards.map((c) => c.id),
      ["terminal:1", "computer:desk", "widget:w1"],
    );

    const updated = updateCanvasCard(board, "Metrics", { size: "fullx5", collapsed: true, title: "Live Metrics" });
    assert.equal(updated.updated?.title, "Live Metrics");
    assert.deepEqual(updated.updated?.size, { cols: 8, rows: 5, full: true });
    assert.equal(updated.updated?.collapsed, true);
    board = updated.state;

    board = reorderCanvasCards(board, ["widget:w1", "terminal:1"]);
    assert.deepEqual(
      board.cards.map((c) => c.id),
      ["widget:w1", "terminal:1", "computer:desk"],
    );

    const { json } = serializeCanvasBoard(board);
    const roundtrip = parseCanvasBoard(json);
    assert.deepEqual(roundtrip.cards.map((c) => c.id), ["widget:w1", "terminal:1", "computer:desk"]);
    assert.equal(roundtrip.cards[0]?.collapsed, true);
    assert.equal(roundtrip.cards[0]?.size.full, true);

    const removedByTitle = removeCanvasCard(roundtrip, "desk");
    assert.equal(removedByTitle.removed?.id, "computer:desk");
    assert.deepEqual(removedByTitle.state.cards.map((c) => c.id), ["widget:w1", "terminal:1"]);

    const cleared = closeAllCanvasCards();
    assert.deepEqual(cleared.cards, []);
  });

  it("never silently drops the 25th card; evicts oldest archived/unpinned card instead", () => {
    let board = EMPTY_CANVAS_BOARD;
    for (let i = 0; i < MAX_CANVAS_CARDS; i++) {
      board = addCanvasCardWithMeta(
        board,
        {
          id: `widget:w${i}`,
          kind: "widget",
          title: `Widget ${i}`,
          artifactId: `w${i}`,
          size: defaultCanvasCardSize("widget"),
          updatedAt: new Date(Date.UTC(2026, 11, 1 + i)).toISOString(),
          ...(i === 0 ? { pinned: true } : {}),
          ...(i === 5 ? { archived: true } : {}),
        },
        new Date(Date.UTC(2026, 11, 1 + i)).toISOString(),
      ).state;
    }
    assert.equal(board.cards.length, MAX_CANVAS_CARDS);

    const added = addCanvasCardWithMeta(
      board,
      {
        id: "widget:brand-new",
        kind: "widget",
        title: "Brand New",
        artifactId: "brand-new",
        size: defaultCanvasCardSize("widget"),
      },
      "2026-12-28T14:00:00.000Z",
    );
    assert.equal(added.state.cards.length, MAX_CANVAS_CARDS);
    assert.ok(added.state.cards.some((c) => c.id === "widget:brand-new"), "newest card must be kept");
    assert.equal(added.evicted?.id, "widget:w5", "archived card should be evicted before active/pinned cards");
    assert.ok(added.state.cards.some((c) => c.id === "widget:w0"), "pinned card must survive eviction");
  });

  it("updates an existing panel matching the same artifactId or app URL instead of duplicating", () => {
    let board = addCanvasCardWithMeta(
      EMPTY_CANVAS_BOARD,
      {
        id: "app:old",
        kind: "app",
        title: "Old Title",
        url: "/p/outworld2/live/",
        archived: true,
        size: defaultCanvasCardSize("app"),
      },
      "2026-12-20T00:00:00.000Z",
    ).state;

    const refreshed = addCanvasCardWithMeta(
      board,
      {
        id: "papp:outworld2",
        kind: "app",
        title: "Outworld 2",
        url: "/p/outworld2/live/",
        size: defaultCanvasCardSize("app"),
      },
      "2026-12-28T14:00:00.000Z",
    );
    assert.equal(refreshed.replaced, true);
    assert.equal(refreshed.state.cards.length, 1);
    assert.equal(refreshed.card.title, "Outworld 2");
    assert.equal(refreshed.card.archived, undefined, "refreshing brings card back out of Earlier");
  });

  it("only allows status='checked' when real proof lines are attached", () => {
    const noProof = sanitizeCanvasCard({
      id: "app:a",
      kind: "app",
      title: "App",
      size: "2x4",
      status: "checked",
    });
    assert.equal(noProof?.status, undefined);
    assert.equal(effectiveCanvasCardStatus(noProof!), "plain");

    const withProof = sanitizeCanvasCard({
      id: "app:b",
      kind: "app",
      title: "App B",
      size: "2x4",
      status: "checked",
      proof: ["3 browsers watched, 0 drifted", "Replay matched"],
    });
    assert.equal(withProof?.status, "checked");
    assert.deepEqual(withProof?.proof, ["3 browsers watched, 0 drifted", "Replay matched"]);
    assert.equal(effectiveCanvasCardStatus(withProof!), "checked");
  });

  it("groups into Waiting for you, Now (pinned first), and Earlier (auto after 3 days or archived), and sorts by newest/kind/status", () => {
    const nowMs = Date.parse("2026-12-28T14:00:00.000Z");
    const recent = new Date(nowMs - 60 * 60 * 1000).toISOString();
    const older = new Date(nowMs - CANVAS_EARLIER_AGE_MS - 60 * 60 * 1000).toISOString();

    const cards = [
      sanitizeCanvasCard({ id: "w-old", kind: "widget", title: "Old Widget", size: "1x4", updatedAt: older })!,
      sanitizeCanvasCard({ id: "w-pin", kind: "widget", title: "Pinned Old", size: "1x4", updatedAt: older, pinned: true })!,
      sanitizeCanvasCard({ id: "a-wait", kind: "app", title: "Needs Answer", size: "2x4", updatedAt: older, status: "waiting", statusText: "Ship it?" })!,
      sanitizeCanvasCard({ id: "a-chk", kind: "app", title: "Checked App", size: "2x4", updatedAt: recent, status: "checked", proof: ["Tests pass"] })!,
      sanitizeCanvasCard({ id: "b-arch", kind: "browser", title: "Put Away", size: "2x4", updatedAt: recent, archived: true })!,
      sanitizeCanvasCard({ id: "m-done", kind: "app", title: "Done Mission", url: "/missions/msn_1/board", size: "2x4", updatedAt: recent })!,
    ];

    const byNewest = groupAndSortCanvasCards(cards, "newest", nowMs, undefined, { "m-done": "done" });
    assert.deepEqual(byNewest.waiting.map((c) => c.id), ["a-wait"]);
    assert.deepEqual(byNewest.now.map((c) => c.id), ["w-pin", "a-chk", "m-done"]);
    assert.deepEqual(byNewest.earlier.map((c) => c.id), ["b-arch", "w-old"]);

    const byStatus = groupAndSortCanvasCards(cards, "status", nowMs, undefined, { "m-done": "done" });
    assert.deepEqual(byStatus.now.map((c) => c.id), ["w-pin", "a-chk", "m-done"]);
    assert.equal(effectiveCanvasCardStatus(cards[5]!, "done"), "done");

    const byKind = groupAndSortCanvasCards(cards, "kind", nowMs);
    assert.deepEqual(byKind.earlier.map((c) => c.id), ["b-arch", "w-old"]);
  });

  it("canvas board SQL never bumps sessions.updated_at (preserves sidebar timestamps)", () => {
    assert.doesNotMatch(SESSION_SQL.S19_CANVAS.sql, /updated_at/i);
  });
});

describe("canvas item update layout retention", () => {
  it("retains outer shape and position when updating an existing card", () => {
    let board = EMPTY_CANVAS_BOARD;
    board = addCanvasCardWithMeta(
      board,
      {
        id: "papp:demo",
        kind: "app",
        title: "Demo v1",
        url: "/p/demo/live/",
        size: { cols: 4, rows: 9, full: false },
        heightPx: 420,
        collapsed: true,
        pinned: true,
        updatedAt: "2026-12-29T10:00:00.000Z",
      },
      "2026-12-29T10:00:00.000Z",
    ).state;
    board = addCanvasCardWithMeta(
      board,
      {
        id: "widget:other",
        kind: "widget",
        title: "Other",
        artifactId: "other",
        size: defaultCanvasCardSize("widget"),
        updatedAt: "2026-12-29T11:00:00.000Z",
      },
      "2026-12-29T11:00:00.000Z",
    ).state;

    // Simulate personal_app(update) / re-pin with default size & newer timestamp
    const res = addCanvasCardWithMeta(
      board,
      {
        id: "papp:demo",
        kind: "app",
        title: "Demo v2",
        url: "/p/demo/live/",
        size: defaultCanvasCardSize("app"),
      },
      "2026-12-29T12:00:00.000Z",
    );

    assert.equal(res.replaced, true);
    assert.equal(res.state.cards[0]!.id, "papp:demo");
    assert.equal(res.state.cards[0]!.title, "Demo v2");
    assert.deepEqual(res.state.cards[0]!.size, { cols: 4, rows: 9, full: false });
    assert.equal(res.state.cards[0]!.heightPx, 420);
    assert.equal(res.state.cards[0]!.collapsed, true);
    assert.equal(res.state.cards[0]!.pinned, true);
    assert.equal(res.state.cards[0]!.updatedAt, "2026-12-29T10:00:00.000Z");
  });
});
