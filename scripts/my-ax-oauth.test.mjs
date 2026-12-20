import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  clearStoredOAuth,
  getAuthHeader,
  getAuthStatus,
  refreshAccessToken,
  runDeviceLogin,
  statePaths,
} from "./my-ax-oauth.mjs";

const ORIGIN = "https://my.ax.example";

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), "my-ax-oauth-test-"));
}

test("runDeviceLogin handles discovery, registration, slow_down, and stores 0600 token", async () => {
  const dir = makeTempDir();
  try {
    let pollCount = 0;
    const sleeps = [];
    const logs = [];
    const fakeFetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return Response.json({
          issuer: "https://org.cloudflareaccess.com",
          token_endpoint: "https://org.cloudflareaccess.com/cdn-cgi/access/oauth/token",
          device_authorization_endpoint: "https://org.cloudflareaccess.com/cdn-cgi/access/oauth/device_authorization",
          registration_endpoint: "https://org.cloudflareaccess.com/cdn-cgi/access/oauth/registration",
        });
      }
      if (url.endsWith("/registration")) {
        const body = JSON.parse(String(init.body));
        assert.deepEqual(body.grant_types, ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"]);
        return Response.json({ client_id: "cid-123" }, { status: 201 });
      }
      if (url.endsWith("/device_authorization")) {
        const params = new URLSearchParams(String(init.body));
        assert.equal(params.get("client_id"), "cid-123");
        assert.equal(params.get("resource"), ORIGIN);
        return Response.json({
          device_code: "dev-secret-1",
          user_code: "ABC-DEF",
          verification_uri: "https://org.cloudflareaccess.com/device",
          verification_uri_complete: "https://org.cloudflareaccess.com/device?user_code=ABC-DEF",
          expires_in: 600,
          interval: 5,
        });
      }
      if (url.endsWith("/token")) {
        pollCount += 1;
        if (pollCount === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
        if (pollCount === 2) return Response.json({ error: "slow_down" }, { status: 400 });
        return Response.json({
          access_token: "oauth:tok-1",
          refresh_token: "ref-1",
          expires_in: 900,
          token_type: "Bearer",
        });
      }
      return new Response("unexpected", { status: 500 });
    };

    const stored = await runDeviceLogin(ORIGIN, {
      stateDir: dir,
      fetchFn: fakeFetch,
      nowFn: () => 1_700_000_000_000,
      sleepFn: async (ms) => { sleeps.push(ms); },
      log: (line) => { logs.push(line); },
    });

    assert.equal(stored.access_token, "oauth:tok-1");
    assert.equal(stored.refresh_token, "ref-1");
    assert.deepEqual(sleeps, [5000, 5000, 10000]);
    assert.ok(logs.some((line) => line.includes("ABC-DEF")));

    const { tokenFile } = statePaths(ORIGIN, dir);
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600);

    const status = getAuthStatus(ORIGIN, dir, 1_700_000_000_000);
    assert.equal(status.authenticated, true);
    assert.equal(status.hasRefreshToken, true);
    assert.equal(status.expiresInSec, 900);
    assert.equal(JSON.stringify(status).includes("oauth:tok-1"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent expired proxy processes deduplicate refresh_token rotation under the lock", async () => {
  const dir = makeTempDir();
  try {
    let now = 1_700_000_000_000;
    let refreshCalls = 0;
    const fakeFetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return Response.json({
          issuer: "https://org.cloudflareaccess.com",
          token_endpoint: "https://org.cloudflareaccess.com/cdn-cgi/access/oauth/token",
          device_authorization_endpoint: "https://org.cloudflareaccess.com/cdn-cgi/access/oauth/device_authorization",
          registration_endpoint: "https://org.cloudflareaccess.com/cdn-cgi/access/oauth/registration",
        });
      }
      if (url.endsWith("/registration")) return Response.json({ client_id: "cid-1" }, { status: 201 });
      if (url.endsWith("/device_authorization")) {
        return Response.json({
          device_code: "dc-1",
          user_code: "XYZ-123",
          verification_uri: "https://org.cloudflareaccess.com/device",
          expires_in: 600,
          interval: 1,
        });
      }
      if (url.endsWith("/token")) {
        const params = new URLSearchParams(String(init.body));
        if (params.get("grant_type") === "urn:ietf:params:oauth:grant-type:device_code") {
          return Response.json({ access_token: "oauth:initial", refresh_token: "ref-initial", expires_in: 300 });
        }
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 40));
        return Response.json({
          access_token: `oauth:rotated-${refreshCalls}`,
          refresh_token: `ref-rotated-${refreshCalls}`,
          expires_in: 900,
        });
      }
      return new Response("unexpected", { status: 500 });
    };

    await runDeviceLogin(ORIGIN, {
      stateDir: dir,
      fetchFn: fakeFetch,
      nowFn: () => now,
      sleepFn: async () => {},
      log: () => {},
    });

    now += 280_000;

    const results = await Promise.all([
      getAuthHeader(ORIGIN, { stateDir: dir, fetchFn: fakeFetch, nowFn: () => now, cloudflaredTokenFn: () => null }),
      getAuthHeader(ORIGIN, { stateDir: dir, fetchFn: fakeFetch, nowFn: () => now, cloudflaredTokenFn: () => null }),
      getAuthHeader(ORIGIN, { stateDir: dir, fetchFn: fakeFetch, nowFn: () => now, cloudflaredTokenFn: () => null }),
    ]);

    assert.equal(refreshCalls, 1);
    for (const auth of results) {
      assert.equal(auth.headerName, "authorization");
      assert.equal(auth.headerValue, "Bearer oauth:rotated-1");
      assert.equal(auth.source, "oauth");
    }

    const forced = await refreshAccessToken(ORIGIN, {
      stateDir: dir,
      fetchFn: fakeFetch,
      nowFn: () => now,
      forceRefresh: true,
      staleAccessToken: "oauth:rotated-1",
    });
    assert.equal(refreshCalls, 2);
    assert.equal(forced.access_token, "oauth:rotated-2");
    assert.equal(clearStoredOAuth(ORIGIN, dir), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("falls back to cloudflared when no OAuth token is stored yet", async () => {
  const dir = makeTempDir();
  try {
    const auth = await getAuthHeader(ORIGIN, {
      stateDir: dir,
      cloudflaredTokenFn: () => "cf-jwt-legacy",
    });
    assert.equal(auth.headerName, "cf-access-token");
    assert.equal(auth.headerValue, "cf-jwt-legacy");
    assert.equal(auth.source, "cloudflared");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
