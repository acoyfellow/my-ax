---- MODULE SporeRuntime ----
EXTENDS Naturals

VARIABLES
  fileRev,
  checkpointRev,
  hasCheckpoint,
  taintWeb,
  taintSecret,
  receiptSeq,
  prevReceiptSeq,
  illegalSinkFlow

vars == <<fileRev, checkpointRev, hasCheckpoint, taintWeb, taintSecret, receiptSeq, prevReceiptSeq, illegalSinkFlow>>

Init ==
  /\ fileRev = 0
  /\ checkpointRev = 0
  /\ hasCheckpoint = FALSE
  /\ taintWeb = FALSE
  /\ taintSecret = FALSE
  /\ receiptSeq = 0
  /\ prevReceiptSeq = 0
  /\ illegalSinkFlow = FALSE

WriteFile ==
  /\ fileRev < 3
  /\ receiptSeq < 6
  /\ fileRev' = fileRev + 1
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<checkpointRev, hasCheckpoint, taintWeb, taintSecret, illegalSinkFlow>>

CreateCheckpoint ==
  /\ receiptSeq < 6
  /\ checkpointRev' = fileRev
  /\ hasCheckpoint' = TRUE
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<fileRev, taintWeb, taintSecret, illegalSinkFlow>>

RewindCheckpoint ==
  /\ hasCheckpoint = TRUE
  /\ receiptSeq < 6
  /\ fileRev' = checkpointRev
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<checkpointRev, hasCheckpoint, taintWeb, taintSecret, illegalSinkFlow>>

BrowseUntrustedWeb ==
  /\ receiptSeq < 6
  /\ taintWeb' = TRUE
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<fileRev, checkpointRev, hasCheckpoint, taintSecret, illegalSinkFlow>>

ReadSecretEnv ==
  /\ receiptSeq < 6
  /\ taintSecret' = TRUE
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<fileRev, checkpointRev, hasCheckpoint, taintWeb, illegalSinkFlow>>

McpWriteSink ==
  /\ ~taintWeb
  /\ receiptSeq < 6
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<fileRev, checkpointRev, hasCheckpoint, taintWeb, taintSecret, illegalSinkFlow>>

NetEgressSink ==
  /\ ~taintSecret
  /\ receiptSeq < 6
  /\ prevReceiptSeq' = receiptSeq
  /\ receiptSeq' = receiptSeq + 1
  /\ UNCHANGED <<fileRev, checkpointRev, hasCheckpoint, taintWeb, taintSecret, illegalSinkFlow>>

Next ==
  \/ WriteFile
  \/ CreateCheckpoint
  \/ RewindCheckpoint
  \/ BrowseUntrustedWeb
  \/ ReadSecretEnv
  \/ McpWriteSink
  \/ NetEgressSink

IfcSinkSafety == ~illegalSinkFlow
ReceiptSeqMonotonic == receiptSeq >= prevReceiptSeq
CheckpointBounded == hasCheckpoint => checkpointRev <= 3

Spec == Init /\ [][Next]_vars
====
