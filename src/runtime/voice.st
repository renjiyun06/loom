"Add audio behavior without reinstalling or replacing the text program."
| voice |
voice := (Object << #LMVoice package: 'Loom-Voice') install.
voice class compile: 'featureVersion ^ 6'.
voice class compile: 'directory ^ ExperimentRoot / ''state'' / ''audio'''.
voice class compile: 'index
 ^ (Smalltalk globals at: #LoomGtVoice ifAbsent: [ nil ])
  ifNil: [ Dictionary new at: ''jobs'' put: #(); at: ''configured'' put: false; yourself ]
  ifNotNil: #index'.
voice class compile: 'meter
 ^ (Smalltalk globals at: #LoomGtVoice ifAbsent: [ nil ]) ifNotNil: #meter'.
voice class compile: 'job: id
 ^ (self index at: ''jobs'') detect: [ :job | (job at: ''id'') = id ] ifNone: [ nil ]'.
voice class compile: 'jobsById: index
 | jobs |
 jobs := Dictionary new.
 (index at: ''jobs'') do: [ :job | jobs at: (job at: ''id'') put: job ].
 ^ jobs'.
voice class compile: 'durationSecondsFor: job
 | seconds |
 seconds := job ifNotNil: [ job at: ''duration'' ifAbsent: [ nil ] ].
 ^ (seconds isNumber and: [ seconds > 0 and: [ seconds < Float infinity ] ])
  ifTrue: [ seconds ] ifFalse: [ nil ]'.
voice class compile: 'transcribedText: job
 ^ (job notNil and: [ (job at: ''state'') = ''completed'' ])
  ifTrue: [ (job at: ''transcript'' ifAbsent: [ '''' ]) trimBoth ] ifFalse: [ '''' ]'.
voice class compile: 'canQueueJob: job
 job ifNil: [ ^ false ].
 (job at: ''state'') = ''completed'' ifTrue: [ ^ (self transcribedText: job) isNotEmpty ].
 ^ (#(''failed'' ''unknown'') includes: (job at: ''state'')) not'.
voice class compile: 'transcriptionStatus: job
 | state |
 job ifNil: [ ^ ''找不到原音'' ].
 state := job at: ''state''.
 state = ''completed'' ifTrue: [
  ^ (self transcribedText: job) ifEmpty: [ ''未识别到语音'' ] ifNotEmpty: [ '''' ] ].
 state = ''failed'' ifTrue: [ ^ job at: ''error'' ifAbsent: [ ''转录失败'' ] ].
 state = ''unknown'' ifTrue: [ ^ ''转录结果待核对'' ].
 ^ ''正在转录…'''.
voice class compile: 'request: action options: options
 | id request manager status arguments |
 status := LoomApplications statusFor: ''voice''.
 (status at: ''phase'') = ''ready'' ifFalse: [
  self error: ''录音服务不可用：'', (status at: ''error'' ifAbsent: [ ''正在启动'' ]) ].
 manager := Smalltalk globals at: #LoomGtVoice.
 arguments := options copy.
 id := UUID new asString.
 request := Dictionary new at: ''gate'' put: Semaphore new; yourself.
 self requests at: id put: request.
 request at: ''process'' put: ([
  | result |
  result := [
   (manager execute: action options: arguments) at: ''ok'' put: true; yourself
  ] on: Error do: [ :error |
   Dictionary new at: ''ok'' put: false; at: ''error'' put: error messageText; yourself ].
  request at: ''result'' put: result.
  (request at: ''gate'') signal
 ] fork).
 ^ id'.
voice class compile: 'await: id
 | request file |
 request := self requests at: id ifAbsent: [ nil ].
 request ifNotNil: [
  [ (request at: ''gate'') wait. ^ request at: ''result'' ]
   ensure: [ self requests removeKey: id ifAbsent: [ ] ] ].
 file := LoomIPC / ''voice'' / ''results'' / (id, ''.json'').
 ^ file exists ifTrue: [ STONJSON fromString: file contents ] ifFalse: [
  Dictionary new at: ''ok'' put: false; at: ''error'' put: ''音频操作已中断，请核对当前状态。''; yourself ]'.
voice class compile: 'requests
 ^ Smalltalk globals at: #LoomVoiceRequests ifAbsentPut: [ Dictionary new ]'.
voice class compile: 'retireRequests
 self requests values do: [ :request |
  request at: ''result'' ifAbsent: [
   (request at: ''process'' ifAbsent: [ nil ]) ifNotNil: #terminate.
   request at: ''result'' put: (Dictionary new at: ''ok'' put: false;
    at: ''error'' put: ''音频操作因运行环境重启而中断。''; yourself).
   (request at: ''gate'') signal ] ]'.
voice class compile: 'label: job
 | state duration |
 state := Dictionary new
  at: ''recording'' put: ''录音中''; at: ''draft'' put: ''待发送'';
  at: ''queued'' put: ''等待转录''; at: ''preparing'' put: ''准备音频'';
  at: ''uploading'' put: ''上传中''; at: ''processing'' put: ''转录中'';
  at: ''completed'' put: ''已转录''; at: ''failed'' put: ''需要重试'';
  at: ''unknown'' put: ''需核对订单''; yourself.
 duration := (job at: ''elapsed'' ifAbsent: [ job at: ''duration'' ifAbsent: [ 0 ] ]) rounded.
 ^ (state at: (job at: ''state'') ifAbsent: [ ''音频'' ]), ''  |  '',
  duration asString, '' 秒  |  '', (job at: ''title'')'.
(LMConversation includesSelector: #prepareTextPrompt:) ifFalse: [
 LMConversation compile: 'prepareTextPrompt:' , ((LMConversation >> #preparePrompt:) sourceCode allButFirst: 'preparePrompt:' size) ].
LMConversation compile: 'submitAudio: audioId text: text
 ^ self submitAudio: audioId text: text files: #()'.
LMConversation compile: 'submitAudio: audioId text: text files: paths
 ^ self submitAudio: audioId text: text files: paths priority: false'.
LMConversation compile: 'submitAudio: audioId text: text files: paths priority: priority
 | job |
 job := LMVoice job: audioId.
 job ifNil: [ self error: ''找不到音频'' ].
 (job at: ''state'') = ''recording'' ifTrue: [ self error: ''请先停止录音'' ].
 ^ self submitMessage: (Dictionary new
  at: ''text'' put: text; at: ''audioId'' put: audioId; at: ''files'' put: paths;
  at: ''priority'' put: priority;
  at: ''recordedMessageId'' put: (job at: ''messageId'' ifAbsent: [ nil ]); yourself)'.
LMConversation compile: 'nextInput
 "This is the queue entry point for both text and recordings."
 ^ self readyInputFrom: self pendingInputs'.
LMConversation compile: 'readyInputFrom: inputs
 | jobs |
 inputs do: [ :message |
  | audioId transcript |
  audioId := message at: ''audioId'' ifAbsent: [ ^ message ].
  jobs ifNil: [ jobs := LMVoice jobsById: LMVoice index ].
  transcript := LMVoice transcribedText: (jobs at: audioId ifAbsent: [ nil ]).
  transcript ifNotEmpty: [ ^ self recordingMessage: message transcript: transcript ] ].
 ^ nil'.
LMConversation compile: 'recordingMessage: message transcript: transcript
 | input caption |
 input := message copy.
 caption := input at: ''text''.
 input removeKey: ''audioId''.
 input at: ''kind'' put: ''audio''; at: ''text'' put: transcript.
 caption ifNotEmpty: [ input at: ''caption'' put: caption ].
 ^ input'.
LMConversation compile: 'preparePrompt: message
 ^ self prepareTextPrompt: message'.
LMConversation compile: 'speechCorrectionFile: messageId
 ^ self directory / ''corrections'' / (messageId, ''.json'')'.
LMConversation compile: 'speechCorrectionAt: messageId
 | file |
 file := self speechCorrectionFile: messageId.
 ^ file exists ifTrue: [ STONJSON fromString: file contents ] ifFalse: [ nil ]'.
LMConversation compile: 'recordSpeechCorrection: receipt for: messageId
 ^ mutex critical: [
  (self isMessageCancelled: messageId) ifTrue: [ LMInvocationCancelled signal: ''消息已取消。'' ].
  (self speechCorrectionAt: messageId) ifNil: [ | file |
   file := self speechCorrectionFile: messageId.
   file parent ensureCreateDirectory.
   self write: receipt to: file.
   receipt ] ]'.
LMConversation compile: 'publishTranscript: text for: messageId thread: threadId
 | saved |
 (text isString and: [ text trimBoth isNotEmpty ]) ifFalse: [ self error: ''纠正结果为空或格式无效'' ].
 saved := self recordSpeechCorrection: (Dictionary new at: ''ok'' put: true; at: ''text'' put: text trimBoth;
  at: ''threadId'' put: threadId; yourself) for: messageId.
 (saved at: ''ok'') ifFalse: [ self error: (saved at: ''error'') ].
 ^ saved at: ''text'''.
(LMConversation includesSelector: #correctRecording:using:) ifTrue: [ LMConversation removeSelector: #correctRecording:using: ].
LMConversation compile: (ExperimentRoot / 'src' / 'runtime' / 'conversation-answer.st') contents.
LMConversation compile: 'transcript
 ^ String streamContents: [ :stream |
  self records do: [ :message |
   stream nextPutAll: ''YOU''; cr; nextPutAll: (message at: ''text''); cr.
   (message at: ''audioId'' ifAbsent: [ nil ]) ifNotNil: [ :id |
    | job correction |
    job := LMVoice job: id.
    job ifNotNil: [ stream nextPutAll: ''[音频] ''; nextPutAll: (LMVoice label: job); cr.
     correction := self speechCorrectionAt: (message at: ''id'').
     stream nextPutAll: ((correction notNil and: [ correction at: ''ok'' ])
      ifTrue: [ correction at: ''text'' ]
      ifFalse: [ job at: ''transcript'' ifAbsent: [ job at: ''error'' ifAbsent: [ '''' ] ] ]); cr ] ].
   stream cr.
   (message at: ''reply'' ifAbsent: [ nil ])
    ifNil: [ stream nextPutAll: ''Waiting for a reply...''; cr; cr ]
    ifNotNil: [ :reply |
     stream nextPutAll: ((reply at: ''ok'') ifTrue: [ ''CODEX'' ] ifFalse: [ ''ERROR'' ]);
      cr; nextPutAll: (reply at: ''text''); cr; cr ] ] ]'.

Dictionary new at: 'voiceVersion' put: voice featureVersion; yourself
