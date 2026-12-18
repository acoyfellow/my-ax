#!/usr/bin/env node

import { spawn } from "node:child_process";
import { clearStoredOAuth, getAuthHeader, getAuthStatus, runDeviceLogin } from "./my-ax-oauth.mjs";

const APP = process.env.MY_AX_ORIGIN;
if (!APP) {
  console.error("MY_AX_ORIGIN env var required (e.g. https://ax.example.com)");
  process.exit(2);
}
const MCP = `${APP.replace(/\/$/, "")}/api/mcp`;

const command = process.argv[2];

function tryOpenBrowser(url) {
  if (process.argv.includes("--no-open") || process.env.SSH_CONNECTION || process.env.SSH_TTY) {
    return;
  }
  if (process.platform === "darwin") {
    const child = spawn("open", [url], { stdio: "ignore", detached: true });
    child.unref();
  }
}

if (command === "login") {
  try {
    const stored = await runDeviceLogin(APP, { openUrl: tryOpenBrowser });
    const mins = Math.max(1, Math.round((stored.expires_at - Date.now()) / 60_000));
    process.stderr.write(
      `Signed in to ${APP} via Managed OAuth (access token ~${mins}m, silent refresh ${stored.refresh_token ? "enabled" : "unavailable"}).\n`,
    );
    process.exit(0);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

if (command === "status") {
  process.stdout.write(`${JSON.stringify(getAuthStatus(APP), null, 2)}\n`);
  process.exit(0);
}

if (command === "logout") {
  const removed = clearStoredOAuth(APP);
  process.stdout.write(removed ? `Cleared stored OAuth credentials for ${APP}\n` : `No stored OAuth credentials for ${APP}\n`);
  process.exit(0);
}

let sessionId = null;
let buffer = "";

function write(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function postMcp(message, auth) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    [auth.headerName]: auth.headerValue,
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;
  return fetch(MCP, { method: "POST", headers, body: JSON.stringify(message) });
}

async function forward(message) {
  let auth = await getAuthHeader(APP);
  let response = await postMcp(message, auth);
  if (response.status === 401 && auth.source === "oauth") {
    auth = await getAuthHeader(APP, { forceRefresh: true, staleAccessToken: auth.accessToken });
    response = await postMcp(message, auth);
  }
  const nextSession = response.headers.get("mcp-session-id");
  if (nextSession) sessionId = nextSession;
  const body = await response.text();
  if (!response.ok) throw new Error(`my-ax MCP HTTP ${response.status}: ${body.slice(0, 300)}`);
  if (!body.trim()) return null;
  if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const data = body.split(/\r?\n/).find((line) => line.startsWith("data:"))?.slice(5).trim();
    return data ? JSON.parse(data) : null;
  }
  return JSON.parse(body);
}

async function handle(line) {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: error.message } });
  }
  const notification = message.id === undefined || message.id === null;
  try {
    const response = await forward(message);
    if (!notification && response) write(response);
  } catch (error) {
    if (!notification) write({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32000, message: error.message } });
  }
}

process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) {
  buffer += chunk;
  while (true) {
    const newline = buffer.indexOf("\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    await handle(line);
  }
}
if (buffer.trim()) await handle(buffer);
