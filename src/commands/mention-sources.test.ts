import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  collectMentions,
  MENTION_SOURCE_TIMEOUT_MS,
  WORKSPACE_MENTION_TIMEOUT_MS,
} from "./mention-sources";

test("collectMentions returns fast D1 sources immediately even when sandbox file source hangs indefinitely", async () => {
  const startedAt = Date.now();
  const result = await collectMentions([
    {
      name: "files",
      timeoutMs: 40,
      load: () => new Promise(() => {}),
    },
    {
      name: "chats",
      timeoutMs: 200,
      load: async () => [{ kind: "chat", ref: "s-1", label: "Deploy review", detail: "conversation" }],
    },
    {
      name: "skills",
      timeoutMs: 200,
      load: async () => [{ kind: "skill", ref: "deploy", label: "deploy", detail: "Ship safely" }],
    },
  ]);

  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs < 300, `expected bounded return under 300ms, took ${elapsedMs}ms`);
  assert.deepEqual(result.timedOutSources, ["files"]);
  assert.deepEqual(result.failedSources, []);
  assert.deepEqual(result.mentions, [
    { kind: "chat", ref: "s-1", label: "Deploy review", detail: "conversation" },
    { kind: "skill", ref: "deploy", label: "deploy", detail: "Ship safely" },
  ]);
});

test("collectMentions isolates throwing sources and preserves order of healthy sources", async () => {
  const result = await collectMentions([
    {
      name: "files",
      timeoutMs: 200,
      load: async () => [{ kind: "file", ref: "src/index.ts", label: "index.ts", detail: "src/index.ts" }],
    },
    {
      name: "chats",
      timeoutMs: 200,
      load: async () => {
        throw new Error("D1 temporary hiccup");
      },
    },
    {
      name: "skills",
      timeoutMs: 200,
      load: async () => [{ kind: "skill", ref: "audit", label: "audit", detail: "Run audit" }],
    },
  ]);

  assert.deepEqual(result.timedOutSources, []);
  assert.deepEqual(result.failedSources, ["chats"]);
  assert.deepEqual(result.mentions, [
    { kind: "file", ref: "src/index.ts", label: "index.ts", detail: "src/index.ts" },
    { kind: "skill", ref: "audit", label: "audit", detail: "Run audit" },
  ]);
});

test("/api/mentions uses Promise.allSettled collectMentions with bounded non-retrying workspace timeout", () => {
  assert.ok(MENTION_SOURCE_TIMEOUT_MS <= 1_500);
  assert.ok(WORKSPACE_MENTION_TIMEOUT_MS < 1_000);
  const routes = readFileSync(new URL("../routes/commands.ts", import.meta.url), "utf8");
  const sources = readFileSync(new URL("./mention-sources.ts", import.meta.url), "utf8");
  assert.match(routes, /app\.get\("\/api\/mentions"[\s\S]*?collectMentions\(/);
  assert.match(sources, /Promise\.allSettled\(/);
  assert.doesNotMatch(sources, /rpc\.query\(/);
});
