export type OptimisticCandidate = {
  pending?: boolean;
  role: string;
  sessionId?: string;
};

export function filterOptimisticMessagesForSession<T extends OptimisticCandidate>(
  messages: readonly T[],
  sessionId: string | null | undefined,
): T[] {
  if (!sessionId) return [];
  return messages.filter(
    (message) => message.pending === true && message.role === "user" && message.sessionId === sessionId,
  );
}

export function canCommitSubmitForSession(args: {
  submitSessionId: string;
  currentSessionId: string;
  generationCurrent: boolean;
}): boolean {
  return args.generationCurrent && args.submitSessionId === args.currentSessionId;
}

export function isSocketEventCurrent(args: {
  socketSessionId: string;
  currentSessionId: string;
  generationCurrent: boolean;
  isCurrentSocket: boolean;
}): boolean {
  return (
    Boolean(args.socketSessionId)
    && args.isCurrentSocket
    && args.generationCurrent
    && args.socketSessionId === args.currentSessionId
  );
}

export function canWriteSessionSnapshot(args: {
  sessionId: string;
  currentSessionId: string;
  transcriptSessionId: string | null;
  savingSnapshots: boolean;
  sameTranscript: boolean;
}): boolean {
  return (
    Boolean(args.sessionId)
    && args.savingSnapshots
    && args.sameTranscript
    && args.sessionId === args.currentSessionId
    && args.transcriptSessionId === args.sessionId
  );
}
