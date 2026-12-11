---
name: tear
description: Add tear tests to a project and read their failures. Property-based tests (@anomaly/tear/pbt in bun test/Vitest/Jest/node:test, tear-pbt in Rust, TearPBT in Swift) check a rule for every generated input. Model tests (tear test) drive a real app, a system of processes or a browser component through seeded sequences of actions, including concurrent rounds, to find state, concurrency and protocol bugs. Failures shrink to a minimal case and replay exactly from a tpbt1_ token. Use when asked to write a property or model test, when testing parsers, data structures or stateful/concurrent code, hunting races or flaky failures, or reproducing a tear replay token.
---

# tear

tear finds bugs by generating inputs (property tests) or sequences of actions (model tests) against **your real code**, then **shrinks** any failure to a minimal case and prints a **replay token** (`tpbt1_…`) that reproduces it exactly. Nothing is mocked except external services, which tear stands in for at the network boundary.

The examples below are TypeScript. For Rust and Swift, follow the linked pages and examples. Docs (the book): https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs — start with `start/choosing-a-layer.mdx`.

## Work in passes

Don't write an exhaustive test first. Start small, see it work, and go deeper only when the small one finds nothing.

- **Pass 1, a simple test.** One target, one host, two to four actions, one or two invariants, `maxSteps` around 10. For a property: one generator and one rule. Run it, plant a bug to prove it fails, replay the token, revert.
- **Stop and report.** Tell the user what the test covers, that it passed (N runs), the planted bug it caught, and the replay command. Then ask whether to go deeper and what to add. If the user only asked you to write a test or a model, stop here: don't keep growing it on your own.
- **Later passes, when asked** (or when the user asked you to hunt for bugs and pass 1 found nothing): add actions (edge operations, errors, cancellation, the next feature), add invariants, raise `maxSteps` and `--runs`, turn on `concurrency` and `--schedule random|pct`, stand in for an external service, or split the app into a system of hosts. One addition per pass, each run and reported.

## The loop (each pass)

1. **Read the project first.** Its language, package manager (lockfile), test runner and where tests live. You'll add tear *inside* that setup, not next to it.
2. **Pick one small, high-value target** and the lightest layer that reaches its risk (table below).
3. **Install** with the project's package manager.
4. **Write the test** beside the project's existing tests, following the project's conventions. If the code can run **concurrently** in production (async functions that `await` between reading and writing, several workers, request handlers), even pass 1 lets calls overlap: `concurrency: 2` (see Concurrency and rounds). A test that runs one call at a time can't find the race you're most likely there for.
5. **Run it and see it pass.** That's the baseline. If it already fails, you may have found a real bug: replay its token to confirm, report it, and don't fix it. To still show the test catches a planted bug, run it in a mode the real bug doesn't reach (`--concurrency 1`, another invariant), or mark the real bug with `knownBug("name", { issue })` so the test passes until it's fixed.
6. **Prove it can fail**: plant a bug (below) and run again. A test you haven't seen fail proves nothing.
7. **Read the failure**: the minimal counterexample or shrunk steps, and the printed replay command. Replay the token once, then remove the planted bug and check the test passes again.
8. **Wire it into the project's test commands**: property tests already run in the project's runner; for a model test add a script next to the existing ones (`"test:tear": "tear test test/queue.tear.ts --runs 200"`).
9. **Report only what you ran and saw**: the file, its assertion names as written, the commands and their actual output.

## Pick the layer

| The risk | Use | Runs in |
|---|---|---|
| One example, validation, sequential CRUD | the project's own unit tests (no tear) | the project's runner |
| A rule that holds for **every input** to one function or data structure: round-trips, invariants, relations | **property test** | the project's runner |
| **Sequences of actions** against something stateful (a service object, a queue, a cache, an API), or **calls overlapping** (check-then-act, lost updates, double claims) | **model test**: `*.tear.ts` with `test({...})` and a host | `tear test` (TypeScript model tests need Bun on PATH, even in a Node project) |
| Several processes talking (client and server, a UI and its backend) | a **system**: `*.system.ts` over process hosts | `tear test` |

If you can say what's right **for one input without knowing any history**, write a property. If the right answer depends on what happened before, write a model test. Never re-implement the logic under test as a "shadow model": assert facts the real code shows (round-trips, invariants, what a reply must be given what the test already saw).

## Install

