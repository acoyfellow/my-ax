import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { PiTranscript } from "../../src/ui/pi-transcript";

// Tear #9: Client chat stream (PiTranscript) — snapshot, deltas, thinking, tool calls, run_end, abort.
type Act =
  | { op: "user_msg"; text: string }
  | { op: "thinking_delta"; delta: string }
  | { op: "text_delta"; delta: string }
  | { op: "tool_start"; id: string }
  | { op: "tool_end"; id: string }
  | { op: "run_end" }
  | { op: "abort" };

interface Snap {
  busy: boolean;
  compacting: boolean;
  messageCount: number;
  assistantText: string;
}

class ChatStreamHost {
  transcript = new PiTranscript();
  nextId = 1;

  apply(a: Act) {
    if (a.op === "user_msg") {
      const id = this.nextId++;
      this.transcript.applyEvents([
        {
          type: "message_end",
          entryId: id,
          message: { role: "user", content: [{ type: "text", text: a.text }], timestamp: Date.now() },
        },
      ]);
    } else if (a.op === "thinking_delta") {
      this.transcript.applyEvents([
        { type: "agent_start" },
        {
          type: "message_update",
          assistantMessageEvent: { type: "thinking_delta", delta: a.delta },
        },
      ]);
    } else if (a.op === "text_delta") {
      this.transcript.applyEvents([
        { type: "agent_start" },
        {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: a.delta },
        },
      ]);
    } else if (a.op === "tool_start") {
      this.transcript.applyEvents([
        { type: "tool_execution_start", toolCallId: a.id, toolName: "exec", args: { command: "ls" } },
      ]);
    } else if (a.op === "tool_end") {
      this.transcript.applyEvents([
        { type: "tool_execution_end", toolCallId: a.id, toolName: "exec", result: "ok", isError: false },
      ]);
    } else if (a.op === "run_end") {
      this.transcript.applyEvents([{ type: "run_end" }]);
    } else if (a.op === "abort") {
      this.transcript.markAborted();
    }
    return { busy: this.transcript.busy, compacting: this.transcript.compacting };
  }

  observe(): Snap {
    const msgs = this.transcript.messages();
    const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
    return {
      busy: this.transcript.busy,
      compacting: this.transcript.compacting,
      messageCount: msgs.length,
      assistantText: lastAssistant?.content ?? "",
    };
  }
}

const stream = host<ChatStreamHost, Act, { busy: boolean; compacting: boolean }, Snap>({
  open: () => new ChatStreamHost(),
  act: (app, a) => app.apply(a),
  observe: (app) => app.observe(),
});

export default test<Act, { step: number }, { stream: typeof stream }>({
  id: "chat-stream-transcript",
  maxSteps: 18,
  hosts: { stream },
  state: () => ({ step: 0 }),
  choices(w): Choice<Act>[] {
    const tcId = `tc_${w.state.step % 3}`;
    return [
      choice({ op: "user_msg", text: `hi ${w.state.step}` }, 2),
      choice({ op: "thinking_delta", delta: "hmm " }, 2),
      choice({ op: "text_delta", delta: "hello " }, 2),
      choice({ op: "tool_start", id: tcId }),
      choice({ op: "tool_end", id: tcId }),
      choice({ op: "run_end" }, 2),
      choice({ op: "abort" }),
    ];
  },
  act(w, a) {
    w.state.step += 1;
    w.hosts.stream.send(a);
  },
  reply(_w, sent, rawReply) {
    const reply = rawReply as { busy: boolean; compacting: boolean };
    if (sent.action.op === "run_end") {
      expect(reply.busy, "run_end-always-clears-busy").toEqual(false);
      expect(reply.compacting, "run_end-always-clears-compacting").toEqual(false);
    }
    if (sent.action.op === "abort") {
      expect(reply.busy, "abort-always-clears-busy").toEqual(false);
    }
  },
  check(w) {
    const snap = w.snapshots.stream;
    assert(snap.messageCount >= 0, "valid-message-count", "negative message count");
  },
});
