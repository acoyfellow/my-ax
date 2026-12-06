# ADR-0003: Auth, Origin, Sandbox, SSRF, and IFC Security Boundaries

## Status
Accepted

## Decision
1. All state-changing `/api/*` requests require Cloudflare Access verification and strict Origin checks (`src/auth.ts`, `src/request-origin-guard.ts`). Bridge tickets are single-use via `bridge_ticket_uses`.
2. User/agent HTML widgets render with `sandbox="allow-scripts"` only (never `allow-same-origin`). Live Spore app previews (`kind: "app"`) are served from first-party `/api/sessions/:id/live/` with `sandbox="allow-scripts allow-forms allow-same-origin"`.
3. Spore workspace paths reject `..` traversal and NUL bytes (`normalizeSporePath`), browser CDP URLs reject loopback/private/metadata/non-HTTP(S) schemes (`validateBrowserUrl`), and tainted IFC sessions (`UNTRUSTED_WEB`, `SECRET_ENV`) block restricted sinks (`ifcSinkMatrix`).
4. Saved recipes start `pending`, cannot execute until owner-approved (`enabled`), and run with strict capability intersection (`intersectCapabilities`).

## Enforcement
- `src/golden-paths/golden-paths-e2e.test.ts`
- `src/golden-paths/boundary-fuzz.test.ts`
- `verify/tla/AuthOriginGuard.tla`, `CanvasBoard.tla`, `SporeRuntime.tla`, `RecipeTrust.tla`
