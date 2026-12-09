"Persistent conversation model and message-processing worker."
| conversation existing |
existing := Smalltalk globals at: #LoomConversation ifAbsent: [ nil ].
conversation := (Object << #LMConversation
 slots: { #client. #gate. #worker. #currentId. #mutex. #pendingReply. #closingBrowser. #priorityMessageId. #priorityRun. #messageCalls. #retiringWorker };
 package: 'Loom-Conversation') install.
conversation comment: 'A persistent conversation program living in the GT image. SQLite stores messages and replies. A dispatcher starts one independent process per ready input; the session queue admits their model calls. Inspect the LoomConversation global for live state.'.
#(open correctMessage:text: appendCorrection:forMessage: correctionsForMessage: validateReply:forInvocation:) do: [ :selector |
 (conversation includesSelector: selector) ifTrue: [ conversation removeSelector: selector ] ].
conversation compile: 'initialize
 super initialize. client := LoomCodex session: #main. gate := Semaphore new. mutex := Mutex new'.
conversation class compile: 'bootstrapVersion ^ 4'.
conversation compile: 'chatId ^ ''main'''.
conversation compile: 'chatClient ^ client'.
conversation compile: 'store ^ Smalltalk globals at: #LoomConversationStore ifAbsent: [ nil ]'.
conversation compile: 'directory
 ^ ExperimentRoot / ''state'' / ''conversation'''.
conversation compile: 'write: object to: file
 | temporary |
 "A checkpoint may resume a reply frame compiled before the SQLite upgrade."
 file parent = (self directory / ''replies'') ifTrue: [
  ^ self storage: ''reply'' options: (Dictionary new at: ''reply'' put: object; yourself) ].
 file exists ifTrue: [ ^ self ].
 temporary := file parent / (file basename , ''.tmp'').
 temporary writeStreamDo: [ :stream | stream nextPutAll: (STONJSON toString: object) ].
 temporary renameTo: file basename'.
conversation compile: 'storage: action options: options
 | store |
 self waitForStorage.
 store := self store.
 action = ''records'' ifTrue: [ ^ store records ].
 action = ''project-ids'' ifTrue: [ ^ store projectIdsForMessage: (options at: ''id'') ].
 action = ''project-records'' ifTrue: [
  ^ store recordsForProject: (options at: ''projectId'') limit: (options at: ''limit'') ].
 action = ''all-project-records'' ifTrue: [ ^ store allRecordsForProject: (options at: ''projectId'') ].
 action = ''project-attachments'' ifTrue: [ ^ store attachmentsForProject: (options at: ''projectId'') ].
 action = ''replace-project-ids'' ifTrue: [
  ^ store replaceProjectIds: (options at: ''projectIds'') forMessage: (options at: ''id'') ].
 action = ''pending'' ifTrue: [ ^ store pending ].
 action = ''cancel'' ifTrue: [ ^ store cancelMessage: (options at: ''id'') ].
 action = ''pending-priority'' ifTrue: [ ^ store isPendingPriority: (options at: ''id'') ].
 action = ''cancelled'' ifTrue: [ ^ store isMessageCancelled: (options at: ''id'') ].
 action = ''prioritize'' ifTrue: [ ^ store prioritizeMessage: (options at: ''id'') during: (options at: ''parentId'' ifAbsent: [ nil ]) ].
 action = ''pending-priorities'' ifTrue: [ ^ store pendingPrioritiesFor: (options at: ''parentId'') ].
 action = ''audio-messages'' ifTrue: [ ^ store audioMessages ].
 action = ''attachment'' ifTrue: [ ^ store attachment: (options at: ''attachmentId'') ].
 action = ''submit'' ifTrue: [ ^ store submit: options ].
 action = ''post-assistant'' ifTrue: [
  ^ store publishAssistant: (options at: ''text'') id: (options at: ''id'') projectIds: (options at: ''projectIds'')
   inReplyTo: (options at: ''replyTo'' ifAbsent: [ nil ]) ].
 action = ''reply'' ifTrue: [ ^ store saveReply: (options at: ''reply'') ].
 action = ''stage-browser-reply'' ifTrue: [ ^ store stageBrowserReply: (options at: ''reply'') ].
 action = ''staged-browser-reply'' ifTrue: [ ^ store stagedBrowserReplyAt: (options at: ''id'') ].
 action = ''pick'' ifTrue: [ ^ LMPlatformTools selectFiles ].
 self error: ''未知对话操作'''.
