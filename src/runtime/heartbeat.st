"Two independent writers. Neither waits for the mailbox, a checkpoint or a database.
 Re-evaluate just this file to replace both loops in a running image."
| globals ipc session epoch previousPulse previousSampler pulse sampler describe sample
  lastError errorCount |
globals := Smalltalk globals.
ipc := globals at: #LoomIPC.
session := globals at: #LoomRuntimeSessionId.
epoch := OSEnvironment current at: 'LOOM_RUNTIME_EPOCH' ifAbsent: [ session ].
previousPulse := globals at: #LoomHeartbeatProcess ifAbsent: [ nil ].
previousSampler := globals at: #LoomHealthProcess ifAbsent: [ nil ].
errorCount := 0.
pulse := [
 [ (globals at: #LoomRuntimeSessionId) = session ] whileTrue: [
  [ (ipc / 'runtime-heartbeat.txt') writeStreamDo: [ :s | s nextPutAll: DateAndTime now asString ] ]
   on: Error do: [ :err |
    errorCount := errorCount + 1.
    lastError := { DateAndTime now asString. err class name asString } ].
  (Delay forSeconds: 1) wait ] ] newProcess.
pulse name: 'Loom heartbeat'; priority: Processor userInterruptPriority.

"Only fixed roles, method names and counters. Never print a context, argument,
 process name or exception message. Do not enumerate all objects or processes."
describe := [ :process |
 process ifNotNil: [
  [ | context frames |
   context := process suspendedContext.
   frames := context ifNil: [ Array new: 0 ] ifNotNil: [
    (context stackOfSize: 10) asArray collect: [ :frame |
     frame methodClass name asString, '>>', frame selector asString ] ].
   Dictionary new at: 'state' put: process state asString;
    at: 'priority' put: process priority; at: 'frames' put: frames; yourself ]
   on: Error do: [ :ignored | nil ] ] ].
sample := [ :sequence | | host transport checkpoint snapshot processes vm |
 host := globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
 transport := host ifNotNil: [ host instVarNamed: #transport ].
 checkpoint := globals at: #LoomExecutionCheckpoint ifAbsent: [ nil ].
 snapshot := globals at: #LoomInternalSnapshotProcess ifAbsent: [ nil ].
 processes := Dictionary new.
 processes at: 'heartbeat' put: (describe value: pulse);
  at: 'mailbox' put: (describe value: (globals at: #LoomMailboxProcess ifAbsent: [ nil ]));
  at: 'checkpointOwner' put: (describe value: ((globals at: #LoomCheckpointMutex ifAbsent: [ nil ])
    ifNotNil: [ :lock | lock instVarNamed: #owner ]));
  at: 'snapshot' put: (describe value: snapshot).
 host ifNotNil: [
  #(worker monitor checkpointWorker) do: [ :slot |
   processes at: slot asString put: (describe value: (host instVarNamed: slot)) ] ].
 transport ifNotNil: [ processes at: 'reader' put: (describe value: (transport instVarNamed: #reader)) ].
 vm := Smalltalk vm.
 Dictionary new at: 'epoch' put: epoch; at: 'at' put: DateAndTime now asString;
  at: 'sequence' put: sequence; at: 'heartbeatWriteErrors' put: errorCount;
  at: 'lastWriteError' put: lastError;
  at: 'checkpointId' put: (checkpoint ifNotNil: [ checkpoint at: 'id' ifAbsent: [ nil ] ]);
  at: 'memoryBytes' put: vm memorySize;
  at: 'fullGCs' put: vm fullGCCount; at: 'fullGCms' put: vm totalFullGCTime;
  at: 'incrementalGCs' put: vm incrementalGCCount; at: 'incrementalGCms' put: vm totalIncrementalGCTime;
  at: 'processes' put: processes; yourself ].
sampler := [ | sequence |
 sequence := 0.
 [ (globals at: #LoomRuntimeSessionId) = session ] whileTrue: [
  (Delay forSeconds: 3) wait.
  [ (globals at: #LMPlatformTools ifAbsent: [ nil ]) ifNotNil: [ :tools |
    tools writeJSON: (sample value: sequence)
     to: ipc / ('gt-health-', (sequence \\ 4) asString, '.json').
    sequence := sequence + 1 ] ]
   on: Error do: [ :ignored | nil ] ] ] newProcess.
sampler name: 'Loom health samples'; priority: Processor userSchedulingPriority.
previousPulse ifNotNil: #terminate.
previousSampler ifNotNil: #terminate.
globals at: #LoomHeartbeatProcess put: pulse; at: #LoomHealthProcess put: sampler.
pulse resume.
sampler resume.
'Loom heartbeat started'
