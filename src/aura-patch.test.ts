import assert from "node:assert/strict";
import test from "node:test";
import { auraPatchFromArgs, auraWithoutTab, sessionArgument } from "./aura-patch";
import { DEFAULT_ROOM_AURA_SETTINGS, sanitizeRoomAuraSettings, type RoomAuraSettings } from "./aura-room-settings";

function store() {
  let saved: RoomAuraSettings = { ...DEFAULT_ROOM_AURA_SETTINGS };
  let writes = 0;
  return {
    get saved() { return saved; },
    get writes() { return writes; },
    getAuraSettings: async () => saved,
    setAuraSettings: async (patch: unknown) => { writes += 1; saved = sanitizeRoomAuraSettings({ ...saved, ...(patch as object) }, saved); return saved; },
  };
}

test("a scene is saved with no tab open, and reads back", async () => {
  const room = store();
  const program = "ctx.fillRect(0, 0, 1, 1);";
  const result = await auraWithoutTab("setAura", { program, programLabel: "blue-lucid-nocturne", mode: "auto", intensity: 0.92, bleed: 24 }, "chat-1", room);
  assert.equal((result as { ok: boolean }).ok, true);
  assert.equal((result as { liveTab: boolean }).liveTab, false);
  assert.equal(room.saved.program, program);
  assert.equal(room.saved.programLabel, "blue-lucid-nocturne");
  assert.equal(room.saved.intensity, 0.92);
  const read = await auraWithoutTab("getAura", {}, "chat-1", room) as Record<string, unknown>;
  assert.equal(read.hasProgram, true);
  assert.equal(read.programLabel, "blue-lucid-nocturne");
  assert.equal("program" in read, false);
});

test("a blocked scene is refused and nothing is saved", async () => {
  const room = store();
  const result = await auraWithoutTab("setAura", { program: "fetch('https://example.com')" }, "chat-1", room) as { ok: boolean; error?: string };
  assert.equal(result.ok, false);
  assert.ok(result.error);
  assert.equal(room.writes, 0);
});

test("the page surface writes the page scene and leaves the composer scene alone", () => {
  const parsed = auraPatchFromArgs({ surface: "page", program: "ctx.fillRect(0, 0, 1, 1);", programLabel: "raiders" });
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.patch, { pageProgram: "ctx.fillRect(0, 0, 1, 1);", pageProgramLabel: "raiders" });
  const cleared = auraPatchFromArgs({ preset: "clear" });
  assert.ok(cleared.ok);
  assert.deepEqual(cleared.patch, { program: null, programLabel: null });
});

test("a chat can be named by id or sessionId, so a look never lands in the wrong chat", () => {
  assert.equal(sessionArgument({ id: " chat-2 " }), "chat-2");
  assert.equal(sessionArgument({ sessionId: "chat-3" }), "chat-3");
  assert.equal(sessionArgument({}), "");
});