conversation compile: 'storageStatus ^ LoomApplications statusFor: ''conversation'''.
conversation compile: 'checkStorageFailure
 | status |
 status := self storageStatus.
 (status at: ''phase'') = ''failed'' ifTrue: [
  self error: ''对话存储不可用：'', (status at: ''error'') ].
 ^ status at: ''phase'''.
conversation compile: 'waitForStorage
 | deadline |
 deadline := DateAndTime now + (Duration seconds: 30).
 [ self checkStorageFailure = ''ready'' ] whileFalse: [
  DateAndTime now >= deadline ifTrue: [ self error: ''对话存储尚未就绪'' ].
  (Delay forMilliseconds: 50) wait ]'.
conversation compile: 'storage: action
 ^ self storage: action options: Dictionary new'.
conversation compile: 'databaseFile
 self waitForStorage.
 ^ self store databaseFile'.
conversation compile: 'storageRevision
 ^ self store ifNotNil: #revision'.
conversation compile: 'attachment: id
 ^ self storage: ''attachment'' options: (Dictionary new at: ''attachmentId'' put: id; yourself)'.
conversation compile: 'fileForAttachment: attachment
 ^ self directory resolve: (attachment at: ''relativePath'')'.
conversation compile: 'attachmentsForProject: projectId
 ^ self storage: ''project-attachments'' options: (Dictionary new at: ''projectId'' put: projectId; yourself)'.
conversation compile: 'inputs
 ^ (self records reject: [ :record | (record at: ''role'' ifAbsent: [ nil ]) = ''assistant'' ]) collect: [ :record |
  record copy removeKey: ''reply'' ifAbsent: [ ]; removeKey: ''attachments'' ifAbsent: [ ]; yourself ]'.
conversation compile: 'orderedInputs ^ self inputs'.
conversation compile: 'postAssistantMessage: text
 "Publish a standalone message in the web conversation and return its message ID."
 ^ self postAssistantMessage: text id: UUID new asString projectIds: #()'.
conversation compile: 'postAssistantMessage: text id: id projectIds: projectIds
 "Reuse a stable message ID when a background operation can be resumed or retried."
 ^ self storage: ''post-assistant'' options: (Dictionary new
  at: ''id'' put: id; at: ''text'' put: text;
  at: ''projectIds'' put: (self normalizedProjectIds: projectIds strict: true); yourself)'.
conversation compile: 'postAssistantMessage: text inReplyTo: parentId
 ^ self postAssistantMessage: text id: UUID new asString projectIds: #() inReplyTo: parentId'.
conversation compile: 'postAssistantMessage: text id: id projectIds: projectIds inReplyTo: parentId
 (parentId isString and: [ parentId isNotEmpty ]) ifFalse: [ self error: ''请指定原问题的消息 ID'' ].
 ^ self storage: ''post-assistant'' options: (Dictionary new
  at: ''id'' put: id; at: ''text'' put: text; at: ''replyTo'' put: parentId;
  at: ''projectIds'' put: (self normalizedProjectIds: projectIds strict: true); yourself)'.
conversation compile: 'submit: text
 ^ self submit: text files: #()'.
conversation compile: 'submit: text files: files
 ^ self submit: text files: files priority: false'.
conversation compile: 'submit: text files: files priority: priority
 ^ self submitMessage: (Dictionary new at: ''text'' put: text; at: ''files'' put: files;
  at: ''priority'' put: priority; yourself)'.
conversation compile: 'currentMessageId
 | ids |
 ids := self displayMessageIds.
 ^ ids second ifNil: [ ids first ]'.
conversation compile: 'priorityMessageId
 | ids |
 ids := self displayMessageIds.
 ^ ids second ifNotNil: [ ids first ]'.
conversation compile: 'displayMessageIds
 | ids |
 ids := client callQueue conversationMessageIdsFor: self.
 ^ ids first ifNil: [ { priorityMessageId ifNil: [ currentId ]. priorityMessageId ifNotNil: [ currentId ] } ] ifNotNil: [ ids ]'.
conversation compile: 'displayMessageId ^ self displayMessageIds first'.
conversation compile: 'isProcessing ^ self displayMessageId notNil'.
conversation compile: 'publishWebConversationState
 (self chatId = ''main'' and: [self ~~ (Smalltalk globals at: #LoomConversation ifAbsent: [nil])]) ifTrue: [^ self].
 mutex critical: [ | ids |
  ids := self displayMessageIds.
  [ LMPlatformTools writeJSON: (Dictionary new
     at: ''session'' put: LoomRuntimeSessionId;
     at: ''currentId'' put: ids first;
     at: ''suspendedMessageId'' put: ids second; yourself)
    to: LoomIPC / self webStateFilename ]
   on: Error do: [ :error | self traceCr: error messageText ] ]'.
conversation compile: 'webStateFilename ^ ''web-conversation-state.json'''.
conversation compile: 'submitMessage: message
 | id |
 id := mutex critical: [ | request |
  request := message copy at: ''id'' put: UUID new asString;
   at: ''createdAt'' put: DateAndTime now asUTC asString; yourself.
  LoomChatBoardInput value ifNotNil: [ :ref | request at: ''board'' put: ref ].
  LoomChatModeInput value ifNotNil: [ :ids | request at: ''modes'' put: ids ].
  (request at: ''priority'' ifAbsent: [ false ]) ifTrue: [
   request at: ''priorityParentId'' put: self currentMessageId ].
  self storage: ''submit'' options: request ].
 gate signal.
 ^ id'.
