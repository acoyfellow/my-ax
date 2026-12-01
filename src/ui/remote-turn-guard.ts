export type RemoteTurnApplyCheck = {
  readonly requestEpoch: number
  readonly currentEpoch: number
  readonly requestedSessionId: string
  readonly activeSessionId: string
  readonly hasPiTranscript: boolean
  readonly piBusy: boolean
  readonly wsConn: string
}

export function shouldApplyRemoteTurnResponse(input: RemoteTurnApplyCheck): boolean {
  if (input.requestEpoch !== input.currentEpoch) return false
  if (input.requestedSessionId !== input.activeSessionId) return false
  if (input.hasPiTranscript && !input.piBusy && input.wsConn === "live") return false
  return true
}
