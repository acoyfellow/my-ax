---- MODULE CanvasBoard ----
EXTENDS Naturals, FiniteSets

CONSTANTS CardIds, MaxCards

VARIABLES
  cards,
  widgetSameOrigin

vars == <<cards, widgetSameOrigin>>

Init ==
  /\ cards = {}
  /\ widgetSameOrigin = FALSE

AddCard(id) ==
  /\ id \in CardIds
  /\ id \notin cards
  /\ Cardinality(cards) < MaxCards
  /\ cards' = cards \cup {id}
  /\ UNCHANGED widgetSameOrigin

RemoveCard(id) ==
  /\ id \in cards
  /\ cards' = cards \ {id}
  /\ UNCHANGED widgetSameOrigin

ClearBoard ==
  /\ cards # {}
  /\ cards' = {}
  /\ UNCHANGED widgetSameOrigin

Next ==
  \/ \E id \in CardIds : AddCard(id)
  \/ \E id \in CardIds : RemoveCard(id)
  \/ ClearBoard

CardCountBounded == Cardinality(cards) <= MaxCards
WidgetSandboxStrict == ~widgetSameOrigin

Spec == Init /\ [][Next]_vars
====
