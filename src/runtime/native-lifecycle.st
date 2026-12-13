"Unify native Save/Quit with committed recovery checkpoints."
| imageClass |
imageClass := Smalltalk class.
(Smalltalk globals includesKey: #LoomOriginalSnapshotMethod) ifFalse: [
 Smalltalk globals at: #LoomOriginalSnapshotMethod put: (imageClass >> #snapshot:andQuit:) ].
(Smalltalk globals includesKey: #LoomNativeActionMutex) ifFalse: [
 Smalltalk globals at: #LoomNativeActionMutex put: Mutex new ].
"The VM directory cursor is valid only in the OS process that opened it.
 Detach the name and stat attributes before invoking arbitrary filesystem clients."
Smalltalk globals at: #LoomDirectoryCursorMutex ifAbsentPut: [ Mutex new ].
Smalltalk globals at: #LoomOriginalDirectoryNodesMethod ifAbsentPut: [ DiskStore >> #directoryAt:nodesDo: ].
Smalltalk globals at: #LoomOriginalDoSnapshotMethod ifAbsentPut: [ SnapshotOperation >> #doSnapshot ].
DiskStore compile: 'directoryAt: aPath nodesDo: aBlock
 | nodes result |
 nodes := OrderedCollection new.
 result := LoomDirectoryCursorMutex critical: [
  LoomOriginalDirectoryNodesMethod valueWithReceiver: self arguments: {
   aPath. [ :entry | nodes add: { entry first. entry second } ] } ].
 result ifNil: [ ^ nil ].
 nodes do: aBlock.
 ^ result'.
"SessionManager forks the process that writes the image. Lock at the actual
 write so shutdown and startup hooks can still use the filesystem."
SnapshotOperation compile: 'doSnapshot
 ^ LoomDirectoryCursorMutex critical: [
  LoomOriginalDoSnapshotMethod valueWithReceiver: self arguments: #() ]'.
LMExecution class compile: 'checkDirectoryCursorMigration
 "Installing a method does not replace a directory walk already on a process stack.
  Under the lock, any frame still running the original method predates the guard."
 (Smalltalk globals at: #LoomDirectoryCursorsMigrated ifAbsent: [ false ]) ifTrue: [ ^ self ].
 LoomDirectoryCursorMutex critical: [
  (Process allInstances anySatisfy: [ :process |
   process suspendedContext ifNil: [ false ] ifNotNil: [ :top |
    (top findContextSuchThat: [ :frame | frame method == LoomOriginalDirectoryNodesMethod ]) notNil ] ])
   ifTrue: [ self error: ''A directory scan from before the update is still open. Retry the checkpoint after it finishes.'' ].
  Smalltalk globals at: #LoomDirectoryCursorsMigrated put: true ]'.
LMExecution class compile: 'lepiterStoresUnchanged
 "Only reuse the monitored stores in an intact logical database. GT checks
  page and link contents, added pages and the properties of each store."
 | logical stores |
 (LeDatabasesRegistry hasUniqueInstance and: [ LeDatabasesRegistry uniqueInstance hasDefaultLogicalDatabase ])
  ifFalse: [ ^ false ].
 logical := LeDatabasesRegistry defaultLogicalDatabase.
 (logical hasProperties and: [ logical properties properties = logical properties shallowCopy load ])
  ifFalse: [ ^ false ].
 stores := LeLocalStoreMonitor allInstances select: #isRunning.
 (stores isEmpty or: [ (stores collect: #database) asSet ~= logical databases asSet ]) ifTrue: [ ^ false ].
 (LeDatabaseClassStoreMonitor allInstances anySatisfy: #isRunning) ifTrue: [ ^ false ].
 ^ stores allSatisfy: [ :store |
   store isRunningCleanly and: [ store hasChanges not and: [
    store database reloadReason isNil and: [
     LeDatabaseIsReloadNecessaryChecker new database: store database;
       ifUpToDate: [ true ] ifOutOfDate: [ false ] ] ] ] ]'.
LMExecution class compile: 'resumeLepiter
 "Only the supervised restore supplies this option. Keep the normal
  shutdown flush. On changes or an inconclusive check, use GT startup."
 LeDatabaseStore noLepiterReload ifFalse: [ ^ ''automatic'' ].
 ([ self lepiterStoresUnchanged ] on: Error do: [ :error | false ])
  ifTrue: [ ^ ''unchanged'' ].
 { LeLocalStoreMonitor. LeDatabaseClassStoreMonitor } do: [ :store |
  store sessionAnnouncer announce: LeLocalJSONStoreStartup new ].
 ^ ''reload'''.
LMExecution class compile: 'nativeSnapshotDuring: block
 | previous |
 self checkDirectoryCursorMigration.
 previous := Smalltalk globals at: #LoomInternalSnapshotProcess ifAbsent: [ nil ].
 Smalltalk globals at: #LoomInternalSnapshotProcess put: Processor activeProcess.
 ^ block ensure: [
  previous ifNil: [ Smalltalk globals removeKey: #LoomInternalSnapshotProcess ifAbsent: [] ]
   ifNotNil: [ Smalltalk globals at: #LoomInternalSnapshotProcess put: previous ] ]'.
LMExecution class compile: 'managedSnapshot: save andQuit: quit
 | id gate state request operation |
 (save or: [ quit ]) ifFalse: [ ^ false ].
 Processor activeProcess == LoomMailboxProcess ifTrue: [
  self error: ''Run native Save/Quit in a separate runtime Process'' ].
 ^ LoomNativeActionMutex critical: [
  id := UUID new asString. gate := Semaphore new.
  state := Dictionary new at: ''id'' put: id; at: ''gate'' put: gate;
   at: ''session'' put: LoomRuntimeSessionId; at: ''save'' put: save; at: ''quit'' put: quit; yourself.
  Smalltalk globals at: #LoomNativeAction put: state.
  [
   request := LoomIPC / ''native-actions'' / (id , ''.tmp'').
   request writeStreamDo: [ :stream |
    stream nextPutAll: (STONJSON toString: (Dictionary new at: ''id'' put: id;
     at: ''session'' put: LoomRuntimeSessionId; at: ''save'' put: save; at: ''quit'' put: quit; yourself)) ].
   request renameTo: id , ''.json''.
   gate wait.
   (state at: ''ok'' ifAbsent: [ false ]) ifFalse: [
    self error: (state at: ''error'' ifAbsent: [ ''Native save failed'' ]) ].
   operation := SnapshotOperation save: save andQuit: quit withSessionManager: SessionManager default.
   operation instVarNamed: ''isImageStarting'' put: (state at: ''restored'' ifAbsent: [ false ]).
   operation
  ] ensure: [ Smalltalk globals removeKey: #LoomNativeAction ifAbsent: [] ] ]'.
LMExecution class compile: 'completeNativeAction: id result: result
 | state |
 state := Smalltalk globals at: #LoomNativeAction ifAbsent: [ ^ false ].
 (state at: ''id'') = id ifFalse: [ ^ false ].
 result keysAndValuesDo: [ :key :value | state at: key put: value ].
 (state at: ''gate'') signal.
 ^ true'.
LMExecution class compile: 'restoreNativeAction
 | state |
 state := Smalltalk globals at: #LoomNativeAction ifAbsent: [ ^ false ].
 (state at: ''session'') = LoomRuntimeSessionId ifTrue: [ ^ false ].
 "A committed image contains the waiting caller, never an instruction to quit again."
 state at: ''ok'' put: true; at: ''restored'' put: true.
 (state at: ''gate'') signal.
 ^ true'.
imageClass compile: 'snapshot: save andQuit: quit
 (Smalltalk globals at: #LoomInternalSnapshotProcess ifAbsent: [ nil ]) == Processor activeProcess
  ifTrue: [ ^ LoomOriginalSnapshotMethod valueWithReceiver: self arguments: {save. quit} ].
 ^ LMExecution managedSnapshot: save andQuit: quit'.
"GT requests are already asynchronous. Keep its pulse loop free while Loom saves a checkpoint."
BlParallelUniverse compile: 'snapshot: save andQuit: quit
 ^ [ Smalltalk snapshot: save andQuit: quit ] fork'.
'native lifecycle installed'
