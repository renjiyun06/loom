"Conversation SQLite schema and attachment files."
| store |
store := (Object << #LMConversationStore slots: #(#directory #mutex #revision); package: 'Loom-Conversation') install.
#(appendCorrection:forMessage: correctionsForMessage:) do: [ :selector |
 (store includesSelector: selector) ifTrue: [ store removeSelector: selector ] ].
store class compile: 'isImageExtension: extension
 ^ #(''png'' ''jpg'' ''jpeg'' ''gif'' ''bmp'') includes: extension asLowercase'.
store compile: 'directory: file
 directory := file.
mutex := Mutex new.
revision := UUID new asString.'.
store compile: 'revision
 ^ revision'.
store compile: 'databaseFile
 "For read-only history queries. messages and replies join by id, attachments and reply_feedback by message_id. Text and feedback are in the respective JSON data columns. For recordings, the corrected text is in LMConversation>>speechCorrectionFile:."
 ^ directory / ''conversation.sqlite'''.
store compile: 'database: operation
 ^ mutex critical: [
 LMExecution nativeStateCritical: [
  LMSqliteDatabase new during: operation on: self databaseFile ] ]'.
store compile: 'initializeStorage
 directory ensureCreateDirectory.
self database: [ :db |
 #(''PRAGMA journal_mode=WAL''
   ''CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY)''
   ''CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, audio_id TEXT UNIQUE, data TEXT NOT NULL)''
   ''CREATE TABLE IF NOT EXISTS replies (id TEXT PRIMARY KEY REFERENCES messages(id), data TEXT NOT NULL)''
   ''CREATE TABLE IF NOT EXISTS staged_browser_replies (id TEXT PRIMARY KEY REFERENCES messages(id), data TEXT NOT NULL)''
   ''CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id), data TEXT NOT NULL)''
   ''CREATE INDEX IF NOT EXISTS attachments_message ON attachments(message_id)'') do: [ :sql | db execute: sql ].
 db execute: ''CREATE INDEX IF NOT EXISTS messages_reply_to ON messages(json_extract(data, ''''$.replyTo''''), sequence)''.
 db transaction: [
  self initializeProjectLinksOn: db.
  self initializeReplyFeedbackOn: db.
  (db execute: ''SELECT 1 FROM metadata WHERE key=''''legacy-imported'''''') ifEmpty: [
   (self legacyRecords: ''inputs'') do: [ :each | self insertMessage: each on: db ].
   (self legacyRecords: ''replies'') do: [ :each | self saveReply: each on: db ].
   db execute: ''INSERT INTO metadata VALUES (''''legacy-imported'''')'' ] ] ]'.
store compile: 'initializeProjectLinks
 self database: [ :db | db transaction: [ self initializeProjectLinksOn: db ] ]'.
store compile: 'initializeProjectLinksOn: db
 db execute: ''CREATE TABLE IF NOT EXISTS message_projects (
   message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
   project_id TEXT NOT NULL,
   PRIMARY KEY(message_id, project_id))''.
 db execute: ''CREATE INDEX IF NOT EXISTS message_projects_project ON message_projects(project_id,message_id)'''.
