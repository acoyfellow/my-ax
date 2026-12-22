import test from "node:test";
import assert from "node:assert/strict";
import { parseAttachVideoInput, readVideoBytesChunked, safeVideoBasename } from "./attach-video";
import { detectVideoMime } from "./uploads";
import { parseByteRange } from "./byte-range";

test("parseAttachVideoInput accepts valid workspace and machine paths", () => {
  const ws = parseAttachVideoInput({ source: "workspace", path: "/home/user/out/demo.mp4", title: "Demo cut" });
  assert.deepEqual(ws, { source: "workspace", path: "/home/user/out/demo.mp4", title: "Demo cut" });
  const mac = parseAttachVideoInput({ source: "machine", path: "/Users/owner/Desktop/catalog-x-20s.webm", machine: "work" });
  assert.deepEqual(mac, { source: "machine", path: "/Users/owner/Desktop/catalog-x-20s.webm", machine: "work" });
});

test("parseAttachVideoInput rejects URLs, non-video extensions, and bad sources", () => {
  assert.throws(() => parseAttachVideoInput({ source: "workspace", path: "https://evil.example/a.mp4" }));
  assert.throws(() => parseAttachVideoInput({ source: "workspace", path: "/home/user/secret.txt" }));
  assert.throws(() => parseAttachVideoInput({ source: "browser", path: "/tmp/a.mp4" }));
  assert.throws(() => parseAttachVideoInput({ source: "machine", path: "/tmp/bad\n.mp4" }));
});

test("safeVideoBasename strips directory prefix and control chars", () => {
  assert.equal(safeVideoBasename("/Users/owner/Desktop/catalog-x-20s.mp4"), "catalog-x-20s.mp4");
  assert.equal(safeVideoBasename("C:\\clips\\walkthrough.mov"), "walkthrough.mov");
});

test("detectVideoMime checks MP4, MOV, WebM magic bytes and rejects non-video", () => {
  const mp4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]); // ftypisom
  const mov = new Uint8Array([0, 0, 0, 0x14, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20]); // ftypqt  
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
  const text = new TextEncoder().encode("not a video file");
  assert.equal(detectVideoMime(mp4), "video/mp4");
  assert.equal(detectVideoMime(mov), "video/quicktime");
  assert.equal(detectVideoMime(webm), "video/webm");
  assert.equal(detectVideoMime(text), null);
});

test("parseByteRange handles open, bounded, suffix, and invalid ranges", () => {
  assert.equal(parseByteRange(null, 100), null);
  assert.deepEqual(parseByteRange("bytes=0-9", 100), { kind: "ok", start: 0, end: 9, length: 10 });
  assert.deepEqual(parseByteRange("bytes=50-", 100), { kind: "ok", start: 50, end: 99, length: 50 });
  assert.deepEqual(parseByteRange("bytes=-20", 100), { kind: "ok", start: 80, end: 99, length: 20 });
  assert.deepEqual(parseByteRange("bytes=100-120", 100), { kind: "invalid" });
  assert.deepEqual(parseByteRange("bytes=50-10", 100), { kind: "invalid" });
  assert.deepEqual(parseByteRange("bytes=0-1,2-3", 100), { kind: "invalid" });
});

test("readVideoBytesChunked reassembles multiple chunks cleanly", async () => {
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);
  const seen: string[] = [];
  const exec = async (cmd: string) => {
    seen.push(cmd);
    if (cmd.startsWith("wc -c")) return { exitCode: 0, stdout: `${payload.length}\n` };
    const m = /skip=(\d+)/.exec(cmd);
    assert.ok(m);
    const start = Number(m[1]) * 3;
    const slice = payload.subarray(start, start + 3);
    return { exitCode: 0, stdout: btoa(String.fromCharCode(...slice)) + "\n" };
  };
  const out = await readVideoBytesChunked(exec, "/tmp/my clip.mp4", { chunkBytes: 3, maxBytes: 100 });
  assert.deepEqual(Array.from(out), Array.from(payload));
  assert.equal(seen.length, 4); // wc + 3 chunks
  assert.match(seen[0], /'\/tmp\/my clip\.mp4'/);
});

test("readVideoBytesChunked fails fast when a chunk is truncated by stdout cap", async () => {
  const exec = async (cmd: string) => {
    if (cmd.startsWith("wc -c")) return { exitCode: 0, stdout: "10\n" };
    // Simulate stdout cap returning only 2 bytes for a 4-byte chunk
    return { exitCode: 0, stdout: btoa(String.fromCharCode(1, 2)) };
  };
  await assert.rejects(
    () => readVideoBytesChunked(exec, "/tmp/big.mp4", { chunkBytes: 4, maxBytes: 100 }),
    /Video chunk 0 truncated: expected 4 bytes, got 2/,
  );
});
