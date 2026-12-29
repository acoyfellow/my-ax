import assert from "node:assert/strict";
import test from "node:test";
import { blockedHost, blocklistRule, envBlocklist, navigationHost, parseBlocklist, readOwnerBlocklist, refuseBlockedNavigation, writeOwnerBlocklist } from "./bloodterm-blocklist";
import { BLOODTERM_RELEASE } from "./bloodterm-release.generated";
import { joinSockets } from "./bloodterm-socket";
import { testDb } from "./domain/test-db";

test("public pages are allowed when no list names them", () => {
  for (const address of [
    "https://example.com/", "http://example.com:8080/a?b=c", "github.com/oven-sh/bun", "news.ycombinator.com", "https://1.1.1.1/", "8.8.8.8",
    "http://172.15.0.1/", "http://172.32.0.1/", "http://192.169.0.1/", "http://11.0.0.1/", "http://169.253.0.1/",
    "http://[2606:4700:4700::1111]/", "http://[::ffff:1.1.1.1]/", "http://[64:ff9b::808:808]/", "http://[fec0::1]/",
    "https://localhost.example.com/", "https://notlocalhost/", "https://10.0.0.1.example.com/", "/test-injection", "/test-injection?x=http://127.0.0.1",
  ]) assert.equal(blockedHost(address, []), null, address);
});

test("this machine, private networks and cloud metadata are always blocked, however they are spelled", () => {
  for (const [address, host] of [
    ["http://169.254.169.254/latest/meta-data/", "169.254.169.254"], ["http://metadata.google.internal/", "metadata.google.internal"],
    ["http://METADATA.google.internal./", "metadata.google.internal"], ["localhost:3000", "localhost"], ["http://api.localhost/", "api.localhost"], ["https://LOCALHOST./", "localhost"],
    ["127.0.0.1", "127.0.0.1"], ["http://127.255.255.254/", "127.255.255.254"], ["http://10.1.2.3/", "10.1.2.3"],
    ["http://172.16.0.1/", "172.16.0.1"], ["http://172.31.255.255/", "172.31.255.255"], ["http://192.168.1.1/", "192.168.1.1"], ["http://0.0.0.0:8080/", "0.0.0.0"],
    ["http://2130706433/", "127.0.0.1"], ["http://0x7f.1/", "127.0.0.1"], ["http://0177.0.0.1/", "127.0.0.1"], ["http://127.1/", "127.0.0.1"], ["http://%31%32%37.0.0.1/", "127.0.0.1"], ["http://127。0。0。1/", "127.0.0.1"],
    ["http://user:pass@10.0.0.1/", "10.0.0.1"], ["http://example.com@127.0.0.1/", "127.0.0.1"], ["  http://127.0.0.1/  ", "127.0.0.1"], ["http:localhost", "localhost"],
    ["http://[::1]/", "[::1]"], ["http://[::]/", "[::]"], ["http://[0:0:0:0:0:0:0:1]/", "[::1]"], ["http://[fc00::1]/", "[fc00::1]"], ["http://[fdff:1::2]/", "[fdff:1::2]"], ["http://[fe80::1]/", "[fe80::1]"], ["http://[febf::1]/", "[febf::1]"],
    ["http://[::ffff:127.0.0.1]/", "[::ffff:7f00:1]"], ["http://[::ffff:169.254.169.254]/", "[::ffff:a9fe:a9fe]"], ["http://[::10.0.0.1]/", "[::a00:1]"], ["http://[64:ff9b::192.168.0.1]/", "[64:ff9b::c0a8:1]"],
  ]) assert.equal(blockedHost(address, []), host, address);
});

test("a name covers its subdomains, a wildcard only the subdomains, an address only itself", () => {
  const { hosts, invalid } = envBlocklist(" evil.com, *.ads.example,,EVIL.com., bücher.example, 203.0.113.7, [2001:db8::1] ");
  assert.deepEqual([hosts, invalid], [["evil.com", "*.ads.example", "xn--bcher-kva.example", "203.0.113.7", "[2001:db8::1]"], []]);
  for (const address of ["evil.com", "https://EVIL.com./x", "https://www.evil.com/", "https://a.ads.example/", "https://a.b.ads.example/", "https://bücher.example/", "http://203.0.113.7/", "http://[2001:db8:0::1]/"]) assert.ok(blockedHost(address, hosts), address);
  for (const address of ["https://notevil.com/", "https://evil.com.example/", "https://ads.example/", "https://badads.example/", "https://203.0.113.8/", "https://example.com/?u=evil.com", "https://example.com/#evil.com"]) assert.equal(blockedHost(address, hosts), null, address);
});

test("entries that are not hosts are reported, not guessed at", () => {
  for (const entry of ["*", "*.", "https://evil.com", "evil.com/path", "evil.com:8080", "a b.com", "*.*.com", "*evil.com", "user@evil.com", "*.127.0.0.1", "10.0.0.0/8", "[::1", ".evil.com"]) assert.equal(blocklistRule(entry), null, entry);
  assert.deepEqual(parseBlocklist(["evil.com", "https://x.test"]), { hosts: ["evil.com"], invalid: ["https://x.test"] });
  assert.deepEqual(envBlocklist(undefined), { hosts: [], invalid: [] });
});

test("addresses bloodterm refuses by itself are left to it", () => {
  for (const address of ["", undefined, null, "file:///etc/passwd", "javascript:alert(1)", "http://", "http://["]) assert.equal(navigationHost(address), null, String(address));
});

