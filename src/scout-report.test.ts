import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildScoutAttentionPayloads, parseScoutReport } from "./scout-report";

describe("scout-report", () => {
  it("parses valid frontend findings, extracts session id, and rejects empty payloads", () => {
    assert.equal(parseScoutReport(null), null);
    assert.equal(parseScoutReport({ findings: [] }), null);
    const parsed = parseScoutReport({
      gitSha: "ca09e59f-2bb0-4049-b2ed-6a16aae65ed5",
      pathname: "/",
      search: "?session=b0b4881a-1111-2222-3333-444455556666",
      stateHash: "deadbeef",
      findings: [
        {
          id: "no_browser_errors",
          title: "No live browser error banners",
          severity: "high",
          detail: "voxl AddrInUse on /api/computers/browser/browser",
        },
        {
          id: "no_duplicate_fetches",
          title: "Duplicate GET bursts",
          severity: "low",
          detail: "GET /api/sessions",
        },
      ],
    });
    assert.ok(parsed);
    assert.equal(parsed.sessionId, "b0b4881a-1111-2222-3333-444455556666");
    assert.equal(parsed.findings.length, 2);

    const payloads = buildScoutAttentionPayloads(parsed);
    assert.equal(payloads.length, 1);
    assert.equal(payloads[0].title, "Scout caught no_browser_errors");
    assert.ok(payloads[0].dedupeKey.startsWith("scout:ca09e59f-2bb:no_browser_errors:"));
    assert.equal(payloads[0].href, "/?session=b0b4881a-1111-2222-3333-444455556666");
  });

  it("neutralizes cross-origin pathnames in href", () => {
    const parsed = parseScoutReport({
      gitSha: "abc12345",
      pathname: "//evil.example/x",
      search: "",
      findings: [{ id: "zero_console_errors", title: "Errors", severity: "high", detail: "TypeError: boom" }],
    });
    assert.ok(parsed);
    const payloads = buildScoutAttentionPayloads(parsed);
    assert.equal(payloads[0].href, "/");
  });
});

it('deduplicates storage peaks across draft IDs and counts without hiding other key families', () => {
  function fingerprint(count:number,key:string) {
    const report = parseScoutReport({gitSha:'abc12345',pathname:'/',findings:[{
      id:'no_storage_write_storm',title:'Storage',severity:'high',
      detail:'Storage write burst of '+count+' writes in 2s (last key: '+key+').',
    }]});
    assert.ok(report);
    return buildScoutAttentionPayloads(report)[0].dedupeKey;
  }
  assert.equal(fingerprint(22,'my-ax-draft:a'),fingerprint(23,'my-ax-draft:b'));
  assert.notEqual(fingerprint(22,'my-ax-draft:a'),fingerprint(22,'sidebar:a'));
});
