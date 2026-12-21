# Architecture

The request path starts in `src/index.tsx`; session state, execution providers, and storage branch from there. Files appear below in dependency order.

| File | What it owns |
|---|---|
| `src/index.tsx` | Hono app composition plus non-session top-level routes. |
| `src/routes/sessions.ts` | Session CRUD, export, inbound injection, ticket routes, and conversation-attached artifact cleanup. |
| `src/check-in.ts` + `src/routes/check-in.ts` | Owner check-in read model over Attention, jobs, and run receipts. |
| `src/artifacts.ts` + `src/routes/artifacts.ts` | One-off Svelte artifact compile/storage path plus owner-scoped preview/index routes. |
| `src/auth.ts` | Verifies the Cloudflare Access JWT (when configured); attaches `identity` to the request context. |
| `src/pi-engine/pi-chat-agent.ts` | `PiChatAgent` Durable Object, one per conversation. It runs the pi durable harness: chat, tools, turn recovery, compaction, and the D1 conversation index. |
| `src/pi-engine/mcp-tools.ts` | Exposes the owner's MCP connector tools to pi chats as deferred tools named `mcp__<server>__<tool>`. The model finds them with `tool_search`, so they do not fill every prompt. |
| `src/pi-engine/span-log.ts` + `src/pi-engine/span-store.ts` | Turn traces. The harness telemetry hook writes one span per turn, phase, model request, and tool call to Workers Logs (`ev: "pi.span"`) and, in one batch per turn, to the D1 `pi_spans` table. |
| `src/pi-engine/brain-tools.ts` | `brain_query`, a chat tool that answers fixed questions over the owner's `pi_spans` rows: slowest steps, tool use, model cost, errors, and a chat timeline. |
| `src/named-computer.ts` + `src/named-computer-object.ts` + `src/routes/computers.ts` | Named persistent computers (for example `desk`). Each is its own Sandbox with a desktop screen the owner can watch, R2 snapshots, and idle shutdown. |
| `src/agent-tree.ts` + `src/agent-tree-tools.ts` | `spawn_child` and `wait_child`. A parent chat starts a full pi child chat with tools, and the child reports back when it is done. |
| `src/connector-agent.ts` | `ConnectorAgent`, one per owner. It holds the native MCP connections that pi chats and the MCP explorer call. |
| `src/saved-recipe-run.ts` | Runs a saved recipe in-process with the caller's tool context and appends its run receipt. |
| `src/think-workspace.ts` | Adapts file reads and writes to the real Sandbox `/home/user` workspace. |
| `src/notify.ts` + `src/push.ts` | Owner-scoped Web Push transport and agent-notification delivery. |
| `src/browser-tools.ts` | Cloudflare Browser Run `browser_open` tool and inline replay-receipt payload. |
| `src/routes/browser.ts` | Replay page and server-side Browser Run recording retrieval for rrweb playback. |
| `src/routes/mcp.ts` | Direct MCP coordinator: bounded Code Mode orchestration for owner chat sessions, owner-scoped one-off push delivery through `notify_owner`, and one explicit Run Receipt connected-laptop observation tool. |
| `src/saved-recipes.ts` + `src/routes/recipes.ts` | Owner-approved saved `work_code` recipes. They run only against an owned session, reuse the normal Work Code Mode bridge, and append start/terminal Run Receipt events. |
| `src/llm.ts` + `src/models.ts` | Model/provider routing helpers and the operator-controlled catalog. |
| `src/tools.ts` | Product-native tool allowlist plus host handlers used by Work Code Mode. |
| `src/work-tools.ts` | Unified `work_search` + `work_code` dispatcher over My AX Workspace, My Machine, the live-UI Page connector, and a codemode namespace, with location-tagged call receipts. |
| `src/ui/page-registry.ts` + `src/ui/artifact-tools.ts` | Live-UI Page connector verbs (`page.*`, resolved over the chat WebSocket) plus the artifact self-registration registry that lets a created artifact propose scoped tools the agent then invokes. |
| `src/jobs.ts` + `src/job-service.ts` + `src/recurring-job-run.ts` + `src/routes/jobs.ts` | Native recurring-prompt scheduling, shared owner-scoped CRUD/evidence service, and one terminalization path for scheduled/manual runs and owner-visible receipts. |
| `src/run-receipts.ts` + `src/routes/runs.tsx` | Shared owner-scoped Run Receipt event append primitive, v0 CRUD/events, and read-only board; events are explicitly appended, not automatically captured. |
| `src/connectors.ts` | Connector registry. Public engine ships empty; users add their own MCPs in Settings, then Connectors. |
| `src/oauth-store.ts` | `OAuthClientDO` — per-user encrypted-at-rest OAuth token storage with proactive refresh. |
| `src/bridge.ts` | Mints scoped per-call tickets, attaches upstream auth, writes audit receipts. |
| `src/workspace.ts` | Workspace restore/snapshot orchestration around Sandbox backups. |
| `src/computer-workspace.ts` | Legacy owner-scoped Durable Object storage class. The binding and class export remain only to preserve stored data until an explicit migration removes them. It is not exposed to the model or product API. |
| `src/views/` | Server-rendered JSX shells: `Layout`, `BetaPage` (the single-root app served at `/` and `/beta`), `CapabilitiesPage`. They render the `<head>` + Svelte 5 mount points that hydrate on load. The legacy multi-mount `ChatPage` is retired. |
| `src/ui/` | Svelte client: app shell, chat runtime, sessions, settings, connectors, Attention, and allowlisted result widgets. Old `delegate_many` results in a transcript still render as compact child snapshots. |
| `migrations/` | D1 schema migrations. |

