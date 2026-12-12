// routes/mcps.ts — Bring-Your-Own MCP server CRUD + probe.
//
//   POST   /api/mcps/probe   probe a URL, return discovered metadata
//   GET    /api/mcps         list this user's BYO MCPs
//   POST   /api/mcps         add an MCP (server re-probes the URL)
//   DELETE /api/mcps/:id     remove an MCP + clear its tokens

import { Effect } from "effect";
import type { Hono } from "hono";
import type { AppEnv } from "../app-env";
import { validateBlankBoardPassport, validateSporeCrewPassport } from "../builder-loop";
import type { Connector } from "../connectors";
import { oauthStoreFor } from "../oauth-store";
import { isValidEd25519PrivateJwk } from "../pi-engine/crew-signer";
import { probeMcp } from "../mcp-probe";
import { safePublicHttpUrl } from "../public-url";
import type { ApiResponse } from "../types";

type AddMcpBody = {
  url?: string;
  id?: string;
  displayName?: string;
  bearerToken?: string;
  scheme?: "blank-key" | "spore-crew" | "bearer";
  box?: string;
  agentId?: string;
  signingKeyJwk?: JsonWebKey;
};

function slugifyPassportId(rawId: string | undefined, url: string, scheme: string): string {
  const candidate = (rawId ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  if (candidate) return candidate;
  const host = new URL(url).hostname.replace(/^mcp\./, "").split(".")[0] ?? scheme;
  return `${host}-${scheme}`.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 48) || "passport";
}

