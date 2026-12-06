---- MODULE RecipeRunPending ----
EXTENDS Naturals

CONSTANTS Caps

VARIABLES
  status,
  approvedCaps,
  executedCount,
  illegalRun

vars == <<status, approvedCaps, executedCount, illegalRun>>

Init ==
  /\ status = "pending"
  /\ approvedCaps = {}
  /\ executedCount = 0
  /\ illegalRun = FALSE

Execute(reqCaps) ==
  /\ reqCaps \subseteq Caps
  /\ executedCount < 2
  /\ executedCount' = executedCount + 1
  /\ illegalRun' = (status # "enabled")
  /\ UNCHANGED <<status, approvedCaps>>

Next == \E r \in SUBSET Caps : Execute(r)

OnlyEnabledExecutes == ~illegalRun

Spec == Init /\ [][Next]_vars
====
