"Deliver an admitted object call through an existing turn's business protocol.
 The original caller remains parked on its invocation until this question is settled."
| rejected |
(DynamicVariable << #LMPriorityReplyReceipt slots: #(); package: 'Loom-Codex') install.
rejected := (Object << #LMPriorityRejection slots: #(reason); package: 'Loom-Codex') install.
rejected compile: 'reason ^ reason'.
rejected compile: 'reason: text reason := text'.
LMInvocation compile: 'priorityRun ^ priorityRun'.
LMInvocation compile: 'priorityRun: aRun priorityRun := aRun'.
LMBusinessQuestion compile: 'from: aRun invocation: original
 origin := aRun. invocation := original'.
LMBusinessScope compile: 'cancelPriorityRun: target
 | abandoned |
 abandoned := lock critical: [ | runs current |
  runs := OrderedCollection new. current := execution.
  [ current notNil and: [ current ~~ target ] ] whileTrue: [
   runs add: current. current := current enclosing ].
  current ifNil: [ ^ self ].
  runs add: target. execution := target enclosing. runs ].
 abandoned do: [ :each |
  each cancel. self record: ''cancelled'' run: each question: nil ]'.
LMBusinessRun compile: 'cancelPriorityDispatch
 ^ scope cancelPriorityRun: self'.
LMBusinessRun compile: 'fail: requestId reason: text
 | invocation queue |
 (text isString and: [ text trimBoth isNotEmpty ]) ifFalse: [ self error: ''Expected an error message'' ].
 invocation := self request: requestId.
 queue := LMInvocationQueue existingForClientKey: self client.
 (queue notNil and: [ queue suspended notNil and: [ queue current == invocation ] ])
  ifFalse: [ self error: ''This is not a prioritized independent invocation'' ].
 ^ self stageAnswer: (LMPriorityRejection new reason: text; yourself) for: requestId'.
LMBusinessRun compile: 'takePriority
 | queue |
 queue := LMInvocationQueue existingForClientKey: self client.
 ^ queue ifNotNil: [ queue client takePriority ]'.
LMCodexClient compile: 'notifyPriorityFor: invocation
 | host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
 host ifNotNil: [
  [ [ host notifyPriorityForQueue: self callQueue ] on: Error do: [ :error |
    self traceCr: error messageText ] ] fork ]'.
LMCodexClient compile: 'publishPriorityReceipt: receipt
 LMPriorityReplyReceipt value ifNotNil: [ :slot |
  (receipt at: ''messageId'' ifAbsent: [ nil ]) = slot key ifTrue: [ slot value: receipt ] ]'.
LMCodexClient compile: 'cancelPriorityDispatch: invocation
 invocation priorityRun ifNotNil: #cancelPriorityDispatch'.
LMCodexClient compile: 'takePriority
 | run host queue invocation |
 run := LMBusinessProcess value.
 (run notNil and: [ run client = self clientKey ])
  ifFalse: [ self error: ''只能在接收调用的会话中办理插队。'' ].
 run enclosing ifNotNil: [ self error: ''请先交回当前子请求的结果。'' ].
 Smalltalk globals at: #LoomConversation ifPresent: [ :conversation |
  (conversation respondsTo: #takePriorityDuring:) ifTrue: [
   (conversation takePriorityDuring: run) ifNotNil: [ :handled | ^ handled ] ] ].
 host := Smalltalk globals at: #LoomNativeCodexHost.
 queue := self callQueue.
 invocation := host claimFromQueue: queue forRun: run.
 invocation ifNil: [ ^ nil ].
 ^ self deliverPriority: invocation on: queue during: run'.
LMCodexClient compile: 'deliverPriority: invocation on: queue during: run
 | question receipt settled failure answer |
 settled := false.
 [
  [ invocation priorityRun: run.
    (queue isClaimed: invocation) ifFalse: [ ^ nil ].
    receipt := Dictionary new at: ''id'' put: run callId; at: ''threadId'' put: run threadId;
     at: ''parentRequestId'' put: run callId; at: ''queueId'' put: invocation queueId; yourself.
    invocation queueDescriptor at: ''messageId'' ifPresent: [ :id | receipt at: ''messageId'' put: id ].
    queue suspended ifNotNil: [ :parent | parent queueDescriptor at: ''messageId''
     ifPresent: [ :id | receipt at: ''parentMessageId'' put: id ] ].
    invocation nestedReceipt: receipt.
    question := LMBusinessQuestion new from: (invocation originatingRun ifNil: [ run ]) invocation: invocation; yourself.
    invocation publishChatState.
    run publish: question.
    answer := question wait.
    answer class == LMPriorityRejection
     ifTrue: [ queue failPriority: invocation reason: answer reason ]
     ifFalse: [ queue finishPriority: invocation result: answer ].
    settled := true
  ] on: Error do: [ :error | failure := error messageText. error pass ]
 ] ensure: [ invocation priorityRun: nil. settled ifFalse: [
  queue failPriority: invocation reason: (failure ifNil: [ ''办理插队调用的轮次已结束。'' ]) ] ].
 ^ invocation queueId'.
'Loom intra-turn priority dispatch installed'