export function registerMcpsCrudRoutes(app: Hono<AppEnv>) {
  // POST /api/mcps/probe — read-only probe. Figures out OAuth metadata
  // and verifies the URL speaks MCP. Returns a fully-formed Connector
  // record OR an error explaining what's missing. Does NOT add the MCP
  // to the user's registry — the caller does that via POST /api/mcps.
  app.post("/api/mcps/probe", async (c) => {
    let body: { url?: string };
    try {
      body = await c.req.json<{ url?: string }>();
    } catch {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: "Body must be JSON: {url: string}", code: "BAD_REQUEST" },
          next_actions: [],
        },
        400,
      );
    }
    if (!body.url || typeof body.url !== "string") {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: "Field `url` is required", code: "BAD_REQUEST" },
          next_actions: [],
        },
        400,
      );
    }
    const result = await Effect.runPromise(probeMcp(body.url));
    if (!result.ok) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: result.detail, code: result.error.toUpperCase() },
          next_actions: [],
        },
        400,
      );
    }
    return c.json<ApiResponse>({
      ok: true,
      command: c.req.path,
      result: {
        connector: result.connector,
        dcrAvailable: result.dcrAvailable,
        mcpConfirmed: result.mcpConfirmed,
        serverName: result.serverName ?? null,
      },
      next_actions: [
        {
          command: `POST /api/mcps`,
          description: "Persist this MCP for the current user",
        },
      ],
    });
  });

  // GET /api/mcps — list this user's BYO MCPs.
  app.get("/api/mcps", async (c) => {
    try {
      const store = oauthStoreFor(c);
      const mcps = await store.listUserMcps(c.get("identity").email);
      return c.json<ApiResponse>({
        ok: true,
        command: c.req.path,
        result: { mcps },
        next_actions: [],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return c.json<ApiResponse>({
        ok: false,
        command: c.req.path,
        error: { code: "USER_MCPS_UNAVAILABLE", message: `Custom MCP list unavailable: ${message}` },
        next_actions: [{ command: "GET /api/mcps", description: "Retry custom MCP loading" }],
      }, 503);
    }
  });

  // POST /api/mcps — add an MCP. Body must include a `url`; the server
  // re-probes (rather than trusting a Connector record from the client)
  // to keep auth metadata fresh + tamper-proof.
  app.post("/api/mcps", async (c) => {
    let body: AddMcpBody;
    try {
      body = await c.req.json<AddMcpBody>();
    } catch {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: "Body must be JSON: {url: string}", code: "BAD_REQUEST" },
          next_actions: [],
        },
        400,
      );
    }
    if (!body.url) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: "Field `url` is required", code: "BAD_REQUEST" },
          next_actions: [],
        },
        400,
      );
    }
    if (typeof body.bearerToken === "string" && body.bearerToken.trim().length > 0) {
      const token = body.bearerToken.trim();
      const scheme = body.scheme ?? (token.startsWith("blk.") ? "blank-key" : token.startsWith("spk_") ? "spore-crew" : "bearer");
      const safeUrl = safePublicHttpUrl(body.url, { httpsOnly: true });
      if (!safeUrl) {
        return c.json<ApiResponse>(
          { ok: false, command: c.req.path, error: { message: "Passport MCP URL must be a public https URL", code: "BAD_REQUEST" }, next_actions: [] },
          400,
        );
      }
      let box: string | undefined;
      let agentId: string | undefined;
      try {
        if (scheme === "blank-key") {
          validateBlankBoardPassport({ url: safeUrl.toString(), key: token });
        } else if (scheme === "spore-crew") {
          if (!body.signingKeyJwk) {
            throw new Error("Spore crew passport requires signingKeyJwk (Ed25519 private key JWK)");
          }
          const validated = validateSporeCrewPassport({
            url: safeUrl.toString(),
            token,
            agentId: body.agentId ?? "",
            box: body.box ?? "",
            privateKeyJwk: body.signingKeyJwk,
          });
          box = validated.box;
          agentId = validated.agentId;
        } else if (body.signingKeyJwk && !isValidEd25519PrivateJwk(body.signingKeyJwk)) {
          throw new Error("signingKeyJwk must be a valid Ed25519 private key JWK");
        }
      } catch (err) {
        return c.json<ApiResponse>(
          { ok: false, command: c.req.path, error: { message: err instanceof Error ? err.message : String(err), code: "BAD_REQUEST" }, next_actions: [] },
          400,
        );
      }
      const connector: Connector = {
        id: slugifyPassportId(body.id, safeUrl.toString(), scheme),
        upstream: safeUrl.toString(),
        description: body.displayName?.trim() || `Scoped ${scheme} MCP`,
        auth: { kind: "bearer", scheme, ...(box ? { box } : {}), ...(agentId ? { agentId } : {}) },
        shape: "mcp",
        displayName: body.displayName?.trim() || undefined,
      };
      const store = oauthStoreFor(c);
      const email = c.get("identity").email;
      try {
        const persisted = await store.addUserMcp(email, connector);
        const imported = await store.importToken(email, persisted.id, {
          accessToken: token,
          expiresIn: 0,
          tokenType: "Bearer",
          scope: scheme,
        });
        if (!imported.ok) {
          await store.removeUserMcp(email, persisted.id).catch(() => undefined);
          return c.json<ApiResponse>(
            { ok: false, command: c.req.path, error: { message: imported.error, code: "TOKEN_STORE_FAILED" }, next_actions: [] },
            400,
          );
        }
        if (body.signingKeyJwk && isValidEd25519PrivateJwk(body.signingKeyJwk)) {
          await store.setSigningKey(email, persisted.id, {
            agentId: (agentId ?? body.agentId ?? persisted.id).trim(),
            privateKeyJwk: body.signingKeyJwk,
            ...(box ? { box } : {}),
            createdAt: Date.now(),
          });
        }
        return c.json<ApiResponse>({
          ok: true,
          command: c.req.path,
          result: { connector: persisted, authorized: true, hasSigningKey: Boolean(body.signingKeyJwk) },
          next_actions: [],
        });
      } catch (err) {
        return c.json<ApiResponse>(
          { ok: false, command: c.req.path, error: { message: String((err as Error).message), code: "CONFLICT" }, next_actions: [] },
          409,
        );
      }
    }
    const probe = await Effect.runPromise(probeMcp(body.url));
    if (!probe.ok) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: probe.detail, code: probe.error.toUpperCase() },
          next_actions: [],
        },
        400,
      );
    }
    const store = oauthStoreFor(c);
    try {
      const persisted = await store.addUserMcp(
        c.get("identity").email,
        probe.connector,
      );
      return c.json<ApiResponse>({
        ok: true,
        command: c.req.path,
        result: { connector: persisted },
        next_actions: [
          {
            command: `GET /api/connectors/${persisted.id}/authorize`,
            description: "Authorize the new MCP via OAuth",
          },
        ],
      });
    } catch (err) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: String((err as Error).message), code: "CONFLICT" },
          next_actions: [],
        },
        409,
      );
    }
  });

  // DELETE /api/mcps/:id — remove a BYO MCP + any tokens.
  app.delete("/api/mcps/:id", async (c) => {
    const id = c.req.param("id");
    const store = oauthStoreFor(c);
    try {
      await store.removeUserMcp(c.get("identity").email, id);
      return c.json<ApiResponse>({
        ok: true,
        command: c.req.path,
        result: { id, removed: true },
        next_actions: [],
      });
    } catch (err) {
      return c.json<ApiResponse>(
        {
          ok: false,
          command: c.req.path,
          error: { message: String((err as Error).message), code: "NOT_FOUND" },
          next_actions: [],
        },
        404,
      );
    }
  });

  app.patch("/api/mcps/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<{ displayName?: unknown }>().catch(() => ({ displayName: undefined }));
    if (typeof body.displayName !== "string") {
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { message: "Field `displayName` is required", code: "BAD_REQUEST" }, next_actions: [] }, 400);
    }
    try {
      const connector = await oauthStoreFor(c).renameUserMcp(c.get("identity").email, id, body.displayName);
      return c.json<ApiResponse>({ ok: true, command: c.req.path, result: { connector }, next_actions: [] });
    } catch (err) {
      const message = String((err as Error).message);
      return c.json<ApiResponse>({ ok: false, command: c.req.path, error: { message, code: /not found/.test(message) ? "NOT_FOUND" : "BAD_REQUEST" }, next_actions: [] }, /not found/.test(message) ? 404 : 400);
    }
  });
}
