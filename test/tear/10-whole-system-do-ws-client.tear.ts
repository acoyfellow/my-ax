import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { PiTranscript, type PiEntry, type PiSnapshot } from "../../src/ui/pi-transcript";

// Tear #10: Whole-system DO <-> lossy WebSocket <-> PiTranscript client convergence.
type Act =
  | { op: "server_commit_turn"; text: string }
  | { op: "ws_drop_next" }
  | { op: "ws_reconnect_snapshot" }
  | { op: "client_abort" };

interface Snap {
  serverEntries: number;
  clientMessages: number;
  clientBusy: boolean;
  connected: boolean;
}

class WholeSystemDoWsClient {
  serverEntries: PiEntry[] = [];
  serverBusy = false;
  nextEntryId = 1;
  connected = true;
  dropNext = false;
  client = new PiTranscript();

  snapshotFromServer(): PiSnapshot {
    return {
      busy: this.serverBusy,
      model: "claude-sonnet-4-6",
      entries: this.serverEntries.map((e) => ({ ...e })),
      partial: null,
      tools: [],
      queued: 0,
      compacting: false,
      olderCount: 0,
    };
  }

  async apply(a: Act) {
    await Promise.resolve();
    if (a.op === "ws_drop_next") {
      this.dropNext = true;
      this.connected = false;
      return { synced: false };
    }
    if (a.op === "server_commit_turn") {
      const uid = this.nextEntryId++;
      const aid = this.nextEntryId++;
      const userEntry: PiEntry = {
        id: uid,
        kind: "pi.user",
        model: [{ role: "user", content: [{ type: "text", text: a.text }], timestamp: Date.now() }],
      };
      const asstEntry: PiEntry = {
        id: aid,
        kind: "pi.assistant",
        model: [{ role: "assistant", content: [{ type: "text", text: `reply:${a.text}` }], timestamp: Date.now() }],
      };
      this.serverEntries.push(userEntry, asstEntry);
      this.serverBusy = false;
      if (this.connected && !this.dropNext) {
        this.client.applySnapshot(this.snapshotFromServer());
        return { synced: true };
      }
      this.dropNext = false;
      return { synced: false };
    }
    if (a.op === "ws_reconnect_snapshot") {
      this.connected = true;
      this.dropNext = false;
      this.client.applySnapshot(this.snapshotFromServer());
      return { synced: true };
    }
    if (a.op === "client_abort") {
      this.serverBusy = false;
      this.client.markAborted();
      return { synced: false };
    }
    return { synced: false };
  }

  observe(): Snap {
    return {
      serverEntries: this.serverEntries.length,
      clientMessages: this.client.messages().length,
      clientBusy: this.client.busy,
      connected: this.connected,
    };
  }
}

const sys = host<WholeSystemDoWsClient, Act, { synced: boolean }, Snap>({
  open: () => new WholeSystemDoWsClient(),
  act: (app, a) => app.apply(a),
  observe: (app) => app.observe(),
});

export default test<Act, { seq: number }, { sys: typeof sys }>({
  id: "whole-system-do-ws-client",
  maxSteps: 16,
  concurrency: 2,
  hosts: { sys },
  state: () => ({ seq: 1 }),
  choices(w): Choice<Act>[] {
    return [
      choice({ op: "server_commit_turn", text: `turn_${w.state.seq}` }, 3),
      choice({ op: "ws_drop_next" }, 2),
      choice({ op: "ws_reconnect_snapshot" }, 3),
      choice({ op: "client_abort" }, 1),
    ];
  },
  act(w, a) {
    if (a.op === "server_commit_turn") w.state.seq += 1;
    w.hosts.sys.send(a);
  },
  reply(w, sent, _reply) {
    if (sent.action.op === "ws_reconnect_snapshot") {
      const snap = w.snapshots.sys;
      if (snap) {
        expect(snap.clientBusy, "reconnect-snapshot-clears-stale-busy").toEqual(false);
      }
    }
  },
  check(w) {
    const snap = w.snapshots.sys;
    if (snap.connected) {
      expect(snap.clientMessages, "connected-client-converges-to-server").toEqual(snap.serverEntries);
      assert(!snap.clientBusy, "idle-server-never-leaves-client-busy", "client stayed busy after sync");
    }
  },
});
