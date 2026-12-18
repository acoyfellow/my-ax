import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_SKEW_MS = 60_000;
const STALE_LOCK_MS = 30_000;
const LOCK_WAIT_MS = 10_000;

export function normalizeOrigin(raw) {
  const url = new URL(raw);
  return url.origin;
}

export function defaultStateDir() {
  return process.env.MY_AX_STATE_DIR?.trim() || join(homedir(), ".local", "share", "my-ax");
}

function originHash(origin) {
  return createHash("sha256").update(normalizeOrigin(origin)).digest("hex").slice(0, 16);
}

export function statePaths(origin, stateDir = defaultStateDir()) {
  const key = originHash(origin);
  return {
    dir: stateDir,
    clientFile: join(stateDir, `oauth-client-${key}.json`),
    tokenFile: join(stateDir, `oauth-token-${key}.json`),
    lockDir: join(stateDir, `oauth-refresh-${key}.lock`),
  };
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function readJsonFile(path) {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function writeSecretJson(path, value) {
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try { chmodSync(temp, 0o600); } catch {}
  renameSync(temp, path);
  try { chmodSync(path, 0o600); } catch {}
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRefreshLock(lockDir, fn, nowFn = () => Date.now(), sleepFn = sleep) {
  const deadline = nowFn() + LOCK_WAIT_MS;
  let acquired = false;
  while (!acquired) {
    try {
      mkdirSync(lockDir, { mode: 0o700 });
      acquired = true;
    } catch (err) {
      if (err && err.code !== "EEXIST") throw err;
      try {
        const st = statSync(lockDir);
        if (nowFn() - st.mtimeMs > STALE_LOCK_MS) {
          rmSync(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {}
      if (nowFn() >= deadline) {
        throw new Error("Timed out waiting for OAuth token refresh lock");
      }
      await sleepFn(50);
    }
  }
  try {
    return await fn();
  } finally {
    try { rmSync(lockDir, { recursive: true, force: true }); } catch {}
  }
}

export async function discoverOAuth(origin, fetchFn = fetch) {
  const clean = normalizeOrigin(origin);
  const res = await fetchFn(`${clean}/.well-known/oauth-authorization-server`);
  if (!res.ok) {
    throw new Error(`OAuth discovery failed for ${clean} (HTTP ${res.status})`);
  }
  const meta = await res.json();
  if (!meta?.token_endpoint || !meta?.device_authorization_endpoint) {
    throw new Error(`OAuth metadata for ${clean} is missing required endpoints`);
  }
  return {
    origin: clean,
    issuer: String(meta.issuer || clean),
    token_endpoint: String(meta.token_endpoint),
    device_authorization_endpoint: String(meta.device_authorization_endpoint),
    registration_endpoint: meta.registration_endpoint ? String(meta.registration_endpoint) : null,
  };
}

export async function ensureClient(origin, options = {}) {
  const clean = normalizeOrigin(origin);
  const stateDir = options.stateDir ?? defaultStateDir();
  const fetchFn = options.fetchFn ?? fetch;
  const paths = statePaths(clean, stateDir);
  ensureDir(paths.dir);

  const envClientId = options.clientId ?? process.env.MY_AX_OAUTH_CLIENT_ID?.trim();
  const cached = readJsonFile(paths.clientFile);
  if (
    cached &&
    cached.origin === clean &&
    cached.client_id &&
    cached.token_endpoint &&
    cached.device_authorization_endpoint &&
    (!envClientId || cached.client_id === envClientId)
  ) {
    return cached;
  }

  const meta = await discoverOAuth(clean, fetchFn);
  if (envClientId) {
    const record = { ...meta, client_id: envClientId };
    writeSecretJson(paths.clientFile, record);
    return record;
  }
  if (!meta.registration_endpoint) {
    throw new Error(`No registration_endpoint advertised for ${clean}; set MY_AX_OAUTH_CLIENT_ID`);
  }

  const regRes = await fetchFn(meta.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: options.clientName ?? "my-ax-mcp-proxy",
      token_endpoint_auth_method: "none",
      grant_types: [DEVICE_GRANT, "refresh_token"],
      response_types: [],
      redirect_uris: ["http://127.0.0.1/callback"],
    }),
  });
  if (!regRes.ok) {
    const detail = (await regRes.text().catch(() => "")).slice(0, 240);
    throw new Error(`OAuth dynamic client registration failed (HTTP ${regRes.status})${detail ? `: ${detail}` : ""}`);
  }
  const reg = await regRes.json();
  if (!reg?.client_id) {
    throw new Error("OAuth client registration returned no client_id");
  }
  const record = { ...meta, client_id: String(reg.client_id) };
  writeSecretJson(paths.clientFile, record);
  return record;
}

function buildStoredToken(origin, clientId, payload, previousRefreshToken, nowMs) {
  const accessToken = typeof payload?.access_token === "string" ? payload.access_token.trim() : "";
  if (!accessToken) throw new Error("OAuth token response missing access_token");
  const expiresInSec = Number(payload?.expires_in);
  const ttlMs = Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec * 1000 : 15 * 60 * 1000;
  const refreshToken = typeof payload?.refresh_token === "string" && payload.refresh_token.trim()
    ? payload.refresh_token.trim()
    : (previousRefreshToken || null);
  return {
    origin: normalizeOrigin(origin),
    client_id: clientId,
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: typeof payload?.token_type === "string" ? payload.token_type : "Bearer",
    expires_at: nowMs + ttlMs,
    updated_at: nowMs,
  };
}

export function isTokenFresh(token, nowMs = Date.now(), skewMs = REFRESH_SKEW_MS) {
  return Boolean(
    token &&
    typeof token.access_token === "string" &&
    token.access_token.length > 0 &&
    typeof token.expires_at === "number" &&
    token.expires_at - nowMs > skewMs,
  );
}

export async function refreshAccessToken(origin, options = {}) {
  const clean = normalizeOrigin(origin);
  const stateDir = options.stateDir ?? defaultStateDir();
  const fetchFn = options.fetchFn ?? fetch;
  const nowFn = options.nowFn ?? (() => Date.now());
  const sleepFn = options.sleepFn ?? sleep;
  const forceRefresh = Boolean(options.forceRefresh);
  const staleAccessToken = options.staleAccessToken ?? null;
  const paths = statePaths(clean, stateDir);
  ensureDir(paths.dir);

  return withRefreshLock(
    paths.lockDir,
    async () => {
      const current = readJsonFile(paths.tokenFile);
      if (!current) {
        throw new Error("No stored OAuth token to refresh");
      }
      if (
        isTokenFresh(current, nowFn()) &&
        (!forceRefresh || (staleAccessToken && current.access_token !== staleAccessToken))
      ) {
        return current;
      }
      if (!current.refresh_token) {
        throw new Error("Stored OAuth token has expired and has no refresh_token");
      }
      const client = await ensureClient(clean, {
        stateDir,
        fetchFn,
        clientId: current.client_id,
      });
      const res = await fetchFn(client.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          client_id: client.client_id,
          refresh_token: current.refresh_token,
          resource: clean,
        }),
      });
      const text = await res.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch {}
      if (!res.ok) {
        const reason = payload?.error_description || payload?.error || text.slice(0, 200);
        throw new Error(`OAuth token refresh failed (HTTP ${res.status}): ${reason}`);
      }
      const updated = buildStoredToken(clean, client.client_id, payload, current.refresh_token, nowFn());
      writeSecretJson(paths.tokenFile, updated);
      return updated;
    },
    nowFn,
    sleepFn,
  );
}

