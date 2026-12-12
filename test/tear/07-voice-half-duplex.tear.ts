import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { SpokenRecord } from "../../src/voice-echo-gate";

// Tear #7: VoiceThinkAgent echo-gate & barge-in model.
type Act =
  | { op: "agent_speaks"; text: string }
  | { op: "tick_ms"; ms: number }
  | { op: "mic_hears_echo" }
  | { op: "mic_hears_user"; text: string };

interface Snap {
  echoDropped: number;
  userPassed: number;
  lastSpoken: string | null;
}

class VoiceEchoApp {
  now = 1000;
  record = new SpokenRecord(() => this.now);
  lastSpoken: string | null = null;
  echoDropped = 0;
  userPassed = 0;

  apply(a: Act) {
    if (a.op === "agent_speaks") {
      this.record.spoke(a.text);
      this.lastSpoken = a.text;
      return { kind: "spoke" };
    }
    if (a.op === "tick_ms") {
      this.now += a.ms;
      return { kind: "tick" };
    }
    if (a.op === "mic_hears_echo") {
      if (!this.lastSpoken) return { kind: "noop" };
      const isEcho = this.record.isEcho(this.lastSpoken);
      if (isEcho) this.echoDropped += 1;
      return { kind: isEcho ? "echo-dropped" : "passed" };
    }
    if (a.op === "mic_hears_user") {
      const isEcho = this.record.isEcho(a.text);
      if (!isEcho) this.userPassed += 1;
      return { kind: isEcho ? "echo-dropped" : "user-passed" };
    }
    return { kind: "noop" };
  }

  observe(): Snap {
    return {
      echoDropped: this.echoDropped,
      userPassed: this.userPassed,
      lastSpoken: this.lastSpoken,
    };
  }
}

const voice = host<VoiceEchoApp, Act, { kind: string }, Snap>({
  open: () => new VoiceEchoApp(),
  act: (app, a) => app.apply(a),
  observe: (app) => app.observe(),
});

export default test<Act, { spokenRecently: boolean }, { voice: typeof voice }>({
  id: "voice-echo-gate",
  maxSteps: 16,
  hosts: { voice },
  state: () => ({ spokenRecently: false }),
  choices(): Choice<Act>[] {
    return [
      choice({ op: "agent_speaks", text: "Deploying worker to Cloudflare edge now." }, 2),
      choice({ op: "mic_hears_echo" }, 2),
      choice({ op: "mic_hears_user", text: "Stop and show me the diff instead." }, 2),
      choice({ op: "tick_ms", ms: 200 }),
    ];
  },
  act(w, a) {
    if (a.op === "agent_speaks") w.state.spokenRecently = true;
    w.hosts.voice.send(a);
  },
  reply(w, sent, rawReply) {
    const reply = rawReply as { kind: string };
    if (sent.action.op === "mic_hears_echo" && w.state.spokenRecently) {
      expect(reply.kind, "recent-agent-speech-must-be-gated-as-echo").toEqual("echo-dropped");
    }
    if (sent.action.op === "mic_hears_user") {
      assert(
        reply.kind === "user-passed",
        "distinct-user-barge-in-never-dropped",
        `distinct user speech was falsely dropped as echo: ${reply.kind}`,
      );
    }
  },
  check() {},
});
