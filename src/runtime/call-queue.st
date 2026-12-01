"Observe the session's existing reentrant Mutex. Pharo's Semaphore>>signal admits
 the first Process on its linked list. Reading that very list also covers waiters
 that were already parked on the mutex when these methods were installed."
| view |
view := (Object << #LMCallQueueView slots: #(); package: 'Loom-Codex') install.
Smalltalk globals at: #LoomCallQueueRows ifAbsentPut: [ Dictionary new ].
Smalltalk globals at: #LoomCallQueueLock ifAbsentPut: [ Mutex new ].
view class compile: 'argumentSummary: args
 | classes brief |
 args ifEmpty: [ ^ ''无参数'' ].
 classes := (args first: (args size min: 3)) collect: [ :arg | | name |
  name := arg class name asString. name first: (name size min: 48) ].
 brief := '', '' join: classes.
 args size > 3 ifTrue: [ brief := brief, '', …'' ].
 ^ args size asString, '' 个参数 · '', brief'.
view class compile: 'descriptorFor: message caller: caller id: id
 | selector args context contextClass source title brief row input sequence subject receipt messageId |
 selector := message selector. args := message arguments.
 source := caller ifNil: [ ''业务程序'' ] ifNotNil: [ caller method methodClass name asString ].
 title := selector asString.
 brief := self argumentSummary: args.
 row := Dictionary new at: ''id'' put: id; at: ''selector'' put: selector asString; yourself.
 contextClass := Smalltalk globals at: #LMReplyContext ifAbsent: [ nil ].
 contextClass ifNotNil: [ context := args detect: [ :arg | arg class == contextClass ] ifNone: [ nil ] ].
 context ifNotNil: [
  input := args first.
  (input isDictionary and: [ context source = ''conversation'' and: [
   #(replyTo:usingContext: correctAndReplyTo:usingContext:publishCorrection:) includes: selector ] ]) ifTrue: [
   source := ''主对话''.
   title := (input at: ''kind'' ifAbsent: [ nil ]) = ''audio'' ifTrue: [ ''回复语音消息'' ] ifFalse: [ ''回复聊天消息'' ].
   row at: ''messageId'' put: context messageId.
   sequence := input at: ''sequence'' ifAbsent: [ nil ].
   sequence isInteger ifTrue: [ brief := ''消息 #'', sequence asString ] ].
  (context source = ''mail'' and: [ #(replyToMail:usingContext: correctMailReply:for:usingContext:) includes: selector ]) ifTrue: [
   source := ''邮件''.
   title := selector = #replyToMail:usingContext: ifTrue: [ ''拟定邮件回复'' ] ifFalse: [ ''修订邮件回复'' ].
   selector = #correctMailReply:for:usingContext: ifTrue: [ input := args second ].
   input isDictionary ifTrue: [ subject := input at: ''subject'' ifAbsent: [ nil ] ].
   (subject isString and: [ subject isNotEmpty ]) ifTrue: [
    brief := ''主题　'', ('' '' join: ((subject first: (subject size min: 100)) substrings)) ] ].
  (context source = ''weixin'' and: [
   #(replyToWeixin:usingContext: replyToWeixinVoiceAndReturnCorrectedTranscripts:usingContext:) includes: selector ]) ifTrue: [
   source := ''微信''.
   title := selector = #replyToWeixin:usingContext: ifTrue: [ ''回复微信消息'' ] ifFalse: [ ''回复微信语音'' ] ] ].
 selector = #ask: ifTrue: [
  title := ''文本提问''.
  args first isString ifTrue: [ brief := ''提问共 '', args first size asString, '' 字符'' ] ].
 selector = #closeBrowserUsedFor: ifTrue: [
  title := ''关闭任务浏览器''.
  (caller notNil and: [ caller method methodClass name = #LMConversation and: [
   caller selector = #closeBrowserFor:using: ] ]) ifTrue: [
    source := ''主对话''.
    receipt := caller arguments first.
    messageId := receipt at: ''messageId'' ifAbsent: [ caller receiver currentMessageId ].
    messageId ifNotNil: [ row at: ''messageId'' put: messageId ] ] ].
 selector = #newConversation ifTrue: [ title := ''重置模型上下文'' ].
 selector = #configure: ifTrue: [ title := ''更新模型设置'' ].
 ^ row at: ''source'' put: source; at: ''title'' put: title; at: ''summary'' put: brief; yourself'.
LMCodexClient compile: 'serializeMessage: message caller: caller during: operation
 | key row previous |
 key := { self. Processor activeProcess }.
 row := LMCallQueueView descriptorFor: message caller: caller id: UUID new asString.
 ^ [
  LoomCallQueueLock critical: [
   previous := LoomCallQueueRows at: key ifAbsent: [ nil ].
   LoomCallQueueRows at: key put: row ].
  mutex critical: operation
 ] ensure: [ LoomCallQueueLock critical: [
  previous ifNil: [ LoomCallQueueRows removeKey: key ifAbsent: [] ]
   ifNotNil: [ LoomCallQueueRows at: key put: previous ] ] ]'.
LMCodexClient compile: 'callQueueRowFor: process request: requestId
 "Only needed for a Process still executing code from before a hot upgrade or a
  client held by an arbitrary requireThread:during: block."
 | invocation frame selector message id |
 id := requestId ifNil: [ ''process-'', process identityHash asString ].
 requestId ifNotNil: [
  Smalltalk globals at: #LoomPendingInvocations ifPresent: [ :pending |
   invocation := pending at: requestId ifAbsent: [ nil ] ] ].
 invocation ifNotNil: [
  (#(recover:after: continue:after:) includes: invocation message selector) ifTrue: [
   invocation := invocation message arguments first ].
  ^ LMCallQueueView descriptorFor: invocation message caller: invocation caller id: id ].
 frame := process suspendedContext.
 [ frame notNil ] whileTrue: [
  (frame receiver == self and: [ #(doesNotUnderstand: ask: configure: newConversation requireThread:during:) includes: frame selector ])
   ifTrue: [
    selector := frame selector.
    message := selector = #doesNotUnderstand:
     ifTrue: [ frame arguments first ]
     ifFalse: [ Message selector: selector arguments: frame arguments ].
    ^ LMCallQueueView descriptorFor: message caller: frame sender id: id ].
  frame := frame sender ].
 ^ Dictionary new at: ''id'' put: id; at: ''source'' put: ''会话'';
  at: ''title'' put: ''模型调用''; at: ''selector'' put: ''''; at: ''summary'' put: ''''; yourself'.
LMCodexClient compile: 'callQueueSnapshot
 | semaphore owner current waiters requestId |
 semaphore := mutex instVarNamed: #semaphore.
 waiters := OrderedCollection new.
 "The VM can hand the lock to a waiter without taking the metadata lock. Copy
  only its owner and FIFO links without preemption. Resolve legacy frames later."
 LoomCallQueueLock critical: [
  [ owner := mutex instVarNamed: #owner.
    requestId := activeRequestId.
    owner ifNotNil: [ current := LoomCallQueueRows at: {self. owner} ifAbsent: [ nil ] ].
    semaphore linksDo: [ :process |
     waiters add: { process. LoomCallQueueRows at: {self. process} ifAbsent: [ nil ] } ]
  ] valueUnpreemptively ].
 (current isNil and: [ owner notNil ]) ifTrue: [ current := self callQueueRowFor: owner request: requestId ].
 ^ Dictionary new at: ''current'' put: (current ifNotNil: [ current copy ]);
  at: ''waiting'' put: (waiters asArray collect: [ :pair |
   pair second ifNil: [ self callQueueRowFor: pair first request: nil ] ifNotNil: [ :row | row copy ] ]); yourself'.
'Loom call queue inspection installed'
