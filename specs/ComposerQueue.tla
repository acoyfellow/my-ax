---- MODULE ComposerQueue ----
CONSTANTS Sessions, ScopeQueueBySession

VARIABLES activeSession, queuedSession, pendingSendSession, lastSentTo, lastSentFrom

vars == <<activeSession, queuedSession, pendingSendSession, lastSentTo, lastSentFrom>>

Init ==
  /\ activeSession = "s1"
  /\ queuedSession = "none"
  /\ pendingSendSession = "none"
  /\ lastSentTo = "none"
  /\ lastSentFrom = "none"

QueueLocal ==
  /\ queuedSession = "none"
  /\ queuedSession' = activeSession
  /\ UNCHANGED <<activeSession, pendingSendSession, lastSentTo, lastSentFrom>>

QueuePendingReconnect ==
  /\ pendingSendSession = "none"
  /\ pendingSendSession' = activeSession
  /\ UNCHANGED <<activeSession, queuedSession, lastSentTo, lastSentFrom>>

SwitchSession(s) ==
  /\ s \in Sessions
  /\ s # activeSession
  /\ activeSession' = s
  /\ IF ScopeQueueBySession
     THEN /\ pendingSendSession' = "none"
          /\ UNCHANGED <<queuedSession, lastSentTo, lastSentFrom>>
     ELSE UNCHANGED <<queuedSession, pendingSendSession, lastSentTo, lastSentFrom>>

FlushLocalQueue ==
  /\ queuedSession # "none"
  /\ IF ScopeQueueBySession
     THEN /\ queuedSession = activeSession
          /\ lastSentFrom' = queuedSession
          /\ lastSentTo' = activeSession
          /\ queuedSession' = "none"
     ELSE /\ lastSentFrom' = queuedSession
          /\ lastSentTo' = activeSession
          /\ queuedSession' = "none"
  /\ UNCHANGED <<activeSession, pendingSendSession>>

FlushPendingSend ==
  /\ pendingSendSession # "none"
  /\ lastSentFrom' = pendingSendSession
  /\ lastSentTo' = activeSession
  /\ pendingSendSession' = "none"
  /\ UNCHANGED <<activeSession, queuedSession>>

Next ==
  \/ QueueLocal
  \/ QueuePendingReconnect
  \/ \E s \in Sessions : SwitchSession(s)
  \/ FlushLocalQueue
  \/ FlushPendingSend

Spec == Init /\ [][Next]_vars

NoCrossSessionSend ==
  lastSentTo = "none" \/ lastSentTo = lastSentFrom
====
