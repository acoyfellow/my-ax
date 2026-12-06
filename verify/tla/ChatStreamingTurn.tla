---- MODULE ChatStreamingTurn ----
EXTENDS Naturals

VARIABLES
  turnPhase,
  hasAssistantHost,
  standaloneLayerShown,
  runningTimerVisible,
  stopControlVisible,
  activeTurns

vars == <<turnPhase, hasAssistantHost, standaloneLayerShown, runningTimerVisible, stopControlVisible, activeTurns>>

Init ==
  /\ turnPhase = "idle"
  /\ hasAssistantHost = FALSE
  /\ standaloneLayerShown = FALSE
  /\ runningTimerVisible = FALSE
  /\ stopControlVisible = FALSE
  /\ activeTurns = 0

StartTurnWithLayer ==
  /\ turnPhase = "idle"
  /\ turnPhase' = "pre_host"
  /\ hasAssistantHost' = FALSE
  /\ standaloneLayerShown' = TRUE
  /\ runningTimerVisible' = TRUE
  /\ stopControlVisible' = TRUE
  /\ activeTurns' = 1

MountAssistantHost ==
  /\ turnPhase = "pre_host"
  /\ turnPhase' = "streaming"
  /\ hasAssistantHost' = TRUE
  /\ standaloneLayerShown' = FALSE
  /\ runningTimerVisible' = TRUE
  /\ stopControlVisible' = TRUE
  /\ UNCHANGED activeTurns

RunToolRound ==
  /\ turnPhase = "streaming"
  /\ turnPhase' = "tool_running"
  /\ hasAssistantHost' = TRUE
  /\ standaloneLayerShown' = FALSE
  /\ runningTimerVisible' = TRUE
  /\ stopControlVisible' = TRUE
  /\ UNCHANGED activeTurns

ResumeStreaming ==
  /\ turnPhase = "tool_running"
  /\ turnPhase' = "streaming"
  /\ hasAssistantHost' = TRUE
  /\ standaloneLayerShown' = FALSE
  /\ runningTimerVisible' = TRUE
  /\ stopControlVisible' = TRUE
  /\ UNCHANGED activeTurns

SettleOrStop ==
  /\ turnPhase \in {"pre_host", "streaming", "tool_running"}
  /\ turnPhase' = "idle"
  /\ hasAssistantHost' = FALSE
  /\ standaloneLayerShown' = FALSE
  /\ runningTimerVisible' = FALSE
  /\ stopControlVisible' = FALSE
  /\ activeTurns' = 0

Next ==
  \/ StartTurnWithLayer
  \/ MountAssistantHost
  \/ RunToolRound
  \/ ResumeStreaming
  \/ SettleOrStop

NoGhostLayerDuplicate == ~(hasAssistantHost /\ standaloneLayerShown)
NoStuckRunningTimer == ~(runningTimerVisible /\ ~stopControlVisible)
NoConcurrentActiveTurns == activeTurns <= 1

Spec == Init /\ [][Next]_vars
====
