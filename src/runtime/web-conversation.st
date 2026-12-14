"Project the existing Loom conversation for an authenticated local web client."
| web |
web := (Object << #LMWebConversation slots: #(); package: 'Loom-Conversation') install.
web class compile: 'conversation
 ^ LMWebChatScope value ifNil: [Smalltalk globals at: #LoomConversation]'.
web class compile: 'businessInventory
 | projects scheduler counts |
 projects := Smalltalk globals at: #LoomProjects ifAbsent: [ nil ].
 scheduler := Smalltalk globals at: #LoomScheduler ifAbsent: [ nil ].
 counts := self projectMessageCounts.
 ^ Dictionary new
  at: ''projects'' put: (projects ifNotNil: [ projects list collect: [ :p | self canvasProject: p messageCounts: counts ] ]);
  at: ''programs'' put: (LoomBusinessPrograms list collect: [ :entry | self canvasProgram: entry ]);
  at: ''schedules'' put: (scheduler ifNotNil: [ scheduler tasks ]);
  yourself'.
web class compile: 'canvasProject: project
 ^ self canvasProject: project messageCounts: self projectMessageCounts'.
web class compile: 'projectMessageCounts
 | counts |
 counts := Dictionary new.
 [ LMChatEntries conversations do: [ :chat |
  chat store database: [ :db |
   (db execute: ''SELECT json_array(project_id,count(*)) FROM message_projects GROUP BY project_id'') do: [ :json |
    | row |
    row := STONJSON fromString: json.
    counts at: row first put: (counts at: row first ifAbsent: [ 0 ]) + row second ] ] ] ]
  on: Error do: [ :error | ^ nil ].
 ^ counts'.
web class compile: 'canvasProject: project messageCounts: counts
 "Only describe the registered project supplied by the inventory. Publish file names and snapshot coverage."
 | materials snapshot messageCount |
 materials := [ project materials ] on: Error do: [ :error | nil ].
 snapshot := [ project snapshot ] on: Error do: [ :error | nil ].
 messageCount := counts ifNotNil: [ counts at: project id ifAbsent: [ 0 ] ].
 ^ Dictionary new at: ''id'' put: project id; at: ''name'' put: project name; at: ''sessionIds'' put: project sessionIds;
  at: ''messageCount'' put: messageCount; at: ''materialCount'' put: (materials ifNotNil: #size);
  at: ''materialNames'' put: (materials ifNil: [ #() ] ifNotNil: [
   materials collect: [ :each | each name ] ]);
  at: ''materials'' put: (materials ifNil: [ #() ] ifNotNil: [
   materials collect: [ :each | Dictionary new at: ''id'' put: each id; at: ''name'' put: each name; yourself ] ]);
  at: ''snapshot'' put: (snapshot ifNotNil: [ | summary |
   summary := Dictionary new.
   #(''generatedAt'' ''turnCount'' ''firstSequence'' ''lastSequence'' ''coverageByChat'') do: [ :key |
    snapshot at: key ifPresent: [ :value | summary at: key put: value ] ].
   summary ]);
  yourself'.
web class compile: 'descriptionForMaterial: materialId inProject: projectId
 | project material |
 project := LoomProjects projectAt: projectId.
 project ifNil: [ ^ nil ].
 material := project materials detect: [ :each | each id = materialId ] ifNone: [ ^ nil ].
 ^ Dictionary new at: ''description'' put: material description; yourself'.
web class compile: 'snapshotForProject: id
 "Only return the body for a registered project when its reader is opened."
 | project |
 project := LoomProjects projectAt: id.
 project ifNil: [ ^ nil ].
 ^ Dictionary new at: ''snapshot'' put: (project snapshot ifNotNil: [ :snapshot |
  | reading |
  reading := Dictionary new.
  #(''text'' ''generatedAt'' ''turnCount'' ''firstSequence'' ''lastSequence'' ''coverageByChat'') do: [ :key |
   snapshot at: key ifPresent: [ :value | reading at: key put: value ] ].
  reading ]); yourself'.
web class compile: 'canvasProgram: entry
 | application phase receiver program |
 application := entry at: ''application''.
 phase := application ifNil: [ ''ready'' ] ifNotNil: [ (LoomApplications statusFor: application) at: ''phase'' ].
 phase = ''ready'' ifTrue: [
  receiver := Smalltalk globals at: (entry at: ''receiver'') ifAbsent: [ nil ].
  (receiver notNil and: [ receiver respondsTo: (entry at: ''selector'') ])
   ifFalse: [ phase := ''unavailable'' ] ].
 program := Dictionary new at: ''id'' put: (entry at: ''id''); at: ''name'' put: (entry at: ''name'');
  at: ''description'' put: (entry at: ''description''); at: ''phase'' put: phase;
  at: ''receiver'' put: (entry at: ''receiver'') asString; at: ''selector'' put: (entry at: ''selector'') asString; yourself.
 (self isCanvasJoke: entry) ifTrue: [ program at: ''action'' put: ''joke'' ].
 ^ program'.
web class compile: 'isCanvasJoke: entry
 ^ entry notNil and: [ (entry at: ''id'') = ''joke'' and: [
  (entry at: ''receiver'') = #LoomJoke and: [ (entry at: ''selector'') = #runIn: ] ] ]'.
web class compile: 'startCanvasJoke: id
 | entry |
 entry := LoomBusinessPrograms at: ''joke''.
 ((self isCanvasJoke: entry) and: [ ((self canvasProgram: entry) at: ''phase'') = ''ready'' ]) ifFalse: [ ^ nil ].
 ^ LoomCanvasJokeRuns start: id'.
"Remove the superseded canvas registrations from images made before the registry existed."
#(canvasTrending canvasZhihu canvasVoice canvasJoke canvasProjectSnapshot canvasSessionRequest canvasPostMessage)
 do: [ :selector | (web class includesSelector: selector) ifTrue: [ web class removeSelector: selector ] ].
web class compile: 'store
 self conversation waitForStorage.
 ^ self conversation store'.
web class compile: 'codexHost
 | host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ self error: ''Codex 配置正在加载。'' ].
 host isStopping ifTrue: [ self error: ''Loom 正在退出。'' ].
 ^ host'.
LMInvocationQueue compile: 'webCallQueue
 ^ lock critical: [ | items |
  items := self entries.
  Dictionary new at: ''paused'' put: (paused == true); at: ''current'' put: (items first ifNotNil: #queueDescriptor);
   at: ''waiting'' put: (items third collect: #queueDescriptor); yourself ]'.
web class compile: 'callQueue
 ^ self conversation chatClient callQueue webCallQueue'.
web class compile: 'session: identifier paused: flag
 (self codexHost registry session: identifier) ifNil: [ ^ nil ].
 ^ Dictionary new at: ''paused'' put: ((LoomCodex session: identifier) paused: flag); yourself'.
web class compile: 'sessionCallQueues
 | clients snapshots |
 clients := LoomSessionClientsMutex critical: [ LoomSessionClients copy ].
 clients at: LoomSessions mainId put: LoomCodex.
 snapshots := Dictionary new.
 clients keysAndValuesDo: [ :id :client |
  snapshots at: id asString put: client callQueue webCallQueue ].
 self codexHost registry pausedSessionIds do: [ :id |
  snapshots at: id ifAbsentPut: [ Dictionary new at: ''paused'' put: true; at: ''current'' put: nil;
   at: ''waiting'' put: #(); yourself ] ].
 ^ snapshots'.
#(queueInput:kind:selector: queuedInput:audioJob:priorityParent: callQueue:parent:child:selector:inputs:) do: [ :s |
 (web class includesSelector: s) ifTrue: [ web class removeSelector: s ] ].
(LMConversation includesSelector: #webCallQueue) ifTrue: [ LMConversation removeSelector: #webCallQueue ].
(LMBusinessRun includesSelector: #callQueuePendingSelector) ifTrue: [ LMBusinessRun removeSelector: #callQueuePendingSelector ].
web class compile: 'webActivityVisibility: registry
 ^ ''('', registry activityVisibility, '' OR a.item_id=''''web-call-request'''')'''.
web class compile: 'activityPageFor: session before: cursor
 | registry limit items next |
 registry := self codexHost registry. registry validateSession: session. limit := 30.
 items := registry database: [ :db | | key sequences rows sql scope |
  key := registry one: ''SELECT client_key FROM loom_sessions WHERE id=?'' values: {session} on: db.
  key ifNil: [ ^ nil ].
  sequences := self activitySequencesFor: key before: cursor limit: limit + 1 on: db registry: registry.
  sequences ifEmpty: [ #() ] ifNotEmpty: [
   next := sequences size > limit ifTrue: [ (sequences at: limit) asInteger ].
   sequences := sequences first: (limit min: sequences size).
   sql := ''a.seq IN ('', ('','' join: (sequences collect: [ :each | ''?'' ])), '')''.
   scope := registry activityScopeFor: session managedOnly: true.
   rows := registry activitySummariesWhere: sql, scope first, '' ORDER BY a.seq DESC'' values: sequences, scope second on: db.
   rows collect: [ :row | self publicActivity: row on: db registry: registry ] ] ].
 self addChatRequestTextTo: items limit: 360.
 ^ Dictionary new at: ''items'' put: items asArray; at: ''nextBefore'' put: next; yourself'.
web class compile: 'chatRequestIdExpression
 ^ ''CASE WHEN s.id=''''main'''' AND a.item_id=''''web-call-request''''
  AND json_extract(c.request_json,''''$.activityDescription.source'''')=''''主对话''''
  AND json_extract(c.request_json,''''$.activityDescription.selector'''') IN
   (''''replyTo:usingContext:modes:'''',''''correctAndReplyTo:usingContext:publishCorrection:modes:'''',
    ''''replyTo:usingContext:mode:'''',''''correctAndReplyTo:usingContext:publishCorrection:mode:'''',
    ''''replyTo:usingContext:'''',''''correctAndReplyTo:usingContext:publishCorrection:'''')
  THEN json_extract(c.request_json,''''$.activityDescription.messageId'''') END'''.
web class compile: 'addChatRequestTextTo: items limit: limit
 "Take the public user text from the same source as the web conversation. Read the conversation store after releasing the registry."
 | byId ids rows |
 byId := Dictionary new.
 items do: [ :item | (item removeKey: ''chatMessageId'' ifAbsent: [ nil ]) ifNotNil: [ :id |
  (byId at: id ifAbsentPut: [ OrderedCollection new ]) add: item ] ].
 byId ifEmpty: [ ^ self ].
 ids := byId keys asArray.
 rows := self store database: [ :db | db execute: ''SELECT json_object(''''id'''',id,''''audio'''',audio_id,
  ''''caption'''',substr(json_extract(data,''''$.text''''),1,?)) FROM messages WHERE id IN ('',
  ('','' join: (ids collect: [ :id | ''?'' ])), '')'' values: {limit}, ids ].
 rows do: [ :line | | row id text |
  row := STONJSON fromString: line. id := row at: ''id''. text := (row at: ''caption'') ifNil: [ '''' ].
  (row at: ''audio'') ifNotNil: [
   (self conversation speechCorrectionAt: id) ifNotNil: [ :receipt |
    (receipt at: ''ok'' ifAbsent: [ false ]) ifTrue: [ | corrected |
     corrected := receipt at: ''text''.
     text := text isEmpty ifTrue: [ corrected ] ifFalse: [ text, String lf, corrected ] ] ] ].
  text ifNotEmpty: [ (byId at: id) do: [ :item | item at: ''text'' put: (text truncateTo: limit) ] ] ]'.
web class compile: 'activitySequencesFor: key before: cursor limit: limit on: db registry: registry
 | own related visibility ownerCursor originCursor args |
 visibility := self webActivityVisibility: registry.
 ownerCursor := cursor ifNil: [ '''' ] ifNotNil: [ '' AND o.seq<?'' ].
 originCursor := cursor ifNil: [ '''' ] ifNotNil: [ '' AND a.seq<?'' ].
 own := ''SELECT o.seq FROM loom_web_activity_owner o CROSS JOIN loom_activities a ON a.seq=o.seq
  WHERE o.client_key=?'', ownerCursor, '' AND '', visibility, '' ORDER BY o.seq DESC LIMIT ?''.
 related := ''SELECT a.seq FROM loom_activities a WHERE a.visible=0 AND json_extract(a.data,''''$.originClientKey'''')=?'',
  originCursor, '' AND json_extract(a.data,''''$.type'''')=''''loomActivity'''' AND '', visibility,
  '' ORDER BY a.seq DESC LIMIT ?''.
 args := cursor ifNil: [ {key. limit. key. limit. limit} ] ifNotNil: [ {key. cursor. limit. key. cursor. limit. limit} ].
 ^ db execute: ''SELECT seq FROM ('', own, '') UNION SELECT seq FROM ('', related, '') ORDER BY seq DESC LIMIT ?'' values: args'.
web class compile: 'publishedAnswerCondition
 "Only show the final item that also became the completed result. Earlier final-phase drafts stay private."
 ^ ''(c.state=''''completed'''' AND json_extract(c.result_json,''''$.ok'''')=1
  AND json_extract(c.result_json,''''$.text'''')=json_extract(a.data,''''$.text''''))'''.
web class compile: 'publishedAnswerAt: seq registry: registry on: db
 ^ (registry one: ''SELECT 1 FROM loom_activities a JOIN calls c ON a.call_id=c.request_id
  WHERE a.seq=? AND '', self publishedAnswerCondition values: {seq} on: db) notNil'.
web class compile: 'publicActivity: row on: db registry: registry
 | item kind phase role preview |
 item := self publicActivity: row. kind := row at: ''type''. phase := row at: ''phase''. role := ''activity''.
 (#(''callRequest'' ''subrequest'') includes: phase) ifTrue: [ role := ''request'' ].
 phase = ''answered'' ifTrue: [ role := ''response'' ].
 (kind = ''agentMessage'' and: [ phase = ''final_answer'' and: [
  self publishedAnswerAt: (row at: ''seq'') registry: registry on: db ] ]) ifTrue: [
   role := ''response''. item at: ''title'' put: ''最终答复'' ].
 (phase = ''callRequest'' or: [ kind = ''plan'' or: [ kind = ''agentMessage'' and: [
  phase = ''commentary'' or: [ role = ''response'' ] ] ] ]) ifTrue: [ preview := row at: ''text'' ].
 (registry webToolFor: row) ifNotNil: [ :tool | item at: ''tool'' put: tool ].
 (phase = ''callRequest'' and: [ (row at: ''sessionId'') = ''main'' ]) ifTrue: [
  item at: ''chatMessageId'' put: (registry one: ''SELECT '', self chatRequestIdExpression, registry activitySource,
   '' WHERE a.seq=?'' values: {row at: ''seq''} on: db) ].
 ^ item at: ''role'' put: role; at: ''kind'' put: (registry webActivityKindFor: row);
  at: ''phase'' put: phase; at: ''callId'' put: ((row at: ''id'') copyUpTo: $/);
  at: ''text'' put: preview; yourself'.
web class compile: 'publicActivity: row
 | item kind title status note tool |
 item := Dictionary new.
 #(''seq'' ''revision'' ''at'' ''type'' ''durationMs'') do: [ :key | item at: key put: (row at: key) ].
 kind := row at: ''type''. status := row at: ''status''.
 (row at: ''success'') == false ifTrue: [ status := ''failed'' ].
 title := row at: ''title''. tool := row at: ''tool''.
 title ifNil: [ title := kind caseOf: {
  [ ''agentMessage'' ] -> [
   (row at: ''phase'') = ''commentary'' ifTrue: [
    note := (row at: ''text'') trimBoth lines.
    note ifEmpty: [ ''更新进度'' ] ifNotEmpty: [ note first truncateTo: 100 ] ] ifFalse: [ ''整理回复'' ] ].
  [ ''reasoning'' ] -> [ ''分析任务'' ].
  [ ''plan'' ] -> [ ''更新计划'' ].
  [ ''contextCompaction'' ] -> [ ''整理上下文'' ].
  [ ''commandExecution'' ] -> [ ''运行命令'' ].
  [ ''fileChange'' ] -> [ ''更新文件'' ].
  [ ''webSearch'' ] -> [ ''检索资料'' ].
  [ ''dynamicToolCall'' ] -> [ (''调用工具 '', tool) trimRight ].
  [ ''mcpToolCall'' ] -> [ (''调用工具 '', tool) trimRight ] } otherwise: [ ''会话活动'' ] ].
 ^ item at: ''title'' put: title; at: ''status'' put: status; yourself'.
web class compile: 'activityDetailFor: session sequence: sequence
 | registry entry scope |
 registry := self codexHost registry.
 registry validateSession: session.
 scope := registry activityScopeFor: session managedOnly: true.
 "Only return user-facing text and structured operation metadata. Raw tool arguments,
  outputs, commands and reasoning bodies stay in the native activity store."
 entry := registry database: [ :db | registry record: ''SELECT json_object(
  ''''type'''',json_extract(a.data,''''$.type''''),
  ''''phase'''',json_extract(a.data,''''$.phase''''),
  ''''owner'''',s.id,''''origin'''','', registry activityOriginSession, '',
  ''''executionId'''',json_extract(a.data,''''$.executionId''''),
  ''''chatMessageId'''','', self chatRequestIdExpression, '',
  ''''text'''', CASE WHEN json_extract(a.data,''''$.type'''')=''''plan'''' OR
   (json_extract(a.data,''''$.type'''')=''''agentMessage'''' AND json_extract(a.data,''''$.phase'''')=''''commentary'''') OR
   (json_extract(a.data,''''$.type'''')=''''agentMessage'''' AND json_extract(a.data,''''$.phase'''')=''''final_answer''''
    AND '', self publishedAnswerCondition, '') OR
   (json_extract(a.data,''''$.type'''')=''''loomActivity'''' AND json_extract(a.data,''''$.phase'''') IN (''''callRequest'''',''''turnSilence'''',''''turnNetworkWait''''))
   THEN substr(json_extract(a.data,''''$.text''''),1,8000) END,
  ''''tool'''',substr(json_extract(a.data,''''$.tool''''),1,160),
  ''''server'''',substr(json_extract(a.data,''''$.server''''),1,128),
  ''''action'''',substr(COALESCE(json_extract(a.data,''''$.execution.action''''),json_extract(a.data,''''$.title'''')),1,160),
  ''''exit'''',json_extract(a.data,''''$.exitCode''''),
  ''''files'''',CASE WHEN json_type(a.data,''''$.changes'''')=''''array'''' THEN json_array_length(a.data,''''$.changes'''') END,
  ''''names'''',(SELECT json_group_array(path) FROM (SELECT substr(json_extract(f.value,''''$.path''''),-280) AS path
   FROM json_each(a.data,''''$.changes'''') f WHERE f.type=''''object'''' LIMIT 5)),
  ''''started'''',COALESCE(json_extract(a.data,''''$.execution.startedAt''''),json_extract(a.data,''''$.at'''')),
  ''''ended'''',json_extract(a.data,''''$.execution.endedAt''''),
  ''''checkpointAt'''',json_extract(a.data,''''$.execution.checkpointAt''''),
  ''''questions'''',CASE WHEN json_type(a.data,''''$.execution.questions'''')=''''array'''' THEN json_array_length(a.data,''''$.execution.questions'''') END,
  ''''status'''',CASE WHEN json_extract(a.data,''''$.success'''')=0 THEN ''''failed'''' ELSE
   coalesce(json_extract(a.data,''''$.execution.status''''),json_extract(a.data,''''$.status'''')) END,
  ''''selector'''',substr(json_extract(a.data,''''$.selector''''),1,160),
  ''''recoveryCount'''',json_extract(a.data,''''$.recoveryCount'''')
  )'', registry activitySource, '' WHERE a.seq=? AND '', (self webActivityVisibility: registry), scope first
  values: {sequence}, scope second on: db ].
 entry ifNil: [ ^ nil ].
 (entry at: ''phase'') = ''callRequest'' ifTrue: [
  entry at: ''text'' put: (LMCallQueueView displayArgumentSummary: (entry at: ''text'')) ].
 ((entry at: ''type'') = ''loomActivity'' and: [ (entry at: ''executionId'') notNil ]) ifTrue: [
  (LMExecutionActivity eventTitleFor: (entry at: ''phase'')) ifNotNil: [ :title | entry at: ''action'' put: title ] ].
 self addChatRequestTextTo: {entry} limit: 8000.
 ^ Dictionary new at: ''seq'' put: sequence; at: ''text'' put: (self publicActivityDetail: entry); yourself'.
web class compile: 'publicActivityDetail: entry
 | lines status phase origin owner |
 lines := OrderedCollection new.
 phase := entry at: ''phase''. origin := entry at: ''origin''. owner := entry at: ''owner''.
 (entry at: ''text'') ifNotNil: [ :text | text trimBoth ifNotEmpty: [ :note | lines add: note ] ].
 (entry at: ''action'') ifNotNil: [ :action | lines add: action ].
 (origin notNil and: [ owner notNil and: [ #(''subrequest'' ''answered'') includes: phase ] ]) ifTrue: [
  lines add: (phase = ''subrequest'' ifTrue: [ origin, '' 向 '', owner, '' 提问'' ] ifFalse: [ owner, '' 已答复 '', origin ]) ].
 (entry at: ''tool'') ifNotNil: [ :name | lines add: ''工具　'', name ].
 (entry at: ''server'') ifNotNil: [ :name | lines add: ''服务　'', name ].
 (entry at: ''selector'') ifNotNil: [ :name | lines add: ''消息名　'', name ].
 (entry at: ''exit'') ifNotNil: [ :code | lines add: ''退出码　'', code asString ].
 (entry at: ''files'') ifNotNil: [ :count | lines add: ''变更文件　'', count asString, '' 个'' ].
 (entry at: ''names'') do: [ :path | path ifNotNil: [ (path findTokens: ''/\'') ifNotEmpty: [ :parts | lines add: parts last ] ] ].
 (entry at: ''questions'') ifNotNil: [ :count | count > 0 ifTrue: [ lines add: ''子请求　'', count asString, '' 个'' ] ].
 (entry at: ''recoveryCount'') ifNotNil: [ :count | lines add: ''恢复次数　'', count asString ].
 (entry at: ''checkpointAt'') ifNotNil: [ :time | lines add: ''检查点已保存　'', (LMExecutionActivity localTime: time) ].
 (entry at: ''started'') ifNotNil: [ :time | lines add: ''开始　'', (LMExecutionActivity localTime: time) ].
 (entry at: ''ended'') ifNotNil: [ :time | lines add: ''结束　'', (LMExecutionActivity localTime: time) ].
 status := entry at: ''status''.
 lines add: (status caseOf: {
  [ ''completed'' ] -> [ ''已完成'' ]. [ ''inProgress'' ] -> [ ''进行中'' ].
  [ ''pending'' ] -> [ ''等待中'' ]. [ ''failed'' ] -> [ ''执行失败'' ].
  [ ''interrupted'' ] -> [ ''已中断'' ]. [ ''cancelled'' ] -> [ ''已取消'' ].
  [ ''recovering'' ] -> [ ''正在恢复'' ]. [ ''warning'' ] -> [ ''执行有异常'' ] }
  otherwise: [ status ifNil: [ ''状态未记录'' ] ]).
 ^ String lf join: lines'.
web class compile: 'settings
 ^ self codexHost settingsForClient: self conversation chatClient clientKey'.
web class compile: 'modeSettings
 ^ (self modeSelection: self store modeIds)
  at: ''conflicts'' put: LMConversationMode conflicts;
  at: ''modes'' put: (LMConversationMode all collect: [ :mode |
   Dictionary new at: ''id'' put: mode id; at: ''label'' put: mode label; yourself ]);
  yourself'.
web class compile: 'modeSelection: ids
 ^ Dictionary new at: ''selectedIds'' put: ids; at: ''selected'' put: (LMConversationMode legacyIdFor: ids); yourself'.
web class compile: 'selectModes: ids
 (LMConversationMode selectionErrorFor: ids) ifNotNil: [ :reason | ^ Dictionary new at: ''error'' put: reason; yourself ].
 ^ self modeSelection: (self store selectModes: ids)'.
web class compile: 'selectMode: identifier
 (LMConversationMode all anySatisfy: [ :mode | mode id = identifier ]) ifFalse: [ ^ nil ].
 ^ self selectModes: (LMConversationMode idsForLegacyMode: identifier)'.
web class compile: 'toolbarStatus
 | options current model usage contextPercent weekly |
 options := self settings.
 current := options at: ''current''.
 model := (options at: ''models'') detect: [ :entry | (entry at: ''id'') = (current at: ''model'') ].
 usage := self codexHost usageFor: self conversation chatClient.
 contextPercent := (usage at: ''context'' ifAbsent: [ nil ]) ifNotNil: [ :context | | recent window |
  recent := context at: ''recent'' ifAbsent: [ nil ].
  window := context at: ''window'' ifAbsent: [ nil ].
  (recent isNumber and: [ window isNumber and: [ window > 0 ] ])
   ifTrue: [ self percentage: 100 * recent / window ] ].
 weekly := (usage at: ''weekly'' ifAbsent: [ nil ]) ifNotNil: [ :limit |
  self percentage: (limit at: ''usedPercent'' ifAbsent: [ nil ]) ].
 ^ Dictionary new
  at: ''current'' put: current;
  at: ''modelLabel'' put: (model at: ''label'');
  at: ''paused'' put: self conversation chatClient isPaused;
  at: ''contextPercent'' put: contextPercent;
  at: ''weeklyPercent'' put: weekly;
  at: ''canRotate'' put: ((options at: ''threadId'') notNil and: [ self conversation isIdleForWebRotation ]);
  yourself'.
web class compile: 'percentage: value
 ^ value isNumber ifTrue: [ ((value max: 0) min: 100) rounded ]'.
web class compile: 'saveSettings: values
 | host thread |
 values isDictionary ifFalse: [ self error: ''Codex 设置格式无效。'' ].
 thread := values at: ''threadId'' ifAbsent: [ nil ].
 (thread isString and: [ thread isNotEmpty ]) ifFalse: [ self error: ''当前 Codex 会话尚未建立。'' ].
 host := self codexHost.
 "Reuse the native configure handler. It validates the combination and active thread in the settings store."
 host performRequest: (Dictionary new
  at: ''id'' put: UUID new asString; at: ''action'' put: ''configure'';
  at: ''clientKey'' put: self conversation chatClient clientKey; at: ''prompt'' put: (STONJSON toString: values);
  yourself).
 ^ self settings'.
web class compile: 'newConversation
 self conversation rotateWebCodexConversation.
 ^ self toolbarStatus'.
LMConversation compile: 'isIdleForWebRotation
 | jobs |
 (self isProcessing or: [ client activeRequestId notNil ]) ifTrue: [ ^ false ].
 ^ (self pendingInputs anySatisfy: [ :input | | audioId job |
  audioId := input at: ''audioId'' ifAbsent: [ nil ].
  audioId ifNil: [ true ] ifNotNil: [
   jobs ifNil: [ jobs := LMVoice jobsById: LMVoice index ].
   job := jobs at: audioId ifAbsent: [ nil ].
   job notNil and: [
    (#(''draft'' ''queued'' ''preparing'' ''uploading'' ''processing'') includes: (job at: ''state''))
     or: [ (LMVoice transcribedText: job) isNotEmpty ] ] ] ]) not'.
LMConversation compile: 'rotateWebCodexConversation
 ^ mutex critical: [
  self isIdleForWebRotation ifFalse: [ self error: ''请等当前消息处理完毕后再重置模型上下文。'' ].
  client threadId ifNotNil: [ LoomSessions rotate: self chatId ] ]'.
web class compile: 'recordsWithLimit: limit
 ^ self recordsWithLimit: limit before: nil'.
web class compile: 'recordsWithLimit: limit before: before
 | selection parameters |
 before
  ifNil: [
   selection := ''SELECT id, sequence, data FROM messages WHERE json_extract(data, ''''$.replyTo'''') IS NULL ORDER BY sequence DESC LIMIT ?''.
   parameters := { limit } ]
  ifNotNil: [
   selection := ''SELECT id, sequence, data FROM messages WHERE json_extract(data, ''''$.replyTo'''') IS NULL AND sequence < ? ORDER BY sequence DESC LIMIT ?''.
   parameters := { before. limit } ].
 ^ self store database: [ :db |
  (db execute: ''SELECT json_object(
    ''''sequence'''', m.sequence, ''''message'''', json(m.data), ''''reply'''', json(r.data),
    ''''feedback'''', json(f.data),
    ''''progress'''', json((SELECT json_group_array(json(updateRow)) FROM (
     SELECT json_object(''''id'''', p.id, ''''text'''', json_extract(p.data,''''$.text''''), ''''at'''', json_extract(p.data,''''$.createdAt''''),
      ''''afterFinal'''', julianday(json_extract(p.data,''''$.createdAt'''')) > julianday(json_extract(r.data,''''$.completedAt''''))) AS updateRow
     FROM messages p WHERE json_extract(p.data,''''$.replyTo'''')=m.id ORDER BY p.sequence))),
    ''''attachments'''', json((SELECT json_group_array(json(attachment)) FROM (
     SELECT json_object(''''id'''',a.id,''''name'''',json_extract(a.data,''''$.name'''')) AS attachment
     FROM json_each(m.data,''''$.attachmentIds'''') AS ids
     JOIN attachments a ON a.id=ids.value AND a.message_id=m.id ORDER BY ids.key))))
   FROM ('', selection, '') AS m
   LEFT JOIN replies r ON r.id=m.id LEFT JOIN reply_feedback f ON f.message_id=r.id
   ORDER BY m.sequence'' values: parameters)
   collect: [ :row | STONJSON fromString: row ] ]'.
web class compile: 'stateWithLimit: limit
 | conversation ids page |
 conversation := self conversation.
 ids := conversation displayMessageIds.
 page := self pageWithLimit: limit before: nil displayIds: ids.
 ^ page at: ''activities'' put: (Array new: 0);
  at: ''busy'' put: (conversation isProcessing or: [ conversation nextInput notNil ]);
  at: ''activeMessageId'' put: ids first; at: ''suspendedMessageId'' put: ids second;
  at: ''latestReplyId'' put: self latestReplyId; yourself'.
web class compile: 'latestReplyId
 ^ self store database: [ :db |
  (db execute: ''SELECT id FROM replies ORDER BY rowid DESC LIMIT 1'')
   ifEmpty: [ nil ] ifNotEmpty: [ :rows | rows first ] ]'.
web class compile: 'pageWithLimit: limit before: before
 ^ self pageWithLimit: limit before: before displayIds: self conversation displayMessageIds'.
web class compile: 'pageWithLimit: limit before: before displayIds: ids
 | rows count nextBefore |
 count := limit isInteger ifTrue: [ (limit max: 1) min: 200 ] ifFalse: [ 50 ].
 rows := self recordsWithLimit: count + 1 before: before.
 rows size > count ifTrue: [
  rows := rows allButFirst.
  nextBefore := rows first at: ''sequence'' ].
 ^ Dictionary new at: ''messages'' put: (self messagesFromRecords: rows displayIds: ids);
  at: ''nextBefore'' put: nextBefore; yourself'.
web class compile: 'messagesFromRecords: rows
 ^ self messagesFromRecords: rows displayIds: self conversation displayMessageIds'.
web class compile: 'messagesFromRecords: rows displayIds: ids
 | conversation current suspended jobs messages |
 conversation := self conversation.
 current := ids first. suspended := ids second.
 messages := OrderedCollection new.
 rows do: [ :row | | message id sequence user reply audioId attachments corrections canQueue followUps |
  message := row at: ''message''.
  id := message at: ''id''.
  sequence := row at: ''sequence''.
  (message at: ''role'' ifAbsent: [ nil ]) = ''assistant'' ifTrue: [
   messages add: (Dictionary new at: ''id'' put: id, ''-assistant''; at: ''role'' put: ''assistant'';
    at: ''sequence'' put: sequence; at: ''text'' put: (message at: ''text'');
    at: ''at'' put: (message at: ''createdAt''); at: ''ok'' put: true; yourself) ] ifFalse: [
   reply := row at: ''reply''.
   attachments := (row at: ''attachments'') ifEmpty: [ Array new: 0 ].
   corrections := message at: ''corrections'' ifAbsent: [ #() ].
   user := Dictionary new at: ''id'' put: id, ''-user''; at: ''role'' put: ''user'';
    at: ''sequence'' put: sequence;
    at: ''text'' put: (message at: ''text'' ifAbsent: [ '''' ]);
    at: ''at'' put: (message at: ''createdAt'' ifAbsent: [ nil ]);
    at: ''attachments'' put: attachments;
    at: ''corrections'' put: (corrections isArray ifTrue: [ corrections select: #isString ] ifFalse: [ #() ]);
    yourself.
   message at: ''board'' ifPresent: [ :ref | user at: ''board'' put: ref ].
   reply ifNil: [ user at: ''cancellable'' put: true ].
   (reply notNil and: [ reply at: ''cancelled'' ifAbsent: [ false ] ])
    ifTrue: [ user at: ''cancelled'' put: true ].
   (reply isNil and: [ current = id ]) ifTrue: [ user at: ''processing'' put: true ].
   (reply isNil and: [ suspended = id ]) ifTrue: [ user at: ''waitingToResume'' put: true ].
   canQueue := true.
   audioId := message at: ''audioId'' ifAbsent: [ nil ].
   audioId ifNotNil: [ | job audio |
    jobs ifNil: [ jobs := LMVoice jobsById: LMVoice index ].
    job := jobs at: audioId ifAbsent: [ nil ].
    audio := self addAudio: job id: audioId
     correction: (conversation speechCorrectionAt: id) awaitingReply: reply isNil to: user.
    canQueue := (audio at: ''state'') ~= ''correctionFailed'' and: [ LMVoice canQueueJob: job ] ].
   (reply isNil and: [ current ~= id and: [ suspended ~= id and: [ canQueue ] ] ]) ifTrue: [
    user at: ''queued'' put: true.
    (message at: ''priority'' ifAbsent: [ false ]) == true ifTrue: [ user at: ''priority'' put: true ] ].
   messages add: user.
   followUps := OrderedCollection new.
   (row at: ''progress'' ifAbsent: [ #() ]) do: [ :update |
    ((update at: ''afterFinal'') = 1 ifTrue: [ followUps ] ifFalse: [ messages ]) add: (Dictionary new
     at: ''id'' put: (update at: ''id''), ''-assistant''; at: ''role'' put: ''assistant''; at: ''replyTo'' put: id;
     at: ''sequence'' put: sequence; at: ''text'' put: (update at: ''text''); at: ''at'' put: (update at: ''at''); at: ''ok'' put: true; yourself) ].
   (reply notNil and: [ (reply at: ''cancelled'' ifAbsent: [ false ]) not ]) ifTrue: [
     messages add: (Dictionary new at: ''id'' put: id, ''-assistant''; at: ''role'' put: ''assistant'';
      at: ''sequence'' put: sequence;
      at: ''text'' put: (reply at: ''text'' ifAbsent: [ '''' ]);
      at: ''at'' put: (reply at: ''completedAt'' ifAbsent: [ nil ]);
      at: ''ok'' put: (reply at: ''ok'' ifAbsent: [ true ]); yourself).
     (messages last at: ''ok'') ifTrue: [
      messages last at: ''feedback'' put: (row at: ''feedback'' ifAbsent: [ nil ]) ] ].
   messages addAll: followUps ] ].
 ^ messages asArray'.
web class compile: 'addAudio: job id: id correction: correction awaitingReply: awaiting to: entry
 | state reason transcript original caption audio |
 state := job ifNil: [ ''missing'' ] ifNotNil: [ job at: ''state'' ].
 reason := (LMVoice transcriptionStatus: job) ifEmpty: [ nil ].
 transcript := LMVoice transcribedText: job.
 (#(''missing'' ''failed'' ''unknown'' ''completed'') includes: state) ifFalse: [ reason := nil ].
 correction
  ifNil: [
   (awaiting and: [ transcript isNotEmpty ]) ifTrue: [
    (entry at: ''processing'' ifAbsent: [ false ]) ifTrue: [ state := ''correcting'' ].
    transcript := ''''. reason := nil ] ]
  ifNotNil: [
   (correction at: ''ok'')
    ifTrue: [ state := ''corrected''. transcript := correction at: ''text''. reason := nil ]
    ifFalse: [ state := ''correctionFailed''. reason := ''纠正失败'' ] ].
 caption := entry at: ''text''.
 transcript ifNotEmpty: [ entry at: ''text'' put: (caption
  ifEmpty: [ transcript ] ifNotEmpty: [ caption, String lf, transcript ]) ].
 original := self originalAudioFile: job id: id.
 audio := Dictionary new at: ''id'' put: id; at: ''state'' put: state;
  at: ''error'' put: reason; at: ''playable'' put: original notNil; yourself.
 (LMVoice durationSecondsFor: job) ifNotNil: [ :seconds | audio at: ''durationSeconds'' put: seconds ].
 entry at: ''audio'' put: audio.
 ^ audio'.
web class compile: 'submitText: text files: paths
 ^ self submitText: text files: paths priority: false'.
web class compile: 'submitText: text files: paths priority: priority
 ^ self conversation submit: text files: paths priority: priority'.
(web class includesSelector: #correctMessage:text:) ifTrue: [ web class removeSelector: #correctMessage:text: ].
web class compile: 'prioritizeMessage: id
 ^ self conversation prioritizeMessage: id'.
web class compile: 'cancelMessage: id
 ^ self conversation cancelMessage: id'.
web class compile: 'saveReplyFeedback: change forMessage: id
 ^ self store saveReplyFeedback: change forMessage: id'.
web class compile: 'submitAudioFile: path text: text
 ^ self submitAudioFile: path text: text files: #()'.
web class compile: 'submitAudioFile: path text: text files: paths
 ^ self submitAudioFile: path text: text files: paths priority: false'.
web class compile: 'submitAudioFile: path text: text files: paths priority: priority
 ^ self conversation submitAudioFile: path text: text files: paths priority: priority'.
LMConversation compile: 'submitAudioFile: path text: text
 ^ self submitAudioFile: path text: text files: #()'.
LMConversation compile: 'submitAudioFile: path text: text files: paths
 ^ self submitAudioFile: path text: text files: paths priority: false'.
LMConversation compile: 'submitAudioFile: path text: text files: paths priority: priority
 | receipt |
 (text isString and: [ text size <= 50000 ]) ifFalse: [ self error: ''消息内容无效'' ].
 ^ mutex critical: [
  paths do: [ :each |
   each asFileReference isFile ifFalse: [ self error: ''附件必须是可读取的文件。'' ] ].
  receipt := LMVoice await: (LMVoice request: ''import'' options: (Dictionary new at: ''file'' put: path; yourself)).
  (receipt at: ''ok'') ifFalse: [ self error: (receipt at: ''error'') ].
  self submitAudio: (receipt at: ''audioId'') text: text files: paths priority: priority ]'.
web class compile: 'attachmentInfo: id
 | conversation attachment file expected |
 (id isString and: [ id isNotEmpty ]) ifFalse: [ ^ nil ].
 conversation := self conversation.
 attachment := self store database: [ :db |
  (db execute: ''SELECT a.data FROM attachments a JOIN messages m ON m.id=a.message_id WHERE a.id=?''
   values: { id }) ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ] ].
 attachment ifNil: [ ^ nil ].
 expected := conversation directory / ''attachments'' / (attachment at: ''id'').
 file := conversation fileForAttachment: attachment.
 (file parent = expected and: [ file isFile ]) ifFalse: [ ^ nil ].
 ^ Dictionary new at: ''path'' put: file fullName; at: ''name'' put: (attachment at: ''name''); yourself'.
web class compile: 'audioInfo: id
 | known file |
 (id isString and: [ id isNotEmpty ]) ifFalse: [ ^ nil ].
 known := self store database: [ :db |
  (db execute: ''SELECT 1 FROM messages WHERE audio_id=? LIMIT 1'' values: { id }) isNotEmpty ].
 known ifFalse: [ ^ nil ].
 file := self originalAudioFile: (LMVoice job: id) id: id.
 ^ file ifNotNil: [
  Dictionary new at: ''path'' put: file fullName; at: ''name'' put: file basename; yourself ]'.
web class compile: 'originalAudioFile: job id: id
 | name directory file |
 name := job ifNotNil: [ job at: ''original'' ifAbsent: [ nil ] ].
 name ifNil: [ ^ nil ].
 directory := LMVoice directory / id.
 file := directory resolve: name.
 ^ (file parent = directory and: [ file isFile ]) ifTrue: [ file ]'.
'Loom web conversation adapter installed'