export async function runDeviceLogin(origin, options = {}) {
  const clean = normalizeOrigin(origin);
  const stateDir = options.stateDir ?? defaultStateDir();
  const fetchFn = options.fetchFn ?? fetch;
  const nowFn = options.nowFn ?? (() => Date.now());
  const sleepFn = options.sleepFn ?? sleep;
  const log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
  const openUrl = options.openUrl ?? null;
  const paths = statePaths(clean, stateDir);
  ensureDir(paths.dir);

  const client = await ensureClient(clean, { stateDir, fetchFn, clientId: options.clientId });
  const deviceRes = await fetchFn(client.device_authorization_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.client_id,
      resource: clean,
    }),
  });
  const deviceText = await deviceRes.text();
  let deviceData = null;
  try { deviceData = JSON.parse(deviceText); } catch {}
  if (!deviceRes.ok || !deviceData?.device_code || !deviceData?.user_code || !deviceData?.verification_uri) {
    const reason = deviceData?.error_description || deviceData?.error || deviceText.slice(0, 240);
    throw new Error(`Device authorization failed (HTTP ${deviceRes.status}): ${reason}`);
  }

  const verifyLink = deviceData.verification_uri_complete || deviceData.verification_uri;
  log(`Approve sign-in for ${clean}:`);
  log(`  URL:  ${verifyLink}`);
  log(`  Code: ${deviceData.user_code}`);
  if (openUrl) {
    try { await openUrl(verifyLink); } catch {}
  }

  let intervalSec = Number(deviceData.interval) > 0 ? Number(deviceData.interval) : 5;
  const expiresInSec = Number(deviceData.expires_in) > 0 ? Number(deviceData.expires_in) : 600;
  const deadline = nowFn() + expiresInSec * 1000;

  while (nowFn() < deadline) {
    await sleepFn(intervalSec * 1000);
    const tokenRes = await fetchFn(client.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: DEVICE_GRANT,
        client_id: client.client_id,
        device_code: deviceData.device_code,
      }),
    });
    const text = await tokenRes.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch {}
    if (tokenRes.ok && payload?.access_token) {
      const stored = buildStoredToken(clean, client.client_id, payload, null, nowFn());
      writeSecretJson(paths.tokenFile, stored);
      return stored;
    }
    const errCode = payload?.error;
    if (errCode === "authorization_pending") continue;
    if (errCode === "slow_down") {
      intervalSec += 5;
      continue;
    }
    if (errCode === "access_denied") {
      throw new Error("Sign-in request was denied in the browser.");
    }
    if (errCode === "expired_token") {
      throw new Error("Device authorization code expired. Run login again.");
    }
    throw new Error(`Device token poll failed (HTTP ${tokenRes.status}): ${payload?.error_description || errCode || text.slice(0, 200)}`);
  }
  throw new Error("Device authorization timed out waiting for approval.");
}

