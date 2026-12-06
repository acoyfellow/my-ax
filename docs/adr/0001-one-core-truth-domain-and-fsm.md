# ADR-0001: One Core Truth for Domain Tables and FSM Transitions

## Status
Accepted

## Decision
1. Every stateful D1 table listed in `src/domain/coverage.json` has one owner in `src/domain/<Aggregate>/` (or an explicit tracked subsystem owner). Routes, engines, and tools MUST NOT issue direct `INSERT`/`UPDATE`/`DELETE` SQL against domain-owned tables.
2. Every FSM status column (`sessions.status`, `jobs.status`, `runs.status`, `saved_recipes.status`, `attention_items.seen_at`) is mutated ONLY through `src/fsm/` and `src/domain/`.
3. Curated session canvas state has one owner: `src/canvas-board.ts`. UI layout helpers live under `src/ui/artifact-drawer-layout.ts` and hold zero board state.

## Enforcement
- `scripts/domain-coverage.mjs --strict`
- `scripts/fsm-audit.mjs`
- `scripts/adr-lint.mjs` + `ast-grep/rules/`
