---- MODULE ComputerLease ----
CONSTANTS Holders, MaxTick

VARIABLES now, state, holder, expiresAt

vars == <<now, state, holder, expiresAt>>

Init ==
  /\ now = 0
  /\ state = "Free"
  /\ holder = "none"
  /\ expiresAt = 0

Tick ==
  /\ now < MaxTick
  /\ now' = now + 1
  /\ UNCHANGED <<state, holder, expiresAt>>

Acquire(h, ttl) ==
  /\ h \in Holders
  /\ ttl \in {1, 2}
  /\ (state = "Free" \/ expiresAt <= now \/ holder = h)
  /\ state' = "Held"
  /\ holder' = h
  /\ expiresAt' = now + ttl
  /\ UNCHANGED <<now>>

Release(h) ==
  /\ h \in Holders
  /\ state = "Held"
  /\ holder = h
  /\ expiresAt > now
  /\ state' = "Free"
  /\ holder' = "none"
  /\ expiresAt' = 0
  /\ UNCHANGED <<now>>

Next ==
  \/ Tick
  \/ \E h \in Holders, ttl \in {1, 2} : Acquire(h, ttl)
  \/ \E h \in Holders : Release(h)

Spec == Init /\ [][Next]_vars

ValidState ==
  /\ (state = "Free" => holder = "none" /\ expiresAt = 0)
  /\ (state = "Held" => holder \in Holders /\ expiresAt > 0)

MutualExclusion ==
  state = "Held" /\ expiresAt > now => holder \in Holders
====