test("an address is read the same way as in the shipped bloodterm", async () => {
  const source = /export function normalizeUrl[\s\S]*?\n}/.exec(BLOODTERM_RELEASE.files["tab.mjs"])?.[0];
  assert.ok(source, "normalizeUrl moved; check navigationHost against the new code");
  const shipped = await import(`data:text/javascript,${encodeURIComponent(`const DEMO = "https://bloodterm.test";\n${source}`)}`) as { normalizeUrl(input: unknown): string };
  const host = (input: unknown) => {
    try {
      const { hostname } = new URL(shipped.normalizeUrl(input));
      return hostname === "bloodterm.test" ? null : hostname.replace(/\.+$/, "");
    } catch { return null; }
  };
  for (const input of ["evil.com", " EVIL.com. ", "evil.com:80/a", "localhost:3000", "http:evil.com", "http:127.0.0.1", "HTTP:\\\\evil.com", "//evil.com", "/evil.com", "\\evil.com", "user@evil.com", "ftp://evil.com", "view-source:https://evil.com", "http://ev\til.com", "0x7f000001", "[::1]", "1", 2130706433, ["http://evil.com"], "/test-injection@evil.com", "", null, {}]) assert.equal(navigationHost(input), host(input), JSON.stringify(input));
});

test("every message with an address is checked, and nothing else reads the list", async () => {
  let reads = 0;
  const rules = async () => { reads += 1; return ["evil.com"]; };
  for (const op of ["open", "go", "anything"]) {
    assert.deepEqual(await refuseBlockedNavigation(JSON.stringify({ op, id: 7, url: "www.evil.com/a" }), rules), { id: 7, ok: false, error: "Blocked by Bloodterm blocklist: www.evil.com" });
  }
  assert.ok(await refuseBlockedNavigation('{"op":"open","url":["http://127.0.0.1"]}', rules), "bloodterm turns a list into text too");
  assert.ok(await refuseBlockedNavigation('{"op":"open","url":"https://ok.test","url":"https://evil.com"}', rules), "the last of two addresses is the one that opens");
  assert.equal(await refuseBlockedNavigation('{"op":"open","url":"https://ok.test"}', rules), null);
  assert.equal(reads, 6);
  for (const message of ['{"op":"scroll","dy":9}', "null", "[]", "3", "not json", ""]) assert.equal(await refuseBlockedNavigation(message, rules), null, message);
  assert.equal(reads, 6);
  await assert.rejects(refuseBlockedNavigation('{"op":"open","url":"https://ok.test"}', async () => { throw new Error("D1 down"); }), /D1 down/);
});

test("each owner has their own saved list, and a damaged one is an error rather than an empty one", async () => {
  const db = testDb();
  const d1 = db as unknown as D1Database;
  assert.deepEqual(await readOwnerBlocklist(d1, "alice@example.com"), []);
  await writeOwnerBlocklist(d1, "Alice@example.com", ["evil.com"]);
  await writeOwnerBlocklist(d1, "alice@example.com", ["evil.com", "*.ads.example"]);
  assert.deepEqual(await readOwnerBlocklist(d1, "ALICE@example.com"), ["evil.com", "*.ads.example"]);
  assert.deepEqual(await readOwnerBlocklist(d1, "bob@example.com"), []);
  db.exec("UPDATE owner_preferences SET value_json = '{}'");
  await assert.rejects(readOwnerBlocklist(d1, "alice@example.com"), /damaged/);
});

class FakeSocket extends EventTarget {
  binaryType = "blob";
  sent: unknown[] = [];
  closed = 0;
  accept() {}
  send(data: unknown) { this.sent.push(data); }
  close() { this.closed += 1; }
  say(data: unknown) { this.dispatchEvent(new MessageEvent("message", { data })); }
}

test("the socket refuses blocked addresses in the page's own reply format and passes the rest on in order", async () => {
  const page = new FakeSocket(), bloodterm = new FakeSocket();
  let release = () => {};
  const slow = new Promise<void>((resolve) => { release = resolve; });
  joinSockets(page as unknown as WebSocket, bloodterm as unknown as WebSocket, (message) => refuseBlockedNavigation(message, async () => { await slow; return ["evil.com"]; }));
  assert.deepEqual([page.binaryType, bloodterm.binaryType], ["arraybuffer", "arraybuffer"]);
  const open = (id: number, url: string) => JSON.stringify({ op: "open", id, url });
  page.say(open(1, "https://ok.test"));
  page.say('{"op":"scroll","id":2}');
  page.say(open(3, "https://evil.com"));
  page.say(new TextEncoder().encode(open(4, "http://127.0.0.1")).buffer);
  const frame = new Uint8Array([1, 2, 3]).buffer;
  bloodterm.say(frame);
  release();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(bloodterm.sent, [open(1, "https://ok.test"), '{"op":"scroll","id":2}']);
  assert.equal(page.sent[0], frame);
  const replies = page.sent.slice(1).map((data) => {
    const buffer = data as ArrayBuffer;
    const length = new DataView(buffer).getUint32(0, true);
    assert.equal(buffer.byteLength, 4 + length);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  });
  assert.deepEqual(replies, [{ id: 3, ok: false, error: "Blocked by Bloodterm blocklist: evil.com" }, { id: 4, ok: false, error: "Blocked by Bloodterm blocklist: 127.0.0.1" }]);
  page.dispatchEvent(new Event("close"));
  assert.ok(bloodterm.closed > 0);
});

test("a list that cannot be read closes the socket instead of letting the address through", async () => {
  const page = new FakeSocket(), bloodterm = new FakeSocket();
  joinSockets(page as unknown as WebSocket, bloodterm as unknown as WebSocket, async () => { throw new Error("D1 down"); });
  page.say('{"op":"open","url":"https://ok.test"}');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(bloodterm.sent, []);
  assert.ok(page.closed > 0 && bloodterm.closed > 0);
});
