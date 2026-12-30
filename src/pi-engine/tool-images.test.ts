import { pruneStaleToolResults } from "./tool-images";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import sharp from "sharp";
import type { AccessIdentity } from "../auth";
import type { Env } from "../types";
import { imageSize } from "../image-size";
import { INSTALL_FFMPEG, parseViewImageInput, shrinkImage, shrinkImageCommand } from "../view-image";
import { imageExtension } from "./image-references";
import { loadToolImages, toolImageBlocks, TOOL_IMAGE_KEEP } from "./tool-images";

const owner = { email: "test@localhost" } as AccessIdentity;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const src = (n: number) => `/api/artifacts/${id(n)}`;
const shot = (n: number) => ({ kind: "raster-artifact", src: src(n), mime: "image/png", bytes: 10 });
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#c85a17" } }).png().toBuffer();

function store(files: Record<string, { bytes: Uint8Array; type?: string; size?: number }>) {
  const reads: string[] = [];
  const env = { USER_UPLOADS: { get: async (key: string) => {
    reads.push(key);
    const file = files[key];
    if (!file) return null;
    return { size: file.size ?? file.bytes.length, httpMetadata: { contentType: file.type ?? "image/png" }, body: { cancel: async () => {} }, arrayBuffer: async () => new Uint8Array(file.bytes).buffer };
  } } } as unknown as Env;
  return { env, reads };
}
const keyOf = (n: number, ext = "png", email = "test@localhost") => `artifacts/${email}/${id(n)}.${ext}`;
const results = (count: number) => Array.from({ length: count }, (_, n) => ({ role: "toolResult", content: [{ type: "text", text: `shot ${n}` }, ...toolImageBlocks(JSON.stringify(shot(n)))] }));
const kinds = (messages: Array<{ content: unknown }>) => messages.map((message) => (message.content as Array<{ type: string }>)[1].type);

test("pictures are found in every screenshot tool's result, and never in plain text", () => {
  const ids = (value: unknown) => toolImageBlocks(JSON.stringify(value)).map((block) => block.artifactId);
  assert.deepEqual(ids({ ...shot(1), computerId: "desk", seq: 4 }), [id(1)]);
  assert.deepEqual(ids({ ok: true, content: shot(2) }), [id(2)]);
  assert.deepEqual(ids({ kind: "browser-run", status: "done", screenshotSrc: src(3) }), [id(3)]);
  assert.deepEqual(ids({ kind: "generated-images", images: [shot(4), shot(5)] }), [id(4), id(5)]);
  assert.deepEqual(ids({ ok: true, result: { a: shot(6), again: shot(6) }, logs: [] }), [id(6)]);
  assert.deepEqual(ids({ kind: "browser-run", textPreview: JSON.stringify(shot(7)) }), []);
  assert.deepEqual(ids({ kind: "video-artifact", src: src(8), mime: "video/mp4" }), []);
  assert.deepEqual(ids({ kind: "raster-artifact", src: "https://example.com" + src(9) }), []);
  assert.deepEqual(toolImageBlocks(`see ${src(1)}`), []);
});