conversation compile: 'prioritizeMessage: id
 ^ [
  mutex critical: [ | pending call |
   (id isString and: [ id isNotEmpty ]) ifFalse: [ self error: ''消息标识无效。'' ].
   (self displayMessageIds includes: id) ifTrue: [ self error: ''这条消息已开始处理。'' ].
   pending := self pendingInputs detect: [ :each | (each at: ''id'') = id ]
    ifNone: [ self error: ''这条消息已离开等待队列。'' ].
   pending at: ''audioId'' ifPresent: [ :audioId | | voice |
    voice := Smalltalk globals at: #LMVoice.
    ((voice canQueueJob: (voice job: audioId)) and: [
     (self speechCorrectionAt: id) ifNil: [ true ] ifNotNil: [ :receipt | receipt at: ''ok'' ] ])
     ifFalse: [ self error: ''这条录音当前无法排队。'' ] ].
   call := self messageCalls at: id ifAbsent: [ nil ].
   (call notNil and: [ (client callQueue waiting includes: call) not ]) ifTrue: [ self error: ''这条消息已离开等待队列。'' ].
   self storage: ''prioritize'' options: (Dictionary new at: ''id'' put: id; at: ''parentId'' put: self currentMessageId; yourself).
   call ifNotNil: [ self prioritizeCall: call ] ].
  gate signal.
  Dictionary new at: ''ok'' put: true; yourself
 ] on: Error do: [ :error |
  Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ]'.
conversation compile: 'isPendingPriority: id
 ^ self storage: ''pending-priority'' options: (Dictionary new at: ''id'' put: id; yourself)'.
conversation compile: 'prioritizeCall: call
 "A deliberate promotion can deliver already-corrected speech in the active parent thread.
 Ordinary recovery still runs with the thread that published the transcript."
 ^ client callQueue prioritize: call allowingDifferentThread:
  ((#(replyTo:usingContext:modes: replyTo:usingContext:mode: replyTo:usingContext:) includes: call message selector) and: [
   (call message arguments first at: ''kind'' ifAbsent: [ nil ]) = ''audio'' ])'.
conversation compile: 'cancelMessage: id
 ^ [
  (id isString and: [ id isNotEmpty ]) ifFalse: [ self error: ''消息标识无效。'' ].
  mutex critical: [ self storage: ''cancel'' options: (Dictionary new at: ''id'' put: id; yourself) ].
  self cancelInvocationsForMessage: id.
  gate signal.
  Dictionary new at: ''ok'' put: true; yourself
 ] on: Error do: [ :error |
  Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ]'.
conversation compile: 'isMessageCancelled: id
 ^ self storage: ''cancelled'' options: (Dictionary new at: ''id'' put: id; yourself)'.
