import { strict as assert } from "node:assert";
import { test } from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { testDb } from "../domain/test-db";
import { admitMachine, approveMachine } from "../machine-pairing";
import { registerTerminalRoutes } from "./terminal";

const OWNER = "owner@example.com";

async function setup(online: string[]) {
  const db = testDb();
  for (const name of ["work", "air"]) {
    await admitMachine(db as unknown as D1Database, OWNER, name);
    await approveMachine(db as unknown as D1Database, OWNER, name);
  }
  await admitMachine(db as unknown as D1Database, OWNER, "pending");
  const opened: Array<{ host: string; url: URL; user: string | null; upgrade: string | null }> = [];
  const hosts = {
    idFromName: (name: string) => name,
    get: (host: string) => ({
      async fetch(input: Request | string) {
        const request = new Request(input);
        const url = new URL(request.url);
        if (url.pathname === "/status") return Response.json({ connected: online.includes(host.split("#")[1]), tools: [] });
        opened.push({ host, url, user: request.headers.get("X-Machinectl-User"), upgrade: request.headers.get("Upgrade") });
        return new Response("opened");
      },
    }),
  };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { c.set("identity", { email: "Owner@Example.com" } as AppEnv["Variables"]["identity"]); await next(); });
  registerTerminalRoutes(app);
  const get = (query: string, headers: Record<string, string> = { Upgrade: "websocket" }) => app.request(`/api/machinectl/terminal${query}`, { headers }, { DB: db, MACHINE_HOST: hosts } as unknown as AppEnv["Bindings"]);
  return { get, opened };
}

test("the route opens the named machine with a bounded size and the signed-in owner", async () => {
  const { get, opened } = await setup(["work", "air"]);
  const response = await get("?machine=work&cols=120&rows=9999&session=pi", { Upgrade: "websocket", "X-Machinectl-User": "someone-else@example.com" });
  assert.equal(await response.text(), "opened");
  assert.equal(opened.length, 1);
  assert.equal(opened[0].host, `${OWNER}#work`);
  assert.equal(opened[0].url.pathname, "/terminal");
  assert.deepEqual(Object.fromEntries(opened[0].url.searchParams), { cols: "120", rows: "200", session: "pi" });
  assert.equal(opened[0].user, OWNER);
  assert.equal(opened[0].upgrade, "websocket");
});

test("the session defaults to main, and the only online machine needs no name", async () => {
  const { get, opened } = await setup(["air"]);
  await get("");
  assert.equal(opened[0].host, `${OWNER}#air`);
  assert.deepEqual(Object.fromEntries(opened[0].url.searchParams), { cols: "80", rows: "24", session: "main" });
});

test("a plain GET, a bad session, and an unavailable machine are refused before the machine is touched", async () => {
  const { get, opened } = await setup(["work", "air"]);
  const refusal = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];
  assert.deepEqual(await refusal(await get("?machine=work", {})), [426, "UPGRADE_REQUIRED"]);
  assert.deepEqual(await refusal(await get("?machine=work&session=a%3Bb")), [400, "BAD_SESSION"]);
  assert.deepEqual(await refusal(await get("")), [409, "MACHINE_NOT_AVAILABLE"]);
  assert.deepEqual(await refusal(await get("?machine=nope")), [409, "MACHINE_NOT_AVAILABLE"]);
  assert.deepEqual(await refusal(await get("?machine=pending")), [409, "MACHINE_NOT_AVAILABLE"]);
  assert.equal(opened.length, 0);
});
