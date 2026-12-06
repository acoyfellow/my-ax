---- MODULE AuthBridgeReplay ----
EXTENDS Naturals

CONSTANTS Nonces

VARIABLES usedNonces, replayedNonce

vars == <<usedNonces, replayedNonce>>

Init == usedNonces = {} /\ replayedNonce = FALSE

ReuseNonce(n) ==
  /\ n \in Nonces
  /\ replayedNonce' = (n \in usedNonces)
  /\ usedNonces' = usedNonces \cup {n}

Next == \E n \in Nonces : ReuseNonce(n)

NoBridgeReplay == ~replayedNonce

Spec == Init /\ [][Next]_vars
====
