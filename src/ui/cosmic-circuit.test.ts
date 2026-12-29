import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COSMIC_VIBES, evaluateCosmicCircuit } from "./cosmic-circuit";

describe("cosmic-circuit handwired 16->8 neural circuit", () => {
  it("classifies distinct message intents into the right 4D physical vibes", () => {
    assert.equal(evaluateCosmicCircuit("Ship it to prod now!").vibe, "launch");
    assert.equal(evaluateCosmicCircuit("bug: esc key isn't working and it crashes with 502").vibe, "fracture");
    assert.equal(evaluateCosmicCircuit("why is there so much padding between rows?").vibe, "sonar");
    assert.equal(evaluateCosmicCircuit("stop! hold off and abort the rollout").vibe, "freeze");
    assert.equal(evaluateCosmicCircuit("wire cosmic-circuit.ts with a handwired nn diff").vibe, "circuit");
    assert.equal(evaluateCosmicCircuit("break the 4th dimension in the cosmic aura portal!").vibe, "warp");
    assert.equal(evaluateCosmicCircuit("awesome, love this, yes approve!").vibe, "bloom");
    assert.equal(evaluateCosmicCircuit("ok").vibe, "spark");
  });

  it("outputs bounded numeric vectors with zero raw message text", () => {
    const secret = "super-secret-phrase-987654";
    const pulse = evaluateCosmicCircuit(`ship ${secret} to prod!`);
    assert.ok(COSMIC_VIBES.includes(pulse.vibe));
    assert.equal(pulse.vec.length, 8);
    assert.ok(pulse.energy >= 0 && pulse.energy <= 1);
    assert.ok(pulse.valence >= -1 && pulse.valence <= 1);
    assert.ok(pulse.warp >= 0 && pulse.warp <= 1);
    assert.ok(pulse.gravity >= -1 && pulse.gravity <= 1);
    assert.equal(JSON.stringify(pulse).includes(secret), false);
  });

  it("scales energy up with urgency and punctuation", () => {
    const calm = evaluateCosmicCircuit("deploy");
    const hype = evaluateCosmicCircuit("DEPLOY TO PROD NOW!!!");
    assert.ok(hype.energy > calm.energy);
  });
});
