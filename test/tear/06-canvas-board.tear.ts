import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  addCanvasCard,
  closeAllCanvasCards,
  defaultCanvasCardSize,
  EMPTY_CANVAS_BOARD,
  MAX_CANVAS_CARDS,
  parseCanvasBoard,
  removeCanvasCard,
  reorderCanvasCards,
  serializeCanvasBoard,
  updateCanvasCard,
  type CanvasBoardState,
  type CanvasCardKind,
} from "../../src/canvas-board";

// Tear #6: Per-conversation canvas_board multi-writer state convergence.
type Act =
  | { op: "add"; id: string; kind: CanvasCardKind; title: string }
  | { op: "update"; id: string; title: string; collapsed: boolean }
  | { op: "reorder"; reverse: boolean }
  | { op: "remove"; id: string }
  | { op: "close_all" };

interface Snap {
  board: CanvasBoardState;
  roundTripCount: number;
}

class CanvasBoardHost {
  state: CanvasBoardState = EMPTY_CANVAS_BOARD;

  async apply(a: Act) {
    await Promise.resolve();
    if (a.op === "add") {
      this.state = addCanvasCard(this.state, {
        id: a.id,
        kind: a.kind,
        title: a.title,
        size: defaultCanvasCardSize(a.kind),
        collapsed: false,
      });
    } else if (a.op === "update") {
      this.state = updateCanvasCard(this.state, a.id, { title: a.title, collapsed: a.collapsed }).state;
    } else if (a.op === "reorder") {
      const ids = this.state.cards.map((c) => c.id);
      this.state = reorderCanvasCards(this.state, a.reverse ? [...ids].reverse() : ids);
    } else if (a.op === "remove") {
      this.state = removeCanvasCard(this.state, a.id).state;
    } else if (a.op === "close_all") {
      this.state = closeAllCanvasCards();
    }
    return { count: this.state.cards.length };
  }

  observe(): Snap {
    const { json } = serializeCanvasBoard(this.state);
    const parsed = parseCanvasBoard(json);
    return { board: this.state, roundTripCount: parsed.cards.length };
  }
}

const board = host<CanvasBoardHost, Act, { count: number }, Snap>({
  open: () => new CanvasBoardHost(),
  act: (app, a) => app.apply(a),
  observe: (app) => app.observe(),
});

export default test<Act, { seq: number }, { board: typeof board }>({
  id: "canvas-board",
  maxSteps: 16,
  concurrency: 2,
  hosts: { board },
  state: () => ({ seq: 1 }),
  choices(w): Choice<Act>[] {
    const id = `c${(w.state.seq % 4) + 1}`;
    return [
      choice({ op: "add", id, kind: "terminal", title: `Term ${id}` }, 2),
      choice({ op: "add", id, kind: "widget", title: `Widget ${id}` }, 2),
      choice({ op: "update", id: "c1", title: `Updated ${w.state.seq}`, collapsed: w.state.seq % 2 === 0 }),
      choice({ op: "reorder", reverse: true }),
      choice({ op: "remove", id: "c2" }),
      choice({ op: "close_all" }),
    ];
  },
  act(w, a) {
    w.state.seq += 1;
    w.hosts.board.send(a);
  },
  check(w) {
    const snap = w.snapshots.board;
    const ids = snap.board.cards.map((c) => c.id);
    assert(new Set(ids).size === ids.length, "unique-card-ids", `duplicate card IDs: ${ids.join(",")}`);
    assert(ids.length <= MAX_CANVAS_CARDS, "bounded-cards", `exceeded MAX_CANVAS_CARDS: ${ids.length}`);
    expect(snap.roundTripCount, "serialize-parse-roundtrip").toEqual(ids.length);
  },
});
