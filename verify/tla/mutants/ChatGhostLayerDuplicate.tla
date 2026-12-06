---- MODULE ChatGhostLayerDuplicate ----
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
  /\ standaloneLayerShown' = TRUE
  /\ runningTimerVisible' = TRUE
  /\ stopControlVisible' = TRUE
  /\ UNCHANGED activeTurns

Next == StartTurnWithLayer \/ MountAssistantHost \/ RunToolRound

NoGhostLayerDuplicate == ~(hasAssistantHost /\ standaloneLayerShown)

Spec == Init /\ [][Next]_vars
====
