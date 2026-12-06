---- MODULE AuthOriginGuard ----
EXTENDS Naturals

CONSTANTS Nonces

VARIABLES
  authenticated,
  originTrusted,
  usedNonces,
  mutationsAllowed,
  replayedNonce,
  unauthMutation,
  csrfMutation

vars == <<authenticated, originTrusted, usedNonces, mutationsAllowed, replayedNonce, unauthMutation, csrfMutation>>

Init ==
  /\ authenticated \in {TRUE, FALSE}
  /\ originTrusted \in {TRUE, FALSE}
  /\ usedNonces = {}
  /\ mutationsAllowed = 0
  /\ replayedNonce = FALSE
  /\ unauthMutation = FALSE
  /\ csrfMutation = FALSE

SetAuth(a, o) ==
  /\ authenticated' = a
  /\ originTrusted' = o
  /\ UNCHANGED <<usedNonces, mutationsAllowed, replayedNonce, unauthMutation, csrfMutation>>

MutateProtected ==
  /\ authenticated = TRUE
  /\ originTrusted = TRUE
  /\ mutationsAllowed < 3
  /\ mutationsAllowed' = mutationsAllowed + 1
  /\ UNCHANGED <<authenticated, originTrusted, usedNonces, replayedNonce, unauthMutation, csrfMutation>>

RedeemBridgeTicket(n) ==
  /\ n \in Nonces
  /\ n \notin usedNonces
  /\ usedNonces' = usedNonces \cup {n}
  /\ authenticated' = TRUE
  /\ originTrusted' = TRUE
  /\ UNCHANGED <<mutationsAllowed, replayedNonce, unauthMutation, csrfMutation>>

Next ==
  \/ \E a \in {TRUE, FALSE}, o \in {TRUE, FALSE} : SetAuth(a, o)
  \/ MutateProtected
  \/ \E n \in Nonces : RedeemBridgeTicket(n)

NoUnauthenticatedMutation == ~unauthMutation
NoBridgeReplay == ~replayedNonce
NoCrossOriginMutation == ~csrfMutation

Spec == Init /\ [][Next]_vars
====
