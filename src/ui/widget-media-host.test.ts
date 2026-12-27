import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { ARTIFACT_RUNTIME_JS } from "../artifact-runtime";
import { installWidgetMediaHost, MAX_MEDIA_BYTES, MAX_MEDIA_LOADS, parseMediaRequest } from "./widget-media-host";

const WIDGET = "a1619d50-efd4-48ef-b35c-1631e8a87f89";
const FILM = "4c510841-9338-4e64-a971-c65d6dce2fa1";
const FILM_2 = "4f25b0cb-e7fd-4c4e-be13-d450870e7b58";
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

type Reply = { type: string; callId: string; ok: boolean; blob?: Blob; error?: string };

/** The real host and the real widget runtime, joined by a fake postMessage. */
function stage(respond: (url: string) => Response | Promise<Response>, frameSrc = `/api/artifacts/${WIDGET}/preview?inline=1`) {
  const widget = new JSDOM("<!doctype html><body></body>", { url: "https://widget.example/" });
  const urls: string[] = [];
  const replies: Reply[] = [];
  const listeners: Array<(event: unknown) => void> = [];
  const widgetListeners: Array<(event: unknown) => void> = [];
  const parent = { postMessage: (data: unknown) => listeners.forEach((fn) => fn({ data, source: frameWindow })) };
  const frameWindow = {
    parent,
    addEventListener: (type: string, fn: (event: unknown) => void) => { if (type === "message") widgetListeners.push(fn); },
    postMessage: (data: Reply) => { replies.push(data); widgetListeners.forEach((fn) => fn({ data, source: parent })); },
  } as Record<string, any>;
  const frames = [{ contentWindow: frameWindow, getAttribute: (name: string) => (name === "src" ? frameSrc : null) }];
  const host = {
    document: { querySelectorAll: () => frames },
    addEventListener: (_: string, fn: (event: unknown) => void) => listeners.push(fn),
    removeEventListener: (_: string, fn: (event: unknown) => void) => listeners.splice(listeners.indexOf(fn), 1),
    fetch: async (url: string) => { urls.push(url); return respond(url); },
  };
  const stop = installWidgetMediaHost(host as unknown as Window);
  let made = 0;
  new Function("window", "document", "location", "MutationObserver", "IntersectionObserver", "ResizeObserver", "URL", ARTIFACT_RUNTIME_JS)(
    frameWindow, widget.window.document, { search: "" }, widget.window.MutationObserver, undefined, undefined,
    { createObjectURL: () => `blob:null/${++made}` },
  );
  return { doc: widget.window.document, frameWindow, frames, parent, urls, replies, stop, host };
}
const film = () => new Response("film", { headers: { "content-type": "video/mp4" } });

test("a widget's plain <video src> is filled from bytes the page fetched", async () => {
  const s = stage(film);
  s.doc.body.innerHTML = `<video src="/api/artifacts/${FILM}" controls></video>`;
  await settle();
  const video = s.doc.querySelector("video")!;
  assert.deepEqual(s.urls, [`/api/artifacts/${WIDGET}/media/${FILM}`]);
  assert.equal(video.getAttribute("src"), "blob:null/1");
  assert.equal(await s.replies[0].blob!.text(), "film");

  // Switching films, then back: the first one is not fetched again.
  video.setAttribute("src", `/api/artifacts/${FILM_2}`);
  await settle();
  assert.equal(video.getAttribute("src"), "blob:null/2");
  video.setAttribute("src", `/api/artifacts/${FILM}`);
  await settle();
  assert.equal(video.getAttribute("src"), "blob:null/1");
  assert.equal(s.urls.length, 2);
});

test("switching quickly never shows the film that finished late", async () => {
  let releaseFirst = () => {};
  const s = stage((url) => (url.endsWith(FILM) ? new Promise<Response>((resolve) => { releaseFirst = () => resolve(film()); }) : film()));
  s.doc.body.innerHTML = `<video src="/api/artifacts/${FILM}"></video>`;
  await settle();
  const video = s.doc.querySelector("video")!;
  video.setAttribute("src", `/api/artifacts/${FILM_2}`);
  await settle();
  const second = video.getAttribute("src");
  releaseFirst();
  await settle();
  assert.match(second!, /^blob:/);
  assert.equal(video.getAttribute("src"), second);
});

