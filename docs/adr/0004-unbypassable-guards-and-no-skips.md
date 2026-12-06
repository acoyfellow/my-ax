# ADR-0004: Unbypassable Guards, Zero Skipped Tests, Zero Lint Disables

## Status
Accepted

## Decision
1. Source and test files MUST NOT contain lint/type suppression directives (`@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `biome-ignore`, `oxlint-disable`, `ast-grep-ignore`).
2. Test files MUST NOT skip or isolate tests (`test.skip`, `it.skip`, `describe.skip`, `test.only`, `it.only`, `describe.only`, `{ skip: true }`, `{ only: true }`).
3. Scripts and CI workflows MUST NOT bypass verification with `--no-verify`, `--skip-checks`, or silent `|| true` on verification commands.
4. Changes to any file in `golden-paths.json#protectedGuardFiles` require full golden-path verification and explicit human review via `.github/CODEOWNERS`.

## Enforcement
- `node scripts/adr-lint.mjs` (runs `ast-grep` structural rules + text/CI guard checks)
- `.github/CODEOWNERS` + `.github/workflows/check.yml`
