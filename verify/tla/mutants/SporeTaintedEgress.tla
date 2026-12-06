---- MODULE SporeTaintedEgress ----
VARIABLES taintWeb, illegalSinkFlow

vars == <<taintWeb, illegalSinkFlow>>

Init == taintWeb = FALSE /\ illegalSinkFlow = FALSE

ReadWebPage == taintWeb' = TRUE /\ UNCHANGED illegalSinkFlow

WriteMcpWhileWebTainted ==
  /\ taintWeb = TRUE
  /\ illegalSinkFlow' = TRUE
  /\ UNCHANGED taintWeb

Next == ReadWebPage \/ WriteMcpWhileWebTainted

IfcSinkSafety == ~illegalSinkFlow

Spec == Init /\ [][Next]_vars
====
