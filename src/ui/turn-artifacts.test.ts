import test from "node:test";
import assert from "node:assert/strict";
import { collectTurnArtifacts } from "./turn-artifacts";
import type { ToolResultWidget } from "./tool-result-widgets";

const stubResolve = (widgets: Record<string, ToolResultWidget>) =>
  (id: string) => widgets[id] ?? { kind: "raw-text", text: "ok" };

test("hides tray when a turn has a single standalone widget", () => {
  const res = collectTurnArtifacts(
    [{ type: "tool", tool: { id: "t1", name: "create_widget", result: "{}" } }],
    stubResolve({ t1: { kind: "svelte-artifact", src: "/api/artifacts/x", title: "Sheet", artifactId: "a1" } }),
  );
  assert.equal(res.show, false);
  assert.equal(res.count, 1);
});

test("surfaces buried artifacts across many tool calls and excludes noise", () => {
  const res = collectTurnArtifacts(
    [
      { type: "tool", tool: { id: "t1", name: "exec", result: "ls" } },
      { type: "tool", tool: { id: "t2", name: "manage_widgets", result: "{}" } },
      { type: "tool", tool: { id: "t3", name: "ask_user", result: "{}" } },
      { type: "tool", tool: { id: "t4", name: "attach_video", result: "{}" } },
      { type: "tool", tool: { id: "t5", name: "manage_widgets", result: "{}" } },
      { type: "tool", tool: { id: "t6", name: "generate_image", result: "{}" } },
      { type: "tool", tool: { id: "t7", name: "exec", result: "done" } },
    ],
    stubResolve({
      t2: { kind: "svelte-artifact", src: "/api/artifacts/a1", title: "Sheet v1", artifactId: "a1" },
      t3: { kind: "decision", decisionId: "d1", question: "Go?", options: ["Yes", "No"] } as ToolResultWidget,
      t4: { kind: "inline-video", src: "/api/artifacts/11111111-1111-4111-8111-111111111111", label: "video", title: "catalog-x-20s.mp4" },
      t5: { kind: "svelte-artifact", src: "/api/artifacts/a1", title: "Sheet v2", artifactId: "a1" },
      t6: { kind: "inline-raster-image", src: "/api/artifacts/22222222-2222-4222-8222-222222222222", alt: "Icon" },
    }),
  );
  assert.equal(res.show, true);
  assert.equal(res.count, 3);
  assert.equal(res.summary, "widget, video, image");
  assert.equal(res.items[0].title, "Sheet v2");
  assert.equal(res.items[0].updates, 2);
  assert.equal(res.items[1].title, "catalog-x-20s.mp4");
});
