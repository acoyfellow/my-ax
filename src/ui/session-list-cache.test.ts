import assert from "node:assert/strict"
import test from "node:test"
import { createSessionAsyncGuard, fetchSessionsShared, invalidateSessionsCache } from "./session-list-cache"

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
