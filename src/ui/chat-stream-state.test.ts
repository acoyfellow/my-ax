import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createChatStreamState,
  reconcileMessages,
  reduceChatStream,
  type ReconcilableMessage,
} from "./chat-stream-state";

describe("chat-stream-state", () => {
  it("transitions monotonically through optimistic -> layered -> streaming -> settled", () => {
    let s = createChatStreamState("chat-1");
    assert.equal(s.phase, "idle");

    s = reduceChatStream(s, { type: "send_optimistic", turnId: "t1" });
    assert.equal(s.phase, "optimistic");

    s = reduceChatStream(s, { type: "layer_update", text: "Checking...", source: "L1 · fast" });
    assert.equal(s.phase, "layered");
    assert.equal(s.layerLine, "Checking...");

    // Streaming tokens clear transient layer line so bubbles don't hop in/out
    s = reduceChatStream(s, { type: "stream_delta", turnId: "t1" });
    assert.equal(s.phase, "streaming");
    assert.equal(s.layerLine, null);

    s = reduceChatStream(s, { type: "turn_settled" });
    assert.equal(s.phase, "settled");

    // Late layer update after settled must be ignored
    const afterLate = reduceChatStream(s, { type: "layer_update", text: "Late!", source: "L1" });
    assert.equal(afterLate, s);
    assert.equal(afterLate.phase, "settled");
    assert.equal(afterLate.layerLine, null);
  });

  it("preserves open drawer state across streaming/settling and resets on session switch", () => {
    let s = createChatStreamState("chat-1");
    s = reduceChatStream(s, { type: "drawer_toggle", key: "m1:thinking:0", open: true });
    assert.equal(s.openDrawers.has("m1:thinking:0"), true);

    s = reduceChatStream(s, { type: "stream_delta" });
    s = reduceChatStream(s, { type: "turn_settled" });
    assert.equal(s.openDrawers.has("m1:thinking:0"), true);

    s = reduceChatStream(s, { type: "drawer_toggle", key: "m1:thinking:0", open: false });
    assert.equal(s.openDrawers.has("m1:thinking:0"), false);

    s = reduceChatStream(s, { type: "drawer_toggle", key: "m2:thinking:0", open: true });
    s = reduceChatStream(s, { type: "session_switch", sessionId: "chat-2" });
    assert.equal(s.openDrawers.size, 0);
    assert.equal(s.phase, "idle");
  });

  it("reconcileMessages preserves exact object identity for unchanged historical messages", () => {
    const m1: ReconcilableMessage = {
      id: "m1",
      role: "assistant",
      content: "hello",
      streaming: false,
      parts: [{ kind: "text", text: "hello", rendered: "<p>hello</p>" }],
    };
    const m2: ReconcilableMessage = {
      id: "m2",
      role: "assistant",
      content: "stream",
      streaming: true,
      parts: [{ kind: "text", text: "stream", rendered: "<p>stream</p>" }],
    };
    const prev = [m1, m2];

    const next = reconcileMessages(prev, [
      { ...m1, parts: [{ kind: "text", text: "hello", rendered: "<p>hello</p>" }] },
      { ...m2, content: "streaming...", parts: [{ kind: "text", text: "streaming...", rendered: "<p>streaming...</p>" }] },
    ]);

    assert.equal(next[0], m1, "unchanged historical message must keep exact object identity");
    assert.notEqual(next[1], m2, "updated streaming message must get new reference");
    assert.equal(next[1].content, "streaming...");

    // No-op update returns the exact same array reference
    const same = reconcileMessages(next, next.map((m) => ({ ...m, parts: m.parts.map((p) => ({ ...p })) })));
    assert.equal(same, next);
  });
});
