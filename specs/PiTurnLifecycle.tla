---- MODULE PiTurnLifecycle ----
EXTENDS Naturals

CONSTANTS
  Sessions,
  GuardPostAwait

VARIABLES
  activeSession,
  wsConn,
  piBusy,
  remoteTurnLocked,
  remoteTurnSession,
  pollInFlight,
  pollSession,
  pollResultLocked,
  epoch,
  pollEpoch

vars == <<
  activeSession,
  wsConn,
  piBusy,
  remoteTurnLocked,
  remoteTurnSession,
  pollInFlight,
  pollSession,
  pollResultLocked,
  epoch,
  pollEpoch
>>

Init ==
  /\ activeSession = "s1"
  /\ wsConn = "reconnecting"
  /\ piBusy = FALSE
  /\ remoteTurnLocked = FALSE
  /\ remoteTurnSession = "none"
  /\ pollInFlight = FALSE
  /\ pollSession = "none"
  /\ pollResultLocked = FALSE
  /\ epoch = 0
  /\ pollEpoch = 0

StartPoll(lockedResult) ==
  /\ ~pollInFlight
  /\ ~(piBusy = FALSE /\ wsConn = "live")
  /\ pollInFlight' = TRUE
  /\ pollSession' = activeSession
  /\ pollResultLocked' = lockedResult
  /\ pollEpoch' = epoch
  /\ UNCHANGED <<activeSession, wsConn, piBusy, remoteTurnLocked, remoteTurnSession, epoch>>

WsConnectIdle ==
  /\ wsConn = "reconnecting"
  /\ wsConn' = "live"
  /\ piBusy' = FALSE
  /\ remoteTurnLocked' = FALSE
  /\ remoteTurnSession' = "none"
  /\ epoch' = IF GuardPostAwait THEN epoch + 1 ELSE epoch
  /\ UNCHANGED <<activeSession, pollInFlight, pollSession, pollResultLocked, pollEpoch>>

RunStart ==
  /\ wsConn = "live"
  /\ ~piBusy
  /\ piBusy' = TRUE
  /\ UNCHANGED <<activeSession, wsConn, remoteTurnLocked, remoteTurnSession, pollInFlight, pollSession, pollResultLocked, epoch, pollEpoch>>

RunEnd ==
  /\ piBusy
  /\ piBusy' = FALSE
  /\ remoteTurnLocked' = FALSE
  /\ remoteTurnSession' = "none"
  /\ epoch' = IF GuardPostAwait THEN epoch + 1 ELSE epoch
  /\ UNCHANGED <<activeSession, wsConn, pollInFlight, pollSession, pollResultLocked, pollEpoch>>

SwitchSession(s) ==
  /\ s \in Sessions
  /\ s /= activeSession
  /\ activeSession' = s
  /\ wsConn' = "reconnecting"
  /\ piBusy' = FALSE
  /\ remoteTurnLocked' = FALSE
  /\ remoteTurnSession' = "none"
  /\ epoch' = IF GuardPostAwait THEN epoch + 1 ELSE epoch
  /\ UNCHANGED <<pollInFlight, pollSession, pollResultLocked, pollEpoch>>

FinishPoll ==
  /\ pollInFlight
  /\ pollInFlight' = FALSE
  /\ IF GuardPostAwait /\ (pollEpoch /= epoch \/ pollSession /= activeSession \/ (wsConn = "live" /\ ~piBusy))
     THEN
       UNCHANGED <<remoteTurnLocked, remoteTurnSession>>
     ELSE
       /\ remoteTurnLocked' = pollResultLocked
       /\ remoteTurnSession' = IF pollResultLocked THEN pollSession ELSE "none"
  /\ UNCHANGED <<activeSession, wsConn, piBusy, pollSession, pollResultLocked, epoch, pollEpoch>>

Next ==
  \/ \E lockedResult \in BOOLEAN : StartPoll(lockedResult)
  \/ WsConnectIdle
  \/ RunStart
  \/ RunEnd
  \/ \E s \in Sessions : SwitchSession(s)
  \/ FinishPoll

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ activeSession \in Sessions
  /\ wsConn \in {"reconnecting", "live"}
  /\ piBusy \in BOOLEAN
  /\ remoteTurnLocked \in BOOLEAN
  /\ remoteTurnSession \in Sessions \cup {"none"}
  /\ pollInFlight \in BOOLEAN
  /\ pollSession \in Sessions \cup {"none"}
  /\ pollResultLocked \in BOOLEAN
  /\ epoch \in 0..6
  /\ pollEpoch \in 0..6

StateBound == epoch <= 4

NoStuckTimerWhenLiveIdle ==
  (wsConn = "live" /\ ~piBusy) => ~remoteTurnLocked

NoCrossSessionRemoteTurn ==
  remoteTurnLocked => remoteTurnSession = activeSession
====