test("pictures, posters and <source> work; other addresses are left alone", async () => {
  const s = stage((url) => new Response("x", { headers: { "content-type": url.endsWith(FILM) ? "image/png" : "video/mp4" } }));
  s.doc.body.innerHTML = `<img src="/api/artifacts/${FILM}"><video poster="/api/artifacts/${FILM}"><source src="/api/artifacts/${FILM_2}"></video><img id="out" src="https://example.com/a.png">`;
  await settle();
  assert.match(s.doc.querySelector("img")!.getAttribute("src")!, /^blob:/);
  assert.match(s.doc.querySelector("video")!.getAttribute("poster")!, /^blob:/);
  assert.match(s.doc.querySelector("source")!.getAttribute("src")!, /^blob:/);
  assert.equal(s.doc.querySelector("#out")!.getAttribute("src"), "https://example.com/a.png");
  assert.equal(s.urls.length, 2);
});

test("a refusal, a page of text, or a file that is too big never reaches the widget", async () => {
  for (const response of [
    () => new Response("no", { status: 404 }),
    () => new Response("<h1>sign in</h1>", { headers: { "content-type": "text/html" } }),
    () => new Response("x", { headers: { "content-type": "video/mp4", "content-length": String(MAX_MEDIA_BYTES + 1) } }),
  ]) {
    const s = stage(response);
    s.doc.body.innerHTML = `<video src="/api/artifacts/${FILM}"></video>`;
    await settle();
    assert.equal(s.replies.length, 1);
    assert.equal(s.replies[0].ok, false);
    assert.equal(s.replies[0].blob, undefined);
    assert.equal(s.doc.querySelector("video")!.getAttribute("data-media-error"), "1");
  }
});

test("only a widget frame on the page is answered, under its own id", async () => {
  const stranger = stage(film);
  stranger.frames.length = 0;
  stranger.parent.postMessage({ type: "my-ax:media-request", callId: "c", mediaId: FILM });
  await settle();
  assert.deepEqual(stranger.urls, []);

  const otherApp = stage(film, "https://evil.example/api/artifacts/" + WIDGET + "/preview");
  otherApp.parent.postMessage({ type: "my-ax:media-request", callId: "c", mediaId: FILM });
  await settle();
  assert.deepEqual(otherApp.urls, []);

  const liar = stage(film);
  liar.parent.postMessage({ type: "my-ax:media-request", callId: "c", mediaId: FILM, widgetId: FILM_2, artifactId: FILM_2 });
  await settle();
  assert.deepEqual(liar.urls, [`/api/artifacts/${WIDGET}/media/${FILM}`]);
});

test("a widget closed while a film loads gets nothing", async () => {
  let release = () => {};
  const s = stage(() => new Promise<Response>((resolve) => { release = () => resolve(film()); }));
  s.parent.postMessage({ type: "my-ax:media-request", callId: "c", mediaId: FILM });
  await settle();
  s.frames.length = 0;
  release();
  await settle();
  assert.equal(s.replies.length, 0);
});

test("few files load at once, and all of them arrive", async () => {
  let now = 0;
  let most = 0;
  const s = stage(async () => { now += 1; most = Math.max(most, now); await settle(); now -= 1; return film(); });
  for (let i = 0; i < 7; i += 1) s.parent.postMessage({ type: "my-ax:media-request", callId: "c" + i, mediaId: FILM });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(most, MAX_MEDIA_LOADS);
  assert.equal(s.replies.filter((reply) => reply.ok).length, 7);
});

test("two bundles on one page answer once", async () => {
  const s = stage(film);
  installWidgetMediaHost(s.host as unknown as Window);
  s.parent.postMessage({ type: "my-ax:media-request", callId: "c", mediaId: FILM });
  await settle();
  assert.equal(s.replies.length, 1);
});

test("requests must be well formed", () => {
  const good = { type: "my-ax:media-request", callId: "c", mediaId: FILM };
  assert.ok(parseMediaRequest(good));
  for (const bad of [null, "x", { ...good, type: "other" }, { ...good, callId: "" }, { ...good, callId: "x".repeat(101) }, { ...good, mediaId: "../../sessions" }, { ...good, mediaId: FILM + "/x" }]) {
    assert.equal(parseMediaRequest(bad), null);
  }
});
