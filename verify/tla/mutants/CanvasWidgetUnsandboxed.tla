---- MODULE CanvasWidgetUnsandboxed ----
VARIABLES widgetSameOrigin

vars == <<widgetSameOrigin>>

Init == widgetSameOrigin = FALSE

GrantWidgetSameOrigin == widgetSameOrigin' = TRUE

Next == GrantWidgetSameOrigin

WidgetSandboxStrict == ~widgetSameOrigin

Spec == Init /\ [][Next]_vars
====
