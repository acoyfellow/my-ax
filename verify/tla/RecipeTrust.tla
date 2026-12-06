---- MODULE RecipeTrust ----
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

Approve(c) ==
  /\ status \in {"pending", "review"}
  /\ c \subseteq Caps
  /\ status' = "enabled"
  /\ approvedCaps' = c
  /\ UNCHANGED <<executedCount, illegalRun>>

Reject ==
  /\ status \in {"pending", "review"}
  /\ status' = "rejected"
  /\ UNCHANGED <<approvedCaps, executedCount, illegalRun>>

Disable ==
  /\ status = "enabled"
  /\ status' = "disabled"
  /\ UNCHANGED <<approvedCaps, executedCount, illegalRun>>

Enable ==
  /\ status = "disabled"
  /\ status' = "enabled"
  /\ UNCHANGED <<approvedCaps, executedCount, illegalRun>>

ReturnToReview ==
  /\ status \in {"enabled", "disabled", "rejected"}
  /\ status' = "review"
  /\ UNCHANGED <<approvedCaps, executedCount, illegalRun>>

Execute(reqCaps) ==
  /\ status = "enabled"
  /\ reqCaps \subseteq approvedCaps
  /\ executedCount < 2
  /\ executedCount' = executedCount + 1
  /\ UNCHANGED <<status, approvedCaps, illegalRun>>

Next ==
  \/ \E c \in SUBSET Caps : Approve(c)
  \/ Reject
  \/ Disable
  \/ Enable
  \/ ReturnToReview
  \/ \E r \in SUBSET Caps : Execute(r)

OnlyEnabledExecutes == ~illegalRun
ValidStatus == status \in {"pending", "review", "enabled", "disabled", "rejected"}

Spec == Init /\ [][Next]_vars
====