The chat surface has no hand-written `.js` files. Everything in `public/static/` is fonts, generated CSS, and brand assets.


## Runtime Topology

```
Browser
  |  HTTPS (Cloudflare Access JWT enforced at the edge, when configured)
  v
<your-host> (Worker `my-ax`)
  |-> USER_AGENT / UserAgent DO  -- one durable root per user: job alarms, desk fan-out
  |-> CONNECTOR_AGENT / ConnectorAgent DO -- one per user: native MCP connections
  |-> PI_CHAT / PiChatAgent DO   -- one per conversation: pi harness chat, recovery, compaction
  |            |
  |            |-> OAuthClientDO  -- per-user encrypted OAuth bearers used to register native Agent.mcp tools
  |            |-> Sandbox DO     -- per-user persistent My AX Workspace
  |            |      `- /home/user -> container-local workspace restored from R2 snapshots
  |            |-> ComputerWorkspace DO -- legacy storage binding retained for migration safety only
  |            |-> Worker Loader  -- bounded Work Code Mode dispatcher
  |            |      |- workspace.* -> My AX Workspace
  |            |      |- machine.*   -> outbound Machinectl relay
  |            |      `- page.*      -> live browser UI (over the chat WS)
  |            |-> D1 `my-ax-db` -- session registry, conversation mirror, snapshots, FTS memory, push subs, Attention, jobs, artifact index, run receipts
  |            |-> R2 uploads     -- owner-scoped image attachments + screenshot/Svelte artifact objects
  |            |-> Browser Run    -- public-page browser sessions + native rrweb recording receipts
  |            `-> Models         -- curated operator-controlled models
  |
  |-> NamedComputer DO          -- one per named computer: Sandbox with a viewable desktop screen
  |-> WorkspaceHub DO           -- owner change fan-out to open browser tabs
  |-> MachineHost DO            -- per-user outbound-connected physical laptop relay
  `-> User-added MCP servers    -- native MCP tools forwarded per-user (Settings, then Connectors)
```

## Bindings Reference

Wrangler bindings (see `wrangler.jsonc`):