conversation compile: 'cancelInvocationsForMessage: id
 client callQueue invocations do: [ :invocation |
  (self invocation: invocation belongsToMessage: id) ifTrue: [ invocation cancel ] ]'.
conversation compile: 'invocation: invocation belongsToMessage: id
 invocation message selector = #closeBrowserUsedFor: ifTrue: [
  ^ (invocation queueDescriptor at: ''messageId'' ifAbsent: [ nil ]) = id ].
 ^ (self messageIdForInvocation: invocation) = id'.
conversation compile: 'messageIdForInvocation: invocation
 | message context |
 message := invocation message.
 (#(recover:after: continue:after:) includes: message selector) ifTrue: [
  ^ self messageIdForInvocation: message arguments first ].
 (#(replyTo:usingContext:modes: correctAndReplyTo:usingContext:publishCorrection:modes: replyTo:usingContext:mode: correctAndReplyTo:usingContext:publishCorrection:mode: replyTo:usingContext: correctAndReplyTo:usingContext:publishCorrection:) includes: message selector)
  ifFalse: [ ^ nil ].
 context := message arguments second.
 ^ ((context isKindOf: LMReplyContext) and: [
  context source = ''conversation'' and: [ context conversation == self ] ])
  ifTrue: [ context messageId ] ifFalse: [ nil ]'.
conversation compile: 'pendingInputs ^ self storage: ''pending'''.
conversation compile: 'messageCalls ^ messageCalls ifNil: [ messageCalls := Dictionary new ]'.
conversation compile: 'takePriorityFor: parentId
 | run |
 run := LMBusinessProcess value.
 (run notNil and: [ run client = client clientKey and: [
  (self messageIdForInvocation: (LMInvocation pendingAt: run callId)) = parentId ] ])
  ifFalse: [ self error: ''只能由原消息正在运行的轮次接手插队消息。'' ].
 ^ run takePriority'.
#(assertPrioritiesHandledFor: readyPriorityFor: maySteerPriority:for: notifyPendingPriority takePriorityDuring:) do: [ :selector |
 (conversation includesSelector: selector) ifTrue: [ conversation removeSelector: selector ] ].
conversation compile: 'nextUnansweredInput
 ^ self pendingInputs ifEmpty: [ nil ] ifNotEmpty: [ :messages | messages first ]'.
