"The conversation belongs to the image; GT provides its view."
| conversation existing |
existing := Smalltalk globals at: #LoomConversation ifAbsent: [ nil ].
conversation := (Object << #LMConversation
 slots: { #client. #gate. #worker. #currentId. #mutex. #pendingReply. #closingBrowser. #priorityMessageId. #priorityRun };
 package: 'Loom-Conversation') install.
conversation comment: 'A persistent conversation program living in the GT image. SQLite stores messages and replies. The worker waits on a semaphore between messages. Inspect the LoomConversation global for live state.'.
#(correctMessage:text: appendCorrection:forMessage: correctionsForMessage: validateReply:forInvocation:) do: [ :selector |
 (conversation includesSelector: selector) ifTrue: [ conversation removeSelector: selector ] ].
conversation compile: 'initialize
 super initialize. client := LoomCodex session: #main. gate := Semaphore new. mutex := Mutex new'.
conversation class compile: 'bootstrapVersion ^ 4'.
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
 store := Smalltalk globals at: #LoomConversationStore.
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
 action = ''cancelled'' ifTrue: [ ^ store isMessageCancelled: (options at: ''id'') ].
 action = ''prioritize'' ifTrue: [ ^ store prioritizeMessage: (options at: ''id'') during: (options at: ''parentId'' ifAbsent: [ nil ]) ].
 action = ''pending-priorities'' ifTrue: [ ^ store pendingPrioritiesFor: (options at: ''parentId'') ].
 action = ''audio-messages'' ifTrue: [ ^ store audioMessages ].
 action = ''attachment'' ifTrue: [ ^ store attachment: (options at: ''attachmentId'') ].
 action = ''submit'' ifTrue: [ ^ store submit: options ].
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
 ^ (Smalltalk globals at: #LoomConversationStore) databaseFile'.
conversation compile: 'storageRevision
 ^ (Smalltalk globals at: #LoomConversationStore ifAbsent: [ nil ]) ifNotNil: #revision'.
conversation compile: 'attachment: id
 ^ self storage: ''attachment'' options: (Dictionary new at: ''attachmentId'' put: id; yourself)'.
conversation compile: 'fileForAttachment: attachment
 ^ self directory resolve: (attachment at: ''relativePath'')'.
conversation compile: 'attachmentsForProject: projectId
 ^ self storage: ''project-attachments'' options: (Dictionary new at: ''projectId'' put: projectId; yourself)'.
conversation compile: 'inputs
 ^ self records collect: [ :record |
  record copy removeKey: ''reply'' ifAbsent: [ ]; removeKey: ''attachments'' ifAbsent: [ ]; yourself ]'.
conversation compile: 'orderedInputs ^ self inputs'.
conversation compile: 'submit: text
 ^ self submit: text files: #()'.
conversation compile: 'submit: text files: files
 ^ self submit: text files: files priority: false'.
conversation compile: 'submit: text files: files priority: priority
 ^ self submitMessage: (Dictionary new at: ''text'' put: text; at: ''files'' put: files;
  at: ''priority'' put: priority; yourself)'.
conversation compile: 'currentMessageId ^ currentId'.
conversation compile: 'priorityMessageId ^ mutex critical: [ priorityMessageId ]'.
conversation compile: 'displayMessageIds
 ^ mutex critical: [ { priorityMessageId ifNil: [ currentId ]. priorityMessageId ifNotNil: [ currentId ] } ]'.
conversation compile: 'displayMessageId ^ self displayMessageIds first'.
conversation compile: 'isProcessing ^ currentId notNil'.
conversation compile: 'publishWebConversationState
 self == (Smalltalk globals at: #LoomConversation ifAbsent: [ nil ]) ifFalse: [ ^ self ].
 mutex critical: [
  [ LMPlatformTools writeJSON: (Dictionary new
     at: ''session'' put: LoomRuntimeSessionId;
     at: ''currentId'' put: (priorityMessageId ifNil: [ currentId ]);
     at: ''suspendedMessageId'' put: (priorityMessageId ifNotNil: [ currentId ]); yourself)
    to: LoomIPC / ''web-conversation-state.json'' ]
   on: Error do: [ :error | nil ] ]'.
conversation compile: 'submitMessage: message
 | id |
 id := mutex critical: [ | request |
  request := message copy at: ''id'' put: UUID new asString;
   at: ''createdAt'' put: DateAndTime now asUTC asString; yourself.
  ((request at: ''priority'' ifAbsent: [ false ]) == true and: [ currentId notNil ]) ifTrue: [
   request at: ''priorityParentId'' put: currentId ].
  self storage: ''submit'' options: request ].
 gate signal.
 (message at: ''priority'' ifAbsent: [ false ]) == true ifTrue: [ self notifyPendingPriority ].
 ^ id'.
conversation compile: 'prioritizeMessage: id
 ^ [
  mutex critical: [ | pending |
   (id isString and: [ id isNotEmpty ]) ifFalse: [ self error: ''消息标识无效。'' ].
   (id = currentId or: [ id = priorityMessageId ]) ifTrue: [ self error: ''这条消息已开始处理。'' ].
   pending := self pendingInputs detect: [ :each | (each at: ''id'') = id ]
    ifNone: [ self error: ''这条消息已离开等待队列。'' ].
   pending at: ''audioId'' ifPresent: [ :audioId | | voice |
    voice := Smalltalk globals at: #LMVoice.
    ((voice canQueueJob: (voice job: audioId)) and: [
     (self speechCorrectionAt: id) ifNil: [ true ] ifNotNil: [ :receipt | receipt at: ''ok'' ] ])
     ifFalse: [ self error: ''这条录音当前无法排队。'' ] ].
   self storage: ''prioritize'' options: (Dictionary new at: ''id'' put: id; at: ''parentId'' put: currentId; yourself) ].
  gate signal.
  self notifyPendingPriority.
  Dictionary new at: ''ok'' put: true; yourself
 ] on: Error do: [ :error |
  Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ]'.
conversation compile: 'cancelMessage: id
 ^ [ | defer |
  (id isString and: [ id isNotEmpty ]) ifFalse: [ self error: ''消息标识无效。'' ].
  defer := mutex critical: [
   self storage: ''cancel'' options: (Dictionary new at: ''id'' put: id; yourself).
   currentId = id and: [ priorityMessageId notNil ] ].
  defer ifFalse: [ self cancelInvocationsForMessage: id ].
  gate signal.
  self notifyPendingPriority.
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
 (#(replyTo:usingContext: correctAndReplyTo:usingContext:publishCorrection:) includes: message selector)
  ifFalse: [ ^ nil ].
 context := message arguments second.
 ^ ((context isKindOf: LMReplyContext) and: [
  context source = ''conversation'' and: [ context conversation == self ] ])
  ifTrue: [ context messageId ] ifFalse: [ nil ]'.
conversation compile: 'assertPrioritiesHandledFor: invocation
 | id |
 id := self messageIdForInvocation: invocation.
 id ifNil: [ ^ self ].
 (mutex critical: [ currentId = id and: [
  priorityMessageId notNil or: [ (self readyPriorityFor: id) notNil ] ] ]) ifTrue: [
  self error: ''有独立插队消息正在等待。请先执行 loomRun takePriority 并交回子请求结果，再继续原消息。'' ]'.
conversation compile: 'pendingInputs ^ self storage: ''pending'''.
conversation compile: 'readyPriorityFor: parentId
 ^ self readyInputFrom: (self storage: ''pending-priorities'' options: (Dictionary new at: ''parentId'' put: parentId; yourself))'.
conversation compile: 'maySteerPriority: childId for: parentId
 ^ mutex critical: [ currentId = parentId and: [ currentId notNil and: [ priorityMessageId isNil and: [
  (self readyPriorityFor: parentId) ifNil: [ false ] ifNotNil: [ :message | (message at: ''id'') = childId ] ] ] ] ]'.
conversation compile: 'notifyPendingPriority
 | parentId |
 parentId := self currentMessageId.
 parentId ifNil: [ ^ self ].
 "RPC acknowledgements may need the Codex reader or a runtime checkpoint.
 Never wait for the transport while holding the conversation mutex."
 [ | candidate host cancelParent |
  candidate := mutex critical: [
   (currentId = parentId and: [ priorityMessageId isNil ]) ifTrue: [
    cancelParent := self isMessageCancelled: parentId.
    cancelParent ifFalse: [ self readyPriorityFor: parentId ] ] ].
  cancelParent == true ifTrue: [ self cancelInvocationsForMessage: parentId ].
  candidate ifNotNil: [
   host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ nil ].
   host ifNotNil: [
    [ host steerPriority: (candidate at: ''id'') for: self message: parentId client: client clientKey ]
     on: Error do: [ :error | "The durable request is also checked before returning A." self traceCr: error messageText ] ] ]
 ] fork'.
conversation compile: 'takePriorityDuring: run
 | invocation parentId |
 run client = client clientKey ifFalse: [ ^ nil ].
 invocation := LoomPendingInvocations at: run callId ifAbsent: [ ^ nil ].
 parentId := self messageIdForInvocation: invocation.
 (parentId notNil and: [ parentId = self currentMessageId ]) ifFalse: [ ^ nil ].
 ^ self takePriorityFor: parentId'.
conversation compile: 'takePriorityFor: parentId
 "Run the next ready independent chat message as a nested object call in its
 parent turn. Its subrequest carries its own caller, arguments and return path."
 | run message id reply claimed released |
 run := LMBusinessProcess value.
 (parentId isString and: [ run notNil and: [ run client = client clientKey and: [
  (self messageIdForInvocation: (LMInvocation pendingAt: run callId)) = parentId ] ] ])
  ifFalse: [ self error: ''只能由原消息正在运行的轮次接手插队消息。'' ].
 claimed := false.
 [
  message := mutex critical: [
   currentId = parentId ifFalse: [ self error: ''原消息已结束。'' ].
   priorityRun ifNotNil: [ self error: ''请先按已有子请求编号交回正在处理的插队消息。'' ].
   (self readyPriorityFor: parentId) ifNotNil: [ :next |
    claimed := true. priorityRun := run. priorityMessageId := next at: ''id''. next ] ].
  message ifNil: [ ^ nil ].
  id := message at: ''id''.
  self publishWebConversationState.
  reply := self completedReplyFor: message.
  run isCancelled ifTrue: [ self error: ''插队消息所属轮次已结束。'' ].
  self storage: ''reply'' options: (Dictionary new at: ''reply'' put: reply; yourself)
 ] ensure: [
  released := mutex critical: [
   (claimed and: [ priorityRun == run ]) ifTrue: [ priorityRun := nil. priorityMessageId := nil. true ] ifFalse: [ false ] ].
  released ifTrue: [ self publishWebConversationState. self notifyPendingPriority ] ].
 ^ id'.
conversation compile: 'nextUnansweredInput
 ^ self pendingInputs ifEmpty: [ nil ] ifNotEmpty: [ :messages | messages first ]'.
"Keep the installed voice methods when upgrading a running conversation without reloading voice.st."
(conversation includesSelector: #prepareTextPrompt:) ifFalse: [
 conversation compile: 'preparePrompt: message
 "This is the first replaceable context preparation method."
 ^ message at: ''text''' ].
conversation compile: (ExperimentRoot / 'src' / 'runtime' / 'conversation-answer.st') contents.
conversation compile: 'isClosingBrowser ^ closingBrowser == true'.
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
 | run |
 LMPriorityReplyReceipt value ifNotNil: [ :slot |
  (slot key = (message at: ''id'') and: [ slot value notNil ]) ifTrue: [ ^ slot value ] ].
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
 closingBrowser := true.
 [ result := [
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
   reply at: ''browserClose'' put: result
 ] ensure: [ closingBrowser := false ]'.
conversation compile: 'process: message
 "A worker restored inside the former run loop passes a candidate read outside
 the queue mutex. Select again when claiming so a concurrent promotion wins."
 Processor activeProcess == worker ifTrue: [ ^ self processNextInput ].
 mutex critical: [ currentId := message at: ''id'' ].
 ^ self processClaimed: message'.
conversation compile: 'processNextInput
 | message |
 message := mutex critical: [
  self nextInput ifNotNil: [ :next | currentId := next at: ''id''. next ] ].
 message ifNil: [ ^ false ].
 self processClaimed: message.
 ^ true'.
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
  [ self flushReply.
   self processNextInput ifFalse: [ gate wait ]
  ] on: Error do: [ :error |
   ((self storageStatus at: ''phase'') = ''ready'')
    ifTrue: [ error pass ] ifFalse: [ gate wait ] ] ]'.
conversation compile: 'start
 self directory.
 self publishWebConversationState.
 self displayMessageId ifNotNil: [ :id |
  (self isMessageCancelled: id) ifTrue: [ self cancelInvocationsForMessage: id ] ].
 (worker isNil or: [ worker isTerminated ]) ifTrue: [
  worker := [ self run ] fork.
  worker name: ''Loom conversation loop'' ].
 gate signal.
 self notifyPendingPriority.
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
 ^ Dictionary new at: ''currentId'' put: currentId;
  at: ''threadId'' put: client threadId;
  at: ''waiting'' put: (currentId isNil and: [ self nextInput isNil ]);
  at: ''messages'' put: self records asArray; yourself'.
conversation compile: 'statusText
 currentId ifNotNil: [ ^ ''正在处理'' ].
 self nextInput ifNotNil: [ ^ ''消息待处理'' ].
 ^ ''等待消息'''.
(conversation includesSelector: #recordingMessage:transcript:) ifFalse: [
 conversation compile: 'transcript
 ^ String streamContents: [ :stream |
  self records do: [ :message |
   stream nextPutAll: ''YOU''; cr; nextPutAll: (message at: ''text''); cr; cr.
   (message at: ''reply'' ifAbsent: [ nil ])
    ifNil: [ stream nextPutAll: ''Waiting for a reply...''; cr; cr ]
    ifNotNil: [ :reply |
     stream nextPutAll: ((reply at: ''ok'') ifTrue: [ ''CODEX'' ] ifFalse: [ ''ERROR'' ]);
      cr; nextPutAll: (reply at: ''text''); cr; cr ] ] ]' ].
conversation compile: 'open
 (Smalltalk globals at: #LoomGuiEnabled ifAbsent: [ false ]) ifFalse: [ self error: ''Start with start.ps1 -Gui to open the native window'' ].
 ^ (Smalltalk globals at: #LMConversationUI) openConversation'.


Smalltalk globals at: #LoomConversation put: (existing ifNil: [ conversation new ]).
'conversation model installed'
