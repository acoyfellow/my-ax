import test from "node:test";
import assert from "node:assert/strict";
import {
  _resetAuraSettingsCache,
  buildAuraMoodSnippet,
  DEFAULT_AURA_SETTINGS,
  effectiveAuraBleed,
  nextWeirdAuraFrame,
  normalizeAuraSettings,
  readAuraSettings,
  resolveAuraState,
  flushAuraSettings,
  writeAuraSettings,
  sampleClefAuraMood,
  wantsClefRead,
} from "./aura-settings";

test("effectiveAuraBleed clamps cleanly on narrow mobile viewports", () => {
  assert.equal(effectiveAuraBleed(12, 375), 6);
  assert.equal(effectiveAuraBleed(12, 500), 8);
  assert.equal(effectiveAuraBleed(10, 1440), 10);
});

test("buildAuraMoodSnippet includes title plus BOTH user and assistant turns", () => {
  const snippet = buildAuraMoodSnippet(
    [
      { role: "user", content: "can we make the border aura read both sides?" },
      { role: "assistant", content: "yep — wiring multi-turn context into clef-2 now." },
      { role: "assistant", content: "partial streaming...", streaming: true },
    ],
    { title: "Cosmic aura" },
  );
  assert.match(snippet, /Topic: Cosmic aura/);
  assert.match(snippet, /User: can we make the border aura read both sides?/);
  assert.match(snippet, /Assistant: yep — wiring multi-turn context into clef-2 now./);
  assert.doesNotMatch(snippet, /partial streaming/);
});

test("resolveAuraState scopes Clef-2 mood readings per session without bleed-over", () => {
  _resetAuraSettingsCache();
  const base = normalizeAuraSettings({
    ...DEFAULT_AURA_SETTINGS,
    lastRead: { mood: "fireworks", label: "celebrate", confidence: 0.9, model: "clef-2", ms: 40, at: 100 },
    lastReadBySession: {
      "s-a": { mood: "sleep", label: "late-night", confidence: 0.85, model: "clef-2", ms: 45, at: 200 },
      "s-b": { mood: "synced", label: "synced", confidence: 0.88, model: "clef-2", ms: 38, at: 210 },
    },
  });
  assert.equal(resolveAuraState(base, "idle", "s-a").mood, "sleep");
  assert.equal(resolveAuraState(base, "idle", "s-b").mood, "synced");
  // Unknown session stays calm idle instead of leaking s-a/s-b or global lastRead!
  assert.equal(resolveAuraState(base, "idle", "s-new").mood, "idle");
  // Hard live states always override Clef-2 immediately
  assert.equal(resolveAuraState(base, "error", "s-b").mood, "error");
  // Off and pin modes win everywhere
  assert.equal(resolveAuraState({ ...base, mode: "off" }, "approval", "s-a").intensity, 0);
  assert.equal(resolveAuraState({ ...base, mode: "pin", pinnedMood: "voice" }, "idle", "s-a").mood, "voice");
});

test("weird mode persists and nextWeirdAuraFrame never repeats back-to-back moods", () => {
  const norm = normalizeAuraSettings({ mode: "weird" });
  assert.equal(norm.mode, "weird");
  const seq = [0.0, 0.25, 0.5, 0.75, 0.1, 0.9, 0.3, 0.6];
  let i = 0;
  const rng = () => seq[i++ % seq.length];
  let prev: ReturnType<typeof nextWeirdAuraFrame>["mood"] | undefined;
  for (let k = 0; k < 10; k++) {
    const f = nextWeirdAuraFrame(prev, rng);
    if (prev) assert.notEqual(f.mood, prev);
    assert.ok(f.intensity >= 0.55 && f.intensity <= 1);
    assert.ok(f.bleed >= 5 && f.bleed <= 14);
    assert.ok(f.delayMs >= 1400 && f.delayMs <= 4200);
    prev = f.mood;
  }
});

test("per-room settings stay isolated per sessionId", () => {
  _resetAuraSettingsCache();
  writeAuraSettings({ mode: "weird", bleed: 12 }, "room-a", { skipRemote: true });
  writeAuraSettings({ mode: "pin", pinnedMood: "sleep", bleed: 4 }, "room-b", { skipRemote: true });
  assert.equal(readAuraSettings("room-a").mode, "weird");
  assert.equal(readAuraSettings("room-a").bleed, 12);
  assert.equal(readAuraSettings("room-b").mode, "pin");
  assert.equal(readAuraSettings("room-b").pinnedMood, "sleep");
  assert.equal(readAuraSettings("room-b").bleed, 4);
  assert.equal(readAuraSettings("room-c").mode, "auto");
});

test("rapid writeAuraSettings calls coalesce into one localStorage write", () => {
  const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const writes: string[] = [];
  const map = new Map<string, string>();
  (globalThis as { localStorage?: Partial<Storage> }).localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { writes.push(k); map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
  try {
    _resetAuraSettingsCache();
    for (let i = 0; i < 30; i++) {
      writeAuraSettings({ bleed: 4 + (i % 8) }, "room-burst", { skipRemote: true });
    }
    assert.equal(writes.length, 0, "writes must be debounced");
    flushAuraSettings();
    assert.equal(writes.length, 1, "30 rapid writes flush as 1 localStorage.setItem");
    // Revert back to persisted value then back to same value -> 0 extra writes
    writeAuraSettings({ bleed: 10 }, "room-burst", { skipRemote: true });
    writeAuraSettings({ bleed: 4 + (29 % 8) }, "room-burst", { skipRemote: true });
    flushAuraSettings();
    assert.equal(writes.length, 1, "reverting within debounce window skips write");
  } finally {
    _resetAuraSettingsCache();
    if (prevStorage === undefined) delete (globalThis as { localStorage?: Storage }).localStorage;
    else (globalThis as { localStorage?: Storage }).localStorage = prevStorage;
  }
});

test("Clef reads pinned chats that show a custom program, and keeps feelings through reads without scores", async () => {
  _resetAuraSettingsCache();
  const base = normalizeAuraSettings({ mode: "pin", clefEnabled: true });
  assert.equal(wantsClefRead(base), false);
  assert.equal(wantsClefRead({ ...base, program: "ctx.save()" }), true);
  assert.equal(wantsClefRead({ ...base, pageProgram: "ctx.save()" }), true);
  assert.equal(wantsClefRead({ ...base, program: "ctx.save()", clefEnabled: false }), false);
  assert.equal(wantsClefRead({ ...base, program: "ctx.save()", mode: "off" }), false);
  assert.equal(wantsClefRead({ ...base, mode: "auto" }), true);

  const realFetch = globalThis.fetch;
  const replies = [{ ok: true, mood: "fireworks", feelings: { energy: 0.9 } }, { ok: true, mood: "approval" }];
  globalThis.fetch = (async () => Response.json(replies.shift())) as typeof fetch;
  try {
    await sampleClefAuraMood("hi", { force: true, sessionId: "feel-1" });
    const second = await sampleClefAuraMood("hi", { force: true, sessionId: "feel-1" });
    assert.equal(second?.mood, "approval");
    assert.deepEqual(second?.feelings, { energy: 0.9 });
  } finally {
    globalThis.fetch = realFetch;
  }
});
