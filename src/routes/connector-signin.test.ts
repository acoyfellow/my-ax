import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { OAuthClientDO } from "../oauth-store";
import { requestOAuthJson } from "../oauth-upstream";
import { registerConnectorRoutes } from "./connectors";

const AUTH = "https://auth.example";
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function openConnectors() {
  const data = new Map<string, unknown>([["mcps:spore", {
    id: "spore", upstream: `${AUTH}/mcp`, description: "Spore", shape: "mcp",
    auth: { kind: "oauth-bearer", authorizationEndpoint: `${AUTH}/authorize`, tokenEndpoint: `${AUTH}/token`, registrationEndpoint: `${AUTH}/register`, clientId: "", resource: `${AUTH}/mcp` },
  }]]);
  const storage = {
    async get(key: string) { return data.get(key); },
    async put(key: string, value: unknown) { data.set(key, structuredClone(value)); },
    async delete(key: string) { return data.delete(key); },
    async list({ prefix = "" }: { prefix?: string } = {}) { return new Map([...data].filter(([key]) => key.startsWith(prefix))); },
  };
  const env = { MASTER_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", BRIDGE_BASE_URL: "https://app.example" } as Record<string, unknown>;
  const durable = Object.assign(Object.create(OAuthClientDO.prototype) as OAuthClientDO, { ctx: { storage, id: { name: "user:a@example.com", toString: () => "id" } }, env });
  env.OAUTH_CLIENT = { idFromName: (name: string) => name, get: () => ({ fetch: (url: string, init?: RequestInit) => durable.fetch(new Request(url, init)) }) };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("identity", { email: "a@example.com", sub: "a" } as never); await next(); });
  registerConnectorRoutes(app);
  return { data, get: (path: string, accept = "text/html,application/xhtml+xml") => app.request(`https://app.example${path}`, { headers: { accept } }, env as never) };
}

const answer = (routes: Record<string, () => Response>) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const make = routes[new URL(String(input)).pathname];
    if (!make) throw new TypeError("fetch failed");
    return make();
  }) as typeof fetch;
};
const page = (status: number) => () => new Response("<!doctype html><title>secret page</title>", { status, headers: { "content-type": "text/html" } });
const reasonOf = (response: Response) => {
  assert.equal(response.status, 302);
  const back = new URL(response.headers.get("location")!, "https://app.example");
  assert.equal(back.origin + back.pathname, "https://app.example/");
  assert.equal(back.searchParams.get("connector"), "spore");
  assert.equal(back.searchParams.get("result"), "error");
  return back.searchParams.get("reason")!;
};

test("a sign-in server without a registration page sends the user back with the address and status", async () => {
  const app = openConnectors();
  answer({ "/register": page(404) });
  assert.equal(reasonOf(await app.get("/api/connectors/spore/authorize")), `OAuth registration failed: ${AUTH}/register returned HTTP 404.`);
  assert.equal([...app.data.keys()].some((key) => key.startsWith("pending:")), false);

  const forCode = await app.get("/api/connectors/spore/authorize", "application/json");
  assert.equal(forCode.status, 502);
  const body = await forCode.json() as { error: { message: string; code: string } };
  assert.equal(body.error.code, "OAUTH_UPSTREAM_FAILED");
  assert.match(body.error.message, /register returned HTTP 404/);
});

test("every other broken registration answer is named too, and page contents never are", async () => {
  const app = openConnectors();
  for (const [make, expected] of [
    [page(200), /returned HTTP 200 without the JSON/],
    [() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }), /returned HTTP 302\./],
    [() => Response.json({}), /did not return a client_id/],
    [() => Response.json({ error: "invalid_redirect_uri", error_description: "not allowed" }, { status: 400 }), /returned HTTP 400 \(invalid_redirect_uri: not allowed\)/],
    [() => { throw new TypeError("fetch failed"); }, /could not be reached/],
  ] as const) {
    answer({ "/register": make });
    const reason = reasonOf(await app.get("/api/connectors/spore/authorize"));
    assert.match(reason, expected);
    assert.doesNotMatch(reason, /secret|doctype/);
  }
});

test("a working sign-in still goes to the provider, and a broken token page comes back as a reason", async () => {
  const app = openConnectors();
  answer({ "/register": () => Response.json({ client_id: "c1" }, { status: 201 }), "/token": page(404) });
  const out = await app.get("/api/connectors/spore/authorize");
  const to = new URL(out.headers.get("location")!);
  assert.equal(to.origin + to.pathname, `${AUTH}/authorize`);
  assert.equal(to.searchParams.get("client_id"), "c1");
  const callback = `/api/connectors/spore/callback?code=private-code&state=${to.searchParams.get("state")}`;

  assert.equal(reasonOf(await app.get(callback)), `OAuth token exchange failed: ${AUTH}/token returned HTTP 404.`);
  answer({ "/token": page(200) });
  assert.match(reasonOf(await app.get(callback)), /without the JSON/);
  answer({ "/token": () => Response.json({ token_type: "Bearer" }) });
  assert.match(reasonOf(await app.get(callback)), /did not return an access token/);
  assert.equal(app.data.has("tokens:spore"), false);

  answer({ "/token": () => Response.json({ access_token: "t", token_type: "Bearer", expires_in: 3600 }) });
  const done = await app.get(callback);
  assert.match(done.headers.get("location")!, /result=ok/);
  assert.equal(app.data.has("tokens:spore"), true);
});

test("a sign-in server that never answers is given up on", async () => {
  globalThis.fetch = ((_input: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
  })) as typeof fetch;
  const alive = setInterval(() => {}, 5);
  try {
    await assert.rejects(requestOAuthJson("OAuth registration", new URL(`${AUTH}/register?private=1`), {}, 20), { message: `OAuth registration failed: ${AUTH}/register did not answer in time.` });
  } finally {
    clearInterval(alive);
  }
});
