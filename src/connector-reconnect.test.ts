import assert from "node:assert/strict";
import test from "node:test";
import { callMcpWithReconnectRetry, isTransientMcpDisconnectError } from "./connector-agent";

test("isTransientMcpDisconnectError identifies cold/hibernating disconnects and excludes aborts and app errors", () => {
  assert.equal(isTransientMcpDisconnectError(new Error("Not connected")), true);
  assert.equal(isTransientMcpDisconnectError(new Error('MCP "assay" is not connected')), true);
  assert.equal(isTransientMcpDisconnectError(new Error("Transport closed unexpectedly")), true);
  assert.equal(isTransientMcpDisconnectError(new Error("Connection closed by peer")), true);
  assert.equal(isTransientMcpDisconnectError(new Error("read ECONNRESET")), true);

  assert.equal(isTransientMcpDisconnectError(new DOMException("Killed by owner", "AbortError")), false);
  assert.equal(isTransientMcpDisconnectError(new Error("Killed by owner")), false);
  assert.equal(isTransientMcpDisconnectError(new Error("Invalid arguments: id is required")), false);
  assert.equal(isTransientMcpDisconnectError(new Error("401 Unauthorized")), false);
});

test("callMcpWithReconnectRetry reconnects and retries exactly once on transient Not connected", async () => {
  const invokedWith: string[] = [];
  const reconnectedFrom: string[] = [];
  const retries: Array<{ previousServerId: string; nextServerId: string }> = [];

  const result = await callMcpWithReconnectRetry({
    serverId: "assay-stale",
    invoke: async (serverId) => {
      invokedWith.push(serverId);
      if (invokedWith.length === 1) throw new Error("Not connected");
      return { ok: true, serverId };
    },
    reconnect: async (staleId) => {
      reconnectedFrom.push(staleId);
      return "assay-fresh";
    },
    onRetry: (info) => {
      retries.push({ previousServerId: info.previousServerId, nextServerId: info.nextServerId });
    },
  });

  assert.deepEqual(result, { ok: true, serverId: "assay-fresh" });
  assert.deepEqual(invokedWith, ["assay-stale", "assay-fresh"]);
  assert.deepEqual(reconnectedFrom, ["assay-stale"]);
  assert.deepEqual(retries, [{ previousServerId: "assay-stale", nextServerId: "assay-fresh" }]);
});

test("callMcpWithReconnectRetry does not retry non-transient errors or aborted calls", async () => {
  let reconnectCalls = 0;

  await assert.rejects(
    () =>
      callMcpWithReconnectRetry({
        serverId: "assay-1",
        invoke: async () => {
          throw new Error("Invalid schema");
        },
        reconnect: async () => {
          reconnectCalls += 1;
          return "assay-2";
        },
      }),
    /Invalid schema/,
  );
  assert.equal(reconnectCalls, 0);

  const controller = new AbortController();
  controller.abort(new DOMException("Killed by owner", "AbortError"));
  await assert.rejects(
    () =>
      callMcpWithReconnectRetry({
        serverId: "assay-1",
        signal: controller.signal,
        invoke: async () => {
          throw new Error("Not connected");
        },
        reconnect: async () => {
          reconnectCalls += 1;
          return "assay-2";
        },
      }),
    /Not connected/,
  );
  assert.equal(reconnectCalls, 0);
});

test("callMcpWithReconnectRetry caps retries at 1 when disconnect persists", async () => {
  let invokeCalls = 0;
  let reconnectCalls = 0;

  await assert.rejects(
    () =>
      callMcpWithReconnectRetry({
        serverId: "assay-1",
        invoke: async () => {
          invokeCalls += 1;
          throw new Error("Not connected");
        },
        reconnect: async () => {
          reconnectCalls += 1;
          return "assay-2";
        },
      }),
    /Not connected/,
  );

  assert.equal(invokeCalls, 2);
  assert.equal(reconnectCalls, 1);
});