| Binding | Type | Purpose |
|---|---|---|
| `AI` | Workers AI | Reasoning model calls (optionally routed through AI Gateway for observability) |
| `USER_AGENT` | Durable Object (`UserAgent`) | One durable root per user. It owns recurring job alarms and fans desk frames out to the owner's chats. |
| `PI_CHAT` | Durable Object (`PiChatAgent`) | One pi conversation per instance |
| `CONNECTOR_AGENT` | Durable Object (`ConnectorAgent`) | One per user. It holds native MCP connections. |
| `OAUTH_CLIENT` | Durable Object (`OAuthClientDO`) | One instance per user — encrypted bearer vault feeding native `Agent.mcp` registrations |
| `MACHINE_HOST` | Durable Object (`MachineHost`) | One outbound-connected physical laptop relay per user |
| `SANDBOX` | Durable Object (`Sandbox` from @cloudflare/sandbox) | One container per user; canonical shell/process/preview workspace |
| `COMPUTER` | Durable Object (`ComputerWorkspace`) | Legacy binding retained to prevent orphaning owner data before an explicit storage migration. It has no model or product API surface. |
| `NAMED_COMPUTER` | Durable Object (`NamedComputer`, Sandbox container) | One per named computer. Persistent Sandbox with a viewable desktop screen. |
| `WORKSPACE_HUB` | Durable Object (`WorkspaceHub`) | Owner change fan-out to open browser tabs over WebSocket. |
| `RIG_PIPELINE` | Workflow (`RigPipeline`) | Durable multi-step rig build and deploy pipeline. |
| `USER_UPLOADS` | R2 | Owner-scoped image attachments and artifact objects. |
| `USAGE` | Analytics Engine (`my_ax_usage`) | Model usage and cost metering. |
| `RADAR` | Service binding (`arxiv-radar`, `RadarTools`) | Optional. Exposes the arXiv radar tools to pi chats as an MCP connector. |
| `WEBSEARCH` | Web search binding | Web search for model tool calls. |
| `BACKUP_BUCKET` | R2 | Sandbox workspace backup archives |
| `DB` | D1 | Turn traces (`pi_spans`), session registry, conversation mirror/FTS/export feed, workspace snapshot pointers, push subscriptions, attention, artifact metadata, manually appended run receipts |
| `AUDIT_KV` | KV | 90-day audit receipts written by `bridge.ts` |
| `BROWSER` | Browser Run binding | Hosted public-page browser sessions and native recording sessions for `browser_open` |
| `LOADER` | Worker Loader | Unified Work Code Mode plus optional deploy-approved MCP Code Mode. |
| `ASSETS` | Static assets binding | Serves `public/` (CSS, JS, fonts, brand) |
| `CF_VERSION_METADATA` | Version metadata | Worker version id surfaced in the Settings drawer |

`work_code` accepts at most `32 KiB` of generated source and gives the Dynamic
Worker a `60s` timeout with global outbound networking disabled. Host methods
can reach their configured providers; for example, `machine.shell` reaches the
connected laptop. The
`page.*` verbs are not Worker Loader outbound calls: they resolve over the owner
chat WebSocket and only work while a chat tab is connected.

## Storage Layout

**R2 backup bucket** holds Sandbox backup archives for `/home/user`. The runtime workspace remains container-local for fast scans and tool I/O; `src/workspace.ts` persists the latest backup id in D1 and restores it into a fresh Sandbox. A requested recycle must publish a snapshot before it destroys the current container. The legacy `ComputerWorkspace` Durable Object binding and class export remain only to prevent data loss until an explicit storage migration is complete. No model tool or product API can reach that legacy storage.

**pi harness storage in `PiChatAgent`** is the source of truth for active chat messages, turn recovery, and compaction. Owner/API injection and recurring job alarms both submit turns to the pi chat. **D1** stores the owner-facing sessions registry, latest workspace snapshot pointer per user, push subscriptions, Attention, recurring jobs and job evidence, saved recipes, an indexed mirror of new turns used by `search_conversations`, `/entries`, and `/export`, the artifact index, and explicitly posted Run Receipt events. **R2 uploads** stores owner-scoped upload bytes plus persisted screenshot/Svelte artifact objects.

**KV `AUDIT_KV`** stores `bridge.ts` call receipts for 90 days. Each stored record includes caller, target, method, and timestamp; Work Code Mode calls use their own response envelope.

## Workspace Persistence

The Sandbox is the canonical computer for files, installed tools, command-line authentication, processes, tests, and previews. R2 snapshots preserve `/home/user` across container replacement. Recycle fails closed if snapshot publication fails. The legacy `ComputerWorkspace` binding has no product surface and remains only until a separate migration can preserve its retained data.

## Identity Flow

1. Browser hits the worker's hostname.
2. Cloudflare Access enforces SSO at the edge (when configured); on success, attaches a JWT.
3. `src/auth.ts` verifies the JWT against the JWKS, extracts `email`, attaches `identity` to the Hono context.
4. Every Worker route reads `c.get("identity").email` to scope operations.
5. The Sandbox container, ComputerWorkspace DO, OAuthClientDO instance, and D1 session rows are all keyed by normalized `email`.

