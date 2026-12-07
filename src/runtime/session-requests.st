"Asynchronous requests between named sessions use an independent sender and the ordinary invocation queues."
| service invocation |
(Error << #LMSessionRequestDispatchConflict slots: #(); package: 'Loom-Application') install.
invocation := (LMInvocation << #LMSessionRequestInvocation slots: #(store claim previousCallId); package: 'Loom-Application') install.
invocation compile: 'store: aStore claim: aRow
 store := aStore. claim := aRow'.
invocation compile: 'previousCallId: id previousCallId := id'.
invocation compile: 'newRecoveryAttemptAfter: receipt
 ^ (super newRecoveryAttemptAfter: receipt) store: store claim: claim; previousCallId: (receipt at: ''id''); yourself'.
invocation compile: 'recordDispatch: callId
 (store recordCall: callId replacing: previousCallId for: claim) ifFalse: [
  LMSessionRequestDispatchConflict signal: ''This session request attempt already returned or was superseded'' ]'.
invocation compile: 'attachTo: id
 self recordDispatch: id.
 ^ super attachTo: id'.
invocation compile: 'priorityRun: aRun
 aRun ifNotNil: [ self recordDispatch: aRun callId ].
 ^ super priorityRun: aRun'.
invocation compile: 'saveReturn: answer
 ((claim at: ''state'') = ''notifying'' and: [ answer ~~ true ]) ifTrue: [
  self error: ''Acknowledge receipt of the session response with true'' ].
 (store stageReturn: answer for: claim) ifFalse: [ self error: ''This request attempt is no longer current'' ]'.
invocation compile: 'return: answer
 self checkCancellation.
 submitted ifTrue: [ self saveReturn: answer. ^ true ].
 super return: answer.
 [ self saveReturn: answer ] on: Error do: [ :error | self discardUnsavedResult. error pass ].
 ^ true'.
invocation compile: 'deliverNested: answer failure: reason
 "A manually prioritized call returns through its waiting subrequest."
 | failure |
 failure := reason.
 failure ifNil: [ [ self saveReturn: answer ] on: Error do: [ :error | failure := error messageText ] ].
 ^ super deliverNested: answer failure: failure'.

service := (Object << #LMSessionRequests slots: #(store workers mutex epoch); package: 'Loom-Application') install.
service comment: 'Records a request before returning to its originating named session. Its own process calls the target, then delivers the response to the origin. Both calls follow the normal session queue. Request and response data are JSON values.'.
service compile: 'initialize
 super initialize. store := LMSessionRequestStore default.
 workers := Dictionary new. mutex := Mutex new'.
service compile: 'start
 "Keep the ordinary call stacks of workers restored from a checkpoint. Recover only the rows without a surviving worker."
 epoch := OSEnvironment current at: ''LOOM_RUNTIME_EPOCH''.
 store outstanding do: [ :row | self schedule: (row at: ''id'') ].
 ^ self'.
service compile: 'waitForRuntime
 [ epoch = (OSEnvironment current at: ''LOOM_RUNTIME_EPOCH'') and: [
   (Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ]) ifNil: [ false ]
    ifNotNil: [ :host | host isCurrent and: [ host isStopping not ] ] ] ]
  whileFalse: [ (Delay forMilliseconds: 150) wait ]'.
service compile: 'submit: request to: target in: run
 ^ self submit: request to: target id: UUID new asString in: run'.
service compile: 'submit: request to: target id: id in: run
 "The caller can reuse its business ID when retrying the same submission."
 | registry sender recipient row |
 registry := LoomNativeCodexHost registry.
 sender := registry sessionIdFor: run client.
 recipient := LoomSessions normalizedId: target.
 registry validateSession: recipient.
 row := store submit: id from: sender to: recipient request: request originCallId: run callId.
 (#(''delivered'' ''notification_unknown'') includes: (row at: ''state'')) ifFalse: [ self schedule: (row at: ''id'') copy ].
 ^ self publicRecord: row'.
service compile: 'at: id
 ^ (store at: id) ifNotNil: [ :row | self publicRecord: row ]'.
service compile: 'publicRecord: row
 | record |
 record := row copy.
 #(''claim'' ''callId'' ''hasReturn'' ''returned'') do: [ :key | record removeKey: key ].
 ^ record'.
service compile: 'schedule: id
 mutex critical: [ | existing process |
  existing := workers at: id ifAbsent: [ nil ].
  (existing isNil or: [ existing isTerminated ]) ifTrue: [
   process := [
    [ LMBusinessProcess value: nil during: [
       LMInvocationAdmission value: nil during: [
        LMPriorityReplyReceipt value: nil during: [ self processRequest: id ] ] ] ]
     ensure: [ mutex critical: [
      (workers at: id ifAbsent: [ nil ]) == Processor activeProcess ifTrue: [ workers removeKey: id ] ] ] ] newProcess.
   process name: ''Loom session request '', id.
   workers at: id copy put: process.
   process resume ] ]'.
service compile: 'processRequest: id
 "On restore this worker stack may be older than the durable stage. Between calls it is the
 sole worker for this ID and can reconcile any remaining claim without dispatching twice."
 | row state retrySeconds |
 retrySeconds := 1.
 [ self waitForRuntime.
   row := store at: id. state := row at: ''state''.
   (#(''delivered'' ''notification_unknown'') includes: state) ifTrue: [ ^ self ].
   state = ''pending'' ifTrue: [
    (store claimWork: id) ifNotNil: [ :claimed | self performStage: claimed ] ]
   ifFalse: [ state = ''ready'' ifTrue: [
    (store claimNotification: id) ifNotNil: [ :claimed |
     self performStage: claimed.
     ((store at: id) at: ''state'') = ''ready'' ifTrue: [
      (Delay forSeconds: retrySeconds) wait. retrySeconds := (retrySeconds * 2) min: 60 ] ] ]
   ifFalse: [ self recoverOrphan: row ] ] ] repeat'.
service compile: 'recoverOrphan: row
 | state reason |
 state := row at: ''state''.
 (#(''running'' ''notifying'') includes: state) ifFalse: [ ^ self ].
 (row at: ''hasReturn'') ifTrue: [ ^ store completeReturned: row ].
 (row at: ''callId'') ifNil: [
  ^ state = ''running''
   ifTrue: [ store retryWork: row ] ifFalse: [ store retryNotification: row error: nil ] ].
 reason := ''The previous call was interrupted before its return could be confirmed''.
 ^ state = ''running''
  ifTrue: [ store finish: row outcome: ''interrupted'' result: nil error: reason ]
  ifFalse: [ store unknownNotification: row error: reason ]'.
service compile: 'performStage: row
 [ (row at: ''state'') = ''running''
   ifTrue: [ self handleRequest: row ] ifFalse: [ self deliverResponse: row ] ]
  on: Error do: [ :error | ^ self recordFailure: error for: row ].
 ^ store completeReturned: row'.
service compile: 'recordFailure: error for: row
 | current |
 current := store at: (row at: ''id'').
 (current at: ''claim'') = (row at: ''claim'') ifFalse: [ ^ self ].
 (current at: ''hasReturn'') ifTrue: [ ^ store completeReturned: current ].
 (error isKindOf: LMSessionRequestDispatchConflict) ifTrue: [ ^ self recoverOrphan: current ].
 (row at: ''state'') = ''running'' ifTrue: [
  ^ store finish: row outcome: ''failed'' result: nil error: error messageText ].
 ((current at: ''callId'') isNil and: [ (error isKindOf: LMInvocationCancelled) not ]) ifTrue: [
  ^ store retryNotification: row error: error messageText ].
 ^ store unknownNotification: row error: error messageText'.
service compile: 'handleRequest: row
 "handleSessionRequest: receives the original request in a Dictionary. Read id, from, to and request.
 Carry out the request and return its answer as a JSON-compatible object through loomReturn.
 The waiting program will deliver it to the named originating session."
 ^ self send: #handleSessionRequest: to: (row at: ''to'') row: row caller: thisContext'.
service compile: 'deliverResponse: row
 "receiveSessionResponse: is an independent delivery of the original request and its response.
 Read id, from, to, request, outcome, result and error from the Dictionary. Use the original
 business context to decide what to do with the response. When the originating request has chatId and replyTo,
 deliver the expected web follow-up using (LMChatEntries at: chatId) postAssistantMessage: text
 id: (''session-response-'', (row at: ''id'')) projectIds: projectIds inReplyTo: replyTo.
 For an independent web notification use the destination conversation and omit inReplyTo:.
 Reuse this ID on retry. Return true through loomReturn to acknowledge delivery."
 ^ self send: #receiveSessionResponse: to: (row at: ''from'') row: row caller: thisContext'.
service compile: 'send: selector to: sessionId row: row caller: caller
 | client call label sourceId fields |
 self waitForRuntime.
 client := LoomCodex session: sessionId.
 client assertIndependentProcess.
 call := LMSessionRequestInvocation new
  message: (Message selector: selector arguments: { self at: (row at: ''id'') }) caller: caller;
  store: store claim: row; yourself.
 selector = #handleSessionRequest:
  ifTrue: [ label := ''办理会话请求''. sourceId := row at: ''from'' ]
  ifFalse: [ label := ''接收会话应答''. sourceId := row at: ''to'' ].
 fields := Dictionary new at: ''title'' put: label; at: ''source'' put: ''会话交办'';
  at: ''summary'' put: sourceId, '' → '', sessionId;
  at: ''businessType'' put: ''sessionRequest''; at: ''businessId'' put: (row at: ''id''); yourself.
 ^ LMCallDescription value: fields during: [
  client schedule: call kind: #object requiredThread: nil during: [
   self waitForRuntime. client runModelInvocation: call ] ]'.
Smalltalk globals at: #LoomSessionRequests ifAbsentPut: [ service new ].
