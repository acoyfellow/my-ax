---- MODULE DecisionDoubleAnswer ----
EXTENDS Naturals

VARIABLES
  decisionState,
  answerCount,
  doubleAnswered

vars == <<decisionState, answerCount, doubleAnswered>>

Init ==
  /\ decisionState = "open"
  /\ answerCount = 0
  /\ doubleAnswered = FALSE

AnswerWithoutGuard ==
  /\ answerCount < 2
  /\ doubleAnswered' = (decisionState = "answered")
  /\ decisionState' = "answered"
  /\ answerCount' = answerCount + 1

Next == AnswerWithoutGuard

NoDoubleAnswer == ~doubleAnswered

Spec == Init /\ [][Next]_vars
====