Production uses the verified Access JWT email as the owner key. Local development can supply `DEV_USER_EMAIL` only through the development configuration.

## OAuth Flow for a User-Added MCP Server

1. User opens Settings, then Connectors, then Add MCP server, pastes the upstream URL, Tests, and Saves.
2. The Worker probes `/.well-known/oauth-authorization-server` to discover endpoints.
3. If the server advertises a `registration_endpoint`, the Worker mints a fresh client id via Dynamic Client Registration (RFC 7591).
4. `/api/connectors/<id>/authorize` redirects to the discovered authorization endpoint with PKCE + state.
5. User consents at the upstream provider.
6. Callback at `/api/connectors/<id>/callback` receives the auth code.
7. Worker exchanges the code for an access_token and a refresh_token, stored encrypted in `OAuthClientDO`.
8. Every subsequent tool call mints a fresh `bridge.ts` ticket, attaches the bearer, and forwards.
9. Refresh happens server-side ~5 minutes before expiry; user never re-consents unless they explicitly disconnect.

## Owner HTTP Surfaces

Beyond the WebSocket (`/agents/pi-chat/:id`) and the CRUD on `/api/sessions`, these owner-authenticated surfaces are worth calling out because they are the stable automation and check-in paths:

- **`GET /api/check-in`** — owner loop front door. Derives needs-owner, running, completed, and suggested steer groups from Attention, jobs, and run receipts without storing a new projection. Its ordered `buckets` are the stable owner-return read model: each bucket carries an exact total, capped samples/sample ids, and an optional `steer` so agents and the shell do not infer semantics from display labels or href strings. Raw API steers stay machine-readable while the shell maps them to rendered owner destinations such as `/attention`, `/runs`, and `/jobs`; rendered bucket links preserve the raw receipt href in `data-check-in-raw-href` for proof and debugging.
- **Attention owner return** — `src/routes/attention.ts` owns both the authoritative raw `GET /api/attention` receipt and the rendered `GET /attention` owner page. Both paths parse the same `kind`/`sessionId` filters and share `buildAttentionListFilter(...)`, so the owner-friendly destination and the machine-readable receipt stay aligned while Access middleware remains registered in `src/index.tsx`. Rendered Attention also exposes a same-origin `data-attention-seen-form` through `POST /attention/seen`: the form marks only the current filtered view seen, uses a same-origin `Origin` guard, and redirects through `formatRenderedAttentionReturnHref(...)` back to the matching rendered owner page.
- **Rendered owner receipt links** — rendered owner pages that mirror raw API list receipts preserve active filters when linking back to the authoritative `/api/...` receipt. `/attention` preserves `kind`/`sessionId`, `/runs` preserves `status`, and `/jobs` preserves `status`, so owners can move between friendly pages and machine-readable receipts without losing the exact view context. The rendered pages also expose stable proof/debug metadata for those links: `/attention` uses `data-attention-api-receipt-href` for raw Attention receipts and `data-attention-source-href` for normalized source links, `/runs` uses `data-runs-api-receipt-href`, `data-run-receipt-href`, and `data-run-events-receipt-href`, and `/jobs` uses `data-jobs-api-receipt-href` and `data-job-history-receipt-href`. Invalid rendered filters are not propagated into raw receipt links: unsupported `/attention?sessionId=...`, `/runs?status=...`, and `/jobs?status=...` pages keep owner-return controls visible while linking to the unfiltered `/api/attention`, `/api/runs`, or `/api/jobs` receipt.
- **`POST /api/sessions/:id/inject`** — inbound steering. Validates ownership against `sessions.owner_email`, and submits the message to the pi chat. Connected PWAs repaint the injected user turn and assistant response live.
- **`GET /api/sessions/:id/entries?after=<cursor>&limit=<n>`** — incremental outbound sync. Reads `conversation_entries` from D1 by monotonic entry id, returns chronological rows strictly after the cursor, and is safe to poll idempotently.
- **`GET /api/sessions/:id/export?format=json|markdown`** — durable full transcript download. Reads `conversation_entries` from D1 directly (no Sandbox spin-up), enforces ownership in SQL, and returns a `Content-Disposition: attachment` response.

## Memory Boundary

Each pi chat keeps a small writable chat memory in its own Durable Object storage, and the pi harness compacts long conversations. Each conversation runs as its own `PiChatAgent`. There is no memory UI. The only product surface is talking to the agent.

