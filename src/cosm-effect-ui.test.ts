import assert from "node:assert/strict";
import test from "node:test";
import { patchCosmAndRender, renderCosmHtml, htmlStringVocab, COSM_TOKEN_CSS } from "./cosm-effect-ui";
import { renderCosmViaEffectUi } from "./cosm-effect-ui-server";
import { checkInCosm, replyPromptStripCosm } from "./cosm-surfaces";
import { renderReplyPromptCosmHtml } from "./ui/reply-prompt-cosm";
import { renderCheckInCosmCard } from "./ui/check-in-cosm";

test("ReplyPromptStrip COSM spec renders cleanly with Chrono tokens and zero Kumo", () => {
  const cosm = replyPromptStripCosm({
    prompt: "Ship the thinking-trace fix now?",
    tone: "danger",
    options: [
      { id: "opt_stop", label: "Stop turn", variant: "danger" },
      { id: "opt_go", label: "Continue", variant: "primary" },
    ],
  });
  const html = renderCosmHtml(cosm);
  assert.match(html, /data-cosm-id="strip"/);
  assert.match(html, /Loop alert/);
  assert.match(html, /data-cosm-action="opt_stop"/);
  assert.match(html, /cosm-btn-danger/);
  assert.equal(/kumo/i.test(html + COSM_TOKEN_CSS), false);
});

test("REAL effect@4.2.1 effect/ui/html renders both CheckIn & ReplyPromptStrip with zero failures", async () => {
  const ci = await renderCosmViaEffectUi(
    checkInCosm({ summary: "All queues clear; prod healthy.", checkedAt: "2:41 PM", version: "63341dc5", bucketLabel: "open", bucketTotal: 0, tone: "good" }),
    "CosmCheckIn",
  );
  const rp = await renderCosmViaEffectUi(
    replyPromptStripCosm({ prompt: "Ship now?", tone: "danger", options: [{ id: "opt_stop", label: "Stop turn", variant: "danger" }] }),
    "CosmReplyPrompt",
  );
  assert.equal(ci.failures.length, 0);
  assert.match(ci.html, /data-cosm-id="checkin"/);
  assert.equal(rp.failures.length, 0);
  assert.match(rp.html, /Loop alert/);
});

test("ReplyPromptCosm renders full interactive choice, checklist, slider, and escapes XSS", () => {
  const choiceHtml = renderReplyPromptCosmHtml({
    kind: "choice", cosm: "",
    prompt: "Pick <script>x</script>",
    options: [
      { label: "One", value: "1", tone: "primary" },
      { label: "Two", value: "2", tone: "ghost" },
    ],
  }, "danger");
  assert.match(choiceHtml, /data-strip-tone="danger"/);
  assert.match(choiceHtml, /data-reply-all/);
  assert.equal(choiceHtml.includes("<script>"), false);
  const checkHtml = renderReplyPromptCosmHtml({
    kind: "checklist", cosm: "",
    prompt: "Select items",
    options: [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ],
  }, "default", ["a"]);
  assert.match(checkHtml, /Send \(1\)/);
  assert.match(checkHtml, /data-tone="selected"/);
  const sliderHtml = renderReplyPromptCosmHtml({
    kind: "slider", cosm: "",
    prompt: "Timeout",
    slider: { min: 10, max: 60, step: 5, value: 25, unit: "s" },
  });
  assert.match(sliderHtml, /25s/);
  assert.match(sliderHtml, /data-cosm-slider/);
});

test("CheckIn COSM card supports live cosmPatch deltas smaller than full HTML", () => {
  const cosm = checkInCosm({ summary: "All queues clear.", checkedAt: "2:41 PM", version: "63341dc5", bucketLabel: "open", bucketTotal: 0, tone: "good" });
  const fullHtml = renderCheckInCosmCard({ summary: "All queues clear.", checkedAt: "2:41 PM", version: "63341dc5", bucketLabel: "open", bucketTotal: 0, tone: "good" });
  const patch = 'set #ci_status text="2 failed" tone=bad';
  const { view: patched } = patchCosmAndRender(cosm, patch, htmlStringVocab);
  assert.match(patched, /2 failed/);
  assert.ok(patch.length < fullHtml.length / 8);
});
