"Each client owns one admission queue. The caller that submitted an invocation
 waits for its own admission or for delivery of its answer from a nested turn."
| scheduler |
scheduler := (Object << #LMInvocationQueue
 slots: #(client lock waiting active child cancelling managed legacyBarrier legacyEntries paused);
 package: 'Loom-Codex') install.
Smalltalk globals at: #LoomInvocationQueues ifAbsentPut: [ IdentityDictionary new ].
Smalltalk globals at: #LoomInvocationQueuesLock ifAbsentPut: [ Mutex new ].
LMInvocation compile: 'queueId ^ queueId ifNil: [ queueId := UUID new asString ]'.
LMInvocation compile: 'queue ^ queue'.
LMInvocation compile: 'queueKind ^ queueKind'.
LMInvocation compile: 'requiredThreadId ^ requiredThreadId'.
LMInvocation compile: 'originatingRun ^ originatingRun'.
LMInvocation compile: 'nestedReceipt ^ nestedReceipt'.
LMInvocation compile: 'nestedReceipt: receipt nestedReceipt := receipt'.
LMInvocation compile: 'queueDescriptor ^ queueDescriptor copy'.
LMInvocation compile: 'isPrioritized ^ prioritized == true'.
LMInvocation compile: 'prioritize ^ queue notNil and: [ queue prioritize: self ]'.
LMInvocation compile: 'cancel ^ queue notNil and: [ queue cancel: self ]'.
LMInvocation compile: 'isCancellationRequested ^ admissionState == #cancelled'.
LMInvocation compile: 'checkCancellation
 self isCancellationRequested ifTrue: [ LMInvocationCancelled signalFor: self ]'.
LMInvocation compile: 'shouldStopTransport
 ^ self isCancellationRequested and: [ queue canStopTransportFor: self ]'.
LMInvocation compile: 'markCancelled
 admissionState := #cancelled. admissionGate signal'.
LMInvocation compile: 'canCancel
 ^ #(waiting running) includes: admissionState'.
LMInvocation compile: 'notifyAdmission
 LMInvocationAdmission value ifNotNil: [ :observe | observe value: self ]'.
LMInvocation compile: 'onSubrequestCancellation: aBlock cancelSubrequest := aBlock'.
LMInvocation compile: 'withdrawSubrequest
 cancelSubrequest ifNotNil: [ cancelSubrequest value ]'.