## Turn Traces

Every pi chat turn produces spans through the harness telemetry hook: one for the submit, one per phase (`prepare`, `request`, `call`, `tools`), one per model request, and one per tool call. A span holds IDs, timings, status, the tool or model name, token counts, and cost. It never holds message text, tool arguments, or tool results.

Spans go to two places:

- **Workers Logs**, as `ev: "pi.span"` lines. Use them with the Workers Observability query tools. Retention follows the account's Workers Logs retention.
- **D1 `pi_spans`**, written in one batch when a turn ends. Rows are scoped by owner and deleted after 90 days by the scheduled handler. A failed write is logged and never fails the chat.

Local Pi sessions can add rows with `my-ax sync-pi`, which posts to `POST /api/spans` as `source: "pi-local"`. The route takes the owner from the Access identity, never from the body, validates every field, and prefixes ids with the source so local rows cannot overwrite my-ax rows.

The `brain_query` chat tool reads `pi_spans` for the asking owner only. It cannot read another owner's rows and needs no API token.

| Parameter | Values / Default | Notes |
|---|---|---|
| `question` (required) | `slowest_steps`, `tool_usage`, `model_cost`, `errors`, `chat_timeline` | Fixed parameterized SQL aggregations; no arbitrary SQL. |
| `hours` | `1`–`2160` (default `24`) | Lookback window up to 90 days. |
| `chat` | optional chat ID | Scopes results to one conversation. |
| `tool` | optional tool name | e.g. `mcp__radar__top`. |
| `source` | `my-ax` \| `pi-local` | Filter to hosted chats or synced local terminal Pi sessions. |
| `limit` | `1`–`50` (default `15`) | Max rows returned. |

Spans store IDs, timestamps, durations, token counts, costs, tool/model names, and error strings — never message content, tool arguments, or tool results. Use `search_conversations` for transcript content.

## Browser and MCP Surfaces

- **Trusted inline widget registry** — `src/ui/tool-result-widgets.ts` classifies tool output into an explicit allowlisted Svelte renderer. It never accepts arbitrary component names, HTML, or iframe URLs from model-adjacent output. Unknown payloads fall back to inert raw text. For Svelte artifacts it accepts only same-origin `/api/artifacts/:uuid/preview` URLs and mounts them in an `allow-scripts` sandboxed iframe.
- **`create_svelte_artifact`** — a native tool for one-off, self-contained Svelte 5 UI requested by the user. The worker compiles source with `svelte/compiler`, stores an owner/session-scoped manifest in R2 with indexed D1 metadata, and returns the allowlisted inline-preview payload. The preview document is routed through the owner-scoped app endpoint, then executes in an `allow-scripts` sandboxed iframe without same-origin/cookie authority and with a locked-down CSP.
- **`browser_open`** — a native tool backed by Cloudflare Browser Run. It currently targets public/browser-visible URLs, returns rendered title/text-preview metadata, and persists a native recording session. The trusted inline tool card auto-mounts an embedded iframe pointing at an allowlisted same-origin `/browser/replay/:id?embed=1` route.
- **`work_search` / `work_code`** — the model-facing work surface. One catalog and one bounded program span the canonical persistent Sandbox, the connected physical machine, the live-UI Page connector, and a codemode namespace. Child calls carry location, method, status, and duration metadata.
- **Recurring jobs** — `JobService` is the sole business boundary for list/create/update/pause/resume/run/delete/history. Every adapter supplies the verified owner; all reads and mutations scope SQL by that owner. Active updates create the replacement native schedule before persistence, cancel it if persistence fails, and retire the old schedule only after the new row is durable. `job_events` retains mutation/run evidence and idempotency keys bound repeated create/run requests.
- **`POST /api/mcp`** — a minimal MCP JSON-RPC coordinator for owner-scoped chat-session and recurring-job orchestration, immediate one-off `notify_owner` Web Push delivery, and explicit Run Receipt observations; it is not a generic arbitrary-tool gateway.

## Durable Object History

Wrangler Durable Object migrations are append-only deployment history. Active bindings include the owner root, pi chats, the connector agent, the OAuth store, the machine host, Sandbox, and the direct-routed voice agent. The think engine (`MyAgent`) was removed by migration `v17-delete-my-agent`. Its chats were exported, and their D1 transcripts remain.