function defaultCloudflaredToken(origin) {
  try {
    const token = execFileSync("cloudflared", ["access", "token", `--app=${origin}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15_000,
    }).trim();
    return token || null;
  } catch {
    return null;
  }
}

export async function getAuthHeader(origin, options = {}) {
  const clean = normalizeOrigin(origin);
  const stateDir = options.stateDir ?? defaultStateDir();
  const fetchFn = options.fetchFn ?? fetch;
  const nowFn = options.nowFn ?? (() => Date.now());
  const sleepFn = options.sleepFn ?? sleep;
  const cloudflaredTokenFn = options.cloudflaredTokenFn ?? defaultCloudflaredToken;
  const forceRefresh = Boolean(options.forceRefresh);
  const staleAccessToken = options.staleAccessToken ?? null;
  const paths = statePaths(clean, stateDir);
  const stored = readJsonFile(paths.tokenFile);

  if (stored) {
    if (!forceRefresh && isTokenFresh(stored, nowFn())) {
      return {
        headerName: "authorization",
        headerValue: `Bearer ${stored.access_token}`,
        accessToken: stored.access_token,
        source: "oauth",
      };
    }
    if (stored.refresh_token) {
      try {
        const refreshed = await refreshAccessToken(clean, {
          stateDir,
          fetchFn,
          nowFn,
          sleepFn,
          forceRefresh,
          staleAccessToken,
        });
        return {
          headerName: "authorization",
          headerValue: `Bearer ${refreshed.access_token}`,
          accessToken: refreshed.access_token,
          source: "oauth",
        };
      } catch (refreshError) {
        const cfFallback = cloudflaredTokenFn(clean);
        if (cfFallback) {
          return {
            headerName: "cf-access-token",
            headerValue: cfFallback,
            accessToken: cfFallback,
            source: "cloudflared",
          };
        }
        throw new Error(
          `my-ax OAuth session expired (${refreshError instanceof Error ? refreshError.message : String(refreshError)}). Run: my-ax-mcp-proxy login`,
        );
      }
    }
  }

  const cfToken = cloudflaredTokenFn(clean);
  if (cfToken) {
    return {
      headerName: "cf-access-token",
      headerValue: cfToken,
      accessToken: cfToken,
      source: "cloudflared",
    };
  }

  throw new Error(`my-ax login required for ${clean}. Run: my-ax-mcp-proxy login`);
}

export function clearStoredOAuth(origin, stateDir = defaultStateDir()) {
  const paths = statePaths(normalizeOrigin(origin), stateDir);
  let removed = false;
  for (const file of [paths.tokenFile, paths.clientFile]) {
    try {
      if (existsSync(file)) {
        unlinkSync(file);
        removed = true;
      }
    } catch {}
  }
  return removed;
}

export function getAuthStatus(origin, stateDir = defaultStateDir(), nowMs = Date.now()) {
  const clean = normalizeOrigin(origin);
  const paths = statePaths(clean, stateDir);
  const stored = readJsonFile(paths.tokenFile);
  if (!stored) {
    return {
      origin: clean,
      authenticated: false,
      mode: "none",
      hasRefreshToken: false,
      expiresInSec: 0,
      clientId: readJsonFile(paths.clientFile)?.client_id ?? null,
    };
  }
  const expiresInSec = Math.max(0, Math.round((Number(stored.expires_at || 0) - nowMs) / 1000));
  return {
    origin: clean,
    authenticated: true,
    mode: "oauth",
    fresh: isTokenFresh(stored, nowMs),
    hasRefreshToken: Boolean(stored.refresh_token),
    expiresInSec,
    clientId: stored.client_id ?? null,
  };
}
