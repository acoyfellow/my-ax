import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import {
  agentStatusFor,
  idleStreamingTurnState,
  isComposerLocked,
  transition,
  type StreamingTurnEvent,
  type StreamingTurnState,
} from "../../src/ui/streaming-turn-fsm";

// Tear #8: Turn lifecycle FSM (submit, frame deltas, terminal settlement, cancel, session switch).
type Act =
  | { op: "submit"; reqId: string }
  | { op: "delta"; reqId: string }
  | { op: "done"; reqId: string }
  | { op: "cancel" }
  | { op: "switch_session" };

interface Snap {
  tag: StreamingTurnState["tag"];
  locked: boolean;
  status: string;
}

class TurnFsmApp {
  state: StreamingTurnState = idleStreamingTurnState;

  apply(a: Act) {
    let ev: StreamingTurnEvent;
    if (a.op === "submit") {
      ev = { type: "submit", requestId: a.reqId, clientMessageId: `msg_${a.reqId}` };
    } else if (a.op === "delta") {
      ev = {
        type: "frame",
        frame: { requestId: a.reqId, done: false, chunkType: "text-delta" },
      };
    } else if (a.op === "done") {
      ev = {
        type: "frame",
        frame: { requestId: a.reqId, done: true },
      };
    } else if (a.op === "cancel") {
      ev = { type: "reset" };
    } else {
      ev = { type: "session-switch" };
    }
    this.state = transition(this.state, ev);
    return { tag: this.state.tag, locked: isComposerLocked(this.state) };
  }

  observe(): Snap {
    return {
      tag: this.state.tag,
      locked: isComposerLocked(this.state),
      status: agentStatusFor(this.state),
    };
  }
}

const fsm = host<TurnFsmApp, Act, { tag: string; locked: boolean }, Snap>({
  open: () => new TurnFsmApp(),
  act: (app, a) => app.apply(a),
  observe: (app) => app.observe(),
});

export default test<Act, { seq: number; lastReq: string }, { fsm: typeof fsm }>({
  id: "pi-turn-fsm",
  maxSteps: 18,
  hosts: { fsm },
  state: () => ({ seq: 1, lastReq: "r1" }),
  choices(w): Choice<Act>[] {
    const nextReq = `r${w.state.seq}`;
    return [
      choice({ op: "submit", reqId: nextReq }, 2),
      choice({ op: "delta", reqId: w.state.lastReq }, 2),
      choice({ op: "delta", reqId: "stale_req" }),
      choice({ op: "done", reqId: w.state.lastReq }, 2),
      choice({ op: "cancel" }),
      choice({ op: "switch_session" }),
    ];
  },
  act(w, a) {
    if (a.op === "submit") {
      w.state.lastReq = a.reqId;
      w.state.seq += 1;
    }
    w.hosts.fsm.send(a);
  },
  reply(_w, sent, rawReply) {
    const reply = rawReply as { tag: string; locked: boolean };
    if (sent.action.op === "switch_session") {
      expect(reply.tag, "session-switch-always-unlocks-to-idle").toEqual("idle");
      expect(reply.locked, "session-switch-unlocks-composer").toEqual(false);
    }
    if (sent.action.op === "cancel") {
      expect(reply.locked, "cancel-unlocks-composer").toEqual(false);
    }
  },
  check(w) {
    const snap = w.snapshots.fsm;
    if (snap.tag === "idle" || snap.tag === "terminal" || snap.tag === "interrupted") {
      assert(!snap.locked, "non-active-never-locks-composer", `tag=${snap.tag} locked=${snap.locked}`);
    }
  },
});
