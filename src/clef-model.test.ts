import assert from "node:assert/strict";
import test from "node:test";
import { CLEF_2_MODEL, CLEF_FLASH_MODEL, CLEF_OMNI_MODEL, runClefModel } from "./clef-model";

test("runClefModel calls clef-2 natively when available", async () => {
  const seen: string[] = [];
  const ai = {
    async run(model: string) {
      seen.push(model);
      return { answers: { match: { value: true, noul: 0.92 } } };
    },
  };
  const res = await runClefModel(ai, CLEF_2_MODEL, { state: "hello", questions: {} });
  assert.deepEqual(seen, [CLEF_2_MODEL]);
  assert.equal(res.modelUsed, CLEF_2_MODEL);
  assert.equal(res.fellBackFrom, undefined);
  assert.equal(res.reply?.answers?.match?.value, true);
});

test("runClefModel falls back from clef-2 to clef-flash during edge rollout", async () => {
  const seen: string[] = [];
  const ai = {
    async run(model: string) {
      seen.push(model);
      if (model === CLEF_2_MODEL) throw new Error("6002: model not available");
      return { answers: { match: { value: false, noul: 0.12 } } };
    },
  };
  const res = await runClefModel(ai, CLEF_2_MODEL, { state: "hello", questions: {} });
  assert.deepEqual(seen, [CLEF_2_MODEL, CLEF_FLASH_MODEL]);
  assert.equal(res.modelUsed, CLEF_FLASH_MODEL);
  assert.equal(res.fellBackFrom, CLEF_2_MODEL);
  assert.equal(res.reply?.answers?.match?.value, false);
});

test("runClefModel sends required model selector for clef-omni", async () => {
  const capturedInputs: Array<Record<string, unknown>> = [];
  const ai = {
    async run(_model: string, input: Record<string, unknown>) {
      capturedInputs.push(input);
      return { answers: { topic: { choice: "files" } } };
    },
  };
  const res = await runClefModel(ai, CLEF_OMNI_MODEL, { state: "check src", questions: {} });
  assert.equal(res.modelUsed, CLEF_OMNI_MODEL);
  assert.equal(capturedInputs[0]?.model, "clef-omni");
  assert.equal(res.reply?.answers?.topic?.choice, "files");
});
