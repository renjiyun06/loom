"The conversation belongs to the image; GT provides its view."
| conversation existing |
existing := Smalltalk globals at: #LoomConversation ifAbsent: [ nil ].
conversation := (Object << #LMConversation
 slots: { #client. #gate. #worker. #currentId. #mutex. #pendingReply. #closingBrowser };
 package: 'Loom-Conversation') install.
conversation comment: 'A persistent conversation program living in the GT image. SQLite stores messages and replies. The worker waits on a semaphore between messages. Inspect the LoomConversation global for live state.'.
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
 action = ''prioritize'' ifTrue: [ ^ store prioritizeMessage: (options at: ''id'') ].
 action = ''corrections'' ifTrue: [ ^ store correctionsForMessage: (options at: ''id'') ].
 action = ''append-correction'' ifTrue: [
  ^ store appendCorrection: (options at: ''text'') forMessage: (options at: ''id'') ].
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
conversation compile: 'isProcessing ^ currentId notNil'.
conversation compile: 'publishWebConversationState
 self == (Smalltalk globals at: #LoomConversation ifAbsent: [ nil ]) ifFalse: [ ^ self ].
 mutex critical: [
  [ LMPlatformTools writeJSON: (Dictionary new
     at: ''session'' put: LoomRuntimeSessionId;
     at: ''currentId'' put: currentId; yourself)
    to: LoomIPC / ''web-conversation-state.json'' ]
   on: Error do: [ :error | nil ] ]'.
conversation compile: 'submitMessage: message
 | id |
 id := mutex critical: [
  self storage: ''submit'' options: (message copy
   at: ''id'' put: UUID new asString;
   at: ''createdAt'' put: DateAndTime now asUTC asString; yourself) ].
 gate signal.
 ^ id'.
conversation compile: 'prioritizeMessage: id
 ^ [
  mutex critical: [ | pending |
   (id isString and: [ id isNotEmpty ]) ifFalse: [ self error: ''消息标识无效。'' ].
   id = currentId ifTrue: [ self error: ''这条消息已开始处理。'' ].
   pending := self pendingInputs detect: [ :each | (each at: ''id'') = id ]
    ifNone: [ self error: ''这条消息已离开等待队列。'' ].
   pending at: ''audioId'' ifPresent: [ :audioId | | voice |
    voice := Smalltalk globals at: #LMVoice.
    ((voice canQueueJob: (voice job: audioId)) and: [
     (self speechCorrectionAt: id) ifNil: [ true ] ifNotNil: [ :receipt | receipt at: ''ok'' ] ])
     ifFalse: [ self error: ''这条录音当前无法排队。'' ] ].
   self storage: ''prioritize'' options: (Dictionary new at: ''id'' put: id; yourself) ].
  gate signal.
  Dictionary new at: ''ok'' put: true; yourself
 ] on: Error do: [ :error |
  Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ]'.
conversation compile: 'correctMessage: id text: text
 ^ [
  | host |
  (id isString and: [ id = self currentMessageId ]) ifFalse: [
   self error: ''原消息已切换或结束。'' ].
  (text isString and: [ text size <= 50000 and: [ text trimBoth isNotEmpty ] ]) ifFalse: [
   self error: ''请输入不超过 50000 字符的补充内容。'' ].
  host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [
   self error: ''会话服务尚未就绪。'' ].
  host steerConversation: self message: id client: client clientKey text: text trimBoth.
  Dictionary new at: ''ok'' put: true; yourself
 ] on: Error do: [ :error |
  Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ]'.
conversation compile: 'correctionsForMessage: id
 "Ordered user amendments to the original message."
 ^ self storage: ''corrections'' options: (Dictionary new at: ''id'' put: id; yourself)'.
conversation compile: 'appendCorrection: text forMessage: id
 ^ self storage: ''append-correction'' options: (Dictionary new
  at: ''id'' put: id; at: ''text'' put: text; yourself)'.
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
conversation compile: 'validateReply: object forInvocation: invocation
 | id count acknowledged |
 id := self messageIdForInvocation: invocation.
 id ifNil: [ ^ self ].
 count := (self correctionsForMessage: id) size.
 count = 0 ifTrue: [ ^ self ].
 acknowledged := object isDictionary ifTrue: [ object at: ''correctionCount'' ifAbsent: [ nil ] ].
 acknowledged = count ifFalse: [
  self error: ''这条消息已有补充。请读取 LoomConversation correctionsForMessage: '', id printString,
   ''，纳入这些补充后重新交回回复，并在字典中将 correctionCount 设为补充条数。'' ]'.
conversation compile: 'pendingInputs ^ self storage: ''pending'''.
conversation compile: 'nextUnansweredInput
 ^ self pendingInputs ifEmpty: [ nil ] ifNotEmpty: [ :messages | messages first ]'.
conversation compile: 'preparePrompt: message
 "This is the first replaceable context preparation method."
 ^ message at: ''text'''.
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
  at: ''invocation'' put: client lastResponse; yourself'.
conversation compile: 'browserCloseFailure: reason
 ^ Dictionary new at: ''ok'' put: false; at: ''error'' put: reason; yourself'.
conversation compile: 'closeBrowserFor: answerReceipt using: session
 "Close only the browser used by the reply invocation identified by the first argument.
 Use the same browser tool and verify the instance belongs to the current Loom session
 and is the one used by that invocation. Leave user-owned browsers and uncertain
 targets alone. Return a GT Dictionary through loomReturn with ok true if that
 instance is confirmed closed, or ok false and an error String otherwise."
 ^ session requireThread: (answerReceipt at: ''threadId'')
  during: [ session closeBrowserUsedFor: (answerReceipt at: ''id'') ]'.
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
 | reply id |
 id := message at: ''id''.
 [
  self publishWebConversationState.
  reply := self storage: ''staged-browser-reply'' options: (Dictionary new at: ''id'' put: id; yourself).
  reply ifNil: [
   reply := [ self captureReplyTo: message ] on: Error do: [ :error |
    Dictionary new at: ''ok'' put: false; at: ''text'' put: error messageText;
     at: ''invocation'' put: client lastResponse; yourself ].
   reply at: ''id'' put: id.
   (reply at: ''browserAction'' ifAbsent: [ ''none'' ]) = ''close'' ifTrue: [
    self storage: ''stage-browser-reply'' options: (Dictionary new at: ''reply'' put: reply; yourself).
    self performBrowserCloseFor: reply ] ]
  ifNotNil: [
   "A fresh worker has no proof that an earlier cleanup call did or did not close the browser."
   reply at: ''browserClose'' put: (self browserCloseFailure: ''关闭状态待确认'') ].
  reply at: ''id'' put: id; at: ''completedAt'' put: DateAndTime now asUTC asString.
  pendingReply := reply.
  self flushReply
 ] ensure: [
  mutex critical: [ currentId := nil ].
  self publishWebConversationState ]'.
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
 (worker isNil or: [ worker isTerminated ]) ifTrue: [
  worker := [ self run ] fork.
  worker name: ''Loom conversation loop'' ].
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
 ^ Dictionary new at: ''currentId'' put: currentId;
  at: ''threadId'' put: client threadId;
  at: ''waiting'' put: (currentId isNil and: [ self nextInput isNil ]);
  at: ''messages'' put: self records asArray; yourself'.
conversation compile: 'statusText
 currentId ifNotNil: [ ^ ''正在处理'' ].
 self nextInput ifNotNil: [ ^ ''消息待处理'' ].
 ^ ''等待消息'''.
conversation compile: 'transcript
 ^ String streamContents: [ :stream |
  self records do: [ :message |
   stream nextPutAll: ''YOU''; cr; nextPutAll: (message at: ''text''); cr; cr.
   (message at: ''reply'' ifAbsent: [ nil ])
    ifNil: [ stream nextPutAll: ''Waiting for a reply...''; cr; cr ]
    ifNotNil: [ :reply |
     stream nextPutAll: ((reply at: ''ok'') ifTrue: [ ''CODEX'' ] ifFalse: [ ''ERROR'' ]);
      cr; nextPutAll: (reply at: ''text''); cr; cr ] ] ]'.
conversation compile: 'open
 (Smalltalk globals at: #LoomGuiEnabled ifAbsent: [ false ]) ifFalse: [ self error: ''Start with start.ps1 -Gui to open the native window'' ].
 ^ (Smalltalk globals at: #LMConversationUI) openConversation'.


Smalltalk globals at: #LoomConversation put: (existing ifNil: [ conversation new ]).
'conversation model installed'
