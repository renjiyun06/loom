Smalltalk compiler evaluate: (ExperimentRoot / 'src' / 'runtime' / 'call-presentation.st') contents.
Smalltalk globals at: #LoomCallQueueRows ifAbsentPut: [ Dictionary new ].
Smalltalk globals at: #LoomCallQueueLock ifAbsentPut: [ Mutex new ].
LMCodexClient compile: 'legacyInvocationFor: process request: requestId
 "A parked pre-upgrade object sender already owns its original LMInvocation.
 Older text and control calls only had a Message and need a compatibility record."
 | invocation frame selector message candidate |
 requestId ifNotNil: [
  Smalltalk globals at: #LoomPendingInvocations ifPresent: [ :pending |
   invocation := pending at: requestId ifAbsent: [ nil ] ] ].
 invocation ifNotNil: [
  (#(recover:after: continue:after:) includes: invocation message selector) ifTrue: [
   invocation := invocation message arguments first ].
  ^ invocation ].
 frame := process suspendedContext.
 [ frame notNil ] whileTrue: [
  (frame isBlockContext not and: [ frame receiver == self ]) ifTrue: [
  (#(submitModelMessage:caller:requiredThread: doesNotUnderstand:) includes: frame selector) ifTrue: [
   (frame method tempNames includes: ''original'') ifTrue: [
    candidate := frame tempNamed: ''original''.
    (candidate isKindOf: LMInvocation) ifTrue: [ ^ candidate ] ] ].
  frame selector = #serializeMessage:caller:during: ifTrue: [
   message := frame arguments first.
   invocation := LMInvocation new message: message caller: frame arguments second; yourself ].
  (#(doesNotUnderstand: ask: configure: newConversation requireThread:during:) includes: frame selector)
   ifTrue: [
    selector := frame selector.
    message := selector = #doesNotUnderstand:
     ifTrue: [ frame arguments first ]
     ifFalse: [ Message selector: selector arguments: frame arguments ].
    ^ invocation ifNil: [ LMInvocation new message: message caller: frame sender; yourself ] ] ].
  frame := frame sender ].
 ^ invocation ifNil: [ LMInvocation new message: (Message selector: #modelCall) caller: nil; yourself ]'.
LMCodexClient compile: 'legacyEntriesExcept: barrier
 | semaphore owner current waiters requestId |
 semaphore := mutex instVarNamed: #semaphore.
 waiters := OrderedCollection new.
 "The VM can hand the lock to a waiter without taking the metadata lock. Copy
  only its owner and FIFO links without preemption. Resolve legacy frames later."
 LoomCallQueueLock critical: [
  [ owner := mutex instVarNamed: #owner.
    requestId := activeRequestId.
    (owner notNil and: [ owner ~~ barrier ]) ifTrue: [
     current := {owner. LoomCallQueueRows at: {self. owner} ifAbsent: [ nil ]. requestId} ].
    semaphore linksDo: [ :process |
     process ~~ barrier ifTrue: [
      waiters add: { process. LoomCallQueueRows at: {self. process} ifAbsent: [ nil ]. nil } ] ]
  ] valueUnpreemptively ].
 ^ {current. waiters asArray}'.
'Loom call queue inspection installed'
