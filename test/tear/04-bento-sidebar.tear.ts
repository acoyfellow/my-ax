import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { planKeyboardStep, planReorder, splitPinned } from "../../src/ui/pinned-reorder";
import { nextPinSize, parsePinSize, PIN_SIZES, type PinSize } from "../../src/session-pin-size";

// Tear #4: Sidebar bento drag-resize & pinned tile reorder model.
interface Tile {
  id: string;
  pinned: number;
  pin_rank: string | null;
  pin_size: PinSize;
}

type Act =
  | { op: "reorder"; fromIdx: number; toIdx: number }
  | { op: "kbd"; id: string; dir: "up" | "down" }
  | { op: "resize"; id: string }
  | { op: "toggle_pin"; id: string };

interface Snap {
  tiles: Tile[];
  pinnedIds: string[];
  unpinnedIds: string[];
}

class SidebarApp {
  tiles: Tile[] = ["a", "b", "c", "d"].map((id, i) => ({
    id,
    pinned: i < 3 ? 1 : 0,
    pin_rank: i < 3 ? String(i + 1) : null,
    pin_size: "small" as PinSize,
  }));

  apply(a: Act) {
    const { pinned } = splitPinned(this.tiles);
    const pinnedIds = pinned.map((t) => t.id);
    if (a.op === "reorder" && pinned.length >= 2) {
      const from = pinned[a.fromIdx % pinned.length];
      const toIndex = a.toIdx % pinned.length;
      const plan = planReorder(pinnedIds, from.id, toIndex);
      if (plan) {
        const order = new Map(plan.order.map((id, idx) => [id, String(idx + 1)]));
        for (const t of this.tiles) {
          if (order.has(t.id)) t.pin_rank = order.get(t.id)!;
        }
      }
      return { ok: true };
    }
    if (a.op === "kbd") {
      const plan = planKeyboardStep(pinnedIds, a.id, a.dir);
      if (plan) {
        const order = new Map(plan.order.map((id, idx) => [id, String(idx + 1)]));
        for (const t of this.tiles) {
          if (order.has(t.id)) t.pin_rank = order.get(t.id)!;
        }
      }
      return { ok: true };
    }
    if (a.op === "resize") {
      const t = this.tiles.find((x) => x.id === a.id);
      if (t) t.pin_size = nextPinSize(t.pin_size);
      return { ok: true };
    }
    if (a.op === "toggle_pin") {
      const t = this.tiles.find((x) => x.id === a.id);
      if (t) {
        t.pinned = t.pinned === 1 ? 0 : 1;
        t.pin_rank = t.pinned === 1 ? String(pinned.length + 1) : null;
      }
      return { ok: true };
    }
    return { ok: true };
  }

  snapshot(): Snap {
    const { pinned, unpinned } = splitPinned(this.tiles);
    return {
      tiles: this.tiles.map((t) => ({ ...t })),
      pinnedIds: pinned.map((t) => t.id),
      unpinnedIds: unpinned.map((t) => t.id),
    };
  }
}

const sidebar = host<SidebarApp, Act, { ok: boolean }, Snap>({
  open: () => new SidebarApp(),
  act: (app, a) => app.apply(a),
  observe: (app) => app.snapshot(),
});

export default test<Act, { expectedIds: string[] }, { sidebar: typeof sidebar }>({
  id: "bento-sidebar",
  maxSteps: 16,
  hosts: { sidebar },
  state: () => ({ expectedIds: ["a", "b", "c", "d"] }),
  choices(): Choice<Act>[] {
    return [
      choice({ op: "reorder", fromIdx: 0, toIdx: 2 }, 2),
      choice({ op: "reorder", fromIdx: 2, toIdx: 0 }, 2),
      choice({ op: "kbd", id: "a", dir: "down" }),
      choice({ op: "kbd", id: "b", dir: "up" }),
      choice({ op: "resize", id: "a" }),
      choice({ op: "resize", id: "c" }),
      choice({ op: "toggle_pin", id: "d" }),
      choice({ op: "toggle_pin", id: "b" }),
    ];
  },
  act(w, a) {
    w.hosts.sidebar.send(a);
  },
  check(w) {
    const snap = w.snapshots.sidebar;
    const combined = [...snap.pinnedIds, ...snap.unpinnedIds].sort();
    expect(combined, "conservation-of-tiles").toEqual([...w.state.expectedIds]);
    assert(
      new Set(combined).size === combined.length,
      "no-duplicate-tiles",
      "tile duplicated across pinned/unpinned",
    );
    for (const t of snap.tiles) {
      assert(
        parsePinSize(t.pin_size) !== null && (PIN_SIZES as readonly string[]).includes(t.pin_size),
        "valid-pin-size",
        `invalid pin_size: ${t.pin_size}`,
      );
    }
  },
});
