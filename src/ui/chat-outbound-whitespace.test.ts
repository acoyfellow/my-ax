import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";

const chat = readFileSync(new URL("./Chat.svelte", import.meta.url), "utf8");

test("outbound message rendering does not add template whitespace", () => {
  assert.ok(chat.includes('<div class="msg-body">{#if m.attachments && m.attachments.length}'));
  assert.ok(chat.includes('{/if}<div class="msg-user-content">{#each [userTextBlock(m.content)] as block}{@render textBlock(block)}{/each}</div></div>'));
});

test("outbound messages retain intentional leading whitespace", () => {
  assert.ok(chat.includes("const expanded = await expandComposerText(composerText);"));
  assert.ok(chat.includes("const combinedText = pasteBlocks.length > 0\n      ? [expanded.text.trim(), ...pasteBlocks].filter(Boolean).join(\"\\n\\n\")\n      : expanded.text;\n    const text = withAttachedFilesNote(combinedText, [...pendingFiles.map((file) => file.path), ...expanded.files]);\n    if (!text.trim() && pendingAttachments.length === 0) return;"));
  assert.ok(chat.includes("if (!hasMention && !slash) return { text: raw, files: [] };"), "plain messages pass through expansion untouched");
  assert.ok(!chat.includes("const text = composerText.trim();"));
});

test("streaming agent text renders as markdown so its spacing does not jump when the reply finishes", () => {
  assert.doesNotMatch(chat, /rendered: message\.streaming \? undefined/);
  assert.match(chat, /\{ kind: "text" as const, text: part\.text, rendered: renderMarkdown\(part\.text\) \}/);
});
