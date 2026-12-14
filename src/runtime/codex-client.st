"Codex transport shared by text and live-object calls."
| clientClass client existing |
existing := Smalltalk globals at: #LoomCodex ifAbsent: [ nil ].
clientClass := (Object << #LMCodexClient
 slots: { #threadId. #lastResponse. #timeoutSeconds. #mutex. #clientKey. #activeRequestId. #requiredThreadId };
 package: 'Loom-Codex') install.
clientClass compile: 'initialize
 super initialize. timeoutSeconds := nil. mutex := Mutex new. clientKey := UUID new asString'.
clientClass compile: 'clientKey ^ clientKey'.
clientClass compile: 'clientKey: key clientKey := key'.
clientClass compile: 'synchronizeThreadId: value threadId := value'.
clientClass compile: 'threadId ^ threadId'.
clientClass compile: 'lastResponse ^ lastResponse'.
clientClass compile: 'timeoutSeconds: seconds
 "Compatibility entry point. Model turns have no duration limit."
 seconds ifNotNil: [ self error: ''Model turns have no duration limit'' ].
 timeoutSeconds := nil'.
clientClass compile: 'withRequiredThread: expected during: operation
 | previous |
 previous := requiredThreadId.
 requiredThreadId := expected.
 ^ operation ensure: [ requiredThreadId := previous ]'.
Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'call-queue.st') contents.
Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'object-invocation.st') contents.
clientClass compile: 'newConversation
 self assertIndependentProcess.
 ^ self scheduleMessage: (Message selector: #newConversation arguments: #()) caller: thisContext sender kind: #control during: [
  [ self performRequest: '''' action: ''newConversation'' ] ensure: [ activeRequestId := nil ] ]'.
clientClass compile: 'configure: settings
 self assertIndependentProcess.
 ^ self scheduleMessage: (Message selector: #configure: arguments: { settings }) caller: thisContext sender kind: #control during: [ | previous |
  previous := lastResponse.
  [ self performRequest: (STONJSON toString: settings) action: ''configure'' ]
   ensure: [ lastResponse := previous. activeRequestId := nil ] ]'.
clientClass compile: 'ask: prompt
 "Read the question in loomMessage arguments first and use loomReturn to return a String."
 | message original |
 message := Message selector: #ask: arguments: { prompt }.
 LMBusinessProcess value ifNotNil: [ :run |
  (run ancestorFor: self clientKey) ifNotNil: [ :destination |
   ^ run ask: message caller: thisContext sender through: destination ] ].
 self assertIndependentProcess.
 (prompt isString and: [ prompt isNotEmpty ]) ifFalse: [ self error: ''Prompt must be a nonempty string'' ].
 original := LMInvocation new message: message caller: thisContext sender; yourself.
 ^ self schedule: original kind: #ask requiredThread: nil during: [ self runModelInvocation: original ]'.
clientClass compile: 'requireThread: expected during: operation
 LMBusinessProcess value ifNotNil: [ :run |
  (run ancestorFor: self clientKey) ifNotNil: [ :destination |
   ^ destination requireThread: expected during: operation ] ].
 self assertIndependentProcess.
 ^ self schedule: (LMInvocation new
  message: (Message selector: #requireThread:during: arguments: {expected. operation}) caller: thisContext sender; yourself)
  kind: #control requiredThread: expected during: [ self withRequiredThread: expected during: operation ]'.
clientClass compile: 'performRequest: prompt action: action
 "A restored ask: frame can enter here with the queued live invocation."
 (action = ''ask'' and: [ self ownsModelTransport ]) ifTrue: [ self callQueue activeInvocation ifNotNil: [ :original |
  (original message selector = #ask: and: [ original message arguments first == prompt ]) ifTrue: [
   (prompt isString and: [ prompt isNotEmpty ]) ifFalse: [ self error: ''Prompt must be a nonempty string'' ].
   ^ self runModelInvocation: original ] ] ].
 ^ self performRequest: prompt action: action invocation: nil'.
clientClass compile: 'performRequest: prompt action: action invocation: invocation
 | receipt |
 receipt := self requestReceipt: prompt action: action invocation: invocation.
 (receipt at: ''ok'') ifFalse: [ self error: (receipt at: ''error'') ].
 ^ receipt at: ''text'''.
clientClass compile: 'requestReceipt: prompt action: action invocation: invocation
 | id request outgoing responseFile ready scheduled host |
 self assertIndependentProcess.
 ready := LoomIPC / ''runtime-status.json''.
 ready exists ifFalse: [ self error: ''Loom runtime is not running'' ].
 ready := STONJSON fromString: ready contents.
 (ready at: ''status'') = ''ready''
  ifFalse: [ self error: ''Loom runtime is not ready'' ].
 (invocation notNil and: [ (ready at: ''objectInvocation'' ifAbsent: [ false ]) not ])
  ifTrue: [ self error: ''The running instance does not support Loom object invocation'' ].
 (action = ''ask'' and: [ (prompt isString and: [ prompt isNotEmpty ]) not ])
  ifTrue: [ self error: ''Prompt must be a nonempty string'' ].
 (clientKey isString and: [ clientKey isNotEmpty ])
  ifFalse: [ self error: ''Conversation client key is missing'' ].
 id := UUID new asString.
 activeRequestId := id.
 scheduled := self callQueue activeInvocation.
 scheduled ifNotNil: [ scheduled shouldStopTransport ifTrue: [ LMInvocationCancelled signalFor: scheduled ] ].
 request := Dictionary new
  at: ''id'' put: id;
  at: ''prompt'' put: prompt;
  at: ''clientKey'' put: clientKey;
  at: ''action'' put: action;
  at: ''threadId'' put: threadId;
  yourself.
 scheduled ifNotNil: [ request at: ''queueId'' put: scheduled queueId ].
 LMBusinessProcess value ifNotNil: [ :run | request at: ''parentExecutionId'' put: run id ].
 requiredThreadId ifNotNil: [ request at: ''requiredThreadId'' put: requiredThreadId ].
 invocation ifNotNil: [
  invocation attachTo: id.
  invocation originalRequestId ifNotNil: [ :original | request at: ''originalRequestId'' put: original ].
  invocation replacesRequestId ifNotNil: [ :previous |
   request at: ''replacesRequestId'' put: previous.
   request removeKey: ''requiredThreadId'' ifAbsent: [ ] ].
  request at: ''objectInvocation'' put: true.
  invocation queueDescriptor ifNotNil: [ :description | request at: ''activityDescription'' put: description ] ].
 invocation ifNil: [ LMExecution checkpoint ] ifNotNil: [ invocation persistBeforeSending: request ].
 scheduled ifNotNil: [
  host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
  (scheduled shouldStopTransport or: [ host notNil and: [
   host registry cancelledInvocation: scheduled queueId request: id client: clientKey ] ])
   ifTrue: [ LMInvocationCancelled signalFor: scheduled ] ].
 (LoomIPC / ''codex-requests'' / (id , ''.json'')) exists ifFalse: [
  outgoing := LoomIPC / ''codex-requests'' / (id , ''.tmp'').
  outgoing writeStreamDo: [ :s | s nextPutAll: (STONJSON toString: request) ].
  outgoing renameTo: id , ''.json''.
  action = ''ask'' ifTrue: [
   (Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ]) ifNotNil: [ :host |
    [ host registry queueWebOverview: request ] on: Error do: [ :error | nil ] ] ] ].
 responseFile := LoomIPC / ''codex-responses'' / (id , ''.json'').
 [ responseFile exists ] whileFalse: [
  scheduled ifNotNil: [ scheduled shouldStopTransport ifTrue: [ LMInvocationCancelled signalFor: scheduled ] ].
  (Delay forMilliseconds: 30) wait ].
 lastResponse := STONJSON fromString: responseFile contents.
 (lastResponse includesKey: ''threadId'') ifTrue: [ threadId := lastResponse at: ''threadId'' ].
 (scheduled notNil and: [ scheduled shouldStopTransport or: [
  (lastResponse at: ''turnStatus'' ifAbsent: [ nil ]) = ''cancelled'' ] ])
   ifTrue: [ LMInvocationCancelled signalFor: scheduled ].
 (invocation notNil and: [ invocation replacesRequestId notNil and: [ requiredThreadId notNil ] ])
  ifTrue: [ requiredThreadId := threadId ].
 ^ lastResponse'.
clientClass compile: 'cancelTransportFor: invocation
 | id host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ ^ self ].
 host ifNil: [ ^ self ].
 id := activeRequestId.
 self callQueue activeInvocation == invocation ifFalse: [ id := nil ].
 host cancelInvocation: invocation queueId request: id client: clientKey'.
clientClass compile: 'notifyCancellationOf: invocation request: id
 | host |
 id ifNil: [ ^ self ].
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
 host ifNotNil: [
  [ [ host notifyCancellationOf: invocation request: id client: clientKey ] on: Error do: [ :ignored | nil ] ] fork ]'.
clientClass compile: 'activeRequestId ^ activeRequestId'.
clientClass compile: 'assertIndependentProcess
 | host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
 (Processor activeProcess == LoomMailboxProcess or: [ host notNil and: [ host isToolProcess ] ]) ifTrue: [
  self error: ''Call LoomCodex from an independent GT Process, not from the runtime tool callback'' ]'.
Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'priority-dispatch.st') contents.
client := existing ifNil: [ clientClass new ].
client timeoutSeconds: nil.
Smalltalk globals at: #LoomCodex put: client.
Dictionary new at: 'installed' put: clientClass name; yourself
