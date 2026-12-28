import assert from "node:assert/strict";
import test from "node:test";
import { AccessError, normalizeAccessIssuer, resolveAccessIssuerForTest, verifyAccessForHook, verifyAccessRequest } from "./auth";

function unsignedJwt(payload: Record<string, unknown>) {
  const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc(payload)}.`;
}

test("normalizes Cloudflare Access issuer URLs", () => {
  assert.equal(normalizeAccessIssuer("https://team.cloudflareaccess.com/"), "https://team.cloudflareaccess.com");
  assert.equal(normalizeAccessIssuer("http://team.cloudflareaccess.com"), null);
  assert.equal(normalizeAccessIssuer("not a url"), null);
  assert.equal(normalizeAccessIssuer(""), null);
});

test("rejects the JWT issuer when the configured issuer is malformed", () => {
  const token = unsignedJwt({ iss: "https://old-team.cloudflareaccess.com", aud: ["aud"] });
  assert.equal(resolveAccessIssuerForTest(token, "not a url"), null);
});

test("configured issuer wins when valid", () => {
  const token = unsignedJwt({ iss: "https://evil.example.com", aud: ["aud"] });
  assert.equal(resolveAccessIssuerForTest(token, "https://old-team.cloudflareaccess.com/"), "https://old-team.cloudflareaccess.com");
});

test("selects a token issuer from the configured migration allowlist", () => {
  const oldIssuer = "https://old-team.cloudflareaccess.com";
  const newIssuer = "https://new-team.cloudflareaccess.com";
  const configured = `${oldIssuer},${newIssuer}`;

  assert.equal(resolveAccessIssuerForTest(unsignedJwt({ iss: oldIssuer }), configured), oldIssuer);
  assert.equal(resolveAccessIssuerForTest(unsignedJwt({ iss: newIssuer }), configured), newIssuer);
  assert.equal(
    resolveAccessIssuerForTest(unsignedJwt({ iss: "https://evil.example.com" }), configured),
    null,
  );
});

test("dev bypass works for local loopback browser navigation", async () => {
  const identity = await verifyAccessRequest(new Request("http://localhost/api/health"), {
    ENVIRONMENT: "dev",
    CF_ACCESS_ISS: "",
    CF_ACCESS_AUD: "",
    DEV_USER_EMAIL: "Dev@Localhost",
  });
  assert.equal(identity.email, "dev@localhost");
  assert.equal(identity.sub, "dev-Dev@Localhost");
});

test("dev bypass also accepts the miniflare/proxy runtime signal", async () => {
  const identity = await verifyAccessRequest(new Request("http://localhost/api/health", { headers: { "MF-Original-URL": "http://localhost/api/health" } }), {
    ENVIRONMENT: "dev",
    CF_ACCESS_ISS: "",
    CF_ACCESS_AUD: "",
    DEV_USER_EMAIL: "Dev@Localhost",
  });
  assert.equal(identity.email, "dev@localhost");
  assert.equal(identity.sub, "dev-Dev@Localhost");
});

test("blank Access config with dev email fails closed outside local runtime", async () => {
  await assert.rejects(
    verifyAccessRequest(new Request("https://my-ax.coey.dev/api/health"), {
      ENVIRONMENT: "dev",
      CF_ACCESS_ISS: "",
      CF_ACCESS_AUD: "",
      DEV_USER_EMAIL: "dev@localhost",
    }),
    (err) => err instanceof AccessError && err.tag === "NoAccessJwt",
  );
});

test("prod-like blank Access config does not bypass dev email", async () => {
  await assert.rejects(
    verifyAccessRequest(new Request("https://my-ax.coey.dev/api/health"), {
      ENVIRONMENT: "production",
      CF_ACCESS_ISS: "",
      CF_ACCESS_AUD: "",
      DEV_USER_EMAIL: "dev@localhost",
      MINIFLARE: "1",
    }),
    (err) => err instanceof AccessError && err.tag === "NoAccessJwt",
  );
});

test("user and hook authentication require an explicit nonblank Access audience", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected JWKS request"); });
  const issuer = "https://issuer.example.test";
  const req = new Request("https://app.example.test/api", {
    headers: { "Cf-Access-Jwt-Assertion": unsignedJwt({ iss: issuer, aud: ["app"] }) },
  });
  for (const CF_ACCESS_AUD of [undefined, "", "  "]) {
    const env = { CF_ACCESS_ISS: issuer, CF_ACCESS_AUD };
    for (const verify of [verifyAccessRequest, verifyAccessForHook]) {
      await assert.rejects(verify(req, env), (err) => err instanceof AccessError && err.tag === "InvalidAccessAudience");
    }
  }
  // Missing configuration must not opt a local runtime into the explicit blank dev bypass.
  await assert.rejects(verifyAccessRequest(new Request("http://localhost/api"), {
    ENVIRONMENT: "dev", DEV_USER_EMAIL: "local@example.test", CF_ACCESS_ISS: "",
  }), (err) => err instanceof AccessError && err.tag === "NoAccessJwt");
  assert.equal(fetch.mock.callCount(), 0);
});
