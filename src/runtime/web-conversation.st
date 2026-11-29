"Project the existing Loom conversation for an authenticated local web client."
| web |
web := (Object << #LMWebConversation slots: #(); package: 'Loom-Conversation') install.
web class compile: 'conversation
 ^ Smalltalk globals at: #LoomConversation'.
web class compile: 'store
 self conversation waitForStorage.
 ^ Smalltalk globals at: #LoomConversationStore'.
web class compile: 'recordsWithLimit: limit
 ^ self store database: [ :db |
  (db execute: ''SELECT json_object(
    ''''message'''', json(m.data), ''''reply'''', json(r.data),
    ''''attachments'''', json((SELECT json_group_array(json(attachment)) FROM (
     SELECT json_object(''''id'''',a.id,''''name'''',json_extract(a.data,''''$.name'''')) AS attachment
     FROM json_each(m.data,''''$.attachmentIds'''') AS ids
     JOIN attachments a ON a.id=ids.value AND a.message_id=m.id ORDER BY ids.key))))
   FROM (SELECT id, sequence, data FROM messages ORDER BY sequence DESC LIMIT ?) AS m
   LEFT JOIN replies r ON r.id=m.id ORDER BY m.sequence'' values: { limit })
   collect: [ :row | STONJSON fromString: row ] ]'.
web class compile: 'stateWithLimit: limit
 | conversation host registry current rows jobs messages busy count |
 conversation := self conversation.
 host := Smalltalk globals at: #LoomNativeCodexHost.
 registry := host registry.
 count := limit isInteger ifTrue: [ (limit max: 1) min: 200 ] ifFalse: [ 50 ].
 rows := self recordsWithLimit: count.
 current := conversation instVarNamed: #currentId.
 messages := OrderedCollection new.
 rows do: [ :row | | message id user reply audioId attachments showPending |
  message := row at: ''message''.
  id := message at: ''id''.
  reply := row at: ''reply''.
  attachments := (row at: ''attachments'') ifEmpty: [ Array new: 0 ].
  user := Dictionary new at: ''id'' put: id, ''-user''; at: ''role'' put: ''user'';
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
      at: ''text'' put: '''';
      at: ''at'' put: nil; at: ''pending'' put: true; yourself) ] ]
   ifNotNil: [
    messages add: (Dictionary new at: ''id'' put: id, ''-assistant''; at: ''role'' put: ''assistant'';
     at: ''text'' put: (reply at: ''text'' ifAbsent: [ '''' ]);
     at: ''at'' put: (reply at: ''completedAt'' ifAbsent: [ nil ]);
     at: ''ok'' put: (reply at: ''ok'' ifAbsent: [ true ]); yourself) ] ].
 busy := conversation isProcessing or: [ conversation nextInput notNil ].
 ^ Dictionary new at: ''messages'' put: messages asArray copy;
  at: ''activities'' put: (self activitiesFrom: registry) copy; at: ''busy'' put: busy; yourself'.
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
web class compile: 'activitiesFrom: registry
 | page |
 page := registry activitySummariesBefore: nil limit: 40 session: LoomSessions mainId managedOnly: true.
 ^ ((page at: ''items'') reject: [ :row |
  (row at: ''type'') = ''agentMessage'' and: [ (row at: ''phase'') ~= ''commentary'' ] ])
   collect: [ :row | self activitySummary: row ]'.
web class compile: 'activitySummary: row
 | type title |
 "Expose public progress and operation labels. Detailed tool inputs, results, and code stay in GT."
 type := row at: ''type''.
 title := type caseOf: {
  [ ''agentMessage'' ] -> [ ''进展'' ].
  [ ''reasoning'' ] -> [ ''思考'' ].
  [ ''contextCompaction'' ] -> [ ''压缩上下文'' ].
  [ ''plan'' ] -> [ ''计划'' ].
  [ ''commandExecution'' ] -> [ ''执行命令'' ].
  [ ''fileChange'' ] -> [ ''编辑文件'' ].
  [ ''webSearch'' ] -> [ ''查询资料'' ].
  [ ''loomActivity'' ] -> [ (row at: ''title'') ifNil: [ ''Loom 活动'' ] ] }
  otherwise: [ ''使用工具'' ].
 ^ Dictionary new at: ''id'' put: (row at: ''id''); at: ''title'' put: title;
  at: ''text'' put: (type = ''agentMessage'' ifTrue: [ row at: ''text'' ] ifFalse: [ '''' ]);
  at: ''status'' put: (row at: ''status''); at: ''at'' put: (row at: ''at''); yourself'.
web class compile: 'submitText: text files: paths
 ^ self conversation submit: text files: paths'.
web class compile: 'submitAudioFile: path text: text
 ^ self conversation submitAudioFile: path text: text'.
LMConversation compile: 'submitAudioFile: path text: text
 | receipt |
 (text isString and: [ text size <= 50000 ]) ifFalse: [ self error: ''消息内容无效'' ].
 ^ mutex critical: [
  (self isProcessing or: [ self nextInput notNil ]) ifTrue: [ self error: ''请等当前消息处理完成后再发送'' ].
  receipt := LMVoice await: (LMVoice request: ''import'' options: (Dictionary new at: ''file'' put: path; yourself)).
  (receipt at: ''ok'') ifFalse: [ self error: (receipt at: ''error'') ].
  self submitAudio: (receipt at: ''audioId'') text: text ]'.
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