test("the model gets a tool's picture while the transcript keeps only a reference", async () => {
  const picture = await png(64, 40);
  const { env } = store({ [keyOf(1)]: { bytes: picture } });
  const faux = fauxProvider({ models: [{ id: "sees", input: ["text", "image"] }] } as never);
  faux.setResponses([fauxAssistantMessage([fauxToolCall("shoot", {})], { stopReason: "toolUse" }), fauxAssistantMessage([fauxText("orange")])]);
  const seen: string[] = [];
  const models = createModels();
  models.setProvider({ ...faux.provider, streamSimple(model, context, options) {
    for (const message of context.messages) if (message.role === "toolResult") for (const part of message.content) if (part.type === "image") seen.push(part.data);
    return faux.provider.streamSimple(model, context, options);
  } });
  const registry = createRegistry();
  registry.install(imageExtension(env, () => owner, encode));
  registry.install(defineExtension({ name: "test.shoot", tools: [defineTool({ name: "shoot", description: "shoot", parameters: obj({}), execute: async () => {
    const text = JSON.stringify(shot(1));
    return { output: [{ type: "text" as const, text }, ...toolImageBlocks(text)] };
  } })] }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
  try {
    const model = faux.getModel();
    const root = await harness.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
    await (await root.submit({ type: "input", content: [{ type: "text", text: "look" }] }, ctx)).wait(ctx);
    assert.deepEqual(seen, [picture.toString("base64")]);
    const stored = JSON.stringify((await root.context(ctx)).entries);
    assert.ok(stored.includes(id(1)));
    assert.ok(!stored.includes(picture.toString("base64")));
  } finally { await harness.close(ctx); }
});

test("only recent pictures are sent, and old ones leave in groups", async () => {
  const bytes = await png(8, 8);
  const { env } = store(Object.fromEntries(Array.from({ length: 30 }, (_, n) => [keyOf(n), { bytes }])));
  const run = async (count: number, imagesUsed = 0) => kinds(await loadToolImages(results(count), { env, owner, encode, bytesLeft: 12 << 20, imagesUsed }));
  const first = async (count: number) => (await run(count)).indexOf("image");
  assert.equal(await first(TOOL_IMAGE_KEEP), 0);
  assert.deepEqual([await first(5), await first(6), await first(7), await first(8)], [2, 2, 4, 4]);
  assert.equal((await run(30)).filter((kind) => kind === "image").length <= TOOL_IMAGE_KEEP, true);
  assert.equal((await run(5, 32)).includes("image"), false);
});

test("a missing, foreign, damaged or oversized picture never fails the turn", async () => {
  const good = await png(20, 20);
  const { env, reads } = store({
    [keyOf(1, "png", "other@localhost")]: { bytes: good },
    [keyOf(2)]: { bytes: new Uint8Array([1, 2, 3]) },
    [keyOf(3)]: { bytes: good, size: 9 << 20 },
    [keyOf(4)]: { bytes: await png(8100, 4) },
    [keyOf(5, "mp4")]: { bytes: good, type: "video/mp4" },
    [keyOf(6)]: { bytes: good },
  });
  const out = await loadToolImages(results(7), { env, owner, encode, bytesLeft: 12 << 20, imagesUsed: 0 });
  assert.deepEqual(kinds(out), ["text", "text", "text", "text", "text", "text", "image"]);
  assert.ok(reads.every((key) => key.startsWith("artifacts/test@localhost/")));
  assert.equal((await loadToolImages(results(1), { env: {} as Env, owner, encode, bytesLeft: 1, imagesUsed: 0 })).length, 1);
});

test("sizes are read from real PNG, JPEG, GIF and WebP files", async () => {
  const base = sharp({ create: { width: 321, height: 123, channels: 4, background: { r: 9, g: 80, b: 200, alpha: 0.5 } } });
  for (const file of [await base.clone().png().toBuffer(), await base.clone().jpeg().toBuffer(), await base.clone().jpeg({ progressive: true }).toBuffer(), await base.clone().gif().toBuffer(), await base.clone().webp().toBuffer(), await base.clone().webp({ lossless: true }).toBuffer(), await base.clone().flatten().webp().toBuffer()]) {
    assert.deepEqual(imageSize(file), { width: 321, height: 123 });
  }
  assert.equal(imageSize(new Uint8Array(40)), null);
});

test("view_image redraws a file safely and rejects what is not a picture", async (t) => {
  assert.throws(() => parseViewImageInput({ path: "https://example.com/a.png" }));
  assert.throws(() => parseViewImageInput({ path: "" }));
  assert.deepEqual(parseViewImageInput({ path: "a.png" }), { source: "workspace", path: "a.png" });
  const dir = mkdtempSync(join(tmpdir(), "view-image-"));
  const run = (path: string) => execFileSync("bash", ["-c", shrinkImageCommand(path)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  try { execFileSync("bash", ["-c", "command -v ffmpeg || command -v sips"]); } catch { return t.skip("no ffmpeg or sips here"); }
  const big = join(dir, "it's $(touch pwned) big.png");
  writeFileSync(big, await png(3000, 1000));
  assert.deepEqual(imageSize(readFileSync(run(big))), { width: 2000, height: 667 });
  const small = join(dir, "small.png");
  writeFileSync(small, await png(300, 100));
  assert.deepEqual(imageSize(readFileSync(run(small))), { width: 300, height: 100 });
  const text = join(dir, "notes.png");
  writeFileSync(text, "not a picture");
  assert.throws(() => run(text));
  assert.throws(() => run(join(dir, "missing.png")));
});

test("a new workspace gets ffmpeg the first time a picture is opened, a connected machine never does", async () => {
  const open = async (source: "workspace" | "machine", installs = true) => {
    const ran: string[] = [];
    let ready = false;
    const made = await shrinkImage(async (command) => {
      if (command === INSTALL_FFMPEG) { ran.push("install"); ready = installs; return { exitCode: installs ? 0 : 100, stdout: "", stderr: "" }; }
      ran.push("redraw");
      return ready ? { exitCode: 0, stdout: "/tmp/a/v.png", stderr: "" } : { exitCode: 5, stdout: "", stderr: "Neither ffmpeg nor sips is installed" };
    }, { source, path: "/home/user/a.png" });
    return [made.exitCode, ...ran];
  };
  assert.deepEqual(await open("workspace"), [0, "redraw", "install", "redraw"]);
  assert.deepEqual(await open("workspace", false), [5, "redraw", "install"]);
  assert.deepEqual(await open("machine"), [5, "redraw"]);
});

test("drops tool-result pictures older than 2 user turns with deterministic artifact placeholder", async () => {
  const bytes = await png(8, 8);
  const { env } = store({ [keyOf(1)]: { bytes }, [keyOf(2)]: { bytes } });
  const msgs = [
    { role: "user", content: [{ type: "text", text: "turn 1" }] },
    { role: "toolResult", content: [{ type: "text", text: "old" }, ...toolImageBlocks(JSON.stringify(shot(1)))] },
    { role: "user", content: [{ type: "text", text: "turn 2" }] },
    { role: "user", content: [{ type: "text", text: "turn 3" }] },
    { role: "toolResult", content: [{ type: "text", text: "new" }, ...toolImageBlocks(JSON.stringify(shot(2)))] },
  ];
  const out = await loadToolImages(msgs, { env, owner, encode, bytesLeft: 12 << 20, imagesUsed: 0 });
  const oldPart = (out[1]!.content as Array<{ type: string; text?: string }>)[1]!;
  assert.equal(oldPart.type, "text");
  assert.equal(oldPart.text, `[Earlier screenshot omitted: /api/artifacts/${id(1)} — re-read with view_image if needed]`);
  const newPart = (out[4]!.content as Array<{ type: string }>)[1]!;
  assert.equal(newPart.type, "image");
});

test("pruneStaleToolResults collapses >4KB tool text older than 6 user turns while leaving small outputs intact", () => {
  const big = "x".repeat(6000);
  const small = "ok small result";
  const msgs: Array<{ role: string; content: Array<{ type: string; text: string }> }> = [
    { role: "user", content: [{ type: "text", text: "u1" }] },
    { role: "toolResult", content: [{ type: "text", text: big }, { type: "text", text: small }] },
  ];
  for (let i = 2; i <= 7; i++) msgs.push({ role: "user", content: [{ type: "text", text: `u${i}` }] });
  const out = pruneStaleToolResults(msgs);
  const prunedBig = out[1]!.content[0]!.text;
  assert.ok(prunedBig.includes("[... 5100 chars omitted from earlier tool output ...]"));
  assert.equal(out[1]!.content[1]!.text, small);
});
