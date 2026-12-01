"Rebind transport while preserving application objects in the image."
| root ipc previous heartbeatPrevious |
previous := Smalltalk globals at: #LoomMailboxProcess ifAbsent: [ nil ].
(previous notNil and: [ previous ~~ Processor activeProcess ]) ifTrue: [ previous terminate ].
root := FileLocator workingDirectory.
ipc := root / 'ipc'. ipc ensureCreateDirectory.
Smalltalk globals at: #ExperimentRoot put: root.
Smalltalk globals at: #LoomIPC put: ipc.

Smalltalk globals at: #ExperimentRunning put: true.
Smalltalk globals at: #LoomRuntimeSessionId put: UUID new asString.
(Smalltalk globals at: #LoomApplications ifAbsent: [ nil ]) ifNotNil: [ :applications |
 (applications respondsTo: #resetAfterRuntimeRestart) ifTrue: [
  [ applications resetAfterRuntimeRestart ]
   on: Error do: [ :error | Smalltalk globals at: #LoomApplicationLoadError put: error messageText ] ] ].
heartbeatPrevious := Smalltalk globals at: #LoomHeartbeatProcess ifAbsent: [ nil ].
heartbeatPrevious ifNotNil: [ heartbeatPrevious terminate ].
Smalltalk globals at: #LoomHeartbeatProcess put: ([
 [ true ] whileTrue: [
  (ipc / 'runtime-heartbeat.txt') writeStreamDo: [ :s | s nextPutAll: DateAndTime now asString ].
  (Delay forSeconds: 1) wait ]
] forkAt: Processor userInterruptPriority).
(ipc / 'ready.json') writeStreamDo: [ :s |
 s nextPutAll: (STONJSON toString: (Dictionary new
  at: 'version' put: SystemVersion current asString;
  at: 'session' put: (Smalltalk globals at: #LoomRuntimeSessionId);
  at: 'image' put: Smalltalk imageFile fullName;
  at: 'root' put: root fullName;
  yourself)) ].
Smalltalk compiler evaluate: (root / 'src' / 'runtime' / 'mailbox-loop.st') contents.
'Runtime mailbox started'

