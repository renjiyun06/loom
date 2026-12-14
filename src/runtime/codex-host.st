"The GT runtime owns Codex ingress, durable results, and generic lifecycle."
| host previous |
previous := Smalltalk globals at: #LMNativeCodexHost ifAbsent: [ nil ].
(previous notNil and: [ previous instVarNames includes: 'views' ]) ifTrue: [
 #(start pollActivity acceptView: publishView:channel:) do: [ :selector |
  (previous includesSelector: selector) ifTrue: [ previous removeSelector: selector ] ] ].
host := (Object << #LMNativeCodexHost slots: #(#session #epoch #gui #options #status #settings #registry #transport #worker #monitor #checkpointWorker #nativeWorker #stopping #workers #workersLock #requestInbox); package: 'Loom-Codex') install.
#(refreshDailyUsage steerConversation:message:client:text:) do: [ :selector |
 (host includesSelector: selector) ifTrue: [ host removeSelector: selector ] ].
host compile: 'start
 | config pathConfig default identity state |
session := LoomRuntimeSessionId.
epoch := OSEnvironment current at: ''LOOM_RUNTIME_EPOCH''.
config := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
pathConfig := config at: ''paths''.
options := Dictionary new.
pathConfig keysAndValuesDo: [ :key :value | options at: key put: (ExperimentRoot resolve: value) ].
gui := config at: ''gui'' ifAbsent: [ false ].
Smalltalk globals at: #LoomGuiEnabled put: gui.
#(''codex-requests'' ''codex-responses'' ''session-requests'' ''session-responses'' ''native-actions'' ''native-results'')
 do: [ :name | (LoomIPC / name) ensureCreateDirectory ].
state := STONJSON fromString: (LoomIPC / ''runtime-status.json'') contents.
status := state copy at: ''objectInvocation'' put: true; at: ''sessionControl'' put: session;
 at: ''runtimeDirectory'' put: LoomIPC fullName; at: ''cwd'' put: (options at: ''workspace'') fullName;
 at: ''workingImage'' put: Smalltalk imageFile fullName; at: ''transport'' put: ''GT / Codex App Server stdio''; yourself.
registry := LMNativeSessionRegistry new initializeAt: ExperimentRoot / ''state'' / ''sessions''; yourself.
default := registry initializeDefault: LoomCodex threadId.
LoomCodex clientKey: ''default''; synchronizeThreadId: (default at: ''threadId'').
registry recoverActivities.
self recoverRequestInbox.
self startupStage: ''receiptsReadyAt''.
transport := LMNativeCodexTransport new.
identity := transport start: options registry: registry.
settings := LMNativeCodexSettings new
 initializeAt: (ExperimentRoot / ''config'' / ''codex.json''); registry: registry; yourself.
