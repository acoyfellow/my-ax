import { strict as assert } from "node:assert";
import { test } from "node:test";
import { containPreview, MachinePreviews, MAX_MACHINE_PREVIEWS, parseHttpUpFrame, PREVIEW_CSP, PREVIEW_ERROR_HEADER, previewLocation, previewPort, previewRequestHeaders, type HttpDownFrame } from "./machine-preview";
import { base64ToBytes, bytesToBase64 } from "./machine-terminal";

const encode = (text: string) => bytesToBase64(new TextEncoder().encode(text));
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const GET = { port: 5173, method: "GET", path: "/", headers: [] as [string, string][], body: null };

function world(timeoutMs?: number) {
  const sent: HttpDownFrame[] = [];
  let laptop: { socket: Pick<WebSocket, "send">; generation: string } | null = { socket: { send: (data) => { sent.push(JSON.parse(data as string) as HttpDownFrame); } }, generation: "g1" };
  const previews = new MachinePreviews(() => laptop, timeoutMs);
  return { previews, sent, dropLaptop() { laptop = null; }, breakSocket() { laptop = { socket: { send: () => { throw new Error("closed"); } }, generation: "g1" }; } };
}

const failure = async (response: Response) => [response.status, response.headers.has(PREVIEW_ERROR_HEADER), await response.text()] as const;

test("only whole ports from 1024 to 65535 are accepted", () => {
  assert.deepEqual(["1024", "5173", "65535"].map(previewPort), [1024, 5173, 65535]);
  for (const bad of ["1023", "80", "0", "65536", "99999", "123456", "-3000", "3000.5", "03000", " 3000", "3e3", "0x1000", "3000@evil.example", "localhost:3000", "", null, undefined]) assert.equal(previewPort(bad), null, String(bad));
});

test("login, proxy and page-origin headers are stripped from the request", () => {
  const kept = previewRequestHeaders(new Headers({
    "Cf-Access-Jwt-Assertion": "s", "cf-access-token": "s", "CF-Connecting-IP": "s", Cookie: "CF_Authorization=s", Authorization: "Bearer s", Origin: "https://my.example",
    Referer: "https://my.example/s", "X-Forwarded-For": "s", "Sec-Fetch-Site": "same-origin", "X-Machinectl-User": "s", Accept: "text/html", "X-Custom": "kept",
  }));
  assert.deepEqual(kept, [["accept", "text/html"], ["x-custom", "kept"]]);
});

test("a response is contained: no cookies, no site data, its own sandbox policy", () => {
  const headers = new Headers({ "content-type": "text/html", "clear-site-data": "\"*\"", "content-security-policy": "sandbox allow-scripts allow-same-origin", "x-frame-options": "DENY", "service-worker-allowed": "/", "strict-transport-security": "max-age=1", refresh: "0;url=https://evil.example", "x-ok": "1" });
  headers.append("set-cookie", "CF_Authorization=evil; Path=/");
  headers.append("set-cookie", "b=2");
  const contained = containPreview(new Response("hi", { headers }), "work", 5173, "/");
  assert.ok(contained);
  assert.deepEqual(Object.fromEntries(contained.headers), { "cache-control": "private, no-store", "content-security-policy": PREVIEW_CSP, "content-type": "text/html", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-ok": "1" });
  assert.doesNotMatch(PREVIEW_CSP, /allow-same-origin|allow-top-navigation/);
});

test("redirects stay inside the preview, and any other target is refused", () => {
  const at = (location: string, path = "/a/b?x=1") => previewLocation(location, "work", 5173, path);
  assert.equal(at("/login?next=%2F#top"), "/api/machinectl/preview/work/5173/login?next=%2F#top");
  assert.equal(at("c"), "/api/machinectl/preview/work/5173/a/c");
  assert.equal(at("http://127.0.0.1:3000/x"), "/api/machinectl/preview/work/3000/x");
  assert.equal(at("http://localhost:5173"), "/api/machinectl/preview/work/5173/");
  assert.equal(at("/../../../../api/machines"), "/api/machinectl/preview/work/5173/api/machines");
  assert.equal(at("x", "//evil.example/y"), "/api/machinectl/preview/work/5173/evil.example/x");
  for (const bad of ["https://evil.example/", "//evil.example/", "http://192.0.2.1:5173/", "http://localhost/", "http://localhost:22/", "https://localhost:5173/", "javascript:alert(1)", "http://localhost.evil.example:5173/", "http://["]) assert.equal(at(bad), null, bad);
  assert.equal(containPreview(new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), "work", 5173, "/"), null);
});

test("a GET sends one http_req and streams the answer back", async () => {
  const { previews, sent } = world();
  const answer = previews.request({ ...GET, path: "/a?b=1", headers: [["accept", "text/html"]] });
  const { id } = sent[0];
  assert.deepEqual(sent, [{ type: "http_req", id, port: 5173, method: "GET", path: "/a?b=1", headers: [["accept", "text/html"]] }]);
  previews.fromLaptop("g1", { type: "http_res", id, status: 418, headers: [["x-kind", "teapot"], ["bad name", "x"], [PREVIEW_ERROR_HEADER, "forged"]] });
  const response = await answer;
  assert.equal(response.status, 418);
  assert.deepEqual([...response.headers], [["x-kind", "teapot"]]);
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  previews.fromLaptop("g1", { type: "http_res_data", id, data: bytesToBase64(bytes) });
  previews.fromLaptop("g1", { type: "http_res_data", id, data: bytesToBase64(bytes) });
  previews.fromLaptop("g1", { type: "http_res_end", id });
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.from([...bytes, ...bytes]));
  assert.equal(previews.size, 0);
});

