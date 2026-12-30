import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyReplyPromptFallback,
  parseReplyPrompt,
  replyPromptInput,
  shouldClassifyReplyPrompt,
} from "./reply-prompt";

test("0ms gate skips plain statements and catches closing proposals", () => {
  assert.equal(shouldClassifyReplyPrompt("All tests passed and the build is green."), false);
  assert.equal(
    shouldClassifyReplyPrompt(
      "want me to update the homepage #cost receipt and interactive benchmark page first, and then record the cinematic video?",
    ),
    true,
  );
  assert.equal(shouldClassifyReplyPrompt("Say push and deploy and I'll ship it."), true);
});

test("deterministic fallback detects confirm and consequential review proposals", () => {
  const confirm = classifyReplyPromptFallback(
    "what is not updated yet: /cosm page.\n\nwant me to update the homepage #cost receipt and /cosm page first, then record the video?",
  );
  assert.equal(confirm?.kind, "confirm");
  assert.deepEqual(
    confirm?.options?.map((o) => o.label),
    ["Yes", "No"],
  );
  assert.match(confirm?.cosm ?? "", /^row gap=8 pad=10 card=true/);

  const review = classifyReplyPromptFallback("Ready to proceed. Should I push and deploy to production?");
  assert.equal(review?.kind, "review");
  assert.deepEqual(
    review?.options?.map((o) => o.label),
    ["Approve", "Reject"],
  );
});

test("deterministic fallback parses numbered choices before a closing which question", () => {
  const spec = classifyReplyPromptFallback(
    "Two ways to ship:\n1. Pack A (paste + Zen mode)\n2. Pack B (long-press steer + find)\n3. Pack C (terminal drop)\n\nWhich option should I build?",
  );
  assert.equal(spec?.kind, "choice");
  assert.equal(spec?.options?.length, 3);
  assert.equal(spec?.options?.[0]?.label, "Pack A");
  assert.equal(spec?.options?.[2]?.label, "Pack C");
});

test("parseReplyPrompt handles think blocks, fences, none, slider, checklist, and bad output", () => {
  assert.equal(parseReplyPrompt({ response: '{"kind":"none","prompt":""}' }), null);
  assert.equal(parseReplyPrompt("not json"), null);

  const choice = parseReplyPrompt({
    response:
      '<think>looks like a choice</think>\n```json\n{"kind":"choice","prompt":"Which step first?","options":[{"label":"Update /cosm","value":"Update /cosm first"},{"label":"Record video","value":"Record the video first"}]}\n```',
  });
  assert.equal(choice?.kind, "choice");
  assert.equal(choice?.options?.[0]?.tone, "primary");
  assert.equal(choice?.options?.[1]?.tone, "ghost");

  const checklist = parseReplyPrompt({
    response: JSON.stringify({
      kind: "checklist",
      prompt: "Which items should I include?",
      options: [
        { label: "Large paste", value: "large paste" },
        { label: "Zen mode", value: "Zen mode" },
      ],
    }),
  });
  assert.equal(checklist?.kind, "checklist");
  assert.match(checklist?.cosm ?? "", /checkbox/);

  const slider = parseReplyPrompt({
    response: JSON.stringify({
      kind: "slider",
      prompt: "Timeout in seconds?",
      slider: { min: 10, max: 120, step: 10, value: 40, unit: "s" },
    }),
  });
  assert.equal(slider?.kind, "slider");
  assert.equal(slider?.slider?.value, 40);
  assert.equal(slider?.slider?.unit, "s");
  assert.match(slider?.cosm ?? "", /slider id=reply_value/);
});

test("replyPromptInput builds a classifier request for the latest assistant message", () => {
  const inp = replyPromptInput([
    { id: 1, model: [{ role: "user", content: "status?" }] },
    { id: 2, model: [{ role: "assistant", content: "Done. Want me to open the preview?", stopReason: "stop" }] },
  ]);
  assert.equal(inp?.id, 2);
  assert.equal(inp?.messages.length, 2);
  assert.equal(replyPromptInput([{ id: 1, model: [{ role: "assistant", content: "All done.", stopReason: "stop" }] }]), null);
});

test("catches a question placed more than 750 characters before the end", () => {
  const longReceipt = "detail row ".repeat(95);
  const text = `Want me to ship these 3 fixes to prod now?\n\n${longReceipt}`;
  const spec = classifyReplyPromptFallback(text);
  assert.ok(spec);
  assert.equal(spec.kind, "review");
});

test("catches casual phrasing without a question mark", () => {
  const spec = classifyReplyPromptFallback("All staging checks passed. Ready whenever you say go.");
  assert.ok(spec);
  assert.equal(spec.kind, "confirm");
});