LMInvocation compile: 'markPrioritized prioritized := true'.
LMInvocation compile: 'allowPriorityOnCurrentThread requiredThreadId := nil'.
LMInvocation compile: 'canNestOnThread: thread
 ^ (#(object ask) includes: queueKind) and: [ requiredThreadId isNil or: [ requiredThreadId = thread ] ]'.
LMInvocation compile: 'prepareIn: aQueue kind: kind thread: expected
 queue := aQueue. queueKind := kind. requiredThreadId := expected.
 originatingRun := LMBusinessProcess value.
 queueDescriptor := LMCallQueueView descriptorFor: message caller: caller id: self queueId.
 admissionGate := Semaphore new. admissionState := #waiting'.
LMInvocation compile: 'legacyIn: aQueue descriptor: descriptor
 queue := aQueue. queueKind := #legacy. queueId := descriptor at: ''id''. queueDescriptor := descriptor'.
LMInvocation compile: 'admit
 admissionState := #running. admissionGate signal'.
LMInvocation compile: 'waitForAdmission
 admissionGate wait. ^ admissionState = #running'.
LMInvocation compile: 'performScheduled: operation
 | value |
 self checkCancellation.
 self publishChatState.
 value := operation on: Error do: [ :error |
  queue synchronize: [
   self checkCancellation.
   ((error isKindOf: LMInvocationCancelled) and: [ error queueId = self queueId ])
    ifTrue: [ self markCancelled ]
    ifFalse: [ nestedFailure := error messageText. admissionState := #failed ] ].
  error pass ].
 ^ queue synchronize: [ self checkCancellation. admissionState := #completed. nestedResult := value ]'.
LMInvocation compile: 'abandonIfUnfinished
 (#(waiting running) includes: admissionState) ifTrue: [
  nestedFailure := ''Model call cancelled''. admissionState := #failed ]'.
LMInvocation compile: 'deliverNested: value failure: reason
 nestedResult := value. nestedFailure := reason. admissionState := #delivered. admissionGate signal'.
LMInvocation compile: 'nestedAnswer
 nestedReceipt ifNotNil: [ queue client publishPriorityReceipt: nestedReceipt ].
 ^ self result'.
scheduler class compile: 'forClient: aClient
 ^ LoomInvocationQueuesLock critical: [
  LoomInvocationQueues at: aClient ifAbsentPut: [ self new initializeFor: aClient ] ]'.
scheduler class compile: 'existingForClientKey: key
 ^ LoomInvocationQueuesLock critical: [
  LoomInvocationQueues values detect: [ :entry | entry client clientKey = key ] ifNone: [ nil ] ]'.
scheduler class compile: 'restoreCancelledFor: host
 "A restored checkpoint may still contain a sender that was cancelled after that checkpoint."
 (LoomInvocationQueuesLock critical: [ LoomInvocationQueues values asArray ]) do: [ :queue |
  queue restorePauseFrom: host registry.
  queue invocations do: [ :invocation |
   (host registry cancelledInvocation: invocation queueId request: nil client: queue client clientKey)
    ifTrue: [ invocation cancel ] ].
  queue synchronize: [ queue advance ] ]'.
scheduler compile: 'initializeFor: aClient
 client := aClient. lock := Mutex new. waiting := OrderedCollection new. managed := OrderedCollection new.
 Smalltalk globals at: #LoomNativeCodexHost ifPresent: [ :host |
  paused := host registry sessionPausedFor: client clientKey ].
 client hasLegacyTransportWork ifTrue: [
  legacyEntries := Dictionary new.
  legacyBarrier := [ | abandoned |
   client withModelTransport: [ lock critical: [
    abandoned := self endChild. legacyBarrier := nil. legacyEntries := nil. self advance ] ].
   self cancelDetached: abandoned ] newProcess.
  legacyBarrier resume ]'.
scheduler compile: 'client ^ client'.
scheduler compile: 'synchronize: operation ^ lock critical: operation'.
scheduler compile: 'isPaused ^ lock critical: [ paused == true ]'.
scheduler compile: 'paused: flag
 | host |
 (flag == true or: [ flag == false ]) ifFalse: [ self error: ''Expected a Boolean session state'' ].
 host := Smalltalk globals at: #LoomNativeCodexHost.
 lock critical: [
  (paused == true) = flag ifFalse: [
   host registry sessionPaused: flag for: client clientKey.
   paused := flag.
   flag ifTrue: [ host pauseTurnFor: client clientKey ] ifFalse: [ self advance ] ] ].
 ^ flag'.
scheduler compile: 'restorePauseFrom: registry
 lock critical: [ paused := registry sessionPausedFor: client clientKey ]'.
scheduler compile: 'activeInvocation ^ lock critical: [ active ]'.
scheduler compile: 'canStopTransportFor: invocation
 ^ lock critical: [ active ~~ invocation or: [ child isNil ] ]'.
scheduler compile: 'invocations
 ^ lock critical: [ | entries |
  entries := self entries.
  entries fourth, (entries first ifNil: [ #() ] ifNotNil: [ :top | { top } ]), entries third ]'.
scheduler compile: 'invocationAt: queueId
 ^ self invocations detect: [ :each | each queueId = queueId ] ifNone: [ nil ]'.
scheduler compile: 'orderedWaiting
 ^ (waiting select: #isPrioritized), (waiting reject: #isPrioritized)'.
scheduler compile: 'advance
 paused == true ifTrue: [ ^ self ].
 (active isNil and: [ legacyBarrier isNil and: [ waiting isNotEmpty ] ]) ifTrue: [
  active := waiting remove: (waiting detect: #isPrioritized ifNone: [ waiting first ]).
  active admit ]'.
scheduler compile: 'endChild
 | abandoned |
 managed removeAll.
 abandoned := child. child := nil.
 abandoned ifNotNil: [
  cancelling := true. abandoned deliverNested: nil failure: ''Owning model call ended'' ].
 ^ abandoned'.
scheduler compile: 'cancelDetached: invocation
 invocation ifNotNil: [
  [ client cancelPriorityDispatch: invocation ] ensure: [
   lock critical: [ cancelling := false ]. self notifyNextPriority ] ]'.
scheduler compile: 'submit: invocation during: operation
 client ownsModelTransport ifTrue: [ | previous abandoned |
  previous := lock critical: [ | outer | outer := active. active := invocation. outer ].
  ^ [ invocation notifyAdmission. invocation performScheduled: operation ] ensure: [
   lock critical: [ abandoned := self endChild. active := previous. invocation abandonIfUnfinished ].
   self cancelDetached: abandoned ] ].
 ^ [
  lock critical: [ waiting add: invocation. self advance ].
  invocation notifyAdmission.
  invocation waitForAdmission
   ifTrue: [ invocation performScheduled: [ client withModelTransport: operation ] ]
   ifFalse: [ invocation nestedAnswer ]
 ] ensure: [ | abandoned |
  lock critical: [
   waiting remove: invocation ifAbsent: [].
   invocation abandonIfUnfinished.
   active == invocation ifTrue: [ abandoned := self endChild. active := nil. self advance ].
   child == invocation ifTrue: [ child := nil. cancelling := true. abandoned := invocation ] ].
  self cancelDetached: abandoned ]'.
scheduler compile: 'cancel: invocation
 | action request |
 action := lock critical: [
  invocation isCancellationRequested ifTrue: [ ^ true ].
  invocation canCancel ifFalse: [ ^ false ].
  (waiting includes: invocation)
   ifTrue: [ waiting remove: invocation. invocation markCancelled. #waiting ]
   ifFalse: [ request := client activeRequestId. (managed includes: invocation)
    ifTrue: [ invocation markCancelled. #managed ]
    ifFalse: [ child == invocation
     ifTrue: [ child := nil. cancelling := true. invocation markCancelled. #child ]
     ifFalse: [
      (active == invocation and: [ #(object ask) includes: invocation queueKind ]) ifFalse: [ ^ false ].
      invocation markCancelled. child ifNil: [ #transport ] ifNotNil: [ #afterChild ] ] ] ] ].
 (#(managed child) includes: action) ifTrue: [
  [ client recordQueueCancellation: invocation ] ensure: [
   action = #managed ifTrue: [ invocation withdrawSubrequest ] ifFalse: [
    self cancelDetached: invocation. self continueAfterChild ].
   invocation subrequestId ifNotNil: [ client notifyCancellationOf: invocation request: request ] ] ].
 action = #afterChild ifTrue: [ client recordQueueCancellation: invocation ].
 (#(transport waiting) includes: action) ifTrue: [ client cancelTransportFor: invocation ].
 action = #waiting ifTrue: [ self notifyNextPriority ].
 ^ true'.
scheduler compile: 'prioritize: invocation
 ^ self prioritize: invocation allowingDifferentThread: false'.
scheduler compile: 'prioritize: invocation allowingDifferentThread: allowed
 lock critical: [
  (waiting includes: invocation) ifFalse: [ ^ false ].
  allowed ifTrue: [ invocation allowPriorityOnCurrentThread ].
  invocation isPrioritized ifTrue: [ ^ true ].
  invocation markPrioritized ].
 client notifyPriorityFor: invocation.
 ^ true'.
scheduler compile: 'mayNestDuring: request
 paused == true ifTrue: [ ^ false ].
 ^ request notNil and: [ request = client activeRequestId and: [
  active isNil or: [ active isCancellationRequested not and: [ active queueKind ~= #control ] ] ] ]'.
scheduler compile: 'notifyNextPriority
 (self nextNestablePriorityForRequest: client activeRequestId) ifNotNil: [ :invocation |
  client notifyPriorityFor: invocation ]'.
scheduler compile: 'nextNestablePriorityForRequest: request
 ^ self nextNestablePriorityForRequest: request onThread: (client priorityThreadForRequest: request)'.
scheduler compile: 'nextNestablePriorityForRequest: request onThread: thread
 ^ lock critical: [ | next |
  (thread isNil or: [ (child notNil or: [ cancelling == true ]) or: [
   managed isNotEmpty or: [ (self mayNestDuring: request) not ] ] ]) ifTrue: [ ^ nil ].
  next := waiting detect: #isPrioritized ifNone: [ ^ nil ].
  (next canNestOnThread: thread) ifTrue: [ next ] ifFalse: [ nil ] ]'.
scheduler compile: 'claimPriorityForRequest: request
 ^ self claimPriorityForRequest: request onThread: (client priorityThreadForRequest: request)'.
scheduler compile: 'claimPriorityForRequest: request onThread: thread
 ^ lock critical: [
  (self nextNestablePriorityForRequest: request onThread: thread) ifNotNil: [ :next |
   waiting remove: next. child := next ] ]'.
scheduler compile: 'isClaimed: invocation ^ lock critical: [ child == invocation ]'.
scheduler compile: 'duringSubrequest: invocation forRequest: request do: operation
 | observed |
 invocation prepareIn: self kind: #subrequest thread: nil.
 observed := lock critical: [
  (request notNil and: [ request = client activeRequestId ])
   ifTrue: [ managed add: invocation. true ] ifFalse: [ false ] ].
 ^ [ observed ifTrue: [ invocation notifyAdmission ]. invocation performScheduled: operation ] ensure: [
  invocation onSubrequestCancellation: nil. invocation abandonIfUnfinished. observed ifTrue: [
  lock critical: [ managed remove: invocation ifAbsent: [] ]. self notifyNextPriority ] ]'.
scheduler compile: 'finishPriority: invocation result: value
 ^ self settle: invocation value: value failure: nil'.
scheduler compile: 'failPriority: invocation reason: text
 ^ self settle: invocation value: nil failure: text'.
scheduler compile: 'settle: invocation value: value failure: reason
 lock critical: [
  child == invocation ifFalse: [ ^ false ].
  child := nil. invocation deliverNested: value failure: reason ].
 self continueAfterChild.
 ^ true'.
scheduler compile: 'continueAfterChild
 | parent |
 parent := self activeInvocation.
 (parent notNil and: [ parent shouldStopTransport ])
  ifTrue: [ client cancelTransportFor: parent ] ifFalse: [ self notifyNextPriority ]'.
scheduler compile: 'legacyEntry: pair
 | descriptor id |
 pair ifNil: [ ^ nil ].
 descriptor := pair second.
 id := descriptor ifNil: [ pair third ifNil: [ ''process-'', pair first identityHash asString ] ]
   ifNotNil: [ descriptor at: ''id'' ].
 ^ legacyEntries at: id ifAbsentPut: [ | invocation |
  invocation := client legacyInvocationFor: pair first request: pair third.
  descriptor ifNil: [ descriptor := LMCallQueueView descriptorFor: invocation message caller: invocation caller id: id ].
  invocation legacyIn: self descriptor: descriptor; yourself ]'.
scheduler compile: 'entries
 | legacy root backlog stack |
 root := active. backlog := self orderedWaiting.
 legacyBarrier ifNotNil: [
  legacy := client legacyEntriesExcept: legacyBarrier.
  root ifNil: [ root := self legacyEntry: legacy first ].
  backlog := (legacy second collect: [ :pair | self legacyEntry: pair ]), backlog ].
 stack := OrderedCollection new.
 root ifNotNil: [ stack add: root ]. child ifNotNil: [ stack add: child ]. stack addAll: managed.
 ^ {stack ifEmpty: [ nil ] ifNotEmpty: [ stack last ]. stack size > 1 ifTrue: [ stack nextToLast ].
  backlog asArray. stack allButLast: (stack size min: 1)}'.
scheduler compile: 'current ^ lock critical: [ self entries first ]'.
scheduler compile: 'suspended ^ lock critical: [ self entries second ]'.
scheduler compile: 'suspendedInvocations ^ lock critical: [ self entries fourth asArray ]'.
scheduler compile: 'waiting ^ lock critical: [ self entries third ]'.
scheduler compile: 'conversationMessageIdsFor: conversation
 ^ lock critical: [ | ids entries |
  entries := self entries.
  ids := OrderedCollection new.
  (entries fourth, (entries first ifNil: [ #() ] ifNotNil: [ :top | {top} ])) do: [ :call | | id |
   id := conversation messageIdForInvocation: call.
   (id isNil and: [ call message selector = #closeBrowserUsedFor: ]) ifTrue: [
    id := call queueDescriptor at: ''messageId'' ifAbsent: [ nil ] ].
   (id notNil and: [ (ids includes: id) not ]) ifTrue: [ ids add: id ] ].
  { ids ifEmpty: [ nil ] ifNotEmpty: [ ids last ]. ids size > 1 ifTrue: [ ids nextToLast ] } ]'.
LMInvocation compile: 'publishChatState
 (queueDescriptor notNil and: [ queueDescriptor includesKey: ''messageId'' ]) ifTrue: [
  Smalltalk globals at: #LMChatEntries ifPresent: [:entries |
   (entries forClient: queue client) ifNotNil: #publishWebConversationState] ]'.
scheduler compile: 'snapshot
 | request thread |
 request := client activeRequestId. thread := client priorityThreadForRequest: request.
 ^ lock critical: [ | entries nestable current |
  entries := self entries. nestable := thread notNil and: [ self mayNestDuring: request ].
  current := entries first ifNotNil: #queueDescriptor.
  (child notNil and: [ child == entries first ]) ifTrue: [ current at: ''kind'' put: ''priority'' ].
  Dictionary new
   at: ''current'' put: current;
   at: ''suspended'' put: (entries second ifNotNil: #queueDescriptor);
   at: ''waiting'' put: (entries third collect: [ :item | | row |
    row := item queueDescriptor.
    item isPrioritized ifTrue: [
     row at: ''prioritized'' put: true.
     nestable := nestable and: [ item canNestOnThread: thread ].
     nestable ifTrue: [ row at: ''kind'' put: ''priority'' ] ].
    row ]); yourself ]'.
LMCodexClient compile: 'callQueue ^ LMInvocationQueue forClient: self'.
LMCodexClient compile: 'isPaused ^ self callQueue isPaused'.
LMCodexClient compile: 'paused: flag ^ self callQueue paused: flag'.
LMCodexClient compile: 'recordQueueCancellation: invocation
 (Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ]) ifNotNil: [ :host |
  host registry recordCancellationOf: invocation queueId request: nil client: clientKey ]'.
LMCodexClient compile: 'callQueueSnapshot ^ self callQueue snapshot'.
LMCodexClient compile: 'priorityThreadForRequest: request
 | host |
 request ifNil: [ ^ nil ].
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ ^ nil ].
 (host notNil and: [ host respondsTo: #priorityThreadForRequest:client: ]) ifFalse: [ ^ nil ].
 ^ host priorityThreadForRequest: request client: clientKey'.
LMCodexClient compile: 'withModelTransport: operation ^ mutex critical: operation'.
LMCodexClient compile: 'ownsModelTransport ^ (mutex instVarNamed: #owner) == Processor activeProcess'.
LMCodexClient compile: 'hasLegacyTransportWork
 ^ [ (mutex instVarNamed: #owner) notNil or: [
  (mutex instVarNamed: #semaphore) isEmpty not or: [ ((mutex instVarNamed: #semaphore) instVarNamed: #excessSignals) = 0 ] ] ] valueUnpreemptively'.
LMCodexClient compile: 'scheduleMessage: message caller: caller kind: kind during: operation
 ^ self schedule: (LMInvocation new message: message caller: caller; yourself)
  kind: kind requiredThread: nil during: operation'.
LMCodexClient compile: 'serializeMessage: message caller: caller during: operation
 "A restored sender can reach its old enqueue instruction after the new scheduler was installed."
 | sender original expected kind |
 sender := thisContext sender.
 (sender selector = #submitModelMessage:caller:requiredThread: and: [
  sender method tempNames includes: ''original'' ]) ifTrue: [
  original := sender tempNamed: ''original''. expected := sender arguments third ].
 original ifNil: [ original := LMInvocation new message: message caller: caller; yourself ].
 kind := message selector = #ask: ifTrue: [ #ask ] ifFalse: [
  (#(configure: newConversation) includes: message selector) ifTrue: [ #control ] ifFalse: [ #object ] ].
 ^ self schedule: original kind: kind requiredThread: expected during: operation'.
LMCodexClient compile: 'schedule: invocation kind: kind requiredThread: expected during: operation
 | queue thread |
 queue := self callQueue.
 thread := (expected isNil and: [ self ownsModelTransport ]) ifTrue: [ requiredThreadId ] ifFalse: [ expected ].
 invocation prepareIn: queue kind: kind thread: thread.
 ^ queue submit: invocation during: operation'.
'Invocation scheduling installed'
