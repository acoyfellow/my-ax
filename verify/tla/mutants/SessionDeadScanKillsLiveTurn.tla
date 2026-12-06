---- MODULE SessionDeadScanKillsLiveTurn ----
VARIABLES status, turn

vars == <<status, turn>>

Init == status = "active" /\ turn = "idle"

YouSendMessage ==
  /\ turn = "idle"
  /\ turn' = "working"
  /\ status' = "running"

BrokenScannerKillsLiveTurn ==
  /\ status' = "dead"
  /\ UNCHANGED turn

Next == YouSendMessage \/ BrokenScannerKillsLiveTurn

LiveTurnNeverDead == ~(turn = "working" /\ status = "dead")

Spec == Init /\ [][Next]_vars
====
