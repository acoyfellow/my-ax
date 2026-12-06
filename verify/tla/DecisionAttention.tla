---- MODULE DecisionAttention ----
EXTENDS Naturals

VARIABLES
  decisionState,
  answerCount,
  attentionState

vars == <<decisionState, answerCount, attentionState>>

Init ==
  /\ decisionState = "open"
  /\ answerCount = 0
  /\ attentionState = "unread"

AnswerDecision ==
  /\ decisionState = "open"
  /\ decisionState' = "answered"
  /\ answerCount' = answerCount + 1
  /\ attentionState' = "dismissed"

SupersedeDecision ==
  /\ decisionState = "open"
  /\ decisionState' = "superseded"
  /\ UNCHANGED answerCount
  /\ attentionState' = "dismissed"

ReopenDecision ==
  /\ decisionState \in {"answered", "superseded"}
  /\ answerCount < 2
  /\ decisionState' = "open"
  /\ UNCHANGED answerCount
  /\ attentionState' = "unread"

MarkAttentionSeen ==
  /\ attentionState = "unread"
  /\ attentionState' = "seen"
  /\ UNCHANGED <<decisionState, answerCount>>

DismissAttention ==
  /\ attentionState \in {"unread", "seen"}
  /\ attentionState' = "dismissed"
  /\ UNCHANGED <<decisionState, answerCount>>

Next ==
  \/ AnswerDecision
  \/ SupersedeDecision
  \/ ReopenDecision
  \/ MarkAttentionSeen
  \/ DismissAttention

NoDoubleAnswer == answerCount <= 2 /\ (decisionState = "open" \/ decisionState = "superseded" \/ answerCount >= 1)
ClosedDecisionClearsAttention == (decisionState \in {"answered", "superseded"}) => attentionState = "dismissed"
ValidStates == decisionState \in {"open", "answered", "superseded"} /\ attentionState \in {"unread", "seen", "dismissed"}

Spec == Init /\ [][Next]_vars
====
