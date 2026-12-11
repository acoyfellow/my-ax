import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import {
  lockVoiceThinkConfig,
  parseVoiceThinkAgentName,
  resolveVoiceThinkConfig,
} from "../../src/voice-think-config";

const emailGen = gen
  .tuple(
    gen.string({ minLength: 1, maxLength: 10, charset: "alphanumeric" }),
    gen.constantFrom("cloudflare.com", "example.dev", "test.org"),
  )
  .map(([u, d]) => `${u}@${d}`);

const sessionIdGen = gen.string({ minLength: 1, maxLength: 16, charset: "alphanumeric" });

// Tear #3: Voice config identity lock & actor-name round-trip invariants.
propTest(
  "parseVoiceThinkAgentName round-trips valid email:sessionId names",
  property(emailGen, sessionIdGen, (email, sessionId) => {
    const parsed = parseVoiceThinkAgentName(`${email}:${sessionId}`);
    assert.ok(parsed);
    assert.equal(parsed.identity?.email, email.toLowerCase());
    assert.equal(parsed.sessionId, sessionId);
  }),
);

propTest(
  "lockVoiceThinkConfig is immutable once locked to an identity/session",
  property(emailGen, emailGen, sessionIdGen, sessionIdGen, (e1, e2, s1, s2) => {
    const locked = lockVoiceThinkConfig(undefined, {
      identity: { email: e1, sub: e1 },
      sessionId: s1,
    });
    assert.equal(locked.identity.email, e1.toLowerCase());
    assert.equal(locked.sessionId, s1);

    const same = lockVoiceThinkConfig(locked, {
      identity: { email: e1.toUpperCase(), sub: e1 },
      sessionId: s1,
    });
    assert.equal(same.sessionId, s1);

    if (e1.toLowerCase() !== e2.toLowerCase() || s1 !== s2) {
      assert.throws(() =>
        lockVoiceThinkConfig(locked, {
          identity: { email: e2, sub: e2 },
          sessionId: s2,
        }),
      );
    }
  }),
);

propTest(
  "resolveVoiceThinkConfig falls back to actorName when state is empty",
  property(emailGen, sessionIdGen, (email, sessionId) => {
    const resolved = resolveVoiceThinkConfig(undefined, `${email}:${sessionId}`);
    assert.equal(resolved.identity?.email, email.toLowerCase());
    assert.equal(resolved.sessionId, sessionId);
  }),
);