store compile: 'initializeReplyFeedbackOn: db
 db execute: ''CREATE TABLE IF NOT EXISTS reply_feedback (
   message_id TEXT PRIMARY KEY REFERENCES replies(id) ON DELETE CASCADE,
   data TEXT NOT NULL)'''.
store compile: 'replyFeedbackFor: id
 "Feedback is local to this conversation. A cleared entry keeps its revision for other windows."
 ^ self database: [ :db |
  (db execute: ''SELECT data FROM reply_feedback WHERE message_id=?'' values: { id })
   ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ] ]'.
store compile: 'saveReplyFeedback: change forMessage: id
 "Change one field at a time. Never rewrite a reply, add a message or start a model turn."
 | field value base |
 field := (change includesKey: ''liked'') ifTrue: [ ''liked'' ] ifFalse: [ ''text'' ].
 value := change at: field.
 base := change at: ''revision''.
 (base isInteger and: [ base >= 0 and: [ change size = 2 ] ])
  ifFalse: [ self error: ''回复反馈版本或字段无效'' ].
 field = ''liked'' ifTrue: [
  (value == true or: [ value == false ]) ifFalse: [ self error: ''点赞状态无效'' ] ]
 ifFalse: [
  (value isString and: [ value size <= 2000 and: [ (value includes: Character null) not ] ])
    ifFalse: [ self error: ''请填写不超过 2000 字的文字反馈'' ].
  value := value trimBoth ].
 ^ self database: [ :db | db transaction: [ | rows feedback version |
  rows := db execute: ''SELECT coalesce(f.data, ''''{}'''') FROM replies r
    JOIN messages m ON m.id=r.id LEFT JOIN reply_feedback f ON f.message_id=r.id
    WHERE r.id=? AND json_extract(m.data, ''''$.replyTo'''') IS NULL
    AND json_extract(m.data, ''''$.role'''') IS NOT ''''assistant''''
    AND coalesce(json_extract(r.data, ''''$.ok''''), 1)
    AND NOT coalesce(json_extract(r.data, ''''$.cancelled''''), 0)'' values: { id }.
  rows ifEmpty: [ nil ] ifNotEmpty: [
   feedback := STONJSON fromString: rows first.
   version := feedback at: ''revision'' ifAbsentPut: [ 0 ].
   feedback at: ''liked'' ifAbsentPut: [ false ].
   feedback at: ''text'' ifAbsentPut: [ '''' ].
   (feedback at: field) = value ifFalse: [
    base = version ifTrue: [
     feedback at: field put: value; at: ''revision'' put: version + 1;
      at: ''updatedAt'' put: DateAndTime now asUTC asString.
     db execute: ''INSERT INTO reply_feedback(message_id,data) VALUES (?,?)
       ON CONFLICT(message_id) DO UPDATE SET data=excluded.data'' values: {id. STONJSON toString: feedback} ] ].
   Dictionary new at: ''ok'' put: (feedback at: field) = value; at: ''feedback'' put: feedback; yourself ] ] ]'.
store compile: 'legacyRecords: folder
 | target |
