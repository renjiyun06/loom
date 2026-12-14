"Each checkpoint has a short admission window and a separate commit worker.
 A tool process may be retired during restore. The worker and every remaining
 waiter must still be able to resume from the committed image."
| execution schedule |
execution := (Object << #LMExecution slots: {}; package: 'Loom-Execution') install.
Smalltalk globals at: #LoomCheckpointMutex ifAbsentPut: [ Mutex new ].
execution class compile: 'nativeStateCritical: operation
 ^ (Smalltalk globals at: #LoomNativeStateMutex ifAbsentPut: [ Mutex new ]) critical: operation'.
schedule := (Object << #LMCheckpointSchedule slots: #(lock pending dirtySince changedAt retryAt lastFailure); package: 'Loom-Execution') install.
schedule compile: 'initialize
 super initialize. lock := Mutex new'.
schedule compile: 'observeChanges
 | announcer |
 announcer := SystemAnnouncer uniqueInstance.
 announcer unsubscribe: self.
 {MethodAnnouncement. ClassAnnouncement. SettingUpdated} do: [:event |
  announcer when: event send: #markChanged to: self]'.
schedule compile: 'markChanged
 self changedAt: DateAndTime now asUnixTime'.
schedule compile: 'changedAt: seconds
 lock critical: [dirtySince ifNil: [dirtySince := seconds]. changedAt := seconds]'.
schedule compile: 'dueAt: seconds idle: idle
 ^ lock critical: [self dueLockedAt: seconds idle: idle]'.
schedule compile: 'dueLockedAt: seconds idle: idle
 ^ dirtySince notNil and: [pending isNil and: [
  (retryAt isNil or: [seconds >= retryAt]) and: [
   seconds - dirtySince >= 300 or: [idle and: [seconds - changedAt >= 30]]]] ]'.
schedule compile: 'pollFor: host
 "The controls loop already polls the native save commands. No extra timer,
 file scan or image write is needed when there is nothing to save."
 | seconds idle |
 (dirtySince isNil or: [host isStopping or: [Smalltalk globals includesKey: #LoomExecutionCheckpoint]]) ifTrue: [^ self].
 seconds := DateAndTime now asUnixTime.
 (self dueAt: seconds idle: true) ifFalse: [^ self].
 idle := host hasRunningRequests not.
 lock critical: [
  ((self dueLockedAt: seconds idle: idle) and: [host isStopping not and: [
   (Smalltalk globals includesKey: #LoomExecutionCheckpoint) not]]) ifTrue: [self newBatch]]'.
schedule compile: 'newBatch
 | batch |
 batch := Dictionary new at: ''id'' put: UUID new asString; at: ''gate'' put: Semaphore new;
  at: ''waiters'' put: OrderedCollection new; yourself.
 pending := batch.
 [self save: batch] fork'.
schedule compile: 'enroll: waiter
 ^ lock critical: [
  pending ifNil: [self newBatch].
  (pending at: ''waiters'') add: waiter.
  pending ]'.
schedule compile: 'seal: batch
 "Invoked before entering the native snapshot, never when its receipt arrives."
 lock critical: [pending == batch ifTrue: [
  pending := nil.
  dirtySince ifNotNil: [batch at: ''dirtySince'' put: dirtySince].
  dirtySince := nil. changedAt := nil]]'.
schedule compile: 'finish: batch
 lock critical: [
  pending == batch ifTrue: [pending := nil].
  (batch includesKey: ''receipt'')
   ifTrue: [retryAt := nil. lastFailure := nil]
   ifFalse: [
    lastFailure := batch at: ''error'' ifAbsentPut: [''Checkpoint interrupted''].
    retryAt := DateAndTime now asUnixTime + 30.
    batch at: ''dirtySince'' ifPresent: [:since |
     dirtySince := since. changedAt ifNil: [changedAt := since]]]].
 (batch at: ''waiters'') do: #signal'.
schedule compile: 'save: batch
 [ [LMExecution commit: batch] on: Error do: [:error | batch at: ''error'' put: error messageText] ]
  ensure: [self finish: batch]'.
schedule compile: 'waitForCommit
 | gate batch |
 gate := Semaphore new.
 batch := self enroll: gate.
 gate wait.
 batch at: ''error'' ifPresent: [:message | self error: message].
 ^ batch at: ''receipt'' '.
Smalltalk globals at: #LoomCheckpointSchedule ifAbsentPut: [schedule new].
execution class compile: 'markChanged
 "For ordinary in-memory changes that can wait until the next save."
 LoomCheckpointSchedule markChanged'.
execution class compile: 'commit: batch
 | id request receipt |
 id := batch at: ''id''.
 LoomCheckpointMutex critical: [
  request := LoomIPC / ''checkpoint-requests'' / (id , ''.tmp'').
  request writeStreamDo: [ :s | s nextPutAll: (STONJSON toString: (Dictionary new at: ''id'' put: id; yourself)) ].
  request renameTo: id , ''.json''.
  Smalltalk globals at: #LoomExecutionCheckpoint put: batch.
  [(batch at: ''gate'') wait] ensure: [Smalltalk globals removeKey: #LoomExecutionCheckpoint ifAbsent: []].
  batch at: ''error'' ifPresent: [:message | self error: message].
  receipt := STONJSON fromString: (LoomIPC / ''checkpoint-results'' / (id, ''.json'')) contents.
  ((receipt at: ''ok'' ifAbsent: [false]) and: [(receipt at: ''id'' ifAbsent: [nil]) = id])
   ifFalse: [self error: ''Missing or mismatched checkpoint receipt''].
  batch at: ''receipt'' put: receipt ]'.
execution class compile: 'checkpoint
 | saved id |
 Processor activeProcess == LoomMailboxProcess ifTrue: [ self error: ''Run checkpointed work in a separate runtime Process'' ].
 saved := LoomCheckpointSchedule waitForCommit.
 id := saved at: ''id''.
 (Smalltalk globals at: #LMBusinessProcess ifAbsent: [nil]) ifNotNil: [:binding |
  binding value ifNotNil: [:run | run savedCheckpoint: id at: (saved at: ''committedAt'' ifAbsent: [nil])]].
 ^ id'.
'execution checkpoint installed'
