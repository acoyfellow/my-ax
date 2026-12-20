import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMentionLoader, type MentionLoaderState } from "./slash-menu-mentions";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("createMentionLoader aborts previous in-flight request on new keystroke and resolves latest mentions", async () => {
  const states: MentionLoaderState[] = [];
  const signals: AbortSignal[] = [];

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const signal = init?.signal as AbortSignal;
    signals.push(signal);
    if (url.includes("q=a&")) {
      await new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    }
    return new Response(
      JSON.stringify({
        ok: true,
        result: {
          mentions: [{ kind: "chat", ref: "s-2", label: "Alpha", detail: "conversation" }],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const loader = createMentionLoader({
    fetchImpl,
    debounceMs: 5,
    timeoutMs: 300,
    onStateChange: (next) => states.push(next),
  });

  loader.request("a", "sess-1");
  await wait(25);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);

  loader.request("al", "sess-1");
  assert.equal(signals[0].aborted, true);
  await wait(30);

  const last = states.at(-1);
  assert.equal(last?.loading, false);
  assert.equal(last?.error, null);
  assert.deepEqual(last?.mentions, [{ kind: "chat", ref: "s-2", label: "Alpha", detail: "conversation" }]);
  loader.dispose();
});

test("createMentionLoader aborts and exits Loading state cleanly on timeout", async () => {
  const states: MentionLoaderState[] = [];
  let capturedSignal: AbortSignal | undefined;

  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedSignal = init?.signal ?? undefined;
    await new Promise((_resolve, reject) => {
      capturedSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const loader = createMentionLoader({
    fetchImpl,
    debounceMs: 5,
    timeoutMs: 40,
    onStateChange: (next) => states.push(next),
  });

  loader.request("", null);
  await wait(90);

  assert.equal(capturedSignal?.aborted, true);
  const last = states.at(-1);
  assert.equal(last?.loading, false);
  assert.equal(last?.error, "Mentions timed out");
  assert.deepEqual(last?.mentions, []);
  loader.dispose();
});

test("createMentionLoader handles HTTP errors without getting stuck on Loading and aborts on cancel", async () => {
  const states: MentionLoaderState[] = [];
  const loader = createMentionLoader({
    fetchImpl: (async () => new Response("server error", { status: 500 })) as typeof fetch,
    debounceMs: 5,
    timeoutMs: 200,
    onStateChange: (next) => states.push(next),
  });

  loader.request("foo", null);
  await wait(30);
  const last = states.at(-1);
  assert.equal(last?.loading, false);
  assert.equal(last?.error, "Could not load mentions");

  let cancelSignal: AbortSignal | undefined;
  const loader2 = createMentionLoader({
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      cancelSignal = init?.signal ?? undefined;
      await new Promise(() => {});
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
    debounceMs: 5,
    timeoutMs: 500,
    onStateChange: () => {},
  });

  loader2.request("bar", null);
  await wait(20);
  assert.equal(cancelSignal?.aborted, false);
  loader2.cancel();
  assert.equal(cancelSignal?.aborted, true);

  const slashMenu = readFileSync(new URL("./SlashMenu.svelte", import.meta.url), "utf8");
  assert.match(slashMenu, /createMentionLoader/);
  assert.match(slashMenu, /data-mention-error="1"/);
  assert.match(slashMenu, /onDestroy\(\(\) => mentionLoader\.dispose\(\)\)/);
  loader.dispose();
  loader2.dispose();
});
