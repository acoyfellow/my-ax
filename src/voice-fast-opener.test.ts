import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateFastVoiceOpener, sanitizeFastOpener } from "./voice-fast-opener";

describe("voice-fast-opener", () => {
  it("returns a clean short spoken opener from Workers AI response", async () => {
    const opener = await generateFastVoiceOpener(
      {
        run: async () => ({ response: '"Checking your latency numbers right now."' }),
      },
      "Why can't you answer faster?",
    );
    assert.equal(opener, "Checking your latency numbers right now.");
  });

  it("returns null gracefully on timeout or provider error", async () => {
    const timedOut = await generateFastVoiceOpener(
      {
        run: () => new Promise(() => {}),
      },
      "Hello there",
      { timeoutMs: 25 },
    );
    assert.equal(timedOut, null);

    const errored = await generateFastVoiceOpener(
      {
        run: async () => {
          throw new Error("boom");
        },
      },
      "Hello there",
    );
    assert.equal(errored, null);
  });

  it("sanitizes markdown and rejects empty/overlong strings", () => {
    assert.equal(sanitizeFastOpener("**On it**, checking now."), "On it, checking now.");
    assert.equal(sanitizeFastOpener(""), null);
    assert.equal(sanitizeFastOpener("x".repeat(120)), null);
  });
});
