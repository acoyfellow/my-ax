# ADR-0002: Golden User Paths Registry, TLA+ Specs, Mutants, and Drift Lock

## Status
Accepted

## Decision
1. `golden-paths.json` is the single registry of all 9 golden user paths, their owner files, TLA+ specs, broken mutant configs, unit tests, E2E tests, and fuzz tests.
2. Every golden path has a passing TLA+ specification in `verify/tla/` AND a failing broken mutant in `verify/tla/mutants/` proving TLC catches real violations.
3. `verify/tla/spec-drift.lock.json` locks SHA-256 digests of every spec, mutant, and modeled source file. Changing modeled behavior without reviewing and re-verifying its TLA+ spec fails CI.
4. `scripts/golden-paths-runner.mjs` runs only affected paths when a single path changes, and runs all 9 paths + all TLC specs/mutants whenever core files or guard files change.

## Enforcement
- `sh verify/tla/run.sh --all`
- `node scripts/verify-spec-drift.mjs`
- `node scripts/golden-paths-runner.mjs`
