import assert from "node:assert/strict"
import test from "node:test"
import { shouldApplyRemoteTurnResponse } from "./remote-turn-guard"

test("shouldApplyRemoteTurnResponse accepts in-epoch active session poll while reconnecting", () => {
  assert.equal(
    shouldApplyRemoteTurnResponse({
      requestEpoch: 1,
      currentEpoch: 1,
      requestedSessionId: "s1",
      activeSessionId: "s1",
      hasPiTranscript: true,
      piBusy: false,
      wsConn: "reconnecting"
    }),
    true
  )
})

test("shouldApplyRemoteTurnResponse rejects stale poll after live idle settlement", () => {
  assert.equal(
    shouldApplyRemoteTurnResponse({
      requestEpoch: 1,
      currentEpoch: 1,
      requestedSessionId: "s1",
      activeSessionId: "s1",
      hasPiTranscript: true,
      piBusy: false,
      wsConn: "live"
    }),
    false
  )
})

test("shouldApplyRemoteTurnResponse rejects stale poll invalidated by newer epoch", () => {
  assert.equal(
    shouldApplyRemoteTurnResponse({
      requestEpoch: 1,
      currentEpoch: 2,
      requestedSessionId: "s1",
      activeSessionId: "s1",
      hasPiTranscript: true,
      piBusy: true,
      wsConn: "live"
    }),
    false
  )
})

test("shouldApplyRemoteTurnResponse rejects cross-session poll response", () => {
  assert.equal(
    shouldApplyRemoteTurnResponse({
      requestEpoch: 1,
      currentEpoch: 1,
      requestedSessionId: "s1",
      activeSessionId: "s2",
      hasPiTranscript: true,
      piBusy: false,
      wsConn: "reconnecting"
    }),
    false
  )
})
