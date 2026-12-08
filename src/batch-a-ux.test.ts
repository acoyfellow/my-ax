import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildPromptLink,
  formatByteSize,
  isLargePasteText,
  LARGE_PASTE_THRESHOLD_BYTES,
  parsePromptLink,
  stripInvisiblePromptChars,
  stripPromptLinkParams,
} from "./ui/prompt-links";
import { ancestorIdsOf, buildSessionTree, countDescendants } from "./ui/session-tree";

test("Prompt Links: strips invisible zero-width, bidi, and Unicode tag smuggling characters", () => {
  const smuggled = "Review PR #42\u200B\u200C\u202E\u{E0069}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065} carefully";
  const res = stripInvisiblePromptChars(smuggled);
  assert.equal(res.text, "Review PR #42 carefully");
  assert.equal(res.strippedCount, 9);
});

test("Prompt Links: parses /new and /s/:id links with model, repo, pr, and draft-only semantics", () => {
  const parsedNew = parsePromptLink(
    "https://example.com/new?prompt=Fix+auth+bug&model=claude-sonnet&repo=acme/web&pr=123",
  );
  assert.ok(parsedNew);
  assert.equal(parsedNew.isNewDraft, true);
  assert.equal(parsedNew.targetSessionId, null);
  assert.equal(parsedNew.model, "claude-sonnet");
  assert.match(parsedNew.prompt, /Repo: acme\/web/);
  assert.match(parsedNew.prompt, /PR: 123/);
  assert.match(parsedNew.prompt, /Fix auth bug/);
  assert.equal(parsedNew.strippedCount, 0);

  const parsedSession = parsePromptLink("https://example.com/s/sess-abc?prompt=hello%E2%80%8Bworld");
  assert.ok(parsedSession);
  assert.equal(parsedSession.isNewDraft, false);
  assert.equal(parsedSession.targetSessionId, "sess-abc");
  assert.equal(parsedSession.prompt, "helloworld");
  assert.equal(parsedSession.strippedCount, 1);

  const stripped = stripPromptLinkParams("https://example.com/?session=sess-abc&prompt=hi&model=m1&new=1&tab=chat");
  assert.equal(stripped, "/?session=sess-abc&tab=chat");

  const built = buildPromptLink("https://example.com", { prompt: "Check logs", model: "fast" });
  assert.equal(built, "https://example.com/new?prompt=Check+logs&model=fast");
});

test("Large paste auto-chip detects 32 KiB UTF-8 threshold accurately", () => {
  assert.equal(isLargePasteText("a".repeat(LARGE_PASTE_THRESHOLD_BYTES - 1)), false);
  assert.equal(isLargePasteText("a".repeat(LARGE_PASTE_THRESHOLD_BYTES)), true);
  assert.equal(isLargePasteText("é".repeat(LARGE_PASTE_THRESHOLD_BYTES / 2)), true);
  assert.equal(formatByteSize(512), "512 B");
  assert.equal(formatByteSize(32 * 1024), "32.0 KB");
  assert.equal(formatByteSize(1.5 * 1024 * 1024), "1.5 MB");
});

test("Subagent session tree nests children/grandchildren, handles orphans, and guards cycles", () => {
  const rows = [
    { id: "root-1", parent_session_id: null },
    { id: "child-a", parent_session_id: "root-1" },
    { id: "grand-1", parent_session_id: "child-a" },
    { id: "orphan-1", parent_session_id: "missing-parent" },
    { id: "cyc-1", parent_session_id: "cyc-2" },
    { id: "cyc-2", parent_session_id: "cyc-1" },
  ];
  const tree = buildSessionTree(rows);
  assert.ok(tree.roots.some((n) => n.id === "root-1"));
  assert.deepEqual(
    (tree.childrenByParent.get("root-1") ?? []).map((n) => n.id),
    ["child-a"],
  );
  assert.deepEqual(
    (tree.childrenByParent.get("child-a") ?? []).map((n) => n.id),
    ["grand-1"],
  );
  assert.equal(countDescendants("root-1", tree.childrenByParent), 2);
  assert.ok(tree.roots.some((n) => n.id === "orphan-1"));
  assert.ok(tree.roots.some((n) => n.id === "cyc-1" || n.id === "cyc-2"));
  assert.deepEqual(ancestorIdsOf("grand-1", tree.parentById), ["child-a", "root-1"]);
});

test("DecisionWidget and decisions route support attachments and notes", () => {
  const widgetSrc = readFileSync("src/ui/DecisionWidget.svelte", "utf8");
  assert.match(widgetSrc, /data-decision-extras/);
  assert.match(widgetSrc, /data-decision-attach/);
  assert.match(widgetSrc, /onpaste=\{onDecisionPaste\}/);
  const routeSrc = readFileSync("src/routes/decisions.ts", "utf8");
  assert.match(routeSrc, /attachments\?:/);
  assert.match(routeSrc, /Attachments \(/);
});

test("Chat.svelte imports sessionState for parent lineage SSR rendering", () => {
  const chatSrc = readFileSync("src/ui/Chat.svelte", "utf8");
  assert.match(chatSrc, /sessionState,\s*\n\s*setActiveSession as setPageActiveSession/);
  assert.match(chatSrc, /data-parent-lineage=\{sessionState\.parentId\}/);
});
