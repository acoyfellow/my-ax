# my-ax — Agent Guide

Personal AI agent operating environment on Cloudflare Workers, Durable Objects, D1, R2, and Containers.

## Golden Paths Registry

All 9 core user paths, their owner files, TLA+ specs, broken mutants, unit tests, E2E tests, and boundary fuzzers live in one file:

- **`golden-paths.json`**

Never create a duplicate owner for a table, FSM, or board already owned in `golden-paths.json` or `src/domain/coverage.json`.

## Architecture Decisions (ADRs)

Read before changing core state, auth, sandboxes, or guardrails:

- `docs/adr/0001-one-core-truth-domain-and-fsm.md` — single owner for domain tables, FSMs, and canvas state
- `docs/adr/0002-golden-paths-tla-and-drift-lock.md` — TLA+ specs, broken mutants, drift lock, selective test runner
- `docs/adr/0003-origin-sandbox-and-ifc-security-boundaries.md` — Access/Origin, iframe sandboxes, SSRF, path traversal, IFC, recipes
- `docs/adr/0004-unbypassable-guards-and-no-skips.md` — zero lint/type disables, zero skipped tests, protected guard files

## Verification Commands

- **Fast local check (only touched golden paths):** `npm run verify:golden-paths:changed`
- **Full golden-paths lock (all 9 paths, E2E, fuzz, TLC + mutants, drift lock, ADR lint):** `npm run verify:golden-paths`
- **Live prod verification (all 9 golden paths + security boundaries, zero-residue cleanup):** `node scripts/verify-prod-golden-paths.mjs --url <url>`
- **TLA+ specs & broken mutants only:** `npm run verify:tla`
- **Spec-to-code drift lock update (only after verifying TLA+ specs):** `node scripts/verify-spec-drift.mjs --write`
- **Typecheck + public safety check:** `npm run typecheck && npm run verify:public`
- **Full repo check (assets + typecheck + unit suite):** `npm run check`

## Definition of Done

1. Every edited domain table writes only through `src/domain/` (`node scripts/domain-coverage.mjs --strict`).
2. Every edited FSM status mutates only through `src/fsm/` (`node scripts/fsm-audit.mjs`).
3. If you changed a modeled file in `golden-paths.json#specBindings`, update/verify its TLA+ spec, run `npm run verify:tla`, and refresh `verify/tla/spec-drift.lock.json`.
4. Zero `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, or `.skip`/`.only` in tests (`npm run verify:adr`).
5. `npm run verify:golden-paths && npm run typecheck && npm run verify:public` passes cleanly with zero bypasses.
6. Public repo check (`npm run verify:public`) passes before pushing; never commit private hostnames, emails, or tokens.
