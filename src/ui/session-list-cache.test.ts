import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { createPollGate, createSessionAsyncGuard, fetchSessionsShared, invalidateSessionsCache } from "./session-list-cache"

test("fetchSessionsShared coalesces concurrent callers into a single request", async () => {
  invalidateSessionsCache()
  let calls = 0
  const fakeFetch = (async () => {
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 15))
    return new Response(
      JSON.stringify({
        ok: true,
        result: { sessions: [{ id: "s1", name: "First Chat", engine: "pi" }] }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    )
  }) as unknown as typeof fetch

  const [a, b, c] = await Promise.all([
    fetchSessionsShared(1, { fetcher: fakeFetch }),
    fetchSessionsShared(6, { fetcher: fakeFetch }),
    fetchSessionsShared(50, { fetcher: fakeFetch })
  ])

  assert.equal(calls, 1)
  assert.equal(a?.result?.sessions?.[0]?.id, "s1")
  assert.equal(b?.result?.sessions?.[0]?.id, "s1")
  assert.equal(c?.result?.sessions?.[0]?.id, "s1")

  const cached = await fetchSessionsShared(50, { fetcher: fakeFetch })
  assert.equal(calls, 1)
  assert.equal(cached?.result?.sessions?.[0]?.name, "First Chat")

  invalidateSessionsCache()
  await fetchSessionsShared(50, { fetcher: fakeFetch })
  assert.equal(calls, 2)
})

test("createSessionAsyncGuard rejects stale epochs and cross-session responses", () => {
  const guard = createSessionAsyncGuard()
  const t1 = guard.next()
  assert.equal(guard.isCurrent(t1, "s1", "s1"), true)
  assert.equal(guard.isCurrent(t1, "s1", "s2"), false)

  const t2 = guard.next()
  assert.equal(guard.isCurrent(t1, "s1", "s1"), false)
  assert.equal(guard.isCurrent(t2, "s2", "s2"), true)

  guard.invalidate()
  assert.equal(guard.isCurrent(t2, "s2", "s2"), false)
})

test("a poll slows down while the server fails and returns to normal after one good answer", () => {
  const gate = createPollGate({ baseMs: 4_000, maxMs: 60_000, random: () => 0.5 })
  let now = 0
  let calls = 0
  const run = (untilMs: number, ok: boolean) => {
    calls = 0
    for (const end = now + untilMs; now < end; now += 4_000) {
      if (!gate.ready(now)) continue
      calls += 1
      gate.settle(ok, now)
    }
    return calls
  }
  assert.equal(run(40_000, true), 10)
  const failing = run(600_000, false)
  assert.ok(failing >= 8 && failing <= 16, `polled ${failing} times in 10 minutes of failure`)
  now += 60_000
  assert.equal(run(4_000, true), 1)
  assert.equal(run(40_000, true), 10)
})

test("the sidebar keeps the last good list on a failed refresh, says so, and clears the notice on recovery", () => {
  const source = readFileSync(new URL("./Sessions.svelte", import.meta.url), "utf8")
  assert.match(source, /\{:else if errorText && sessions\.length === 0\}/)
  assert.match(source, /\{#if errorText && sessions\.length > 0\}[\s\S]{0,240}Showing the last list/)
  assert.match(source, /if \(shown && document\.visibilityState === "visible" && sessionPoll\.ready\(Date\.now\(\)\)\) void refreshQuietly\(\)/)
  const quiet = source.slice(source.indexOf("async function refreshQuietly"), source.indexOf("async function refresh("))
  assert.match(quiet, /errorText = null/)
  assert.match(quiet, /sessionPoll\.settle\(ok, Date\.now\(\)\)/)
})
