import test from "node:test";
import assert from "node:assert/strict";
import {
  findModelLayerOption,
  frontLayerVoiceText,
  layerBeatFromFrame,
  MODEL_LAYER_GATEWAY_OPTIONS,
  sanitizeLayerIds,
} from "./model-layers";
import { runFrontLayerOpener } from "./pi-engine/model-layers-runner";

test("any catalog model can be selected on a layer and executes via completeModel", async () => {
  assert.ok(MODEL_LAYER_GATEWAY_OPTIONS.some((opt) => opt.id === "claude-opus-5-5"));
  assert.ok(MODEL_LAYER_GATEWAY_OPTIONS.some((opt) => opt.id === "claude-sonnet-5-5"));
  assert.ok(MODEL_LAYER_GATEWAY_OPTIONS.some((opt) => opt.id === "gemini-4-hydrogen"));
  assert.ok(MODEL_LAYER_GATEWAY_OPTIONS.some((opt) => opt.id === "openai-special/gpt-6-astra"));
  assert.deepEqual(
    sanitizeLayerIds(["claude-opus-5-5", "gemini-4-hydrogen", "clef-flash"]),
    ["claude-opus-5-5", "gemini-4-hydrogen", "clef-flash"],
  );
  assert.equal(findModelLayerOption("claude-opus-5-5")?.kind, "model");
  const called: string[] = [];
  const res = await runFrontLayerOpener(undefined, "claude-opus-5-5", "Check the deploy", {
    completeModel: async (modelId) => {
      called.push(modelId);
      return "Checking the deploy now.";
    },
  });
  assert.deepEqual(called, ["claude-opus-5-5"]);
  assert.equal(res.fellBack, false);
  assert.equal(res.text, "Checking the deploy now.");
  const b1 = layerBeatFromFrame({ kind: "opener", layerIndex: 1, layerId: "claude-opus-5-5", text: "Checking the deploy now." }, 42, 1)!;
  assert.equal(frontLayerVoiceText([b1]), "Checking the deploy now.");
});