target := directory / folder.
target exists ifFalse: [ ^ #() ].
^ (target files select: [ :file | file extension = ''json'' ]) collect: [ :file |
 | record |
 record := STONJSON fromString: file contents.
 (record at: ''id'') = file basenameWithoutExtension
  ifFalse: [ self error: ''Invalid legacy record: '', file basename ].
 record ]'.
store compile: 'insertMessage: message on: db
 db execute: ''INSERT INTO messages VALUES (?, ?, ?, ?)'' values:
 { message at: ''id''. message at: ''sequence''. message at: ''audioId'' ifAbsent: [ nil ]. STONJSON toString: message }'.
store compile: 'nextSequenceOn: db
 "Allocate only inside the same IMMEDIATE transaction that inserts the message."
 ^ (db execute: ''SELECT coalesce(max(sequence),0)+1 FROM messages'') first asInteger'.
store compile: 'modeIdsOn: db
 | raw |
 (db execute: ''SELECT 1 FROM sqlite_master WHERE type=''''table'''' AND name=''''conversation_mode'''''') ifEmpty: [ ^ #() ].
 raw := (db execute: ''SELECT mode FROM conversation_mode WHERE id=1'') ifEmpty: [ ^ #() ] ifNotEmpty: #first.
 ^ (raw beginsWith: ''['') ifTrue: [ STONJSON fromString: raw ] ifFalse: [ LMConversationMode idsForLegacyMode: raw ]'.
store compile: 'modeIds ^ self database: [ :db | self modeIdsOn: db ]'.
store compile: 'modeIdOn: db ^ LMConversationMode legacyIdFor: (self modeIdsOn: db)'.
store compile: 'modeId ^ LMConversationMode legacyIdFor: self modeIds'.
store compile: 'selectModes: ids
 (LMConversationMode selectionErrorFor: ids) ifNotNil: [ :reason | self error: reason ].
 self database: [ :db | db transaction: [
  db execute: ''CREATE TABLE IF NOT EXISTS conversation_mode (id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL)''.
  db execute: ''INSERT INTO conversation_mode VALUES (1,?) ON CONFLICT(id) DO UPDATE SET mode=excluded.mode'' values: {STONJSON toString: ids} ] ].
 ^ ids'.
store compile: 'selectMode: identifier
 self selectModes: (LMConversationMode idsForLegacyMode: identifier).
 ^ identifier'.
store compile: 'publishAssistant: text id: id projectIds: ids
 ^ self publishAssistant: text id: id projectIds: ids inReplyTo: nil'.
store compile: 'publishAssistant: text id: id projectIds: ids inReplyTo: parentId
 | projects |
 (id isString and: [ id trimBoth isNotEmpty and: [ (id includes: Character null) not ] ])
  ifFalse: [ self error: ''消息 ID 必须是非空文字'' ].
 (text isString and: [ text trimBoth isNotEmpty ]) ifFalse: [ self error: ''主动消息正文不能为空'' ].
 (ids isArray and: [ ids allSatisfy: [ :each |
  each isString and: [ each trimBoth isNotEmpty and: [ (each includes: Character null) not ] ] ] ])
  ifFalse: [ self error: ''项目 ID 必须是非空文字组成的数组'' ].
 projects := ids asSet asSortedCollection asArray.
 self database: [ :db | | inserted |
  inserted := db transaction: [
   parentId ifNotNil: [
    (db execute: ''SELECT 1 FROM messages WHERE id=? AND json_extract(data, ''''$.role'''') IS NOT ''''assistant''''''
      values: { parentId }) ifEmpty: [ self error: ''在这个会话中找不到指定的原问题'' ] ].
   (db execute: ''SELECT data FROM messages WHERE id=?'' values: { id })
    ifEmpty: [ | message |
     message := Dictionary new at: ''id'' put: id; at: ''sequence'' put: (self nextSequenceOn: db);
      at: ''role'' put: ''assistant''; at: ''kind'' put: ''assistant''; at: ''text'' put: text;
      at: ''createdAt'' put: DateAndTime now asUTC asString; at: ''publishedProjectIds'' put: projects; yourself.
     parentId ifNotNil: [ message at: ''replyTo'' put: parentId ].
     self insertMessage: message on: db.
     self insertProjectIds: projects forMessage: id on: db.
     true ]
    ifNotEmpty: [ :rows | | saved |
     saved := STONJSON fromString: rows first.
     ((saved at: ''role'' ifAbsent: [ nil ]) = ''assistant'' and: [ (saved at: ''text'') = text and: [
      (saved at: ''publishedProjectIds'' ifAbsent: [ #() ]) = projects and: [
       (saved at: ''replyTo'' ifAbsent: [ nil ]) = parentId or: [
        parentId isNil and: [ saved at: ''recoveredReplyTo'' ifAbsent: [ false ] ] ] ] ] ]) ifFalse: [
      self error: ''消息 ID 已用于另一条消息'' ].
     false ] ].
  inserted ifTrue: [ revision := UUID new asString ] ].
 ^ id'.
store compile: 'assertReplyTarget: id on: db
 (db execute: ''SELECT 1 FROM messages WHERE id=? AND json_extract(data, ''''$.role'''')=''''assistant''''''
  values: { id }) ifNotEmpty: [ self error: ''这条助手消息已经发布'' ]'.
store compile: 'saveReply: reply on: db
 | id projectIds |
 id := reply at: ''id''.
 self assertReplyTarget: id on: db.
 db execute: ''INSERT INTO replies VALUES (?, ?) ON CONFLICT(id) DO NOTHING'' values:
  { id. STONJSON toString: reply }.
 projectIds := reply at: ''projectIds'' ifAbsent: [ #() ].
 (projectIds isArray and: [ projectIds notEmpty ]) ifFalse: [ ^ self ].
 ((db execute: ''SELECT changes()'') first asInteger = 1) ifFalse: [ ^ self ].
 (self projectIdsForMessage: id on: db) ifEmpty: [
  self insertProjectIds: projectIds forMessage: id on: db ]'.
store compile: 'saveReply: reply
 self database: [ :db |
 db transaction: [
  self saveReply: reply on: db.
  db execute: ''DELETE FROM staged_browser_replies WHERE id=?'' values: {reply at: ''id''} ].
 revision := UUID new asString ].
^ true'.
store compile: 'stageBrowserReply: reply
 ^ self database: [ :db | db transaction: [
  self assertReplyTarget: (reply at: ''id'') on: db.
  db execute: ''INSERT INTO staged_browser_replies
   SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM replies WHERE id=?) ON CONFLICT(id) DO NOTHING'' values:
   { reply at: ''id''. STONJSON toString: reply. reply at: ''id'' } ] ]'.
store compile: 'stagedBrowserReplyAt: id
 ^ self database: [ :db |
  (db execute: ''SELECT data FROM staged_browser_replies WHERE id=?'' values: {id})
   ifEmpty: [ nil ] ifNotEmpty: [ :rows | STONJSON fromString: rows first ] ]'.
store compile: 'projectIdsForMessage: id
 ^ self database: [ :db | self projectIdsForMessage: id on: db ]'.
store compile: 'projectIdsForMessage: id on: db
 ^ db execute: ''SELECT project_id FROM message_projects WHERE message_id=? ORDER BY project_id'' values: { id }'.
store compile: 'insertProjectIds: projectIds forMessage: id on: db
 projectIds do: [ :projectId |
  db execute: ''INSERT INTO message_projects(message_id,project_id) VALUES (?,?)
   ON CONFLICT(message_id,project_id) DO NOTHING'' values: { id. projectId } ]'.
store compile: 'replaceProjectIds: projectIds forMessage: id
 | saved |
 (projectIds isArray and: [ projectIds allSatisfy: [ :each | each isString and: [ each trimBoth isNotEmpty ] ] ])
  ifFalse: [ self error: ''项目 ID 必须是非空文字组成的数组'' ].
 self database: [ :db |
  saved := db transaction: [
   (db execute: ''SELECT 1 FROM messages WHERE id=?'' values: { id }) ifEmpty: [
    self error: ''找不到对话消息：'', id asString ].
   db execute: ''DELETE FROM message_projects WHERE message_id=?'' values: { id }.
   self insertProjectIds: projectIds forMessage: id on: db.
   self projectIdsForMessage: id on: db ].
  revision := UUID new asString ].
 ^ saved'.
store compile: 'recordsForProject: projectId limit: limit
 limit isInteger ifFalse: [ self error: ''项目历史条数必须是整数'' ].
 limit <= 0 ifTrue: [ ^ #() ].
 ^ self projectRecordsFor: projectId rowLimit: (limit min: 200)'.
store compile: 'allRecordsForProject: projectId
 ^ self projectRecordsFor: projectId rowLimit: -1'.
store compile: 'projectRecordsFor: projectId rowLimit: rowLimit
 ^ self database: [ :db |
  (db execute: ''SELECT json_object(
   ''''message'''', json(m.data),
   ''''reply'''', json(r.data),
   ''''projectIds'''', json((SELECT json_group_array(project_id) FROM (
    SELECT project_id FROM message_projects WHERE message_id=m.id ORDER BY project_id))),
   ''''attachments'''', json((SELECT json_group_array(json(attachment)) FROM (
    SELECT a.data AS attachment FROM json_each(m.data,''''$.attachmentIds'''') AS ids
    JOIN attachments a ON a.id=ids.value AND a.message_id=m.id ORDER BY ids.key))))
   FROM (
    SELECT m.id, m.sequence, m.data FROM message_projects p
    JOIN messages m ON m.id=p.message_id WHERE p.project_id=?
    ORDER BY m.sequence DESC LIMIT ?
   ) m LEFT JOIN replies r ON r.id=m.id ORDER BY m.sequence''
   values: { projectId. rowLimit }) collect: [ :row |
    | turn message |
    turn := STONJSON fromString: row.
    message := turn at: ''message''.
    (turn at: ''reply'') ifNotNil: [ :reply | message at: ''reply'' put: reply ].
    (message includesKey: ''attachmentIds'') ifTrue: [ message at: ''attachments'' put: (turn at: ''attachments'') ].
    message at: ''projectIds'' put: (turn at: ''projectIds''); yourself ] ]'.
store compile: 'attachmentsForProject: projectId
 ^ self database: [ :db |
  (db execute: ''SELECT json_set(a.data, ''''$.messageId'''', m.id, ''''$.messageSequence'''', m.sequence)
   FROM message_projects p JOIN messages m ON m.id=p.message_id
   JOIN json_each(m.data, ''''$.attachmentIds'''') AS ids
   JOIN attachments a ON a.id=ids.value AND a.message_id=m.id
   WHERE p.project_id=? ORDER BY m.sequence, ids.key'' values: { projectId })
   collect: [ :row | STONJSON fromString: row ] ]'.
store compile: 'records
 ^ self database: [ :db |
 | replies attachments |
 replies := Dictionary new.
 attachments := Dictionary new.
 (self all: ''SELECT data FROM replies'' on: db) do: [ :item | replies at: (item at: ''id'') put: item ].
 (self all: ''SELECT data FROM attachments'' on: db) do: [ :item | attachments at: (item at: ''id'') put: item ].
 (self all: ''SELECT data FROM messages ORDER BY sequence'' on: db) collect: [ :item |
  replies at: (item at: ''id'') ifPresent: [ :reply | item at: ''reply'' put: reply ].
  item at: ''attachmentIds'' ifPresent: [ :ids | item at: ''attachments'' put: (ids collect: [ :id | attachments at: id ]) ].
  item ] ]'.
store compile: 'historyRecordsFor: id
 ^ self database: [ :db |
  (db execute: ''SELECT json_object(''''messageId'''', m.id,
    ''''role'''', coalesce(json_extract(m.data, ''''$.role''''), ''''user''''),
    ''''audioId'''', m.audio_id, ''''sentAt'''', json_extract(m.data, ''''$.createdAt''''),
    ''''text'''', coalesce(json_extract(m.data, ''''$.text''''), ''''''''),
    ''''replyAt'''', json_extract(r.data, ''''$.completedAt''''),
    ''''replyText'''', json_extract(r.data, ''''$.text''''))
   FROM messages AS m LEFT JOIN replies AS r ON r.id = m.id AND coalesce(json_extract(r.data, ''''$.ok''''), 1)
   WHERE ? IS NULL OR m.id = ? ORDER BY m.sequence DESC'' values: { id. id })
   collect: [ :row | STONJSON fromString: row ] ]'.
store compile: 'pending
 ^ self database: [ :db | self all: ''SELECT m.data FROM messages m
  WHERE coalesce(json_extract(m.data, ''''$.role''''), ''''user'''')=''''user''''
  AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.id=m.id)
  ORDER BY coalesce(json_extract(m.data, ''''$.priority''''), 0) DESC, m.sequence'' on: db ]'.
store compile: 'isPendingPriority: id
 ^ self database: [ :db |
  (db execute: ''SELECT 1 FROM messages WHERE id=? AND json_extract(data, ''''$.priority'''')=1
   AND coalesce(json_extract(data, ''''$.role''''), ''''user'''')=''''user''''
   AND NOT EXISTS (SELECT 1 FROM replies WHERE replies.id=messages.id)'' values: {id}) isNotEmpty ]'.
store compile: 'isMessageCancelled: id
 ^ self database: [ :db |
  (db execute: ''SELECT 1 FROM replies WHERE id=? AND json_extract(data, ''''$.cancelled'''')=1''
   values: { id }) isNotEmpty ]'.
store compile: 'cancelMessage: id
 ^ self database: [ :db |
  db transaction: [ | rows reply |
   self assertReplyTarget: id on: db.
   rows := db execute: ''SELECT CASE WHEN r.id IS NULL THEN 0 WHEN json_extract(r.data, ''''$.cancelled'''')=1
     THEN 1 ELSE 2 END FROM messages m LEFT JOIN replies r ON r.id=m.id WHERE m.id=?'' values: { id }.
   rows ifEmpty: [ self error: ''找不到这条消息。'' ].
   rows first asInteger = 2 ifTrue: [ self error: ''这条消息已经结束。'' ].
   rows first asInteger = 0 ifTrue: [
    reply := Dictionary new at: ''id'' put: id; at: ''ok'' put: false;
     at: ''cancelled'' put: true; at: ''text'' put: ''已取消''; at: ''completedAt'' put: DateAndTime now asUTC asString; yourself.
    self saveReply: reply on: db.
    db execute: ''DELETE FROM staged_browser_replies WHERE id=?'' values: { id } ] ].
  revision := UUID new asString.
  true ]'.
store compile: 'prioritizeMessage: id
 ^ self prioritizeMessage: id during: nil'.
store compile: 'prioritizeMessage: id during: parentId
 ^ self database: [ :db |
  db execute: ''UPDATE messages SET data=json_set(data, ''''$.priority'''', json(''''true''''), ''''$.priorityParentId'''', ?)
   WHERE id=? AND NOT EXISTS (SELECT 1 FROM replies WHERE id=messages.id)
    AND coalesce(json_extract(data, ''''$.role''''), ''''user'''')=''''user''''
    AND NOT EXISTS (SELECT 1 FROM staged_browser_replies WHERE id=messages.id)''
   values: { parentId. id }.
  ((db execute: ''SELECT changes()'') first asInteger = 1)
   ifFalse: [ self error: ''这条消息已离开等待队列。'' ].
  revision := UUID new asString.
  true ]'.
store compile: 'pendingPrioritiesFor: parentId
 ^ self database: [ :db |
  (db execute: ''SELECT m.data FROM messages m
    WHERE json_extract(m.data, ''''$.priorityParentId'''')=? AND m.id<>?
    AND coalesce(json_extract(m.data, ''''$.role''''), ''''user'''')=''''user''''
    AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.id=m.id)
    AND NOT EXISTS (SELECT 1 FROM replies p WHERE p.id=json_extract(m.data, ''''$.priorityParentId''''))
    ORDER BY m.sequence'' values: { parentId. parentId })
   collect: [ :row | STONJSON fromString: row ] ]'.
store compile: 'audioMessages
 ^ self database: [ :db | self all: ''SELECT data FROM messages WHERE audio_id IS NOT NULL'' on: db ]'.
store compile: 'all: sql on: db
 ^ (db execute: sql) collect: [ :json | STONJSON fromString: json ]'.
store compile: 'attachment: id
 ^ self database: [ :db |
 (db execute: ''SELECT data FROM attachments WHERE id=?'' values: {id}) ifEmpty: [ nil ]
  ifNotEmpty: [ :rows | STONJSON fromString: rows first ] ]'.
store compile: 'saveSource: source into: attachment
 | file |
file := directory resolve: (attachment at: ''relativePath'').
file parent ensureCreateDirectory.
source copyTo: file'.
store compile: 'attachmentForSource: source
 | id extension file |
source isFile ifFalse: [ self error: ''附件必须是可读取的文件：'', source basename ].
id := UUID new asString.
extension := source extension asLowercase.
file := (extension isNotEmpty and: [ extension size <= 16 and: [
 extension allSatisfy: [ :each | ''abcdefghijklmnopqrstuvwxyz0123456789'' includes: each ] ] ])
 ifTrue: [ ''original.'', extension ] ifFalse: [ ''original'' ].
^ Dictionary new at: ''id'' put: id; at: ''name'' put: source basename;
 at: ''relativePath'' put: (''attachments/'', id, ''/'', file);
 at: ''image'' put: (self class isImageExtension: extension); yourself'.
store compile: 'discardAttachment: attachment
 | file |
file := directory resolve: (attachment at: ''relativePath'').
file ensureDelete.
file parent ensureDelete'.
store compile: 'existingMessage: id audio: audioId on: db
 ^ (db execute: ''SELECT CASE WHEN json_extract(data,''''$.role'''')=''''assistant'''' THEN NULL ELSE id END
   FROM messages WHERE id=? OR audio_id=? ORDER BY id=? DESC LIMIT 1'' values: {id. audioId. id})
 ifEmpty: [ nil ] ifNotEmpty: [ :rows |
  rows first ifNil: [ self error: ''消息 ID 已用于一条助手消息'' ] ]'.
store compile: 'submit: request
 | id audioId files text attachments committed existing result |
id := request at: ''id''.
audioId := request at: ''audioId'' ifAbsent: [ nil ].
files := request at: ''files'' ifAbsent: [ #() ].
text := request at: ''text''.
(text isString and: [ text size <= 50000 and: [
 text trimBoth isNotEmpty or: [ audioId notNil or: [ files isNotEmpty ] ] ] ])
 ifFalse: [ self error: ''消息内容或附件无效'' ].
existing := self database: [ :db | self existingMessage: id audio: audioId on: db ].
existing ifNotNil: [ ^ existing ].
request at: ''modes'' ifPresent: [ :ids |
 (LMConversationMode selectionErrorFor: ids) ifNotNil: [ :reason | self error: reason ] ].
(request at: ''recordedMessageId'' ifAbsent: [ nil ]) ifNotNil: [ self error: ''此音频已发送'' ].
attachments := OrderedCollection new.
committed := false.
[
 files do: [ :sourcePath |
  | source entry |
  source := sourcePath asFileReference.
  entry := self attachmentForSource: source.
  attachments add: entry.
  self saveSource: source into: entry ].
 result := self database: [ :db |
  db transaction: [ | previous sequence message |
   previous := self existingMessage: id audio: audioId on: db.
   previous ifNil: [
    sequence := self nextSequenceOn: db.
    message := Dictionary new at: ''id'' put: id; at: ''sequence'' put: sequence;
     at: ''text'' put: text; at: ''createdAt'' put: (request at: ''createdAt'');
     at: ''modes'' put: (request at: ''modes'' ifAbsent: [ self modeIdsOn: db ]); yourself.
    (request at: ''priority'' ifAbsent: [ false ]) == true ifTrue: [ message at: ''priority'' put: true ].
    request at: ''priorityParentId'' ifPresent: [ :parentId | message at: ''priorityParentId'' put: parentId ].
    request at: ''board'' ifPresent: [ :ref | message at: ''board'' put: ref ].
    audioId ifNotNil: [ message at: ''audioId'' put: audioId ].
    attachments ifNotEmpty: [ message at: ''attachmentIds'' put: (attachments collect: [ :entry | entry at: ''id'' ]) asArray ].
    self insertMessage: message on: db.
    attachments do: [ :entry |
     db execute: ''INSERT INTO attachments VALUES (?, ?, ?)'' values:
       { entry at: ''id''. id. STONJSON toString: entry } ] ].
   previous ]
 ].
 committed := result isNil.
 committed ifTrue: [ revision := UUID new asString ].
 ^ result ifNil: [ id ]
] ensure: [ committed ifFalse: [ attachments do: [ :each | self discardAttachment: each ] ] ]'.
'GT conversation SQLite installed'