- **TypeScript** (npm, pnpm, yarn or bun, whichever the project uses): `npm i -D @anomaly/tear`. It ships the `tear` CLI (`npx tear --version`) and `@anomaly/tear/pbt` (+ `/pbt/bun`, `/pbt/vitest`, `/pbt/jest`, `/pbt/node`), `/mbt` and `/host/*`. Model tests also need [Bun](https://bun.sh) on PATH.
- **Rust and Swift**: see the [installation page](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/start/installation.mdx). Use the Git dependency line it gives, never a `path =` dependency on a tear checkout you find on the machine, and don't run `tear init` inside an existing project.
- `tear doctor` checks the toolchains.

## Property tests


Use the adapter for the project's runner: `@anomaly/tear/pbt/bun`, `/vitest`, `/jest` or `/node`. Put the file where the project's tests live, with its naming (`*.test.ts`, `*.spec.ts`).

```ts
import { expect } from "vitest";                              // the runner's own assertions
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";          // /bun, /jest, /node
import { formatDuration, parseDuration } from "../src/duration";

propTest(
  "parseDuration(formatDuration(ms)) round-trips",
  property(gen.int({ min: 0, max: 10 * 24 * 3600 * 1000 }), (ms, cx) => {
    cx.collect(ms < 1000 ? "sub-second" : "seconds+");
    expect(parseDuration(formatDuration(ms))).toBe(ms);
  }),
);
```

- `property(gen1, gen2, …, (a, b, …, cx) => …)`; `propTest(name, options?, prop)` registers one test that runs pinned examples, saved failures, 100 random cases and the shrinker.
- Generators: `gen.int({min,max})`, `gen.float64()`, `gen.boolean()`, `gen.string({ maxLength, charset })`, `gen.stringOf(gen.char(), …)`, `gen.constantFrom(…)`, `gen.oneOf(…)`, `gen.array(g, { minLength, maxLength })`, `gen.uniqueArray`, `gen.tuple(…)`, `gen.record({ … })`, `gen.option(g)`, `g.map(f)`, `g.filter(p)`, `gen.recursive`. `assume(cond)` discards an input; `cx.collect(label)` reports the input mix.
- Async properties work (`async (x) => { … }`). Options: `{ seed, maxRuns, timeout, profile }`.
- Keep inputs **small** so collisions and boundaries happen often: integers in 0..10 for intervals or indexes, a handful of distinct keys for a cache or map, short lists. A range like 0..1,000,000 almost never produces two equal endpoints, so an off-by-one at the boundary survives. Build valid inputs with `map` rather than filtering most of them away.
- Check the function's **whole contract**, not one symptom: for `mergeIntervals`, the output is sorted, non-overlapping, covers every input point *and* covers nothing outside the inputs.


Rust (`tear-pbt`, `#[tear_pbt::test]` under `cargo test`): [pbt/rust.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/pbt/rust.mdx). Swift (`TearPBT` with Swift Testing or XCTest): [pbt/swift.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/pbt/swift.mdx).

### Reading a property failure

The runner shows `Verdict`, the seed, `Minimal counterexample`, `Saved to: .tear-failures/<test>.jsonl` and `Replay natively: PBT_REPLAY=tpbt1_… <runner command> -t '<name>$'`. Rerun that line to reproduce the one failing input; `PBT_SEED=<seed>` reruns the whole search. Add `.tear-failures/` to `.gitignore`; once a bug is fixed, pin its minimal input with `.example([...])`. `PBT_PROFILE=nightly` runs 1,000 cases.

## Hosts

A model test never calls your code directly: it talks to **hosts**. A host wraps one real app and answers four questions: `open` (make a fresh instance for this trial), `act` (perform one action, return its reply), `observe` (a JSON snapshot of the app at rest) and `close`. The test lists the actions possible now, tear picks one from its seeded tape, the test sends it to a host, and tear waits until the app is **quiet** (no pending work) before checking. Because tear owns the choices, the clock and (with a scheduler) the task order, every run is reproducible.

| Host | What it runs | Read more |
|---|---|---|
| `host({...})` from `@anomaly/tear/mbt` | A local host: your app in the test's own process. Start here. | [hosts.mdx#local-hosts](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/hosts.mdx) |
| `js()` from `@anomaly/tear/host/js` | A JavaScript/TypeScript app in its own Bun or Node process, its network and timers through tear | [hosts.mdx#process-hosts](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/hosts.mdx), [systems.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/systems.mdx) |
| `effectHost()` from `@anomaly/tear/host/effect` | An Effect app, its fibers scheduled by tear | [hosts.mdx#schedulers](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/hosts.mdx) |
| `browser()` from `@anomaly/tear-browser` | A UI component or page in real Chromium (`*.tear.tsx`) | [browser.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/browser.mdx), [components.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/components.mdx) |
| `cloudflare()` from `@anomaly/tear-cloudflare` | Workers, Durable Objects, D1 and KV in `workerd` | [cloudflare.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/cloudflare.mdx) |
| `mysqlServer()` from `@anomaly/tear/host/db` | Real MySQL, with each statement a choice point | [databases.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/databases.mdx) |
| Rust `tear-host`, Swift `TearHost` | A host written in Rust or Swift | [rust-api.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/reference/rust-api.mdx), [hosts.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/hosts.mdx), example [counter](https://github.com/anomalyco/tear/tree/dev/examples/counter), [ledger](https://github.com/anomalyco/tear/tree/dev/examples/ledger) |
| Any process, via `tear test --host 'cmd'` | Anything that speaks tear's JSON-lines host protocol | [host-protocol.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/reference/host-protocol.mdx) |
| Fake services (`services: ["llm"]`) | Stand-ins for external APIs the app calls, answered by the test | [external-services.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/external-services.mdx), example [llm-chat](https://github.com/anomalyco/tear/tree/dev/examples/llm-chat) |

Use a local host until you need more: one app in one process covers most first tests. Reach for process hosts and a system (`*.system.ts`, several hosts plus `links`) when the bug lives between processes.

## Model tests (TypeScript)

Pass 1 looks like this: one local host, three actions, one reply check and one invariant.

```ts
// test/queue.tear.ts
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { TaskService } from "../src/service";
import { MemoryStore } from "../src/store";

type Act = { op: "create"; title: string } | { op: "claim"; worker: string };
type Reply = { id: string; claimedBy?: string } | null;
interface Snap { tasks: { id: string; claimedBy?: string }[] }
interface State { created: number; claimed: string[] }   // only what the app can't tell us

const queue = host<TaskService, Act, Reply, Snap>({
  open: () => new TaskService(new MemoryStore()),          // fresh per trial
  act: (svc, a) => (a.op === "create" ? svc.create(a.title) : svc.claimNext(a.worker)),
  observe: async (svc) => ({ tasks: await svc.list() }),
});

export default test<Act, State, { queue: typeof queue }>({
  id: "task-queue",
  maxSteps: 12,
  concurrency: 2,                                          // a step may run two actions in the same tick
  hosts: { queue },
  state: () => ({ created: 0, claimed: [] }),
  choices(w): Choice<Act>[] {
    return [
      choice<Act>({ op: "create", title: "t" + w.state.created }, 2),
      choice<Act>({ op: "claim", worker: "w1" }),
      choice<Act>({ op: "claim", worker: "w2" }),
    ];
  },
  act(w, a) {
    if (a.op === "create") w.state.created += 1;
    w.hosts.queue.send(a);
  },
  reply(w, sent, reply) {
    if (sent.action.op === "claim" && reply) {
      const r = reply as { id: string };
      assert(!w.state.claimed.includes(r.id), "claimed-once", r.id + " was claimed twice");
      w.state.claimed.push(r.id);
    }
  },
  check(w) {
    expect(w.snapshots.queue.tasks.length, "task-count").toEqual(w.state.created);
  },
});
```

Run it: `npx tear test test/queue.tear.ts --runs 200` (`--seed N`; `--json` for scripts). The world `w` has `state`, `step`, `seed`, `snapshots.<host>`, `apps.<host>` (the live object), `hosts.<host>.send(action)`, `calls`, `events`, `services`, `env`. `generated("name", g.object({...}))` draws an action's fields from the tape (`g` from `@anomaly/tear/mbt`) when a fixed list isn't enough.

### Concurrency and rounds

Each step runs one action, or with `concurrency: N` (2 or 3 is enough) a **round** of up to N actions at once. tear draws the round's actions from `choices`, hands them to the host's `round(app, actions, ctx)`, waits until everything is quiet, calls `reply` for each reply that arrived, and runs `check` once for the whole round. The failure report prints a round as `[a | b]`.

- **The default `round`** starts every action's `act` in the same tick, with no microtask between them. That is where a JavaScript check-then-act race lives: two calls that each `await` between reading and writing see each other's half-done state. Offer the racing action more than once in `choices` (two workers claiming) so both halves of a round can be it.
- **Override `round`** when the app needs real overlap or a specific shape, e.g. `round: (app, actions) => Promise.all(actions.map((a) => app.apply(a)))`.
- **Within a round, order is not guaranteed**: assert what the round as a whole must preserve in `check`, not one action's reply, unless the reply is wrong whatever the order (like a task claimed twice).
- **Task order inside the app**: `--schedule random` or `pct` lets tear choose which of the app's pending tasks runs next when the host provides a **scheduler** ([hosts.mdx#schedulers](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/hosts.mdx), [concurrency.mdx](https://github.com/anomalyco/tear/blob/dev/web/book/src/content/docs/mbt/concurrency.mdx)). The choices are recorded in the token, so a race found this way replays exactly.
- `tear test --concurrency N` changes the width for one run (`--concurrency 1` turns rounds off).

### Reading a model failure

```text
FAIL test task-queue (test/queue.tear.ts) — 0/1 passed, 1 failed (10 steps)
  failed: assert:claimed-once (assert)
    reply assertion claimed-once failed at step 2: reply to queue/claim (sent in step 2): t0 was claimed twice
    shrunk from 10 to 2 steps in 26 trials
  steps:
    1. create {"title":"t0"}
       reply: {"id":"t0"}
    2. [claim {"worker":"w1"} | claim {"worker":"w1"}]
       reply: [{"id":"t0","claimedBy":"w1"}, {"id":"t0","claimedBy":"w1"}]
       failure: assert:claimed-once (claimed-once): reply to queue/claim (sent in step 2): t0 was claimed twice
  replay: tear test test/queue.tear.ts --test task-queue --replay tpbt1_VFBCVAEBsxiADk5zZUMCAAADAAAAAQACAAABAwAAAAIBAgABAwCjMV12
```

This is the real output of the example above against a queue whose `claimNext` awaits between reading and writing: two claims in one round took the same task. The identity (`assert:<name>`) comes from the assertion's name, so **name every assertion**. Exit code 1 means a failure was found. Rerun the printed `replay:` command to reproduce it; add `--twice` to confirm it replays identically. If `--twice` reports a divergence, the app reads the wall clock or randomness (`createdAt: Date.now()`): inject a clock or id source, or leave those fields out of `observe` and replies. `--record DIR` then `tear view DIR` shows each step.

## Planting a bug

- **Quickest:** temporarily break one line of the code under test (flip a `<` to `<=`, skip a check, drop a re-read), run, see the shrunk failure and token, replay it, then revert and see it pass. Never leave a planted bug in the code.
- **Kept in the test:** declare `bug: "name"` in `test({...})` and have the host build the buggy variant when `ctx.bug === "name"`; `tear test FILE --plant-bug` runs it with the bug, `--fixed` without. Property tests use the first approach.
- Keep generator ranges small (integers 0..10, a handful of keys, short lists) so boundaries and collisions come up often, and check the code's whole contract rather than one symptom.

## Rules that matter

- **Name every assertion**: `expect(x, "name")`, `assert(cond, "name")`. The name is the failure's identity; tear shrinks and groups by it.
- **`choices` and `check` are read-only**, and `choices` is synchronous: read `w.snapshots` and `w.apps`, never await the app there.
- **State is optional and JSON-only.** Use it only for what the real app can't tell you; change it only in `act` and `reply`.
- **Determinism**: no wall clock, `Math.random` or real network in test code.
- **Pending sends** at trial end fail as `pending-act:<host>:<tag>` unless `allowPending: true`.
- **Known, filed bugs**: `knownBug("name", { issue: "TICKET-1" })` ends the trial quietly (`--masks run` reports it), so runs keep exploring past it.

## CLI essentials

```sh
tear test [FILE|--host 'cmd'] [--test ID] [--runs N] [--seed S] [--max-steps N] [--time 5m --progress]
          [--schedule random|pct] [--concurrency N] [--plant-bug | --fixed]
          [--replay TOKEN [--twice]] [--record DIR] [--json]
tear view DIR | tear view --explore FILE
tear pin FILE TOKEN                                    # record a failure in tear.pins.json
tear export --pins --runner vitest|jest|bun [--check]  # turn pins into runner tests
tear doctor | tear skill
```

`tear test` with no file discovers `*.tear.ts`, `*.system.ts` and `*.tear.tsx` under the current directory. Exit codes: 0 pass, 1 failure found, 2 inconclusive, 3 usage or infrastructure error.

## Examples

| Shape | Example |
|---|---|
| Local host, TypeScript | [rare-path-ts](https://github.com/anomalyco/tear/tree/dev/examples/rare-path-ts), [query-cache-ts](https://github.com/anomalyco/tear/tree/dev/examples/query-cache-ts) |
| Concurrent rounds | [ledger](https://github.com/anomalyco/tear/tree/dev/examples/ledger), [replica-push-ts](https://github.com/anomalyco/tear/tree/dev/examples/replica-push-ts) |
| System of processes | [two-host-race](https://github.com/anomalyco/tear/tree/dev/examples/two-host-race) |
| Fake LLM service | [llm-chat](https://github.com/anomalyco/tear/tree/dev/examples/llm-chat) |
| Browser component | [component-app](https://github.com/anomalyco/tear/tree/dev/examples/component-app) |
| Rust host | [counter](https://github.com/anomalyco/tear/tree/dev/examples/counter) |
| Swift host | [ledger/hosts/swift](https://github.com/anomalyco/tear/tree/dev/examples/ledger/hosts/swift) |
