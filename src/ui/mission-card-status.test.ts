import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractMissionIdFromCard,
  hasMissionBoardCards,
  missionBoardCardIds,
  missionStatusPresentation,
} from "./mission-card-status";

test("extractMissionIdFromCard matches relative and absolute mission board app URLs only", () => {
  assert.equal(extractMissionIdFromCard({ kind: "app", url: "/missions/msn_abc123/board" }), "msn_abc123");
  assert.equal(
    extractMissionIdFromCard({ kind: "app", url: "https://example.test/missions/msn_xyz_9/board?embed=1#top" }),
    "msn_xyz_9",
  );
  assert.equal(extractMissionIdFromCard({ kind: "app", url: "/p/my-app/live" }), null);
  assert.equal(extractMissionIdFromCard({ kind: "app", url: "/missions/other/board" }), null);
  assert.equal(extractMissionIdFromCard({ kind: "browser", url: "/missions/msn_abc123/board" }), null);
  assert.equal(extractMissionIdFromCard({ kind: "widget", url: undefined }), null);
});

test("missionBoardCardIds deduplicates mission ids and reports presence", () => {
  const cards = [
    { kind: "terminal" as const },
    { kind: "app" as const, url: "/missions/msn_1/board" },
    { kind: "app" as const, url: "/p/demo/live" },
    { kind: "app" as const, url: "/missions/msn_1/board?tab=ticks" },
    { kind: "app" as const, url: "/missions/msn_2/board" },
  ];
  assert.deepEqual(missionBoardCardIds(cards), ["msn_1", "msn_2"]);
  assert.equal(hasMissionBoardCards(cards), true);
  assert.equal(hasMissionBoardCards([{ kind: "app", url: "/p/demo/live" }]), false);
});

test("missionStatusPresentation maps every mission lifecycle status to icon tone, cues, and labels", () => {
  const running = missionStatusPresentation("running");
  assert.equal(running.tone, "live");
  assert.equal(running.pulse, true);
  assert.equal(running.dot, true);
  assert.equal(running.pillLabel, "running");
  assert.equal(running.ariaLabel, "Mission running");

  const active = missionStatusPresentation("active");
  assert.equal(active.tone, "live");
  assert.equal(active.pulse, true);

  const waiting = missionStatusPresentation("waiting_decision");
  assert.equal(waiting.tone, "warn");
  assert.equal(waiting.dot, true);
  assert.equal(waiting.pulse, false);
  assert.equal(waiting.iconKind, "alert");
  assert.equal(waiting.pillLabel, "needs decision");

  const paused = missionStatusPresentation("paused");
  assert.equal(paused.tone, "paused");
  assert.equal(paused.iconKind, "pause");
  assert.equal(paused.pillLabel, "paused");

  const halted = missionStatusPresentation("halted");
  assert.equal(halted.tone, "bad");
  assert.equal(halted.iconKind, "stop");
  assert.equal(halted.pillLabel, "halted");

  const failed = missionStatusPresentation("failed");
  assert.equal(failed.tone, "bad");
  assert.equal(failed.pillLabel, "failed");

  const done = missionStatusPresentation("done");
  assert.equal(done.tone, "done");
  assert.equal(done.iconKind, "check");
  assert.equal(done.pillLabel, "done");

  const completed = missionStatusPresentation("completed");
  assert.equal(completed.tone, "done");
  assert.equal(completed.iconKind, "check");

  const draft = missionStatusPresentation("draft");
  assert.equal(draft.tone, "muted");
  assert.equal(draft.pillLabel, "draft");

  const locked = missionStatusPresentation("locked");
  assert.equal(locked.tone, "muted");
  assert.equal(locked.pillLabel, "locked");

  const fallback = missionStatusPresentation(undefined);
  assert.equal(fallback.tone, "muted");
  assert.equal(fallback.pillLabel, "mission");
});
