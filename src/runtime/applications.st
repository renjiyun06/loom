"Load, hot-reload, and restore Loom's applications inside GT."
| applications replyContext |
replyContext := (Object << #LMReplyContext
 slots: #(source messageId threadId prompt mail weixin conversation activities);
 package: 'Loom-Application') install.
replyContext comment: 'The current message and the live sources of its context. Each available history source provides databaseFile for custom read-only queries. Use projects for project records and sessionConversations for conversations between Loom sessions. Optional sources that have not been loaded are nil.'.
replyContext compile: 'source: aSource message: aMessage
 source := aSource.
 messageId := aMessage at: ''id''.
 threadId := aMessage at: ''threadId'' ifAbsent: [ nil ]'.
replyContext compile: 'mail: aMail weixin: aWeixin conversation: aConversation activities: aRegistry
 mail := aMail.
 weixin := aWeixin.
 conversation := aConversation.
 activities := aRegistry'.
replyContext compile: 'source ^ source'.
replyContext class compile: 'chatDescriptionFor: input selector: selector
 | id audio summary attachments |
 id := input at: ''id''. audio := (input at: ''kind'' ifAbsent: [ nil ]) = ''audio'' or: [ input includesKey: ''audioId'' ].
 summary := input at: ''sequence'' ifPresent: [ :n | ''消息 #'', n asString ] ifAbsent: [ '''' ].
 attachments := input at: ''attachmentIds'' ifAbsent: [ #() ].
 attachments ifNotEmpty: [ summary := summary, ''　附件 '', attachments size asString, '' 个'' ].
 ^ Dictionary new at: ''source'' put: ''主对话''; at: ''messageId'' put: id; at: ''summary'' put: summary;
  at: ''title'' put: (selector = #closeBrowserUsedFor: ifTrue: [ ''关闭任务浏览器'' ] ifFalse: [
   audio ifTrue: [ ''回复语音消息'' ] ifFalse: [ ''回复聊天消息'' ] ]); yourself'.
replyContext compile: 'loomCallDescriptionFor: message
 | selector input fields subject |
 selector := message selector. input := message arguments first.
 (source = ''conversation'' and: [ #(replyTo:usingContext:modes: correctAndReplyTo:usingContext:publishCorrection:modes: replyTo:usingContext:mode: correctAndReplyTo:usingContext:publishCorrection:mode: replyTo:usingContext: correctAndReplyTo:usingContext:publishCorrection:) includes: selector ])
  ifTrue: [ fields := self class chatDescriptionFor: input selector: selector.
   (conversation notNil and: [conversation chatId ~= ''main'']) ifTrue: [fields at: ''source'' put: conversation chatId, '' 对话''].
   ^ fields ].
 (source = ''mail'' and: [ #(replyToMail:usingContext: correctMailReply:for:usingContext:) includes: selector ])
  ifTrue: [
   fields := Dictionary new at: ''source'' put: ''邮件''; yourself.
   selector = #correctMailReply:for:usingContext:
    ifTrue: [ fields at: ''title'' put: ''修订邮件回复''. input := message arguments second ]
    ifFalse: [ fields at: ''title'' put: ''拟定邮件回复'' ].
   input isDictionary ifTrue: [ subject := input at: ''subject'' ifAbsent: [ nil ] ].
   (subject isString and: [ subject isNotEmpty ]) ifTrue: [
    fields at: ''summary'' put: ''主题　'', ('' '' join: ((subject first: (subject size min: 100)) substrings)) ].
   ^ fields ].
 (source = ''weixin'' and: [ #(replyToWeixin:usingContext: replyToWeixinVoiceAndReturnCorrectedTranscripts:usingContext:) includes: selector ])
  ifTrue: [ ^ Dictionary new at: ''source'' put: ''微信'';
   at: ''title'' put: (selector = #replyToWeixin:usingContext: ifTrue: [ ''回复微信消息'' ] ifFalse: [ ''回复微信语音'' ]); yourself ].
 ^ nil'.
replyContext compile: 'messageId ^ messageId'.
replyContext compile: 'postAssistantMessage: text
 "Publish a progress update for this exact input, including a priority input."
 source = ''conversation'' ifFalse: [ self error: ''这条进度消息需要网页对话上下文'' ].
 ^ conversation postAssistantMessage: text inReplyTo: messageId'.
replyContext compile: 'threadId ^ threadId'.
replyContext compile: 'prompt ^ prompt'.
replyContext compile: 'prompt: aString prompt := aString'.
replyContext compile: 'mail ^ mail'.
replyContext compile: 'weixin ^ weixin'.
replyContext compile: 'conversation ^ conversation'.
replyContext compile: 'activities ^ activities'.
replyContext compile: 'projects ^ Smalltalk globals at: #LoomProjects ifAbsent: [ nil ]'.
replyContext compile: 'sessionConversations ^ Smalltalk globals at: #LoomSessionConversations ifAbsent: [ nil ]'.
applications := (Object << #LoomApplications slots: #(); package: 'Loom-Application') install.
applications class compile: 'load: name
 | file loader |
 loader := Smalltalk globals at: #LoomRuntimeSourceLoader ifAbsent: [ nil ].
 loader ifNotNil: [ ^ loader value: name ].
 file := ExperimentRoot / ''src'' / ''runtime'' / name.
 ^ Smalltalk compiler evaluate: (String cr join: file contents lines)'.
applications class compile: 'statuses
 ^ Smalltalk globals at: #LoomApplicationStatuses ifAbsentPut: [ Dictionary new ]'.
applications class compile: 'statusFor: name
 ((Smalltalk globals at: #LoomApplicationSession ifAbsent: [ nil ]) = LoomRuntimeSessionId)
  ifFalse: [ ^ Dictionary new at: ''phase'' put: ''starting''; yourself ].
 ^ self statuses at: name ifAbsent: [ Dictionary new at: ''phase'' put: ''starting''; yourself ]'.
applications class compile: 'replyContextFor: message from: source
 ^ self replyContextFor: message from: source conversation: (Smalltalk globals at: #LoomConversation ifAbsent: [nil])'.
applications class compile: 'replyContextFor: message from: source conversation: chat
 ^ LMReplyContext new
  source: source message: message;
  mail: (Smalltalk globals at: #LoomGtMail ifAbsent: [ nil ])
   weixin: (Smalltalk globals at: #LoomGtWeixin ifAbsent: [ nil ])
   conversation: chat
   activities: ((Smalltalk globals at: #LoomNativeCodexHost) registry);
  yourself'.
applications class compile: 'attempt: name during: operation
 ^ [ operation value.
     self statuses at: name put: (Dictionary new at: ''phase'' put: ''ready''; yourself).
     true
   ] on: Error do: [ :error |
    self statuses at: name put: (Dictionary new at: ''phase'' put: ''failed''; at: ''error'' put: error messageText;
     at: ''errorAt'' put: error signalerContext printString; yourself).
    false ]'.
applications class compile: 'resetAfterRuntimeRestart
 (Smalltalk globals removeKey: #LoomScheduler ifAbsent: [ nil ]) ifNotNil: #retire.
 (Smalltalk globals removeKey: #LoomGtVoice ifAbsent: [ nil ]) ifNotNil: #retire.
 (Smalltalk globals removeKey: #LoomGtMail ifAbsent: [ nil ]) ifNotNil: #retire.
 (Smalltalk globals removeKey: #LoomGtWeixin ifAbsent: [ nil ]) ifNotNil: #retire.
 (Smalltalk globals removeKey: #LoomWebTunnel ifAbsent: [ nil ]) ifNotNil: #retire.
 Smalltalk globals removeKey: #LoomWebProcess ifAbsent: [ ].
 Smalltalk globals removeKey: #LoomWorldMonitorProcess ifAbsent: [ ].
 #(LoomConversationWindow LoomActivityDashboardWindow) do: [ :key |
  (Smalltalk globals at: key ifAbsent: [ nil ]) ifNotNil: [ :view | self stopRetiredViewUpdates: view ] ].
 Smalltalk globals removeKey: #LoomDesktopTrayState ifAbsent: [ ].
 Smalltalk globals removeKey: #LoomDesktopTrayMutex ifAbsent: [ ].
 (Smalltalk globals at: #LMVoice ifAbsent: [ nil ]) ifNotNil: [ :voice |
  (voice respondsTo: #retireRequests) ifTrue: [ voice retireRequests ] ].
 Smalltalk globals removeKey: #LoomConversationStore ifAbsent: [ ].
 Smalltalk globals at: #LoomApplicationStatuses put: Dictionary new.
 Smalltalk globals at: #LoomApplicationLoadMutex put: Mutex new.
 Smalltalk globals at: #LoomApplicationSession put: LoomRuntimeSessionId'.
applications class compile: 'prepareShutdown
 self stopWebTunnel.
 self stopWeb.
 (Smalltalk globals at: #LoomScheduler ifAbsent: [ nil ]) ifNotNil: #close.
 (Smalltalk globals at: #LoomGtMail ifAbsent: [ nil ]) ifNotNil: #close.
 (Smalltalk globals at: #LoomGtWeixin ifAbsent: [ nil ]) ifNotNil: #close.
 (Smalltalk globals at: #LoomGtVoice ifAbsent: [ nil ]) ifNotNil: #close.
 self stopWorldMonitor'.
applications class compile: 'start
 | mutex gui |
 ((Smalltalk globals at: #LoomApplicationSession ifAbsent: [ nil ]) = LoomRuntimeSessionId)
  ifFalse: [ self resetAfterRuntimeRestart ].
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 gui := Smalltalk globals at: #LoomGuiEnabled ifAbsent: [ false ].
 mutex critical: [
  self install.
  gui ifTrue: [ self openDesktopRequest: nil restore: true ] ]'.
applications class compile: 'reload
 self statuses keysAndValuesDo: [ :name :status |
  (status at: ''phase'') = ''failed'' ifTrue: [
   self statuses at: name put: (Dictionary new at: ''phase'' put: ''starting''; yourself) ] ].
 ^ [ self start ] fork'.
applications class compile: 'install
 | modelLoaded |
 self attempt: ''desktop-renderer'' during: [ self load: ''desktop-compat.st'' ].
 self attempt: ''desktop-ime'' during: [ self load: ''windows-ime.st'' ].
 self attempt: ''platform-tools'' during: [ self load: ''platform-tools.st'' ].
 self preferProcessorFor: ''gt'' using: [ :index | LMPlatformTools preferVMProcessor: index ].
 self attempt: ''desktop-tray-support'' during: [ self load: ''desktop-tray.st'' ].
 self attempt: ''projects'' during: [ self load: ''project-registry.st'' ].
 self attempt: ''business-programs'' during: [ self load: ''business-program-registry.st'' ].
 self attempt: ''mobius-reader'' during: [ self load: ''mobius-reader.st'' ].
 self attempt: ''wechat-reader'' during: [ self load: ''wechat-reader.st'' ].
 self attempt: ''jev'' during: [ self load: ''jev.st'' ].
 self attempt: ''session-browsers'' during: [ self load: ''session-browsers.st'' ].
 self attempt: ''session-conversations'' during: [ self load: ''session-conversations.st'' ].
 self attempt: ''session-requests'' during: [ self initializeSessionRequests ].
 modelLoaded := self attempt: ''conversation-model'' during: [
  self load: ''joke.st''.
  self load: ''conversation-modes.st''.
  self load: ''chat-boards.st''.
  self load: ''conversation-db.st''.
  self load: ''conversation.st''.
  self load: ''upgrade-main-session.st''.
  self load: ''voice.st'' ].
 modelLoaded
  ifTrue: [
   self attempt: ''conversation'' during: [ self initializeConversationStorage. self load: ''chat-entries.st''. LMChatEntries configure ].
   self attempt: ''board-turns'' during: [ self load: ''board-turns.st'' ].
   self attempt: ''code-token'' during: [ self load: ''code-token.st''. (Smalltalk globals at: #LoomCodeToken) start ].
   self attempt: ''voice'' during: [ self initializeVoice ].
   self attempt: ''web-conversation'' during: [ self load: ''web-conversation.st'' ].
   ((self statusFor: ''conversation'') at: ''phase'') = ''ready'' ifTrue: [ LMChatEntries conversations do: #start ] ]
  ifFalse: [ self statuses at: ''conversation'' put: (self statusFor: ''conversation-model'') ].
 self initializeWeb.
 self initializeWebTunnel.
 (Smalltalk globals at: #LoomNativeCodexHost) startupStage: ''webInitializedAt''.
 self initializeWorldMonitor.
 self initializeMail.
 self initializeWeixin.
 self initializeScheduler.
 self attempt: ''github-trending'' during: [ self installGitHubTrending ].
 self attempt: ''project-snapshot'' during: [ self load: ''project-snapshot.st'' ].
 self attempt: ''project-context'' during: [ self load: ''project-context.st'' ].
 self attempt: ''material-index'' during: [ self load: ''material-index.st'' ].
 self attempt: ''project-artifacts'' during: [ self load: ''project-artifacts.st'' ].
 ^ self statuses copy'.
applications class compile: 'initializeSessionRequests
 self load: ''session-request-store.st''.
 self load: ''session-requests.st''.
 ^ LoomSessionRequests start'.
applications class compile: 'initializeWorldMonitor
 | mutex |
 (ExperimentRoot / ''runtime'' / ''worldmonitor'' / ''dependencies.ready'') isFile ifFalse: [
  ^ self statuses at: ''world-monitor'' put: (Dictionary new at: ''phase'' put: ''disabled''; yourself) ].
 self attempt: ''world-monitor-text'' during: [
  self load: ''world-monitor-text.st''.
  (Smalltalk globals at: #LoomWorldText) start ].
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 ^ mutex critical: [ self attempt: ''world-monitor'' during: [ | child runtime node script |
  child := Smalltalk globals at: #LoomWorldMonitorProcess ifAbsent: [ nil ].
  (child isNil or: [ child isTerminated ]) ifTrue: [
   runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
   node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
   script := ExperimentRoot / ''src'' / ''tools'' / ''world-monitor.mjs''.
   child := (LMPlatformTools builderFor: node arguments: {script fullName})
    workingDirectory: ExperimentRoot fullName; pipeStdin; nullStdout; nullStderr; spawn.
   child terminateOnShutdown.
   Smalltalk globals at: #LoomWorldMonitorProcess put: child ] ] ]'.
applications class compile: 'stopWorldMonitor
 | mutex |
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 mutex critical: [ | child deadline |
  child := Smalltalk globals at: #LoomWorldMonitorProcess ifAbsent: [ nil ].
  child ifNotNil: [
   child isTerminated ifFalse: [
    child stdin close.
    deadline := DateAndTime now + 25 seconds.
    [ child isTerminated or: [ DateAndTime now >= deadline ] ]
     whileFalse: [ (Delay forMilliseconds: 100) wait ].
    child isTerminated ifFalse: [ self error: ''World Monitor 服务组退出超时'' ] ].
   Smalltalk globals removeKey: #LoomWorldMonitorProcess ifAbsent: [] ] ]'.
applications class compile: 'preferProcessorFor: role using: apply
 "Optional local scheduling hints. A bad hint must never fail the application."
 | name |
 Smalltalk os isWindows ifFalse: [ ^ self ].
 name := role, ''-processor''.
 self attempt: name during: [ | runtime settings index |
  runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
  settings := runtime at: ''idealProcessors'' ifAbsent: [ Dictionary new ].
  index := settings at: role ifAbsent: [ nil ].
  index ifNil: [
   ^ self statuses at: name put: (Dictionary new at: ''phase'' put: ''disabled''; yourself) ].
  (index isInteger and: [ index between: 0 and: LMPlatformTools activeProcessorCount - 1 ])
   ifFalse: [ self error: ''本机没有这个逻辑处理器编号'' ].
  apply value: index ]'.
applications class compile: 'initializeWeb
 | config mutex |
 config := ExperimentRoot / ''config'' / ''web.local.json''.
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 ^ mutex critical: [
  config exists ifFalse: [
   self stopWeb.
   ^ self statuses at: ''web'' put: (Dictionary new at: ''phase'' put: ''disabled''; yourself) ].
  self attempt: ''web'' during: [ | child runtime node script |
   ((self statusFor: ''conversation'') at: ''phase'') = ''ready'' ifFalse: [
    self error: ''对话存储尚未就绪，无法启动网页对话'' ].
   ((self statusFor: ''web-conversation'') at: ''phase'') = ''ready'' ifFalse: [
    self error: ''网页对话接口尚未就绪'' ].
   child := Smalltalk globals at: #LoomWebProcess ifAbsent: [ nil ].
   (child isNil or: [ child isTerminated ]) ifTrue: [
    runtime := STONJSON fromString: (ExperimentRoot / ''config'' / ''runtime.json'') contents.
    node := ExperimentRoot resolve: ((runtime at: ''paths'') at: ''nodeExecutable'').
    script := ExperimentRoot / ''src'' / ''web'' / ''server.mjs''.
    child := (LMPlatformTools builderFor: node arguments: { script fullName })
     workingDirectory: ExperimentRoot fullName; nullStdin; nullStdout; nullStderr; spawn.
    child terminateOnShutdown.
    (Delay forMilliseconds: 500) wait.
    child isTerminated ifTrue: [ self error: ''网页对话服务启动时已退出'' ].
    Smalltalk globals at: #LoomWebProcess put: child.
    [ self preferProcessorFor: ''web'' using: [ :index |
       LMPlatformTools preferWebProcessor: index for: child ] ] fork ] ] ]'.
applications class compile: 'stopWeb
 | mutex |
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 mutex critical: [
  (Smalltalk globals removeKey: #LoomWebProcess ifAbsent: [ nil ]) ifNotNil: [ :child |
   [ child isTerminated ifFalse: [ child terminate ] ] on: Error do: [ :ignored | nil ] ] ]'.
applications class compile: 'webListenerReady
 | process |
 ((self statusFor: ''web'') at: ''phase'') = ''ready'' ifFalse: [ ^ false ].
 process := Smalltalk globals at: #LoomWebProcess ifAbsent: [ nil ].
 ^ process notNil and: [ process isTerminated not ]'.
applications class compile: 'initializeWebTunnel
 | config mutex tunnel |
 config := ExperimentRoot / ''state'' / ''web'' / ''ssh-relay'' / ''relay.json''.
 config isFile ifFalse: [ config := ExperimentRoot / ''state'' / ''web'' / ''frp'' / ''frpc.toml'' ].
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 mutex critical: [
  config isFile ifFalse: [
   self stopWebTunnel.
   ^ self statuses at: ''web-tunnel'' put: (Dictionary new at: ''phase'' put: ''disabled''; yourself) ].
  tunnel := Smalltalk globals at: #LoomWebTunnel ifAbsent: [ nil ].
  (tunnel notNil and: [ (tunnel respondsTo: #usesConfig:) and: [ tunnel usesConfig: config ] ]) ifTrue: [ ^ tunnel start ].
  self stopWebTunnel.
  (self attempt: ''web-tunnel'' during: [ self load: ''web-tunnel.st'' ]) ifFalse: [ ^ self ].
  tunnel := (Smalltalk globals at: #LMWebTunnel) new config: config.
  Smalltalk globals at: #LoomWebTunnel put: tunnel.
  tunnel start ]'.
applications class compile: 'stopWebTunnel
 | mutex |
 mutex := Smalltalk globals at: #LoomApplicationLoadMutex ifAbsentPut: [ Mutex new ].
 mutex critical: [
  (Smalltalk globals removeKey: #LoomWebTunnel ifAbsent: [ nil ]) ifNotNil: #close ]'.
applications class compile: 'installGitHubTrending
 self load: ''github-trending-source.st''.
 self load: ''github-trending.st'''.
applications class compile: 'initializeScheduler
 self attempt: ''scheduler'' during: [
  | scheduler |
  self load: ''scheduler.st''.
  scheduler := Smalltalk globals at: #LoomScheduler ifAbsentPut: [
   (Smalltalk globals at: #LMScheduler) new initializeAt: ExperimentRoot / ''state'' / ''schedules''; yourself ].
  scheduler start ]'.
applications class compile: 'initializeConversationStorage
 | store |
 store := Smalltalk globals at: #LoomConversationStore ifAbsent: [ nil ].
 store ifNil: [
  store := LMConversationStore new directory: LoomConversation directory; yourself ].
 store initializeStorage.
 Smalltalk globals at: #LoomConversationStore put: store'.
applications class compile: 'initializeVoice
 | manager |
 self load: ''xfyun.st''.
 self load: ''voice-service.st''.
 manager := Smalltalk globals at: #LoomGtVoice ifAbsent: [ nil ].
 (manager isNil or: [ manager isClosed ]) ifTrue: [
  manager := LMGtVoice new initializeAt: ExperimentRoot forSession: LoomRuntimeSessionId; yourself.
  Smalltalk globals at: #LoomGtVoice put: manager ].
 manager start'.
applications class compile: 'initializeMail
 | config manager |
 config := ExperimentRoot / ''config'' / ''mail.local.json''.
 config exists ifFalse: [
  ^ self statuses at: ''mail'' put: (Dictionary new at: ''phase'' put: ''disabled''; yourself) ].
 self attempt: ''mail'' during: [
  self load: ''mail.st''.
  manager := Smalltalk globals at: #LoomGtMail ifAbsent: [ nil ].
  (manager isNil or: [ manager isClosed ]) ifTrue: [
   manager := LMGtMail new initializeAt: ExperimentRoot config: config; yourself.
   Smalltalk globals at: #LoomGtMail put: manager ].
  manager start ]'.
applications class compile: 'initializeWeixin
 | config manager |
 config := ExperimentRoot / ''config'' / ''weixin.local.json''.
 config exists ifFalse: [
  ^ self statuses at: ''weixin'' put: (Dictionary new at: ''phase'' put: ''disabled''; yourself) ].
 self attempt: ''weixin'' during: [
  self load: ''weixin.st''.
  manager := Smalltalk globals at: #LoomGtWeixin ifAbsent: [ nil ].
  (manager isNil or: [ manager isClosed ]) ifTrue: [
   manager := (Smalltalk globals at: #LMGtWeixin) new initializeAt: ExperimentRoot config: config; yourself.
   manager start.
   Smalltalk globals at: #LoomGtWeixin put: manager ] ]'.
applications class compile: 'restoreIn: world
 self dismissRestoredShutdownPromptIn: world.
 self attempt: ''desktop-toolbar'' during: [
  self removeRetiredDesktopViewsIn: world ]'.
(applications class includesSelector: #removeRetiredDesktopViews) ifTrue: [
 applications class removeSelector: #removeRetiredDesktopViews ].
applications class compile: 'removeRetiredDesktopViewsIn: world
 | worlds |
 worlds := GtWorld allOpenWorlds asSet.
 worlds add: world.
 #(loomSessionsActionFor: loomActivityOverviewActionFor: loomConversationActionFor: loomActivityDashboardActionFor:) do: [ :selector |
  (GtWorldElement includesSelector: selector) ifTrue: [ GtWorldElement removeSelector: selector ] ].
 #(LoomSessionManagerWindow LoomActivityOverviewWindow LoomConversationWindow LoomActivityDashboardWindow) do: [ :key |
  (Smalltalk globals at: key ifAbsent: [ nil ]) ifNotNil: [ :view |
   key = #LoomConversationWindow ifTrue: [ self preserveDraftFrom: view ].
   self closeRetiredView: view in: worlds.
   Smalltalk globals removeKey: key ] ].
 worlds do: [ :each | (each instVarNamed: #worldElement) updateToolbarActions ].
 Smalltalk globals removeKey: #LoomChatMermaidRenderer ifAbsent: [ ].
 #(LMSessionManagerUI LMActivityOverviewUI LMActivityOverviewRow
   LMConversationUI LMActivityDashboardUI LMActivityDashboardCard LMActivityDashboardSession
   LMConversationMessageView LMConversationActivityView LMMarkdownView LMChatStyle
   LMVoiceComposer LMCodexSettingsPanel LMChatMermaidBlock LMChatMermaidRenderer) do: [ :key |
  (Smalltalk globals at: key ifAbsent: [ nil ]) ifNotNil: #removeFromSystem ].
 (Smalltalk globals at: #LMNativeCodexHost ifAbsent: [ nil ]) ifNotNil: [ :hostClass |
  (hostClass includesSelector: #activityDashboardDescriptors) ifTrue: [ hostClass removeSelector: #activityDashboardDescriptors ] ].
 #(''session-view'' ''session-window'' ''activity-view'' ''activity-window''
   ''conversation-view'' ''conversation-window'' ''activity-dashboard-view'' ''activity-dashboard-window'') do: [ :name |
  self statuses removeKey: name ifAbsent: [ ] ]'.
applications class compile: 'closeRetiredView: view in: worlds
 | space slots |
 slots := view class allInstVarNames.
 (slots includes: #world) ifTrue: [ (view instVarNamed: #world) ifNotNil: [ :owner | worlds add: owner ] ].
 (view respondsTo: #closed)
  ifTrue: [ view closed ]
  ifFalse: [ self stopRetiredViewUpdates: view ].
 space := view instVarNamed: #space.
 space ifNotNil: [
  worlds do: [ :each |
   each tabGroup tabs copy do: [ :tab | tab model == space ifTrue: [ each tabGroup viewModel removeTab: tab ] ] ].
  space isOpened ifTrue: [ (BlParallelUniverse forHost: space host class) closeSpaceSynchronously: space ] ].
 (view respondsTo: #releaseCards) ifTrue: [ view releaseCards ]'.
applications class compile: 'stopRetiredViewUpdates: view
 (view respondsTo: #stopRefreshing) ifTrue: [ ^ view stopRefreshing ].
 (view instVarNamed: #poller) ifNotNil: #terminate'.
applications class compile: 'preserveDraftFrom: view
 "An old checkpoint can still contain input that was never submitted."
 | slots text files audioId |
 slots := view class allInstVarNames.
 text := (slots includes: #input) ifTrue: [ (view instVarNamed: #input) ifNotNil: [ :editor | editor text asString ] ].
 files := (slots includes: #draftAttachments) ifTrue: [ view instVarNamed: #draftAttachments ].
 audioId := (slots includes: #voiceComposer) ifTrue: [ (view instVarNamed: #voiceComposer) ifNotNil: [ :voice | voice instVarNamed: #audioId ] ].
 ((text ifNil: [ '''' ]) notEmpty or: [ (files ifNil: [ #() ]) notEmpty or: [ audioId notNil ] ]) ifTrue: [
  Smalltalk globals at: #LoomRetiredConversationDraft put: (Dictionary new
   at: ''text'' put: (text ifNil: [ '''' ]); at: ''attachments'' put: (files ifNil: [ #() ] ifNotNil: [ files asArray ]);
   at: ''audioId'' put: audioId; yourself) ]'.
(applications class includesSelector: #removeSessionManager) ifTrue: [
 applications class removeSelector: #removeSessionManager ].
applications class compile: 'dismissRestoredShutdownPromptIn: world
 | contents |
 contents := world instVarNamed: #worldElement.
 (contents userData at: #loomDesktopSession ifAbsent: [ nil ]) = LoomRuntimeSessionId ifTrue: [ ^ self ].
 contents childWithId: GtWorldShutdownPromptId
  ifFound: [ :prompt | prompt removeFromParent ] ifNone: [ ].
 contents userData at: #loomDesktopSession put: LoomRuntimeSessionId'.
applications class compile: 'openDesktopRequest: id restore: restore
 | universe request |
 (Smalltalk globals at: #LoomGuiEnabled ifAbsent: [ false ]) ifFalse: [ self error: ''The runtime is not in desktop mode'' ].
 request := Dictionary new.
 id ifNotNil: [
  (Smalltalk globals at: #LoomDesktopRequests ifAbsentPut: [ Dictionary new ]) at: id put: request ].
 universe := BlParallelUniverse forHost: BlWinitHost.
 universe defer: [
  [ | worlds world |
   worlds := GtWorld allOpenWorlds select: [ :each | each host isKindOf: BlWinitHost ].
   world := Smalltalk globals at: #LoomDesktopWorld ifAbsent: [ nil ].
   (worlds notEmpty and: [ (worlds includes: world) not ]) ifTrue: [ world := worlds first ].
   world ifNil: [ world := GtWorld openDefault ] ifNotNil: [ world isOpened ifFalse: [ world show ] ].
   Smalltalk globals at: #LoomDesktopWorld put: world.
   GtWorld defaultId: world id.
   request at: ''world'' put: world.
   (Smalltalk globals at: #LMDesktopTray ifAbsent: [ nil ]) ifNotNil: [ :tray | tray attachTo: world ].
   world requestNextPulse.
   restore ifTrue: [ self restoreIn: world ]
  ] on: Error do: [ :error |
   request at: ''error'' put: error messageText.
   self statuses at: ''desktop'' put: (Dictionary new at: ''phase'' put: ''failed''; at: ''error'' put: error messageText; yourself) ] ].
 universe hasUIProcess ifFalse: [ universe startUniverse ]'.
applications
