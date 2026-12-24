import assert from "node:assert/strict";
import test from "node:test";
import { classifyAuraMood, mapClefChoiceToAura } from "./aura-mood";

test("mapClefChoiceToAura maps all Clef labels cleanly and falls back to idle", () => {
  assert.deepEqual(mapClefChoiceToAura("synced"), { label: "synced", mood: "synced" });
  assert.deepEqual(mapClefChoiceToAura("late-night"), { label: "late-night", mood: "sleep" });
  assert.deepEqual(mapClefChoiceToAura("celebrate"), { label: "celebrate", mood: "fireworks" });
  assert.deepEqual(mapClefChoiceToAura("unknown"), { label: "calm", mood: "idle" });
});

test("classifyAuraMood calls @cf/cloudflare/clef-2 and respects deterministic overrides", async () => {
  const fakeAi = {
    async run(model: string) {
      assert.equal(model, "@cf/cloudflare/clef-2");
      return { answers: { aura: { choice: "approval", confidence: 0.91 } } };
    },
  };
  const r = await classifyAuraMood(fakeAi as never, "Should I deploy this now?");
  assert.equal(r.mood, "approval");
  assert.equal(r.confidence, 0.91);
  assert.equal(r.model, "@cf/cloudflare/clef-2");

  const det = await classifyAuraMood(fakeAi as never, "ignored", { hasError: true });
  assert.equal(det.mood, "error");
  assert.equal(det.model, "deterministic");
});

test("classifyAuraMood returns the feeling scores from the same call and drops bad ones", async () => {
  let calls = 0;
  const fakeAi = {
    async run(_model: string, input: { questions: Record<string, { type: string }> }) {
      calls++;
      assert.equal(input.questions.urgency.type, "noul");
      assert.equal(input.questions.aura.type, "choice");
      return { answers: { aura: { choice: "error", confidence: 0.8 }, urgency: { noul: 0.93 }, tension: { noul: 1.4 }, play: { noul: Number.NaN } } };
    },
  };
  const r = await classifyAuraMood(fakeAi as never, "The build failed again.");
  assert.equal(calls, 1);
  assert.equal(r.mood, "error");
  assert.deepEqual(r.feelings, { urgency: 0.93, tension: 1 });
});