"Keep the installed voice methods when upgrading a running conversation without reloading voice.st."
(conversation includesSelector: #prepareTextPrompt:) ifFalse: [
 conversation compile: 'preparePrompt: message
 "This is the first replaceable context preparation method."
 ^ message at: ''text''' ].
conversation compile: (ExperimentRoot / 'src' / 'runtime' / 'conversation-answer.st') contents.
conversation compile: 'isClosingBrowser
 ^ client callQueue invocations anySatisfy: [ :each | each message selector = #closeBrowserUsedFor: ]'.
conversation compile: 'normalizedProjectIds: ids strict: strict
 | projects selected |
 ids isArray ifFalse: [
  strict ifTrue: [ self error: ''项目归属必须是项目 ID 数组'' ].
  ^ #() ].
 projects := Smalltalk globals at: #LoomProjects ifAbsent: [ nil ].
 selected := Set new.
 ids do: [ :id |
  | project |
  project := (id isString and: [ projects notNil ]) ifTrue: [ projects projectAt: id ].
  project ifNil: [ strict ifTrue: [ self error: ''项目 ID 无效或尚未登记'' ] ]
   ifNotNil: [ selected add: project id ] ].
 ^ selected asSortedCollection asArray'.
conversation compile: 'captureReplyTo: message
 | result text action projectIds |
 result := self answer: message.
 projectIds := #().
 result isString
  ifTrue: [ text := result. action := ''none'' ]
  ifFalse: [
   result isDictionary ifFalse: [ self error: ''回复必须是字典或字符串'' ].
   text := result at: ''text'' ifAbsent: [ nil ].
   action := result at: ''browserAction'' ifAbsent: [ nil ].
   (text isString and: [ #(''none'' ''keep'' ''close'') includes: action ])
    ifFalse: [ self error: ''回复正文或浏览器处置值无效'' ].
   projectIds := self normalizedProjectIds: (result at: ''projectIds'' ifAbsent: [ #() ]) strict: false ].
 ^ Dictionary new at: ''ok'' put: true; at: ''text'' put: text;
  at: ''browserAction'' put: action asString; at: ''projectIds'' put: projectIds;
  at: ''invocation'' put: (self replyInvocationFor: message); yourself'.
conversation compile: 'replyInvocationFor: message
 | run call id |
 id := message at: ''id''.
 LMPriorityReplyReceipt value ifNotNil: [ :slot |
  (slot key = (message at: ''id'') and: [ slot value notNil ]) ifTrue: [ ^ slot value ] ].
 mutex critical: [ (self messageCalls includesKey: id) ifTrue: [
  call := self messageCalls at: id.
  ^ call ifNotNil: [ call attempts ifEmpty: [ nil ] ifNotEmpty: [ :attempts |
   attempts last copy at: ''messageId'' put: id; yourself ] ] ] ].
 run := LMBusinessProcess value.
 ^ (run notNil and: [ run == priorityRun ])
  ifTrue: [ Dictionary new at: ''id'' put: run callId; at: ''threadId'' put: run threadId;
   at: ''parentMessageId'' put: currentId; at: ''messageId'' put: (message at: ''id''); yourself ]
  ifFalse: [ client lastResponse ]'.
conversation compile: 'browserCloseFailure: reason
 ^ Dictionary new at: ''ok'' put: false; at: ''error'' put: reason; yourself'.
conversation compile: 'closeBrowserFor: answerReceipt using: session
 "Close only the browser used by the reply invocation identified by the first argument.
 A nested priority receipt identifies the chat message and its suspended parent.
 Scope cleanup to that child, preserving any browser the parent still needs.
 Use the same browser tool and verify the instance belongs to the current Loom session
 and is the one used by that invocation. Leave user-owned browsers and uncertain
 targets alone. Return a GT Dictionary through loomReturn with ok true if that
 instance is confirmed closed, or ok false and an error String otherwise."
 ^ LMCallDescription value: (Dictionary new at: ''source'' put: ''主对话''; at: ''title'' put: ''关闭任务浏览器'';
  at: ''messageId'' put: (answerReceipt at: ''messageId'' ifAbsent: [ self currentMessageId ]); yourself) during: [
   session requireThread: (answerReceipt at: ''threadId'')
    send: (Message selector: #closeBrowserUsedFor: arguments: { answerReceipt at: ''id'' }) ]'.
conversation compile: 'performBrowserCloseFor: reply
 | result |
 result := [
   | outcome ok reason |
    outcome := self closeBrowserFor: (reply at: ''invocation'') using: client.
    outcome isDictionary ifFalse: [ self error: ''浏览器关闭回执无效'' ].
    ok := outcome at: ''ok'' ifAbsent: [ nil ].
    ok == true
     ifTrue: [ Dictionary new at: ''ok'' put: true; yourself ]
     ifFalse: [
      reason := outcome at: ''error'' ifAbsent: [ nil ].
      (ok == false and: [ reason isString and: [ reason trimBoth isNotEmpty ] ])
       ifFalse: [ self error: ''浏览器关闭回执无效'' ].
      self browserCloseFailure: reason ]
   ] on: Error do: [ :error | self browserCloseFailure: error messageText ].
 reply at: ''browserClose'' put: result'.
conversation compile: 'process: message
 "A worker restored inside the former run loop passes a candidate read outside
 the queue mutex. Select again when claiming so a concurrent promotion wins."
 (Processor activeProcess == worker or: [ Processor activeProcess == retiringWorker ])
  ifTrue: [ ^ self processNextInput ].
 mutex critical: [ currentId := message at: ''id'' ].
 ^ self processClaimed: message'.
conversation compile: 'processNextInput
 | message id admitted |
 Processor activeProcess == retiringWorker ifTrue: [
  retiringWorker := nil. gate signal. Processor activeProcess terminate ].
 Processor activeProcess == worker ifFalse: [ gate signal. ^ false ].
 message := mutex critical: [ | ready |
  ready := self readyInputFrom: (self pendingInputs reject: [ :input | | key |
   key := input at: ''id''.
   (self messageCalls includesKey: key) or: [ key = currentId or: [ key = priorityMessageId ] ] ]).
  ready ifNotNil: [ id := ready at: ''id''. self messageCalls at: id put: nil ].
  ready ].
 message ifNil: [ ^ false ].
 admitted := Semaphore new.
 [ self processIndependent: message admitted: admitted ] fork.
 "Release the dispatcher at admission, preserving arrival order even if context preparation yields."
 admitted wait.
 ^ true'.
conversation compile: 'processIndependent: message admitted: admitted
 | id reply |
 id := message at: ''id''.
 [
  reply := LMInvocationAdmission value: [ :call |
   (self messageIdForInvocation: call) = id ifTrue: [
    mutex critical: [
     self messageCalls at: id put: call.
     (self isPendingPriority: id) ifTrue: [ self prioritizeCall: call ] ].
    admitted signal ].
   ((self invocation: call belongsToMessage: id) and: [ self isMessageCancelled: id ])
    ifTrue: [ call cancel ] ]
   during: [ LMPriorityReplyReceipt value: (id -> nil) during: [ self completeReplyAndBrowserFor: message ] ].
  [ [ self storage: ''reply'' options: (Dictionary new at: ''reply'' put: reply; yourself). true ]
    on: Error do: [ :error | self traceCr: error messageText. false ] ] whileFalse: [
   (Delay forSeconds: 1) wait ]
 ] ensure: [
  mutex critical: [ self messageCalls removeKey: id ifAbsent: [] ].
  admitted signal. gate signal. self publishWebConversationState ]'.
conversation compile: 'processClaimed: message
 [
  self publishWebConversationState.
  pendingReply := self completedReplyFor: message.
  self flushReply
 ] ensure: [
  mutex critical: [ currentId := nil. priorityMessageId := nil. priorityRun := nil ].
  self publishWebConversationState ]'.
conversation compile: 'completedReplyFor: message
 | id |
 id := message at: ''id''.
 ^ LMInvocationAdmission value: [ :call |
    ((self invocation: call belongsToMessage: id) and: [ self isMessageCancelled: id ])
     ifTrue: [ call cancel ] ]
  during: [ LMPriorityReplyReceipt value: (id -> nil) during: [ self completeReplyAndBrowserFor: message ] ]'.
conversation compile: 'completeReplyAndBrowserFor: message
 | reply id |
 id := message at: ''id''.
 reply := self storage: ''staged-browser-reply'' options: (Dictionary new at: ''id'' put: id; yourself).
  reply ifNil: [
   reply := [ self captureReplyTo: message ] on: Error do: [ :error |
    LMBusinessProcess value ifNotNil: [ :run | run isCancelled ifTrue: [ error pass ] ].
    (error isKindOf: LMInvocationCancelled)
     ifTrue: [ Dictionary new at: ''ok'' put: false; at: ''cancelled'' put: true; at: ''text'' put: ''已取消''; yourself ]
     ifFalse: [ Dictionary new at: ''ok'' put: false; at: ''text'' put: error messageText;
      at: ''invocation'' put: (self replyInvocationFor: message); yourself ] ].
   reply at: ''id'' put: id.
   (reply at: ''browserAction'' ifAbsent: [ ''none'' ]) = ''close'' ifTrue: [
    self storage: ''stage-browser-reply'' options: (Dictionary new at: ''reply'' put: reply; yourself).
    self performBrowserCloseFor: reply ] ]
  ifNotNil: [
   "A fresh worker has no proof that an earlier cleanup call did or did not close the browser."
   reply at: ''browserClose'' put: (self browserCloseFailure: ''关闭状态待确认'') ].
 ^ reply at: ''id'' put: id; at: ''completedAt'' put: DateAndTime now asUTC asString; yourself'.
conversation compile: 'flushReply
 pendingReply ifNotNil: [
  self storage: ''reply'' options: (Dictionary new at: ''reply'' put: pendingReply; yourself).
  pendingReply := nil ]'.
conversation compile: 'run
 [ true ] whileTrue: [
  [ self processNextInput ifFalse: [ gate wait ]
  ] on: Error do: [ :error |
   ((self storageStatus at: ''phase'') = ''ready'')
    ifTrue: [ error pass ] ifFalse: [ gate wait ] ] ]'.
conversation compile: 'start
 self directory.
 self publishWebConversationState.
 client callQueue invocations do: [ :call |
  (self messageIdForInvocation: call) ifNotNil: [ :id |
   (self isMessageCancelled: id)
    ifTrue: [ call cancel ]
    ifFalse: [ (self isPendingPriority: id) ifTrue: [ self prioritizeCall: call ] ] ] ].
 mutex critical: [
  (worker isNil or: [ worker isTerminated or: [ messageCalls isNil and: [ currentId notNil ] ] ]) ifTrue: [
   (worker isNil or: [ worker isTerminated ]) ifTrue: [
    self flushReply. currentId := nil. priorityMessageId := nil. priorityRun := nil ].
   worker ifNotNil: [ worker isTerminated ifFalse: [ retiringWorker := worker ] ].
   self messageCalls.
   worker := [ LMBusinessProcess value: nil during: [ self run ] ] newProcess.
   worker name: ''Loom conversation dispatcher''; resume ] ].
 gate signal.
 ^ self'.
conversation compile: 'records ^ self storage: ''records'''.
conversation compile: 'projectIdsForMessage: id
 ^ self storage: ''project-ids'' options: (Dictionary new at: ''id'' put: id; yourself)'.
conversation compile: 'recordsForProject: projectId limit: limit
 ^ self addSpeechCorrectionsTo: (self storage: ''project-records'' options: (Dictionary new
  at: ''projectId'' put: projectId; at: ''limit'' put: limit; yourself))'.
conversation compile: 'allRecordsForProject: projectId
 ^ self addSpeechCorrectionsTo: (self storage: ''all-project-records'' options: (Dictionary new
  at: ''projectId'' put: projectId; yourself))'.
conversation compile: 'addSpeechCorrectionsTo: records
 (self respondsTo: #speechCorrectionAt:) ifTrue: [
  records do: [ :record |
   (record at: ''audioId'' ifAbsent: [ nil ]) ifNotNil: [
    (self speechCorrectionAt: (record at: ''id'')) ifNotNil: [ :correction |
     (correction at: ''ok'' ifAbsent: [ false ]) ifTrue: [
      record at: ''correctedTranscript'' put: (correction at: ''text'') ] ] ] ] ].
 ^ records'.
conversation compile: 'replaceProjectIds: ids forMessage: id
 ^ self storage: ''replace-project-ids'' options: (Dictionary new
  at: ''id'' put: id; at: ''projectIds'' put: (self normalizedProjectIds: ids strict: true); yourself)'.
conversation compile: 'state
 ^ Dictionary new at: ''currentId'' put: self displayMessageId;
  at: ''threadId'' put: client threadId;
  at: ''waiting'' put: (self displayMessageId isNil and: [ self nextInput isNil ]);
  at: ''messages'' put: self records asArray; yourself'.
conversation compile: 'statusText
 self displayMessageId ifNotNil: [ ^ ''正在处理'' ].
 self nextInput ifNotNil: [ ^ ''消息待处理'' ].
 ^ ''等待消息'''.
(conversation includesSelector: #writeUserTranscript:on:) ifFalse: [
 conversation compile: 'writeUserTranscript: message on: stream
 stream nextPutAll: ''YOU''; cr; nextPutAll: (message at: ''text''); cr; cr' ].
conversation compile: 'transcript
 ^ String streamContents: [ :stream |
  self records do: [ :message |
   (message at: ''role'' ifAbsent: [ nil ]) = ''assistant''
    ifTrue: [ stream nextPutAll: ''CODEX''; cr; nextPutAll: (message at: ''text''); cr; cr ]
    ifFalse: [
     self writeUserTranscript: message on: stream.
     (message at: ''reply'' ifAbsent: [ nil ])
      ifNil: [ stream nextPutAll: ''Waiting for a reply...''; cr; cr ]
      ifNotNil: [ :reply |
       stream nextPutAll: ((reply at: ''ok'') ifTrue: [ ''CODEX'' ] ifFalse: [ ''ERROR'' ]);
        cr; nextPutAll: (reply at: ''text''); cr; cr ] ] ] ]'.
Smalltalk globals at: #LoomConversation put: (existing ifNil: [ conversation new ]).
'conversation model installed'
