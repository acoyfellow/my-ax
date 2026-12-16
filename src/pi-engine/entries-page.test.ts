import assert from "node:assert/strict";
import { test } from "node:test";
import { latestTranscriptWindow, pageEntriesBefore } from "./entries-page";
import { PiTranscript } from "../ui/pi-transcript";
import type { SlimmableEntry } from "./slim-entries";

function makeStore(total: number): SlimmableEntry[] {
  const rows: SlimmableEntry[] = [];
  for (let id = 1; id <= total; id++) {
    if (id === 240 || id === 420) {
      rows.push({ id, kind: "pi.compaction", model: [{ role: "user", content: [{ type: "text", text: "<summary>checkpoint " + id + "</summary>" }], timestamp: id * 1000 }] });
    } else if (id % 2 === 1) {
      rows.push({ id, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "user " + id }], timestamp: id * 1000 }] });
    } else {
      rows.push({ id, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "assistant " + id }], timestamp: id * 1000 }] });
    }
  }
  return rows;
}

test("latestTranscriptWindow and pageEntriesBefore walk across compactions for 6+ clicks down to entry 1", async () => {
  const store = makeStore(520);
  const allTimes = Object.fromEntries(store.map((e) => [String(e.id), e.id * 1000]));

  const scanDesc = async (maxEntryId: number | undefined, limit: number) => {
    const filtered = maxEntryId === undefined ? store : store.filter((e) => e.id <= maxEntryId);
    const desc = [...filtered].reverse();
    return {
      items: desc.slice(0, limit),
      next: desc.length > limit ? desc[limit]?.id : undefined,
    };
  };

  const initial = await latestTranscriptWindow((limit) => scanDesc(undefined, limit), allTimes, 60);
  assert.equal(initial.entries.length, 60);
  assert.equal(initial.entries[0]?.id, 461);
  assert.equal(initial.entries.at(-1)?.id, 520);
  assert.equal(initial.olderCount, 1);

  const transcript = new PiTranscript();
  transcript.applySnapshot({
    busy: false,
    model: "test",
    entries: initial.entries as never,
    partial: null,
    tools: [],
    queued: 0,
    entryTimes: initial.entryTimes,
    olderCount: initial.olderCount,
  });

  let clicks = 0;
  while (transcript.olderCount > 0) {
    clicks++;
    assert.ok(clicks <= 10, "pagination should terminate cleanly");
    const before = transcript.oldestEntryId()!;
    const page = await pageEntriesBefore((maxId, limit) => scanDesc(maxId, limit), before, 80, allTimes);
    assert.ok(page.entries.length > 0);
    assert.ok(page.entries.at(-1)!.id < before);
    transcript.recordEntryTimes(page.entryTimes);
    transcript.prependEntries(page.entries as never, page.olderCount);
  }

  assert.equal(clicks, 6);
  assert.equal(transcript.oldestEntryId(), 1);
  assert.equal(transcript.olderCount, 0);
  assert.equal(transcript.messages().filter((m) => m.compaction?.kind === "compacted").length, 2);
});

test("pageEntriesBefore skips pages of only pi.system entries so a click still returns visible messages", async () => {
  const store: SlimmableEntry[] = [
    { id: 1, kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "first" }] }] },
    ...Array.from({ length: 10 }, (_, i) => ({ id: i + 2, kind: "pi.system", model: [{ role: "system", content: "" }] })),
    { id: 12, kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "text", text: "latest" }] }] },
  ];
  const page = await pageEntriesBefore(
    async (maxId, limit) => {
      const desc = store.filter((e) => e.id <= maxId).reverse();
      return { items: desc.slice(0, limit), next: desc.length > limit ? desc[limit]?.id : undefined };
    },
    12,
    5,
    {},
  );
  assert.ok(page.entries.some((e) => e.id === 1));
  assert.equal(page.olderCount, 0);
});
