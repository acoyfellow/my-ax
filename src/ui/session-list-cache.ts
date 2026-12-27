export type SessionListRow = {
  id: string
  name?: string | null
  engine?: string
  [key: string]: unknown
}

export type SessionListPayload = {
  ok?: boolean
  result?: {
    sessions?: SessionListRow[]
    nextCursor?: string | null
  }
}

type CacheEntry = {
  limit: number
  fetchedAt: number
  data: SessionListPayload
}

const TTL_MS = 2500
let inFlight: { limit: number; promise: Promise<SessionListPayload | null> } | null = null
let cached: CacheEntry | null = null
type SharedCacheBucket = {
  contextInFlight: Map<string, Promise<unknown>>
  contextCache: Map<string, { fetchedAt: number; data: unknown }>
  sharedGetInFlight: Map<string, Promise<any>>
  sharedGetCache: Map<string, { fetchedAt: number; data: any }>
}
const sharedBucket: SharedCacheBucket = ((globalThis as { __MY_AX_SHARED_CACHE__?: SharedCacheBucket }).__MY_AX_SHARED_CACHE__ ??= {
  contextInFlight: new Map<string, Promise<unknown>>(),
  contextCache: new Map<string, { fetchedAt: number; data: unknown }>(),
  sharedGetInFlight: new Map<string, Promise<any>>(),
  sharedGetCache: new Map<string, { fetchedAt: number; data: any }>(),
})
const contextInFlight = sharedBucket.contextInFlight
const contextCache = sharedBucket.contextCache
const sharedGetInFlight = sharedBucket.sharedGetInFlight
const sharedGetCache = sharedBucket.sharedGetCache

export function getSharedGetFresh(url: string, ttlMs = TTL_MS): any | null {
  const hit = sharedGetCache.get(url)
  if (hit && Date.now() - hit.fetchedAt <= ttlMs) return hit.data
  return null
}

export function primeSharedGet(url: string, data: any) {
  if (data !== null && data !== undefined) sharedGetCache.set(url, { fetchedAt: Date.now(), data })
}

export function invalidateSharedGet(url?: string) {
  if (url) {
    sharedGetCache.delete(url)
    sharedGetInFlight.delete(url)
    return
  }
  sharedGetCache.clear()
  sharedGetInFlight.clear()
}

export async function fetchJsonShared(
  url: string,
  options: { ttlMs?: number; force?: boolean; fetcher?: typeof fetch } = {}
): Promise<any> {
  const ttlMs = options.ttlMs ?? TTL_MS
  const now = Date.now()
  const hit = sharedGetCache.get(url)
  if (!options.force && hit && now - hit.fetchedAt <= ttlMs) return hit.data
  const existing = !options.force ? sharedGetInFlight.get(url) : undefined
  if (existing) return existing
  const doFetch = options.fetcher ?? fetch
  const req: Promise<any> = (async () => {
    try {
      const response = await doFetch(url, { credentials: "include" })
      if (!response.ok) return null
      const body = await response.json().catch(() => null)
      if (body !== null) sharedGetCache.set(url, { fetchedAt: Date.now(), data: body })
      return body
    } catch {
      return null
    }
  })()
  sharedGetInFlight.set(url, req)
  void req.finally(() => {
    if (sharedGetInFlight.get(url) === req) sharedGetInFlight.delete(url)
  })
  return req
}

export function invalidateSessionsCache() {
  cached = null
  inFlight = null
}

export function invalidateContextCache(sessionId?: string) {
  if (sessionId) {
    contextCache.delete(sessionId)
    contextInFlight.delete(sessionId)
    return
  }
  contextCache.clear()
  contextInFlight.clear()
}

export async function fetchSessionContextShared(
  sessionId: string,
  options: { force?: boolean; fetcher?: typeof fetch } = {}
): Promise<any> {
  const now = Date.now()
  const hit = contextCache.get(sessionId)
  if (!options.force && hit && now - hit.fetchedAt <= TTL_MS) return hit.data
  const existing = !options.force ? contextInFlight.get(sessionId) : undefined
  if (existing) return existing
  const doFetch = options.fetcher ?? fetch
  const req: Promise<any> = (async () => {
    try {
      const response = await doFetch(`/api/sessions/${encodeURIComponent(sessionId)}/context`, { credentials: "include" })
      if (!response.ok) return null
      const body = (await response.json().catch(() => null)) as { ok?: boolean; result?: unknown } | null
      if (body && body.ok !== false && body.result) {
        contextCache.set(sessionId, { fetchedAt: Date.now(), data: body })
      }
      return body
    } catch {
      return null
    }
  })()
  contextInFlight.set(sessionId, req)
  void req.finally(() => {
    if (contextInFlight.get(sessionId) === req) contextInFlight.delete(sessionId)
  })
  return req
}

export async function fetchSessionsShared(
  minLimit = 50,
  options: { force?: boolean; fetcher?: typeof fetch } = {}
): Promise<SessionListPayload | null> {
  const effectiveLimit = Math.max(50, minLimit)
  const now = Date.now()
  if (!options.force && cached && cached.limit >= effectiveLimit && now - cached.fetchedAt <= TTL_MS) {
    return cached.data
  }
  if (!options.force && inFlight && inFlight.limit >= effectiveLimit) {
    return inFlight.promise
  }
  const doFetch = options.fetcher ?? fetch
  const promise: Promise<SessionListPayload | null> = (async () => {
    try {
      const response = await doFetch(`/api/sessions?limit=${effectiveLimit}`, { credentials: "include" })
      if (!response.ok) return null
      const body = (await response.json().catch(() => null)) as SessionListPayload | null
      if (body && Array.isArray(body.result?.sessions)) {
        cached = { limit: effectiveLimit, fetchedAt: Date.now(), data: body }
      }
      return body
    } catch {
      return null
    }
  })()
  inFlight = { limit: effectiveLimit, promise }
  void promise.finally(() => {
    if (inFlight?.promise === promise) inFlight = null
  })
  return promise
}

export function createPollGate(options: { baseMs: number; maxMs: number; random?: () => number }) {
  const random = options.random ?? Math.random
  let failures = 0
  let nextAt = 0
  return {
    ready: (now: number) => now >= nextAt,
    settle(ok: boolean, now: number) {
      failures = ok ? 0 : failures + 1
      nextAt = ok ? 0 : now + Math.min(options.maxMs, options.baseMs * 2 ** failures) * (0.75 + random() / 2)
    }
  }
}

export function createSessionAsyncGuard() {
  let epoch = 0
  return {
    next() {
      epoch += 1
      return epoch
    },
    invalidate() {
      epoch += 1
    },
    isCurrent(token: number, expectedSessionId: string | null, activeSessionId: string | null) {
      return token === epoch && expectedSessionId !== null && expectedSessionId === activeSessionId
    }
  }
}
