"Exercise the real queue and business-run protocol with the model transport held at a semaphore."
| mock client queue scope newCall parent child parentGate parentEntered parentReply childReply
  request followUp observed late deadline verify waitUntil startParent startChild |
verify := [ :condition :message | condition ifFalse: [ self error: message ] ].
waitUntil := [ :condition |
 deadline := DateAndTime now + 5 seconds.
 [ condition value ] whileFalse: [
  (DateAndTime now > deadline) ifTrue: [ self error: 'Timed out waiting for cancellation fixture' ].
  (Delay forMilliseconds: 2) wait ] ].
mock := (LMCodexClient << #LMCancellationTestClient slots: #(interrupts); package: 'Loom-Tests') install.
mock compile: 'cancelTransportFor: call (interrupts ifNil: [ interrupts := OrderedCollection new ]) add: call'.
mock compile: 'interrupts ^ interrupts ifNil: [ #() ]'.
mock compile: 'notifyPriorityFor: call'.
mock compile: 'notifyCancellationOf: call request: requestId'.
mock compile: 'recordQueueCancellation: call'.
mock compile: 'priorityThreadForRequest: id ^ ''fixture-thread'''.
client := mock new.
client instVarNamed: #activeRequestId put: 'request'.
queue := client callQueue.
scope := LMBusinessScope new client: client clientKey call: 'request' parent: nil events: [ :id :event | ]; yourself.
scope threadId: 'fixture-thread'.
newCall := [ :text |
 (LMInvocation new message: (Message selector: #ask: arguments: { text }) caller: thisContext; yourself)
  prepareIn: queue kind: #ask thread: nil; yourself ].
startParent := [
 parent := newCall value: 'parent'. parentGate := Semaphore new. parentEntered := Semaphore new.
 parentReply := SharedQueue new.
 [ parentReply nextPut: ([ queue submit: parent during: [ parentEntered signal. parentGate wait. 'parent result' ] ]
    on: LMInvocationCancelled do: [ :error | error queueId ]) ] fork.
 parentEntered wait ].
startChild := [
 child := newCall value: 'child'. childReply := SharedQueue new.
 [ childReply nextPut: ([ queue submit: child during: [ self error: 'Entered separate child turn' ] ]
    on: LMInvocationCancelled do: [ :error | error queueId ]) ] fork.
 waitUntil value: [ queue waiting includes: child ].
 verify value: child prioritize value: 'Can promote queued child'.
 verify value: (queue claimPriorityForRequest: 'request' onThread: 'fixture-thread') == child value: 'Can claim queued child'.
 scope evaluate: [ :run | client deliverPriority: child on: queue during: run ] ].

startParent value. request := startChild value.
verify value: (child cancel and: [ child cancel ]) value: 'Duplicate cancellation of claimed invocation is safe'.
verify value: childReply next = child queueId value: 'Independent caller catches cancellation for its child'.
late := scope evaluate: [ :run | run answer: (request at: 'requestId') with: 'stale answer' ].
verify value: (late at: 'kind') = 'failed' value: 'Late reply cannot settle cancelled independent child'.
verify value: (queue current == parent and: [ client interrupts isEmpty ]) value: 'Cancelling child leaves parent turn alone'.
parentGate signal.
verify value: parentReply next = 'parent result' value: 'Original caller receives normal parent result'.
verify value: parent cancel not value: 'Completed invocation cannot be cancelled'.

startParent value. request := startChild value.
verify value: (parent cancel and: [ parent shouldStopTransport not and: [ client interrupts isEmpty ] ])
 value: 'Parent waits for unrelated claimed child before interrupting turn'.
late := scope evaluate: [ :run | run answer: (request at: 'requestId') with: 'child result' ].
verify value: (late at: 'kind') = 'completed' value: 'Independent child can finish under a cancelled parent'.
verify value: childReply next = 'child result' value: 'Child caller receives original result'.
verify value: client interrupts asArray = { parent } value: 'Only finished child releases deferred parent interrupt'.
parentGate signal.
verify value: parentReply next = parent queueId value: 'Suspended parent receives a typed cancellation'.

startParent value.
child := newCall value: 'cancelled after checkpoint'. childReply := SharedQueue new.
[ childReply nextPut: ([ queue submit: child during: [ self error: 'Restored cancelled call ran' ] ]
  on: LMInvocationCancelled do: [ :error | error queueId ]) ] fork.
waitUntil value: [ queue waiting includes: child ].
LoomNativeCodexHost registry recordCancellationOf: child queueId request: nil client: client clientKey.
LMInvocationQueue restoreCancelledFor: LoomNativeCodexHost.
verify value: childReply next = child queueId value: 'Durable cancellation wakes a sender restored from an older checkpoint'.
parentGate signal.
verify value: parentReply next = 'parent result' value: 'Unrelated restored caller stays active'.

request := scope evaluate: [ :run |
 [ run ask: (Message selector: #ask: arguments: { 'first' }) caller: thisContext through: run ]
  on: LMInvocationCancelled do: [ :error | observed := error queueId ].
 run ask: (Message selector: #ask: arguments: { 'second' }) caller: thisContext through: run ].
child := queue current.
verify value: ((scope evaluate: [ :run | run pendingRequestId ]) at: 'value') = (request at: 'requestId')
 value: 'Wake can discover the delivered request before withdrawal'.
verify value: child cancel value: 'Managed invocation can be cancelled after a question has been delivered'.
followUp := scope evaluate: [ :run | run answer: (request at: 'requestId') with: 'late' ].
verify value: ((followUp at: 'kind') = 'subrequest' and: [ (followUp at: 'requestId') ~= (request at: 'requestId') ])
 value: 'Continued caller can ask a new question without a stale answer consuming it'.
verify value: ((scope evaluate: [ :run | run pendingRequestId ]) at: 'value') = (followUp at: 'requestId')
 value: 'Wake discovers the replacement request after withdrawal'.
verify value: observed = child queueId value: 'Managed caller caught the typed cancellation at the call site'.
late := scope evaluate: [ :run | run answer: (followUp at: 'requestId') with: 'new answer' ].
verify value: (late at: 'value') = 'new answer' value: 'New question answer reaches its caller'.
verify value: ((scope evaluate: [ :run | run pendingRequestId ]) at: 'value') isNil
 value: 'No pending request remains after the replacement is answered'.
verify value: queue invocations isEmpty value: 'No invocation is left stranded'.
parent := newCall value: 'failing operation'.
late := [ queue submit: parent during: [ self error: 'ordinary failure' ] ] on: Error do: [ :error | error ].
verify value: (late class == Error and: [ late messageText = 'ordinary failure' and: [ parent cancel not ] ])
 value: 'Ordinary errors stay distinguishable from intentional cancellation'.
scope close.
true
