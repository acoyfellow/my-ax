import assert from "node:assert/strict";
import test from "node:test";
import { checkCredentialDumpCommand, collectRuntimeSecrets, scrubSecrets } from "./secret-scrubber";

test("collectRuntimeSecrets captures injected token env vars sorted longest first", () => {
  const secrets = collectRuntimeSecrets({
    GITHUB_TOKEN: "gh_tok_synthetic_value_123456",
    ASSAY_RELAY_TOKEN: "assay_synthetic_longer_value_987654321",
    SHORT_TOKEN: "tiny",
    NORMAL_FLAG: "not_a_secret_string_at_all",
  });
  assert.equal(secrets.length, 2);
  assert.equal(secrets[0].name, "ASSAY_RELAY_TOKEN");
  assert.equal(secrets[1].name, "GITHUB_TOKEN");
});

test("scrubSecrets redacts exact env values (raw, base64, url-encoded) and optional literals", () => {
  const synthetic = "synth_tok_XYZ_987654321+abc/def=";
  const b64 = Buffer.from(synthetic, "utf8").toString("base64");
  const enc = encodeURIComponent(synthetic);
  const secrets = [{ name: "GITHUB_TOKEN", value: synthetic }];
  const res = scrubSecrets(`raw=${synthetic} b64=${b64} enc=${enc} lit=CUSTOMSECRET99`, secrets, ["CUSTOMSECRET99"]);
  assert.equal(res.text.includes(synthetic), false);
  assert.equal(res.text.includes(b64), false);
  assert.equal(res.text.includes(enc), false);
  assert.equal(res.text.includes("CUSTOMSECRET99"), false);
  assert.ok(res.redactedCount >= 4);
  assert.ok(res.tags.includes("env:GITHUB_TOKEN"));
  assert.ok(res.tags.includes("literal"));
});

test("scrubSecrets catches GitHub, OpenAI, Anthropic, Slack, AWS, PEM, Bearer, and JWT patterns", () => {
  const samples: Array<[string, string]> = [
    ["github-token", "gh" + "p_" + "A".repeat(36)],
    ["github-token", "github_" + "pat_" + "B".repeat(30)],
    ["anthropic-key", "sk-ant-" + "C".repeat(28)],
    ["openai-key", "sk-" + "D".repeat(32)],
    ["slack-token", "xox" + "b-" + "123456-123456-abcdef"],
    ["aws-key", "AK" + "IA" + "IOSFODNN7EXAMPLE"],
    ["pem-private-key", "-----BEGIN " + "PRIVATE KEY-----\nabc\n-----END " + "PRIVATE KEY-----"],
    ["bearer-header", "Authorization: Bearer " + "E".repeat(28)],
    ["jwt", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567"],
  ];
  for (const [tag, val] of samples) {
    const res = scrubSecrets(`leak: ${val}`);
    assert.ok(res.redactedCount >= 1, `expected redaction for ${tag}`);
    assert.ok(res.tags.includes(tag), `expected tag ${tag}, got ${res.tags}`);
    assert.equal(res.text.includes(val), false, `raw value survived for ${tag}`);
  }
});

test("checkCredentialDumpCommand blocks credential dumps and allows normal commands", () => {
  assert.equal(checkCredentialDumpCommand("gh auth token").blocked, true);
  assert.equal(checkCredentialDumpCommand("env").blocked, true);
  assert.equal(checkCredentialDumpCommand("printenv").blocked, true);
  assert.equal(checkCredentialDumpCommand("printenv GITHUB_TOKEN").blocked, true);
  assert.equal(checkCredentialDumpCommand("echo \"$GH_TOKEN\"").blocked, true);
  assert.equal(checkCredentialDumpCommand("cat ~/.config/gh/hosts.yml").blocked, true);
  assert.equal(checkCredentialDumpCommand("cat ~/.wrangler/config/default.toml").blocked, true);
  assert.equal(checkCredentialDumpCommand("cat /proc/self/environ").blocked, true);
  assert.equal(checkCredentialDumpCommand("export -p").blocked, true);
  assert.equal(checkCredentialDumpCommand("git status").blocked, false);
  assert.equal(checkCredentialDumpCommand("gh pr list").blocked, false);
  assert.equal(checkCredentialDumpCommand("env SKIP_SECRETS=1 npm test").blocked, false);
  assert.equal(checkCredentialDumpCommand("npm run build:svelte").blocked, false);
});
