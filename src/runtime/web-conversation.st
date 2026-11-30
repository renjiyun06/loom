"Project the existing Loom conversation for an authenticated local web client."
| web |
web := (Object << #LMWebConversation slots: #(); package: 'Loom-Conversation') install.
web class compile: 'conversation
 ^ Smalltalk globals at: #LoomConversation'.
web class compile: 'store
 self conversation waitForStorage.
 ^ Smalltalk globals at: #LoomConversationStore'.
web class compile: 'codexHost
 | host |
 host := Smalltalk globals at: #LoomNativeCodexHost ifAbsent: [ self error: ''Codex 配置正在加载。'' ].
 host isStopping ifTrue: [ self error: ''Loom 正在退出。'' ].
 ^ host'.
web class compile: 'settings
 ^ self codexHost settingsForClient: LoomCodex clientKey'.
web class compile: 'toolbarStatus
 | options current model usage contextPercent weekly |
 options := self settings.
 current := options at: ''current''.
 model := (options at: ''models'') detect: [ :entry | (entry at: ''id'') = (current at: ''model'') ].
 usage := self codexHost usageForMain.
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
  at: ''clientKey'' put: LoomCodex clientKey; at: ''prompt'' put: (STONJSON toString: values);
  yourself).
 ^ self settings'.
web class compile: 'newConversation
 self conversation rotateWebCodexConversation.
 ^ self toolbarStatus'.
LMConversation compile: 'isIdleForWebRotation
 | jobs |
 (self isProcessing or: [ LoomCodex activeRequestId notNil ]) ifTrue: [ ^ false ].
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
  self isIdleForWebRotation ifFalse: [ self error: ''请等当前消息处理完毕后再新开会话。'' ].
  ((LMWebConversation settings at: ''threadId'') notNil) ifTrue: [ LoomSessions rotate: #main ] ]'.
web class compile: 'recordsWithLimit: limit
 ^ self recordsWithLimit: limit before: nil'.
web class compile: 'recordsWithLimit: limit before: before
 | selection parameters |
 before
  ifNil: [
   selection := ''SELECT id, sequence, data FROM messages ORDER BY sequence DESC LIMIT ?''.
   parameters := { limit } ]
  ifNotNil: [
   selection := ''SELECT id, sequence, data FROM messages WHERE sequence < ? ORDER BY sequence DESC LIMIT ?''.
   parameters := { before. limit } ].
 ^ self store database: [ :db |
  (db execute: ''SELECT json_object(
    ''''sequence'''', m.sequence, ''''message'''', json(m.data), ''''reply'''', json(r.data),
    ''''attachments'''', json((SELECT json_group_array(json(attachment)) FROM (
     SELECT json_object(''''id'''',a.id,''''name'''',json_extract(a.data,''''$.name'''')) AS attachment
     FROM json_each(m.data,''''$.attachmentIds'''') AS ids
     JOIN attachments a ON a.id=ids.value AND a.message_id=m.id ORDER BY ids.key))))
   FROM ('', selection, '') AS m
   LEFT JOIN replies r ON r.id=m.id ORDER BY m.sequence'' values: parameters)
   collect: [ :row | STONJSON fromString: row ] ]'.
web class compile: 'stateWithLimit: limit
 | conversation page |
 page := self pageWithLimit: limit before: nil.
 conversation := self conversation.
 ^ page at: ''activities'' put: (Array new: 0);
  at: ''busy'' put: (conversation isProcessing or: [ conversation nextInput notNil ]);
  at: ''latestReplyId'' put: self latestReplyId; yourself'.
web class compile: 'sessionOverview
 | host pending |
 host := self codexHost.
 pending := host pendingCalls.
 ^ host registry webSessionOverviewRows collect: [ :record | | state |
  host runningStateFor: record pending: pending.
  state := record at: ''runState''.
  (state = ''idle'' and: [ (record at: ''state'') ~= ''bound'' ]) ifTrue: [ state := ''unbound'' ].
  Dictionary new at: ''id'' put: (record at: ''id''); at: ''state'' put: state;
   at: ''activity'' put: (self overviewActivityFor: record); yourself ]'.
web class compile: 'overviewActivityFor: record
 | sequence |
 sequence := record at: ''callSeq''.
 sequence ifNil: [ ^ nil ].
 ^ Dictionary new at: ''seq'' put: sequence;
  at: ''text'' put: (self overviewActivityTextFor: record); yourself'.