test("a request body arrives whole and in bounded frames", async () => {
  const { previews, sent } = world();
  const body = new Uint8Array(200_000).map((_, index) => index % 251);
  const answer = previews.request({ ...GET, method: "POST", body: new Response(body).body });
  await tick();
  const [open, ...data] = sent;
  assert.equal(open.type === "http_req" && open.more, true);
  const chunks = data.map((frame) => frame.type === "http_req_data" ? base64ToBytes(frame.data)! : assert.fail(frame.type));
  assert.ok(chunks.every((chunk) => chunk.length <= 64 * 1024));
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(body));
  assert.deepEqual(data.at(-1), { type: "http_req_data", id: open.id, data: "", last: true });
  previews.fromLaptop("g1", { type: "http_res", id: open.id, status: 204, headers: [] });
  assert.equal((await answer).body, null);
});

test("an upload over the limit is a 413 and is cancelled on the machine", async () => {
  const { previews, sent } = world();
  const megabyte = new Uint8Array(1024 * 1024);
  let left = 12;
  const body = new ReadableStream<Uint8Array>({ pull(controller) { if (left-- > 0) controller.enqueue(megabyte); else controller.close(); } });
  assert.deepEqual((await failure(await previews.request({ ...GET, method: "POST", body }))).slice(0, 2), [413, true]);
  assert.equal(sent.at(-1)?.type, "http_cancel");
});

test("a response over the limit is cut off and cancelled", async () => {
  const { previews, sent } = world();
  const answer = previews.request(GET);
  const { id } = sent[0];
  previews.fromLaptop("g1", { type: "http_res", id, status: 200, headers: [] });
  const response = await answer;
  const read = assert.rejects(response.arrayBuffer(), /larger than the preview limit/);
  const chunk = bytesToBase64(new Uint8Array(700 * 1024));
  for (let index = 0; index < 16; index++) previews.fromLaptop("g1", { type: "http_res_data", id, data: chunk });
  await read;
  assert.equal(sent[1].type, "http_cancel");
  assert.equal(previews.size, 0);
});

test("the machine's refusals keep their status and reason", async () => {
  const { previews, sent } = world();
  for (const [status, expected] of [[502, 502], [504, 504], [403, 403], [200, 502]]) {
    const answer = previews.request(GET);
    previews.fromLaptop("g1", { type: "http_res", id: sent.at(-1)!.id, status, headers: [], error: "why" });
    assert.deepEqual(await failure(await answer), [expected, true, "why"]);
  }
  const odd = previews.request(GET);
  previews.fromLaptop("g1", { type: "http_res", id: sent.at(-1)!.id, status: 101, headers: [] });
  assert.equal((await odd).status, 502);
});

test("a machine that never answers is a 504, and the request is cancelled", async () => {
  const { previews, sent } = world(20);
  const [status, isError, message] = await failure(await previews.request(GET));
  assert.deepEqual([status, isError], [504, true]);
  assert.match(message, /update machinectl/);
  assert.deepEqual(sent.map((frame) => frame.type), ["http_req", "http_cancel"]);
});

test("losing the machine fails waiting requests and breaks half-read ones", async () => {
  const { previews, sent } = world();
  const waiting = previews.request(GET);
  const started = previews.request(GET);
  previews.fromLaptop("g1", { type: "http_res", id: sent[1].id, status: 200, headers: [] });
  const half = await started;
  const read = assert.rejects(half.text(), /gone/);
  previews.laptopGone("other", "gone");
  assert.equal(previews.size, 2);
  previews.laptopGone("g1", "gone");
  assert.deepEqual(await failure(await waiting), [502, true, "gone"]);
  await read;
  const offline = world();
  offline.dropLaptop();
  assert.equal((await offline.previews.request(GET)).status, 502);
  offline.breakSocket();
  assert.equal((await offline.previews.request(GET)).status, 502);
});

test("a closed browser tab cancels the request on the machine", async () => {
  const { previews, sent } = world();
  const answer = previews.request(GET);
  const { id } = sent[0];
  previews.fromLaptop("g1", { type: "http_res", id, status: 200, headers: [] });
  await (await answer).body?.cancel();
  assert.deepEqual(sent[1], { type: "http_cancel", id });
  previews.fromLaptop("g1", { type: "http_res_data", id, data: encode("late") });
  assert.equal(previews.size, 0);
});

test("a replaced connection or a malformed frame cannot answer a request", async () => {
  const { previews, sent } = world();
  const answer = previews.request(GET);
  const { id } = sent[0];
  previews.fromLaptop("old", { type: "http_res", id, status: 200, headers: [["x", "forged"]] });
  for (const bad of [null, "x", { type: "http_res" }, { type: "http_res", id, status: "200", headers: [] }, { type: "http_res", id, status: 200 }, { type: "http_res_data", id, data: 5 }, { type: "result", id }]) {
    assert.equal(parseHttpUpFrame(bad), null);
    previews.fromLaptop("g1", bad);
  }
  assert.equal(previews.size, 1);
  previews.fromLaptop("g1", { type: "http_res", id, status: 200, headers: [["x", "real"]] });
  assert.equal((await answer).headers.get("x"), "real");
});

test("too many open requests are refused", async () => {
  const { previews } = world();
  for (let index = 0; index < MAX_MACHINE_PREVIEWS; index++) void previews.request(GET);
  assert.equal((await previews.request(GET)).status, 429);
  previews.laptopGone("g1", "done");
});