settings models: ([ transport modelCatalog ] on: Error do: [ :error | #() ]).
status at: ''codexPid'' put: transport pid; at: ''appServer'' put: (identity at: ''userAgent'' ifAbsent: [ nil ]).
LMPlatformTools writeJSON: (settings optionsForThread: nil) to: LoomIPC / ''codex-options.json''.
self publishStatus: ''ready''.
self startupStage: ''modelsReadyAt''.
self restoreWaitingCallers.
LoomCheckpointSchedule observeChanges.
worker := [ self runRequests ] fork.
worker name: ''Loom Codex request queue''.
monitor := [ self runControls ] fork.
monitor name: ''Loom Codex controls''.
checkpointWorker := [ self runCheckpoints ] fork.
checkpointWorker name: ''Loom execution checkpoints''.
[
 [ LoomApplications start ]
  on: Error do: [ :error |
   Smalltalk globals at: #LoomApplicationLoadError put: error messageText.
   Smalltalk globals at: #LoomApplicationLoadTrace put: (error signalerContext stack collect: #printString) ]
] fork.'.
host compile: 'startupStage: name
 | timing |
 timing := Smalltalk globals at: #LoomStartupTiming ifAbsent: [ ^ self ].
 (timing includesKey: name) ifTrue: [ ^ self ].
 timing at: name put: DateAndTime now asString.
 [ LMPlatformTools writeJSON: timing copy to: LoomIPC / ''startup-timing.json'' ]
  on: Error do: [ :ignored | nil ]'.
host compile: 'restoreWaitingCallers
 LMInvocationQueue restoreCancelledFor: self.
 (Smalltalk globals at: #LoomExecutionCheckpoint ifAbsent: [ nil ])
  ifNotNil: [ :state | (state at: ''gate'') signal ].
LMExecution restoreNativeAction'.
host compile: 'publishStatus: phase
 status at: ''status'' put: phase.
LMPlatformTools writeJSON: status to: LoomIPC / ''runtime-status.json'''.
host compile: 'isCurrent
 ^ session = LoomRuntimeSessionId and: [
  epoch = (OSEnvironment current at: ''LOOM_RUNTIME_EPOCH'' ifAbsent: [ nil ]) ]'.
host compile: 'isToolProcess
 ^ transport notNil and: [ transport isToolProcess ]'.
host compile: 'registry ^ registry'.
host compile: 'settings ^ settings'.
host compile: 'continuationParamsFor: thread
 ^ self continuationParamsFor: thread original: nil'.
host compile: 'continuationParamsFor: thread original: original
 | params |
 params := original ifNil: [ settings turnParamsForThread: thread ] ifNotNil: [ original copy ].
 ^ params at: ''threadId'' put: thread;
  at: ''input'' put: { Dictionary new at: ''type'' put: ''text''; at: ''text'' put: ''继续'';
   at: ''text_elements'' put: #(); yourself }; yourself'.
host compile: 'pauseTurnFor: key
 ^ transport pauseTurnFor: key'.
host compile: 'cancelInvocation: queueId request: id client: key
 registry recordCancellationOf: queueId request: id client: key.
 transport cancelInvocation: queueId request: id client: key'.
host compile: 'notifyCancellationOf: invocation request: id client: key
 ^ transport notifyCancellationOf: invocation request: id client: key'.
host compile: 'steerPriority: childId for: conversation message: parentId client: key
 ^ transport steerPriority: childId for: conversation message: parentId client: key'.
host compile: 'notifyPriorityForQueue: queue
 ^ transport notifyPriorityForQueue: queue'.
host compile: 'priorityThreadForRequest: requestId client: key
 ^ transport priorityThreadForRequest: requestId client: key'.
host compile: 'claimFromQueue: queue forRun: run
 ^ transport claimFromQueue: queue forRun: run'.
host compile: 'settingsForClient: key
 ^ settings optionsForClient: key'.
host compile: 'usageForMain ^ self usageFor: LoomCodex'.
host compile: 'usageFor: client
 | thread current usage |
 usage := transport usage.
 usage ifNil: [ ^ Dictionary new ].
 thread := client threadId.
 current := transport activeForClient: client clientKey.
 current ifNotNil: [
  thread := current at: ''threadId'' ifAbsent: [ thread ] ].
 ^ usage snapshotFor: thread'.
host compile: 'uuid: value
 ^ value isString and: [ value matchesRegex: ''[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}'' ]'.
host compile: 'filesIn: name
 name = ''codex-requests'' ifTrue: [ ^ self pendingRequestFiles ].
 ^ ((LoomIPC / name) files select: [ :file |
 file extension = ''json'' and: [ self uuid: file basenameWithoutExtension ] ]) sorted'.
host compile: 'readRequestInbox: mode
 | json |
 json := LMPlatformTools run: (options at: ''nodeExecutable'')
  arguments: { (ExperimentRoot / ''src'' / ''runtime'' / ''codex-inbox.mjs'') fullName. LoomIPC fullName. mode }
  timeout: 15.
 ^ STONJSON fromString: json'.
host compile: 'recoverRequestInbox
 | receipts |
 "If the optional bulk listing fails, use the original full reconciliation."
 receipts := [ ((self readRequestInbox: ''recover'') at: ''receipts'') asSet ]
  on: Error do: [ :error | Set new ].
 (registry recoveredCallsExcept: receipts)
  do: [ :entry | self reply: entry value for: entry key ].
 requestInbox := nil'.
host compile: 'pendingRequestFiles
 "Cache only unanswered filenames. Directory timestamps in this VM have
  second precision. Recheck after that second, even when two atomic renames
  share a timestamp, and periodically reconcile missed notifications."
 | dir stamp now cached names |
 dir := LoomIPC / ''codex-requests''.
 stamp := dir modificationTime.
 now := Time millisecondClockValue.
 cached := requestInbox.
 (cached isNil or: [ cached first ~= stamp or: [
  (Time millisecondsSince: cached second) >= cached third ] ]) ifTrue: [
  names := [ (self readRequestInbox: ''pending'') at: ''pending'' ]
   on: Error do: [ :error | ^ self scanPendingRequestFiles ].
  cached := { stamp. now. (DateAndTime now - stamp < 2 seconds ifTrue: [ 500 ] ifFalse: [ 30000 ]).
   ((names select: [ :name | self uuid: (name allButLast: 5) ]) collect: [ :name | dir / name ]) }.
  requestInbox := cached ].
 ^ cached fourth reject: [ :file | (LoomIPC / ''codex-responses'' / file basename) exists ]'.
host compile: 'scanPendingRequestFiles
 ^ ((LoomIPC / ''codex-requests'') files select: [ :file |
  file extension = ''json'' and: [ (self uuid: file basenameWithoutExtension) and: [
   (LoomIPC / ''codex-responses'' / file basename) exists not ] ] ]) sorted'.
host compile: 'reply: result for: id
 LMPlatformTools writeJSON: result to: (LoomIPC / ''codex-responses'' / (id, ''.json''))'.
host compile: 'failed: message request: id
 ^ Dictionary new at: ''ok'' put: false; at: ''id'' put: id; at: ''error'' put: message; yourself'.
host compile: 'validateRequest: request id: id
 | action key prompt expected thread |
action := request at: ''action'' ifAbsent: [ nil ].
key := request at: ''clientKey'' ifAbsent: [ nil ].
prompt := request at: ''prompt'' ifAbsent: [ nil ].
expected := request at: ''requiredThreadId'' ifAbsent: [ nil ].
thread := request at: ''threadId'' ifAbsent: [ nil ].
((request at: ''id'' ifAbsent: [ nil ]) = id and: [
 (#(''ask'' ''newConversation'' ''status'' ''configure'') includes: action) and: [
 prompt isString and: [
 (action ~= ''ask'' or: [ prompt trimBoth isNotEmpty ]) and: [
 ((request includesKey: ''objectInvocation'') not or: [
  (request at: ''objectInvocation'') = true and: [ action = ''ask'' ] ]) and: [
 (expected isNil or: [ action = ''ask'' and: [ expected isString and: [ expected isNotEmpty ] ] ]) and: [
 thread isNil or: [ thread isString ] ] ] ] ] ] ])
 ifFalse: [ self error: ''Invalid Codex request'' ].
registry validate: key max: 128'.
host compile: 'workersLock
 ^ workersLock ifNil: [ workersLock := Mutex new ]'.
host compile: 'performRequestFile: file
 | request id key |
 id := file basenameWithoutExtension.
 (LoomIPC / ''codex-responses'' / file basename) exists ifTrue: [ ^ self ].
 request := [ | parsed |
  parsed := STONJSON fromString: file contents.
  self validateRequest: parsed id: id.
  parsed ] on: Error do: [ :error | ^ self reply: (self failed: error messageText request: id) for: id ].
 key := request at: ''clientKey''.
 self workersLock critical: [
  | process |
  workers ifNil: [ workers := Dictionary new ].
  (stopping = true or: [ (workers includesKey: key) or: [ (transport activeForClient: key) notNil ] ]) ifTrue: [ ^ self ].
  (LoomIPC / ''codex-responses'' / file basename) exists ifTrue: [ ^ self ].
  process := [
   [ | result |
    result := [ self performRequest: request ] on: Error do: [ :error | self failed: error messageText request: id ].
    self isCurrent ifTrue: [ self reply: result for: id ] ]
   ensure: [ self workersLock critical: [ workers removeKey: key ifAbsent: [ ] ] ] ] newProcess.
  process name: ''Loom request '', id.
  workers at: key put: process.
  process resume ]'.
host compile: 'hasRunningRequests
 ^ transport active notNil or: [ self workersLock critical: [ workers notNil and: [ workers notEmpty ] ] ]'.
host compile: 'retireRequestWorkers
 | processes |
 processes := self workersLock critical: [ workers ifNil: [ #() ] ifNotNil: [ workers values asArray ] ].
 processes do: #terminate'.
host compile: 'performRequest: request
 | id action key previous result |
id := request at: ''id''.
action := request at: ''action''.
key := request at: ''clientKey''.
((request includesKey: ''queueId'') and: [ action ~= ''ask'' and: [
 registry cancelledInvocation: (request at: ''queueId'') request: id client: key ] ])
  ifTrue: [ ^ registry cancelledReceiptFor: id ].
action = ''configure'' ifTrue: [
 | values thread |
 values := STONJSON fromString: (request at: ''prompt'').
 thread := values at: ''threadId'' ifAbsent: [ request at: ''threadId'' ifAbsent: [ nil ] ].
 settings save: values forClient: key thread: thread.
 ^ Dictionary new at: ''id'' put: id; at: ''ok'' put: true; at: ''text'' put: ''''; yourself ].
action = ''newConversation'' ifTrue: [ ^ registry reset: request ].
action = ''status'' ifTrue: [
 ^ (registry ensureClient: key) at: ''id'' put: id; at: ''ok'' put: true; at: ''text'' put: ''''; yourself ].
previous := registry callResult: id.
previous ifNotNil: [ ^ previous ].
"A file without a saved object sender cannot start a turn after a reboot.
 The durable queue alone decides whether to requeue an unsent attempt."
request at: ''senderSession'' ifPresent: [ :origin |
 (origin = session and: [ LoomPendingInvocations includesKey: id ]) ifFalse: [
  ^ self failed: ''后台任务的调用现场已失效，未发送。'' request: id ] ].
registry beginCall: request.
result := [ transport ask: request settings: settings workspace: (options at: ''workspace'') fullName ]
 on: Error do: [ :error | self failed: error messageText request: id ].
self isCurrent ifTrue: [ registry completeCall: id result: result ].
^ result'.
host compile: 'runRequests
 [
 [ self isCurrent and: [ stopping ~= true ] ] whileTrue: [
  (self filesIn: ''codex-requests'') do: [ :file |
   (self isCurrent and: [ stopping ~= true ]) ifTrue: [ self performRequestFile: file ] ].
  (Delay forMilliseconds: 50) wait ]
] on: Error do: [ :error | self fatal: error messageText ]'.
host compile: 'runControls
 [
 [ self isCurrent ] whileTrue: [
  (transport failure notNil and: [ stopping ~= true ]) ifTrue: [ self fatal: transport failure ].
  (LoomIPC / ''stop.json'') exists ifTrue: [ self scheduleShutdownSaving: true native: nil ].
  stopping = true ifTrue: [
   transport activeCalls do: [ :current |
    ((current at: ''turnId'') notNil and: [ (current at: ''interruptionSent'' ifAbsent: [ false ]) not ])
     ifTrue: [ [ [ transport interruptDuring: current ] on: Error do: [ :ignored | nil ] ] fork ] ] ].
  #(pollSessions pollNativeActions) do: [ :selector |
   [ self perform: selector ] on: Error do: [ :error |
    Smalltalk globals at: #LoomNativeControlError put: error messageText ] ].
  (Delay forMilliseconds: 80) wait ]
] on: Error do: [ :error | self fatal: error messageText ]'.
host compile: 'isStopping ^ stopping = true'.
host compile: 'fatal: message
 self isCurrent ifFalse: [ ^ self ].
status ifNotNil: [ status at: ''error'' put: message. self publishStatus: ''failed'' ].
Smalltalk exitFailure'.
host compile: 'retire
 worker ifNotNil: #terminate.
self retireRequestWorkers.
monitor ifNotNil: #terminate.
checkpointWorker ifNotNil: #terminate.
nativeWorker ifNotNil: #terminate.
transport ifNotNil: #retire'.
'GT Codex host installed'
