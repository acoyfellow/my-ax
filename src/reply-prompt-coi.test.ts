import assert from "node:assert/strict";
import test from "node:test";
import { COI_REPLY_PROMPT_DIGEST, runReplyPromptCoi } from "./reply-prompt-coi";

test("coi S0 resolves statements, confirm, review, and choices with 0 tokens", () => {
  const stmt = runReplyPromptCoi("All checks passed and nothing else is pending.");
  assert.equal(stmt.abstain, false);
  if (!stmt.abstain) {
    assert.equal(stmt.spec, null);
    assert.equal(stmt.rule, "statement");
    assert.equal(stmt.kernelDigest, COI_REPLY_PROMPT_DIGEST);
  }

  const review = runReplyPromptCoi("Everything is green. Should I push and deploy to production?");
  assert.equal(review.abstain, false);
  if (!review.abstain) assert.equal(review.spec?.kind, "review");

  const confirm = runReplyPromptCoi("Want me to update the homepage chart first?");
  assert.equal(confirm.abstain, false);
  if (!confirm.abstain) assert.equal(confirm.spec?.kind, "confirm");
});

test("coi S0 abstains cleanly on nuanced slider/checklist/open questions so S1 handles them", () => {
  assert.equal(runReplyPromptCoi("What timeout in seconds should we use?").abstain, true);
  assert.equal(runReplyPromptCoi("Which features should I turn on from this list?").abstain, true);
  assert.equal(runReplyPromptCoi("Should we keep it? Or do you want a totally new layout?").abstain, true);
});