web class compile: 'overviewActivityTextFor: record
 | phase type status |
 (record at: ''action'') = ''newConversation'' ifTrue: [ ^ ''已切换会话'' ].
 (record at: ''callState'') = ''completed'' ifTrue: [
  (record at: ''needsRecovery'') = 1 ifTrue: [ ^ ''等待恢复'' ].
  (record at: ''partialFailure'') = 1 ifTrue: [ ^ ''已交回结果'' ].
  (record at: ''ok'') = 1 ifTrue: [ ^ ''处理完成'' ].
  (#(''interrupted'' ''cancelled'') includes: (record at: ''turnStatus'')) ifTrue: [ ^ ''处理已中断'' ].
  ^ ''处理未完成'' ].
 (record at: ''runState'') = ''idle'' ifTrue: [ ^ ''处理未完成'' ].
 phase := record at: ''phase''.
 type := record at: ''type''.
 status := record at: ''status''.
 type = ''loomActivity'' ifTrue: [
  ^ phase caseOf: {
   [ ''turnSilence'' ] -> [ ''等待处理进展'' ].
   [ ''turnNetworkWait'' ] -> [ status = ''inProgress'' ifTrue: [ ''等待网络恢复'' ] ifFalse: [ ''网络等待已结束'' ] ].
   [ ''callRecovery'' ] -> [ ''正在恢复任务'' ].
   [ ''subrequest'' ] -> [ ''等待子会话答复'' ].
   [ ''answered'' ] -> [ ''已收到子会话答复'' ] }
   otherwise: [ ''正在处理消息'' ] ].
 ^ type caseOf: {
  [ ''reasoning'' ] -> [ ''正在思考'' ].
  [ ''agentMessage'' ] -> [ phase = ''final_answer'' ifTrue: [ ''正在整理回复'' ] ifFalse: [ ''正在更新进度'' ] ].
  [ ''plan'' ] -> [ ''正在规划'' ].
  [ ''dynamicToolCall'' ] -> [ ''正在使用工具'' ].
  [ ''mcpToolCall'' ] -> [ ''正在使用工具'' ].
  [ ''commandExecution'' ] -> [ ''正在运行命令'' ].
  [ ''fileChange'' ] -> [ ''正在更新文件'' ].
  [ ''webSearch'' ] -> [ ''正在检索资料'' ].
  [ ''contextCompaction'' ] -> [ ''正在整理上下文'' ] }
  otherwise: [ (record at: ''recovering'') = 1 ifTrue: [ ''正在恢复任务'' ] ifFalse: [ ''正在处理消息'' ] ]'.
web class compile: 'latestReplyId
 ^ self store database: [ :db |
  (db execute: ''SELECT id FROM replies ORDER BY rowid DESC LIMIT 1'')
   ifEmpty: [ nil ] ifNotEmpty: [ :rows | rows first ] ]'.
web class compile: 'pageWithLimit: limit before: before
 | rows count nextBefore |
 count := limit isInteger ifTrue: [ (limit max: 1) min: 200 ] ifFalse: [ 50 ].
 rows := self recordsWithLimit: count + 1 before: before.
 rows size > count ifTrue: [
  rows := rows allButFirst.
  nextBefore := rows first at: ''sequence'' ].
 ^ Dictionary new at: ''messages'' put: (self messagesFromRecords: rows);
  at: ''nextBefore'' put: nextBefore; yourself'.
web class compile: 'messagesFromRecords: rows
 | conversation current jobs messages |
 conversation := self conversation.
 current := conversation instVarNamed: #currentId.
 messages := OrderedCollection new.
 rows do: [ :row | | message id sequence user reply audioId attachments showPending |
  message := row at: ''message''.
  id := message at: ''id''.
  sequence := row at: ''sequence''.
  reply := row at: ''reply''.
  attachments := (row at: ''attachments'') ifEmpty: [ Array new: 0 ].
  user := Dictionary new at: ''id'' put: id, ''-user''; at: ''role'' put: ''user'';
   at: ''sequence'' put: sequence;
   at: ''text'' put: (message at: ''text'' ifAbsent: [ '''' ]);
   at: ''at'' put: (message at: ''createdAt'' ifAbsent: [ nil ]);
   at: ''attachments'' put: attachments; yourself.
  showPending := current = id.
  audioId := message at: ''audioId'' ifAbsent: [ nil ].
  audioId ifNotNil: [ | audio |
   jobs ifNil: [ jobs := LMVoice jobsById: LMVoice index ].
   audio := self addAudio: (jobs at: audioId ifAbsent: [ nil ]) id: audioId
    correction: (conversation speechCorrectionAt: id) awaitingReply: reply isNil to: user.
   (#(''correcting'' ''correctionFailed'') includes: (audio at: ''state'')) ifTrue: [ showPending := false ] ].
  messages add: user.
  reply
   ifNil: [
    showPending ifTrue: [
     messages add: (Dictionary new at: ''id'' put: id, ''-assistant''; at: ''role'' put: ''assistant'';
      at: ''sequence'' put: sequence;
      at: ''text'' put: '''';
      at: ''at'' put: nil; at: ''pending'' put: true; yourself) ] ]
   ifNotNil: [
    messages add: (Dictionary new at: ''id'' put: id, ''-assistant''; at: ''role'' put: ''assistant'';
     at: ''sequence'' put: sequence;
     at: ''text'' put: (reply at: ''text'' ifAbsent: [ '''' ]);
     at: ''at'' put: (reply at: ''completedAt'' ifAbsent: [ nil ]);
     at: ''ok'' put: (reply at: ''ok'' ifAbsent: [ true ]); yourself) ] ].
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
    state := ''correcting''. transcript := ''''. reason := nil ] ]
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
 entry at: ''audio'' put: audio.
 ^ audio'.
web class compile: 'submitText: text files: paths
 ^ self conversation submit: text files: paths'.
web class compile: 'submitAudioFile: path text: text
 ^ self submitAudioFile: path text: text files: #()'.
web class compile: 'submitAudioFile: path text: text files: paths
 ^ self conversation submitAudioFile: path text: text files: paths'.
LMConversation compile: 'submitAudioFile: path text: text
 ^ self submitAudioFile: path text: text files: #()'.
LMConversation compile: 'submitAudioFile: path text: text files: paths
 | receipt |
 (text isString and: [ text size <= 50000 ]) ifFalse: [ self error: ''消息内容无效'' ].
 ^ mutex critical: [
  (self isProcessing or: [ self nextInput notNil ]) ifTrue: [ self error: ''请等当前消息处理完成后再发送'' ].
  paths do: [ :each |
   each asFileReference isFile ifFalse: [ self error: ''附件必须是可读取的文件。'' ] ].
  receipt := LMVoice await: (LMVoice request: ''import'' options: (Dictionary new at: ''file'' put: path; yourself)).
  (receipt at: ''ok'') ifFalse: [ self error: (receipt at: ''error'') ].
  self submitAudio: (receipt at: ''audioId'') text: text files: paths ]'.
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
